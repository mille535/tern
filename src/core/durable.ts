// The one place that opens pi durable (spec: How durable state is laid out). Later
// extensions get the Harness; nothing else imports pi-durable's open or storage APIs.
import { existsSync } from "node:fs";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, type Models } from "@earendil-works/pi-ai/models";
import {
	type CompactionSettings,
	createRegistry,
	type Extension,
	Harness,
	type HarnessOptions,
	type Report,
	type SessionEnd,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

export const CONTEXT = BACKGROUND_CONTEXT;

export interface DurableOptions {
	/** The SQLite file, `<dataDir>/tern.db`. The caller holds the data dir lock. */
	readonly file: string;
	readonly extensions: readonly Extension[];
	/** The configured providers (core/models.ts); none when omitted. */
	readonly models?: Models;
	/** Compaction settings, such as the per-model overrides from core/models.ts. */
	readonly compaction?: CompactionSettings;
	readonly onReport: (report: Report) => void;
	readonly now?: HarnessOptions["now"];
	readonly setTimer?: HarnessOptions["setTimer"];
}

export interface Durable {
	readonly harness: Harness;
	/** Settles when the Harness closes, by close() or after a storage failure. */
	readonly closed: Promise<SessionEnd>;
	/** Stores pending commits and waits for running task code, then closes storage. */
	close(): Promise<void>;
}

/** Opens the store and starts any work the last process left unfinished. */
export async function openDurable(options: DurableOptions): Promise<Durable> {
	const registry = createRegistry();
	for (const extension of options.extensions) registry.install(extension);
	const harness = await Harness.open(
		await openNodeSqliteStorage(options.file),
		{
			models: options.models ?? createModels(),
			registry,
			...(options.compaction
				? { settings: { compaction: options.compaction } }
				: {}),
			onReport: options.onReport,
			...(options.now ? { now: options.now } : {}),
			...(options.setTimer ? { setTimer: options.setTimer } : {}),
		},
		CONTEXT,
	);
	harness.resume();
	return {
		harness,
		closed: harness.closed,
		close: () => harness.close(CONTEXT),
	};
}

/**
 * Opens the store read-only, beside the process that writes it (#24): pi
 * durable recovers nothing, runs no tasks and rejects every write, and SQLite's
 * file locks keep the read safe. For `tern usage` and `tern config check`.
 * Undefined when the store does not exist yet; opening never creates it.
 */
export async function openViewer(file: string): Promise<Durable | undefined> {
	if (!existsSync(file)) return undefined;
	const harness = await Harness.open(
		// A writable connection, as pi durable documents for a viewer: its open runs
		// an empty schema check and its close a WAL checkpoint, both safe beside the
		// writer. A read-only connection cannot run that check.
		await openNodeSqliteStorage(file),
		{
			models: createModels(),
			registry: createRegistry(),
			readOnly: true,
			onReport: () => {},
		},
		CONTEXT,
	);
	return {
		harness,
		closed: harness.closed,
		close: () => harness.close(CONTEXT),
	};
}
