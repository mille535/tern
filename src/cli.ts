// The `tern` command line. For now: `tern config check`, which validates the
// configuration and prints what it resolves to, with secret sources but never
// secret values.
import { parseArgs } from "node:util";
import {
	ConfigError,
	type LoadedConfig,
	loadConfig,
	resolveModelRef,
	type SecretSource,
} from "./core/config/index.js";
import { compilePolicy } from "./core/config/policy.js";

export interface Io {
	readonly stdout: (text: string) => void;
	readonly stderr: (text: string) => void;
	readonly env: NodeJS.ProcessEnv;
}

const USAGE = "Usage: tern config check [--config <path>]\n";

function describeSource(source: SecretSource): string {
	return source.kind === "env"
		? `environment ${source.variable}`
		: `file ${source.path} (from ${source.from})`;
}

/** The resolved configuration as text: models, sandbox, policy, secret sources. */
export function formatCheck(config: LoadedConfig, configPath: string): string {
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
	lines.push("", "Secrets");
	if (config.secrets.size === 0) lines.push("  none");
	for (const [id, source] of config.secrets) {
		lines.push(`  ${id}: ${describeSource(source)}`);
	}
	return `${lines.join("\n")}\n`;
}

/** Runs the command line; returns the exit code. */
export function runCli(argv: readonly string[], io: Io): number {
	let parsed: ReturnType<typeof parse>;
	try {
		parsed = parse(argv);
	} catch {
		io.stderr(USAGE);
		return 2;
	}
	const [command, sub] = parsed.positionals;
	if (
		command !== "config" ||
		sub !== "check" ||
		parsed.positionals.length !== 2
	) {
		io.stderr(USAGE);
		return 2;
	}
	const configPath = parsed.values.config;
	try {
		io.stdout(formatCheck(loadConfig(configPath, io.env), configPath));
		return 0;
	} catch (error) {
		if (!(error instanceof ConfigError)) throw error;
		io.stderr(`${error.message}\n`);
		return 1;
	}
}

function parse(argv: readonly string[]) {
	return parseArgs({
		args: [...argv],
		allowPositionals: true,
		strict: true,
		options: { config: { type: "string", default: "config/tern.yaml" } },
	});
}
