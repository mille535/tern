// Secret sources (spec: Environment variables and secrets). The loader records
// where each secret comes from and never its value; readSecret() reads it on use,
// so rotating a secret file needs no restart.
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { MainConfig } from "./schema.js";

export type SecretSource =
	| { readonly kind: "env"; readonly variable: string }
	| { readonly kind: "file"; readonly path: string; readonly from: string };

export interface SecretSpec {
	/** Flat variable name, for example TERN_DISCORD_TOKEN. */
	readonly variable: string;
	/** Config key that can name a file instead, for example discord.tokenFile. */
	readonly configKey: string;
	readonly configPath: string | null | undefined;
	readonly required: boolean;
}

const flat = (name: string) => name.toUpperCase().replace(/-/g, "_");

/** Every secret this config can use, keyed by what it is for. */
export function secretSpecs(config: MainConfig): Map<string, SecretSpec> {
	const specs = new Map<string, SecretSpec>();
	if (config.discord !== undefined) {
		specs.set("discord.token", {
			variable: "TERN_DISCORD_TOKEN",
			configKey: "discord.tokenFile",
			configPath: config.discord.tokenFile,
			required: true,
		});
	}
	for (const [name, provider] of Object.entries(config.providers)) {
		specs.set(`providers.${name}.apiKey`, {
			variable: `TERN_${flat(name)}_API_KEY`,
			configKey: `providers.${name}.apiKeyFile`,
			configPath: provider.apiKeyFile,
			required: provider.type !== "openai-compatible",
		});
	}
	const search = config.web.search;
	for (const backend of ["brave", "tavily", "exa"] as const) {
		if (search?.backend !== backend && search?.[backend] === undefined) {
			continue;
		}
		specs.set(`web.search.${backend}.apiKey`, {
			variable: `TERN_${flat(backend)}_API_KEY`,
			configKey: `web.search.${backend}.apiKeyFile`,
			configPath: search?.[backend]?.apiKeyFile,
			required: search?.backend === backend,
		});
	}
	config.sandbox.runners.forEach((runner, index) => {
		specs.set(`sandbox.runners.${runner.name}.sshKey`, {
			variable: `TERN_RUNNER_${flat(runner.name)}_SSH_KEY`,
			configKey: `sandbox.runners[${index}].ssh.keyFile`,
			configPath: runner.ssh.keyFile,
			required: true,
		});
	});
	return specs;
}

/** Shapes of secret variable names, for telling them apart from settings. */
export function looksLikeSecretName(name: string): boolean {
	if (name.includes("__")) return false; // settings use __ between levels
	return /^TERN_(DISCORD_TOKEN|[A-Z0-9_]+_API_KEY|RUNNER_[A-Z0-9_]+_SSH_KEY)(_FILE)?$/.test(
		name,
	);
}

function checkFile(path: string, label: string): string | undefined {
	try {
		if (!statSync(path).isFile()) return `${label}: ${path} is not a file`;
		accessSync(path, constants.R_OK);
		return undefined;
	} catch {
		return `${label}: ${path} is missing or unreadable`;
	}
}

/**
 * Resolves each secret's source. Problems name variables, keys and paths, never
 * values: both forms set, no source, unreadable file, flat-name collisions, and
 * secret variables that match no configured secret.
 */
export function resolveSecrets(
	specs: Map<string, SecretSpec>,
	env: NodeJS.ProcessEnv,
	configDir: string,
): { sources: Map<string, SecretSource>; problems: string[] } {
	const sources = new Map<string, SecretSource>();
	const problems: string[] = [];
	const byVariable = new Map<string, SecretSpec>();
	for (const spec of specs.values()) {
		const other = byVariable.get(spec.variable);
		if (other !== undefined) {
			problems.push(
				`${other.configKey} and ${spec.configKey} both use the secret name ${spec.variable}; rename one`,
			);
		}
		byVariable.set(spec.variable, spec);
	}
	for (const name of Object.keys(env).sort()) {
		const base = name.replace(/_FILE$/, "");
		if (looksLikeSecretName(name) && !byVariable.has(base)) {
			problems.push(`${name}: matches no configured secret`);
		}
	}
	for (const [id, spec] of specs) {
		const fileVariable = `${spec.variable}_FILE`;
		const value = env[spec.variable];
		const fileFromEnv = env[fileVariable];
		if (value !== undefined && fileFromEnv !== undefined) {
			problems.push(
				`${spec.variable} and ${fileVariable} are both set; set only one`,
			);
			continue;
		}
		if (value !== undefined) {
			if (value === "") problems.push(`${spec.variable}: is empty`);
			else sources.set(id, { kind: "env", variable: spec.variable });
			continue;
		}
		const [path, from] =
			fileFromEnv !== undefined
				? [fileFromEnv, fileVariable]
				: [spec.configPath, spec.configKey];
		if (path === undefined || path === null || path === "") {
			if (spec.required) {
				problems.push(
					`${id}: no source; set ${spec.variable}, ${fileVariable} or ${spec.configKey}`,
				);
			}
			continue;
		}
		const absolute = resolve(configDir, path);
		const problem = checkFile(absolute, from);
		if (problem !== undefined) problems.push(problem);
		else sources.set(id, { kind: "file", path: absolute, from });
	}
	return { sources, problems };
}

/** Reads a secret's current value. Callers must never log or display it. */
export function readSecret(
	source: SecretSource,
	env: NodeJS.ProcessEnv = process.env,
): string {
	if (source.kind === "env") {
		const value = env[source.variable];
		if (value === undefined || value === "") {
			throw new Error(`${source.variable} is no longer set`);
		}
		return value;
	}
	return readFileSync(source.path, "utf8").replace(/\r?\n$/, "");
}

const INLINE_PATTERNS: readonly [string, RegExp][] = [
	["sk- API key", /\bsk-[A-Za-z0-9_-]{20,}/],
	[
		"GitHub token",
		/\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})/,
	],
	["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
	["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
	["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
	["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
	[
		"Discord bot token",
		/\b[A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,40}\b/,
	],
];

/** Finds string values in a parsed file that look like credentials. */
export function scanInlineSecrets(value: unknown, file: string): string[] {
	const problems: string[] = [];
	const walk = (node: unknown, path: string) => {
		if (typeof node === "string") {
			const hit = INLINE_PATTERNS.find(([, pattern]) => pattern.test(node));
			if (hit !== undefined) {
				problems.push(
					`${file} ${path || "/"}: looks like a secret (${hit[0]}); secret values never go in config files (use an environment variable or a *File path)`,
				);
			}
		} else if (Array.isArray(node)) {
			node.forEach((item, index) => {
				walk(item, `${path}/${index}`);
			});
		} else if (typeof node === "object" && node !== null) {
			for (const [key, child] of Object.entries(node)) {
				walk(child, `${path}/${key}`);
			}
		}
	};
	walk(value, "");
	return problems;
}
