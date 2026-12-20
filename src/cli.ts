// The `tern` command line: `tern start` runs the agent; `tern chat` runs it with
// a chat in the terminal; `tern config check` validates the configuration and
// prints what it resolves to, with secret sources but never secret values.

import type { Readable } from "node:stream";
import { parseArgs } from "node:util";
import { cliAdapter } from "./chat/cli/index.js";
import { HELP, startChat } from "./chat/service.js";
import {
	ConfigError,
	type LoadedConfig,
	loadConfig,
	resolveModelRef,
	type SecretSource,
} from "./core/config/index.js";
import { compilePolicy } from "./core/config/policy.js";
import { buildModels } from "./core/models.js";
import { startTern } from "./core/start.js";
import { approvalsExtension } from "./extensions/approvals/index.js";

export interface Io {
	readonly stdin: Readable;
	readonly stdout: (text: string) => void;
	readonly stderr: (text: string) => void;
	readonly env: NodeJS.ProcessEnv;
	/** Calls the handler on SIGTERM or SIGINT. */
	readonly onSignal: (handler: () => void) => void;
	/** Exits the process at once (a second signal during shutdown). */
	readonly exit: (code: number) => void;
}

const USAGE =
	"Usage: tern start [--config <path>]\n       tern chat [--config <path>] [--profile <name>]\n       tern config check [--config <path>]\n";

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
	if (command !== "start" && command !== "chat" && command !== "config check") {
		io.stderr(USAGE);
		return 2;
	}
	const configPath = parsed.values.config;
	try {
		if (command === "config check") {
			const config = loadConfig(configPath, io.env);
			const { warnings } = buildModels(config, io.env);
			io.stdout(formatCheck(config, configPath, warnings));
			return 0;
		}
		if (command === "chat")
			return await chat(configPath, parsed.values.profile, io);
		return await start(configPath, io);
	} catch (error) {
		if (error instanceof ConfigError) {
			io.stderr(`${error.message}\n`);
			return 1;
		}
		if (command !== "config check") return 1; // startTern logged it
		throw error;
	}
}

async function start(configPath: string, io: Io): Promise<number> {
	const tern = await startTern({ configPath, env: io.env, write: io.stdout });
	let signals = 0;
	io.onSignal(() => {
		signals += 1;
		if (signals === 1) void tern.stop();
		else {
			tern.log.warn("second signal; exiting without a clean shutdown");
			io.exit(130);
		}
	});
	return tern.done;
}

/**
 * Runs Tern with the CLI chat on route `cli:<profile>`; logs go to stderr. Like
 * `tern start` it takes the data dir lock, so it cannot run beside one (#7).
 */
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
		extensions: [
			// No tool needs approval until tools and their profile rules land (M1).
			approvalsExtension({
				needsApproval: () => false,
				expiryMs: config.main.approvals.chatExpiryMinutes * 60_000,
			}),
		],
	});
	const route = `cli:${profile}`;
	const adapter = cliAdapter({ route, input: io.stdin, write: io.stdout });
	const session = startChat({
		harness: tern.durable.harness,
		adapter,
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
		},
	});
}
