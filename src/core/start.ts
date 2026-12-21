// Start-up and shutdown (spec: How durable state is laid out; NFR-1, NFR-3).
// Order: config, data dir lock, health server, durable store, ready.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import type { Extension, Report } from "@earendil-works/pi-durable";
import {
	deliveries as createDeliveries,
	type Deliveries,
	deliverExtension,
} from "../extensions/deliver/index.js";
import { policyExtension } from "../extensions/policy/index.js";
import { type LoadedConfig, loadConfig } from "./config/index.js";
import { compilePolicy } from "./config/policy.js";
import { type Durable, type DurableOptions, openDurable } from "./durable.js";
import { type HealthServer, startHealth } from "./health.js";
import { type DataDirLock, DataDirLockedError, lockDataDir } from "./lock.js";
import { createLogger, type Fields, type Logger } from "./log.js";
import { type BuiltModels, buildModels } from "./models.js";
import { openSpend } from "./spend.js";

export interface StartOptions {
	readonly configPath: string;
	readonly env: NodeJS.ProcessEnv;
	/** Receives each JSON log line. */
	readonly write: (line: string) => void;
	readonly extensions?: readonly Extension[];
	readonly now?: DurableOptions["now"];
	readonly setTimer?: DurableOptions["setTimer"];
}

export interface Tern {
	readonly durable: Durable;
	/** The configured providers and model references. */
	readonly models: BuiltModels;
	readonly healthPort: number;
	readonly log: Logger;
	/** Where answer deliveries go; a chat attaches to it. */
	readonly deliveries: Deliveries;
	/** Stops serving, stores pending commits, releases the lock. */
	stop(): Promise<void>;
	/** The exit code: 0 after stop(), 1 if the durable store failed. */
	readonly done: Promise<number>;
}

/** What a durable report may log: its kind and IDs, never the error payload. */
export function reportFields(report: Report): Fields {
	return {
		kind: report.kind,
		reason: "reason" in report ? report.reason : undefined,
		extension: "extension" in report ? report.extension : undefined,
		task: "task" in report ? report.task?.id : undefined,
		callback: "callback" in report ? report.callback : undefined,
	};
}

/**
 * A lock or system error's message names only paths; any other error (such as one
 * from recovering stored state) logs its name alone, so stored content never does.
 */
function errorFields(error: unknown): Fields {
	const code = (error as NodeJS.ErrnoException).code;
	if (error instanceof DataDirLockedError || typeof code === "string") {
		return { error: (error as Error).message, code };
	}
	return { error: error instanceof Error ? error.name : typeof error };
}

/** Throws ConfigError (config or models), DataDirLockedError or a start-up failure; logs the last two. */
/** The data directory; relative paths resolve against the main file's directory (spec: Configuration). */
export function dataDirOf(config: LoadedConfig): string {
	return resolve(config.configDir, config.main.instance.dataDir);
}

export async function startTern(options: StartOptions): Promise<Tern> {
	const config = loadConfig(options.configPath, options.env);
	const built = buildModels(config, options.env, options.now ?? Date.now);
	const { healthPort } = config.main.instance;
	const dataDir = dataDirOf(config);
	const log = createLogger(config.main.logging.level, options.write);
	for (const warning of built.warnings) log.warn("model config", { warning });
	let lock: DataDirLock | undefined;
	let health: HealthServer | undefined;
	let state: "starting" | "ready" | "stopping" | "failed" = "starting";
	const deliveries = createDeliveries();
	try {
		mkdirSync(dataDir, { recursive: true, mode: 0o700 });
		lock = lockDataDir(dataDir);
		health = await startHealth(healthPort, {
			healthy: () => state !== "failed",
			ready: () => state === "ready",
		});
		const durable = await openDurable({
			file: join(dataDir, "tern.db"),
			// Every Tern decides tool calls by profile policy (TOOL-5).
			extensions: [
				policyExtension({
					policies: new Map(
						[...config.profiles].map(([name, p]) => [
							name,
							compilePolicy(p.tools),
						]),
					),
					expiryMs: config.main.approvals.chatExpiryMinutes * 60_000,
					log,
				}),
				// Answers on chat routes are posted durably (CHAT-4).
				deliverExtension({ deliveries, log }),
				...(options.extensions ?? []),
			],
			models: built.models,
			compaction: built.compaction,
			onReport: (report) => log.warn("durable report", reportFields(report)),
			...(options.now ? { now: options.now } : {}),
			...(options.setTimer ? { setTimer: options.setTimer } : {}),
		});
		built.attach(
			await openSpend(
				durable.harness,
				config.main.instance.timezone,
				options.now ?? Date.now,
			),
			(warning) => log.warn("model spend", { warning }),
		);
		state = "ready";
		log.info("started", {
			dataDir,
			healthPort: health.port,
			coldStartMs: Math.round(performance.now()),
		});
		return running(durable, built, health, lock, log, deliveries, (next) => {
			const previous = state;
			if (next === "stopping" && previous === "failed") return false;
			if (next === "failed" && previous === "stopping") return false;
			state = next;
			return true;
		});
	} catch (error) {
		await health?.close();
		lock?.release();
		log.error("start failed", errorFields(error));
		throw error;
	}
}

function running(
	durable: Durable,
	models: BuiltModels,
	health: HealthServer,
	lock: DataDirLock,
	log: Logger,
	deliveries: Deliveries,
	enter: (state: "stopping" | "failed") => boolean,
): Tern {
	let finish = (_code: number) => {};
	const done = new Promise<number>((resolve) => {
		finish = resolve;
	});
	void durable.closed.then(async (end) => {
		if (end.kind !== "failed" || !enter("failed")) return;
		log.error("durable store failed");
		await health.close();
		lock.release();
		finish(1);
	});
	let stopping: Promise<void> | undefined;
	const stop = () => {
		stopping ??= (async () => {
			if (!enter("stopping")) return;
			log.info("stopping");
			try {
				await health.close();
				await durable.close();
			} catch (error) {
				log.error("stop failed", errorFields(error));
				finish(1);
				return;
			} finally {
				lock.release();
			}
			log.info("stopped");
			finish(0);
		})();
		return stopping;
	};
	return {
		durable,
		models,
		healthPort: health.port,
		log,
		deliveries,
		stop,
		done,
	};
}
