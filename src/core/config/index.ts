// Loads and validates config/tern.yaml and config/profiles/*.yaml (PROF-1,
// PROF-4, NFR-5). Layers, highest first: environment, files, built-in defaults.
// Every problem is collected and reported at once; no secret value is ever read
// or echoed here.
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { compile, type Schema } from "@earendil-works/pi-schema";
import {
	DISCORD_DEFAULTS,
	MAIN_DEFAULTS,
	PROFILE_DEFAULTS,
} from "./defaults.js";
import { applyEnv } from "./env.js";
import { checkReferences } from "./resolve.js";
import {
	type MainConfig,
	MainConfigSchema,
	type Profile,
	ProfileSchema,
} from "./schema.js";
import {
	looksLikeSecretName,
	resolveSecrets,
	type SecretSource,
	scanInlineSecrets,
	secretSpecs,
} from "./secrets.js";
import { isPlainObject, merge, type Plain, parseYaml } from "./yaml.js";

export { resolveModelRef } from "./resolve.js";
export type { MainConfig, Profile, ToolPolicy } from "./schema.js";
export { readSecret, type SecretSource } from "./secrets.js";

export interface LoadedConfig {
	readonly main: MainConfig;
	readonly profiles: ReadonlyMap<string, Profile>;
	/** Where each secret comes from, keyed like `providers.openrouter.apiKey`. */
	readonly secrets: ReadonlyMap<string, SecretSource>;
	readonly configDir: string;
}

export class ConfigError extends Error {
	override readonly name = "ConfigError";
	constructor(readonly problems: readonly string[]) {
		super(
			`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join("\n")}`,
		);
	}
}

const mainValidator = compile(MainConfigSchema);
const profileValidator = compile(ProfileSchema);

function validate<T>(
	validator: { errors(value: unknown): { path: string; message: string }[] },
	value: unknown,
	file: string,
	problems: string[],
): T | undefined {
	const errors = validator.errors(value);
	for (const error of errors) {
		problems.push(`${file} ${error.path || "/"}: ${error.message}`);
	}
	return errors.length === 0 ? (value as T) : undefined;
}

function readYaml(path: string, label: string, problems: string[]) {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		problems.push(`${label}: cannot read ${path}`);
		return undefined;
	}
	const parsed = parseYaml(text, label);
	problems.push(...parsed.problems);
	if (parsed.value !== undefined) {
		problems.push(...scanInlineSecrets(parsed.value, label));
	}
	return parsed.value;
}

function loadProfiles(dir: string, problems: string[]): Map<string, Profile> {
	const profiles = new Map<string, Profile>();
	let files: string[];
	try {
		files = readdirSync(dir)
			.filter((f) => f.endsWith(".yaml"))
			.sort();
	} catch {
		problems.push(`instance.profilesDir: cannot read ${dir}`);
		return profiles;
	}
	for (const file of files) {
		const label = `profiles/${file}`;
		const raw = readYaml(join(dir, file), label, problems);
		if (raw === undefined) continue;
		const expected = basename(file, ".yaml");
		const withDefaults = merge(
			{
				...PROFILE_DEFAULTS,
				sandbox: { ...PROFILE_DEFAULTS.sandbox, workspace: expected },
			},
			raw,
		);
		const profile = validate<Profile>(
			profileValidator,
			withDefaults,
			label,
			problems,
		);
		if (profile === undefined) continue;
		if (profile.name !== expected) {
			problems.push(
				`${label} /name: must be "${expected}" to match the file name`,
			);
			continue;
		}
		profiles.set(profile.name, profile);
	}
	return profiles;
}

function deepFreeze<T>(value: T): T {
	if (typeof value === "object" && value !== null) {
		for (const child of Object.values(value)) deepFreeze(child);
		Object.freeze(value);
	}
	return value;
}

/**
 * Loads the main file at `configPath` and every profile in `instance.profilesDir`
 * (relative paths resolve against the main file's directory). Throws ConfigError
 * listing every problem, so startup refuses to run on any invalid file.
 */
export function loadConfig(
	configPath: string,
	env: NodeJS.ProcessEnv = process.env,
): LoadedConfig {
	const problems: string[] = [];
	const configDir = dirname(resolve(configPath));
	const raw = readYaml(configPath, "tern.yaml", problems);
	if (raw === undefined) throw new ConfigError(problems);

	let layered = merge(MAIN_DEFAULTS, raw) as Plain;
	if (isPlainObject(raw.discord)) {
		layered = { ...layered, discord: merge(DISCORD_DEFAULTS, raw.discord) };
	}
	const withEnv = applyEnv(
		layered,
		env,
		MainConfigSchema as Schema,
		looksLikeSecretName,
	);
	problems.push(...withEnv.problems);
	const main = validate<MainConfig>(
		mainValidator,
		withEnv.config,
		"tern.yaml",
		problems,
	);
	if (main === undefined) throw new ConfigError(problems);

	const profiles = loadProfiles(
		resolve(configDir, main.instance.profilesDir),
		problems,
	);
	problems.push(...checkReferences(main, profiles));
	const secrets = resolveSecrets(secretSpecs(main), env, configDir);
	problems.push(...secrets.problems);
	if (problems.length > 0) throw new ConfigError(problems);

	return deepFreeze({
		main: structuredClone(main),
		profiles,
		secrets: secrets.sources,
		configDir,
	});
}
