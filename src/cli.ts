// The `tern` command line: `tern start` runs the agent, on Discord when the
// `discord` section is set; `tern chat` runs it with
// a chat in the terminal; `tern config check` validates the configuration and
// prints what it resolves to, with secret sources but never secret values.

import { join } from "node:path";
import type { Readable } from "node:stream";
import { parseArgs } from "node:util";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { cliAdapter } from "./chat/cli/index.js";
import {
	type DiscordGateway,
	discordGateway,
	intentsFor,
} from "./chat/discord/gateway.js";
import { discordAdapter, discordProfile } from "./chat/discord/index.js";
import { chatInfo } from "./chat/info.js";
import { redacting } from "./chat/redacting.js";
import { type Chat, HELP, startChat } from "./chat/service.js";
import {
	ConfigError,
	type LoadedConfig,
	loadConfig,
	readSecret,
	resolveModelRef,
	type SecretSource,
} from "./core/config/index.js";
import { compilePolicy } from "./core/config/policy.js";
import { CONTEXT, openViewer } from "./core/durable.js";
import { buildModels } from "./core/models.js";
import { createRedactor } from "./core/redact.js";
import { dayOf, SpendDoc } from "./core/spend.js";
import { dataDirOf, startTern } from "./core/start.js";
import { type UsageQuery, usageReport } from "./core/usage.js";
import { VERSION } from "./core/version.js";
import { detectLandlock } from "./sandbox/local/index.js";

export interface Io {
	readonly stdin: Readable;
	readonly stdout: (text: string) => void;
	readonly stderr: (text: string) => void;
	readonly env: NodeJS.ProcessEnv;
	/** Calls the handler on SIGTERM or SIGINT. */
	readonly onSignal: (handler: () => void) => void;
	/** Exits the process at once (a second signal during shutdown). */
	readonly exit: (code: number) => void;
	/** Builds the Discord connection; tests pass a fake. */
	readonly discordGateway?: typeof discordGateway;
	/** Probes Landlock for `/status`; tests pass a fake. */
	readonly landlock?: typeof detectLandlock;
}

const USAGE =
	"Usage: tern start [--config <path>]\n       tern chat [--config <path>] [--profile <name>]\n       tern config check [--config <path>]\n       tern usage [--config <path>] [--profile <name> | --conversation <id>] [--since <YYYY-MM-DD>]\n";

function describeSource(source: SecretSource): string {
	return source.kind === "env"
		? `environment ${source.variable}`
		: `file ${source.path} (from ${source.from})`;
}

/** The resolved configuration as text: models, sandbox, policy, secret sources. */
export function formatCheck(
	config: LoadedConfig,
	configPath: string,
	warnings: readonly string[] = [],
): string {
	const lines = [`Configuration OK: ${configPath}`];
	const model = (ref: string) => {
		const { value } = resolveModelRef(ref, config.main);
		const resolved = value ? `${value.provider}/${value.model}` : ref;
		return resolved === ref ? ref : `${resolved} (${ref})`;
	};
	for (const [name, profile] of config.profiles) {
		lines.push("", `Profile ${name}`);
		lines.push(`  model: ${model(profile.model.primary)}`);
		lines.push(`  side model: ${model(profile.model.side)}`);
		lines.push(
			`  fallbacks: ${profile.model.fallbacks.map(model).join(", ") || "none"}`,
		);
		lines.push(
			`  sandbox: ${profile.sandbox.tier}, workspace ${profile.sandbox.workspace}`,
		);
		lines.push("  tools:");
		for (const rule of compilePolicy(profile.tools).rules) {
			const parts: string[] = [rule.default];
			if (rule.approve.length > 0) {
				parts.push(
					`approve if ${rule.approve.map((re) => re.source).join(" | ")}`,
				);
			}
			if (rule.deny.length > 0) {
				parts.push(`deny if ${rule.deny.map((re) => re.source).join(" | ")}`);
			}
			lines.push(`    ${rule.key}: ${parts.join("; ")}`);
		}
		lines.push("    any other tool: deny");
	}
	if (warnings.length > 0) {
		lines.push("", "Warnings");
		for (const warning of warnings) lines.push(`  - ${warning}`);
	}
	lines.push("", "Secrets");
	if (config.secrets.size === 0) lines.push("  none");
	for (const [id, source] of config.secrets) {
		lines.push(`  ${id}: ${describeSource(source)}`);
	}
	return `${lines.join("\n")}\n`;
}

/** Runs the command line; resolves to the exit code. */
export async function runCli(argv: readonly string[], io: Io): Promise<number> {
	let parsed: ReturnType<typeof parse>;
	try {
		parsed = parse(argv);
	} catch {
		io.stderr(USAGE);
		return 2;
	}
	const command = parsed.positionals.join(" ");
	if (
		command !== "start" &&
		command !== "chat" &&
		command !== "config check" &&
		command !== "usage"
	) {
		io.stderr(USAGE);
		return 2;
	}
	const configPath = parsed.values.config;
	try {
		if (command === "config check") {
			const config = loadConfig(configPath, io.env);
			const { warnings } = buildModels(config, io.env);
			const charged = await chargedModels(config);
			io.stdout(formatCheck(config, configPath, [...warnings, ...charged]));
			return 0;
		}
		if (command === "usage") return await usage(configPath, parsed.values, io);
		if (command === "chat")
			return await chat(configPath, parsed.values.profile, io);
		return await start(configPath, io);
	} catch (error) {
		if (error instanceof ConfigError) {
			io.stderr(`${error.message}\n`);
			return 1;
		}
		if (command !== "config check" && command !== "usage") return 1; // startTern logged it
		throw error;
	}
}

/** Reads the store beside a running Tern, read-only (#24 Q1). */
async function withViewer<T>(
	config: LoadedConfig,
	read: (harness: Harness) => Promise<T>,
): Promise<T | undefined> {
	const viewer = await openViewer(join(dataDirOf(config), "tern.db"));
	if (viewer === undefined) return undefined;
	try {
		return await read(viewer.harness);
	} finally {
		await viewer.close();
	}
}

/** Models marked free that reported a cost, as config check warnings. */
async function chargedModels(config: LoadedConfig): Promise<string[]> {
	const spend = await withViewer(config, (h) => h.snapshot(SpendDoc, CONTEXT));
	return Object.entries(spend?.charged ?? {}).map(
		([model, day]) =>
			`${model} is marked free but reported a cost on ${day}, so budgets treat it as paid; remove its zero cost from the config if it is not free`,
	);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** `tern usage` (#24): spend per day, per profile and model, or one conversation. */
async function usage(
	configPath: string,
	options: ReturnType<typeof parse>["values"],
	io: Io,
): Promise<number> {
	const { profile, conversation, since } = options;
	const id = conversation === undefined ? undefined : Number(conversation);
	if (
		(profile !== undefined && conversation !== undefined) ||
		(id !== undefined && !(Number.isSafeInteger(id) && id > 0)) ||
		(since !== undefined &&
			(!DATE.test(since) || Number.isNaN(Date.parse(since))))
	) {
		io.stderr(USAGE);
		return 2;
	}
	const config = loadConfig(configPath, io.env);
	const zone = config.main.instance.timezone;
	const until = dayOf(Date.now(), zone);
	const from = since ?? dayOf(Date.now() - 6 * 86_400_000, zone);
	const query: UsageQuery =
		id !== undefined
			? { kind: "conversation", conversation: id as ConversationId }
			: profile !== undefined
				? { kind: "profile", profile, since: from, until }
				: { kind: "days", since: from, until };
	// Outer undefined: no store yet. Inner undefined: no such conversation.
	const found = await withViewer(config, async (h) => ({
		report: await usageReport(h, query),
	}));
	if (found === undefined) {
		io.stdout("Nothing recorded yet.\n");
		return 0;
	}
	if (found.report === undefined) {
		io.stderr(`No conversation ${id}.\n`);
		return 1;
	}
	io.stdout(found.report);
	return 0;
}

async function start(configPath: string, io: Io): Promise<number> {
	const config = loadConfig(configPath, io.env);
	const tern = await startTern({ configPath, env: io.env, write: io.stdout });
	const discord =
		config.main.discord === undefined
			? undefined
			: startDiscord(config, tern, io);
	let signals = 0;
	io.onSignal(() => {
		signals += 1;
		if (signals === 1) {
			void (async () => {
				await discord?.chat.close();
				await tern.stop();
			})();
		} else {
			tern.log.warn("second signal; exiting without a clean shutdown");
			io.exit(130);
		}
	});
	if (discord === undefined) return tern.done;
	try {
		await discord.chat.started;
	} catch (error) {
		// The gateway's errors carry no token (chat/discord/gateway.ts).
		tern.log.error("discord failed to start", {
			error: error instanceof Error ? error.message : "unknown",
		});
		await discord.chat.close().catch(() => {});
		await tern.stop();
		return 1;
	}
	tern.log.info("discord connected");
	const first = await Promise.race([
		discord.ended.then(() => "discord" as const),
		tern.done.then(() => "tern" as const),
	]);
	if (first === "discord" && signals === 0) {
		tern.log.error("discord connection ended");
		await discord.chat.close();
		await tern.stop();
		return 1;
	}
	return tern.done;
}

/**
 * Masks Tern's own secret values and credential patterns in everything a chat
 * sends. A secret that cannot be read now is left to the patterns: start-up has
 * already checked every source.
 */
function redactorFor(config: LoadedConfig, env: NodeJS.ProcessEnv) {
	const values: string[] = [];
	for (const source of config.secrets.values()) {
		try {
			values.push(readSecret(source, env));
		} catch {}
	}
	return createRedactor(values);
}

const STARTED_AT = Date.now();

/** `/model`, `/usage` and `/status` (chat/info.ts); Landlock is probed once, on first use. */
function infoFor(
	config: LoadedConfig,
	tern: Awaited<ReturnType<typeof startTern>>,
	io: Io,
) {
	let abi: Promise<number | undefined> | undefined;
	return chatInfo({
		harness: tern.durable.harness,
		config,
		models: tern.models,
		now: Date.now,
		startedAt: STARTED_AT,
		version: VERSION,
		landlock: () => {
			abi ??= (io.landlock ?? detectLandlock)(
				config.main.sandbox.launcher.path,
			).then((status) => (status.available ? status.abi : undefined));
			return abi;
		},
	});
}

/** Runs the chat service on Discord (CHAT-1, CHAT-2). */
function startDiscord(
	config: LoadedConfig,
	tern: Awaited<ReturnType<typeof startTern>>,
	io: Io,
): { chat: Chat; ended: Promise<void> } {
	const discord = config.main.discord as NonNullable<
		LoadedConfig["main"]["discord"]
	>;
	// Required when `discord` is set, so config loading has checked it.
	const source = config.secrets.get("discord.token") as SecretSource;
	const gateway: DiscordGateway = (io.discordGateway ?? discordGateway)({
		token: () => readSecret(source, io.env),
		intents: intentsFor(
			discord.guilds.some((g) => g.channels.some((c) => c.freeResponse)),
		),
		log: tern.log,
	});
	const adapter = discordAdapter({
		gateway,
		access: discord,
		log: tern.log,
		attachAboveChars: discord.attachAboveChars,
	});
	const chat = startChat({
		harness: tern.durable.harness,
		adapter: redacting(adapter, redactorFor(config, io.env)),
		deliveries: tern.deliveries,
		info: infoFor(config, tern, io),
		profiles: config.profiles,
		model: (name) => {
			const m = tern.models.profileModel(name);
			return { provider: m.provider, modelId: m.id };
		},
		log: tern.log,
		profileFor: discordProfile(discord, config.main.defaults.profile),
		resets: {
			idleHours: discord.sessions.idleResetHours,
			contextFraction: discord.sessions.resetAtContextFraction,
			contextWindow: (name) => tern.models.profileModel(name).contextWindow,
		},
	});
	return { chat, ended: adapter.ended };
}

async function chat(
	configPath: string,
	profileName: string | undefined,
	io: Io,
): Promise<number> {
	const config = loadConfig(configPath, io.env);
	const profile = profileName ?? config.main.defaults.profile;
	if (!config.profiles.has(profile)) {
		throw new ConfigError([
			`no profile ${profile}; profiles: ${[...config.profiles.keys()].join(", ")}`,
		]);
	}
	const tern = await startTern({
		configPath,
		env: io.env,
		write: io.stderr,
	});
	const route = `cli:${profile}`;
	const adapter = cliAdapter({ route, input: io.stdin, write: io.stdout });
	const session = startChat({
		harness: tern.durable.harness,
		adapter: redacting(adapter, redactorFor(config, io.env)),
		deliveries: tern.deliveries,
		info: infoFor(config, tern, io),
		profiles: config.profiles,
		model: (name) => {
			const m = tern.models.profileModel(name);
			return { provider: m.provider, modelId: m.id };
		},
		log: tern.log,
	});
	let signals = 0;
	io.onSignal(() => {
		signals += 1;
		if (signals === 1) void session.close().then(() => tern.stop());
		else {
			tern.log.warn("second signal; exiting without a clean shutdown");
			io.exit(130);
		}
	});
	try {
		await session.open(route, profile);
		io.stdout(`Tern chat, profile ${profile}. ${HELP} End with Ctrl-D.\n`);
		await Promise.race([adapter.ended, tern.done]);
	} finally {
		await session.close();
		await tern.stop();
	}
	return tern.done;
}

function parse(argv: readonly string[]) {
	return parseArgs({
		args: [...argv],
		allowPositionals: true,
		strict: true,
		options: {
			config: { type: "string", default: "config/tern.yaml" },
			profile: { type: "string" },
			conversation: { type: "string" },
			since: { type: "string" },
		},
	});
}
