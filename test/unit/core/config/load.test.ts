import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	ConfigError,
	loadConfig,
	resolveModelRef,
} from "../../../../src/core/config/index.js";
import {
	configDir,
	MINIMAL_MAIN,
	MINIMAL_PROFILE,
	SECRET_ENV,
} from "./helpers.js";

const repoConfig = join(import.meta.dirname, "../../../../config");

function problemsOf(fn: () => unknown): readonly string[] {
	try {
		fn();
	} catch (error) {
		if (error instanceof ConfigError) return error.problems;
		throw error;
	}
	throw new Error("expected a ConfigError");
}

function load(
	files: Record<string, string>,
	env: NodeJS.ProcessEnv = SECRET_ENV,
) {
	const dir = configDir({
		"tern.yaml": MINIMAL_MAIN,
		"profiles/assistant.yaml": MINIMAL_PROFILE,
		...files,
	});
	return loadConfig(join(dir, "tern.yaml"), env);
}

describe("the shipped examples", () => {
	it("validate, with secrets from the environment", () => {
		const config = loadConfig(join(repoConfig, "tern.example.yaml"), {
			TERN_INSTANCE__PROFILES_DIR: "profiles",
			TERN_DISCORD_TOKEN: "sentinel-discord",
			TERN_OPENROUTER_API_KEY: "sentinel-openrouter",
		});
		expect([...config.profiles.keys()]).toEqual(["assistant", "researcher"]);
		expect([...config.secrets]).toEqual([
			["discord.token", { kind: "env", variable: "TERN_DISCORD_TOKEN" }],
			[
				"providers.openrouter.apiKey",
				{ kind: "env", variable: "TERN_OPENROUTER_API_KEY" },
			],
		]);
		expect(config.profiles.get("researcher")?.model.thinking).toBe("high");
		expect(resolveModelRef("default", config.main).value).toEqual({
			provider: "openrouter",
			model: "openrouter/auto",
		});
	});
});

describe("layers", () => {
	it("fills built-in defaults under a minimal file", () => {
		const { main, profiles } = load({});
		expect(main.sandbox.network).toEqual({
			allowTcpPorts: [53, 80, 443],
			allowUdpPorts: [53],
		});
		expect(main.logging.level).toBe("info");
		expect(main.discord).toBeUndefined();
		expect(profiles.get("assistant")).toMatchObject({
			model: { side: "default-side", thinking: "medium", fallbacks: [] },
			sandbox: { tier: "local", workspace: "assistant" },
			budget: { dailyUsd: 5 },
			tools: {},
		});
	});

	it.each([
		["default only", "", {}, "info"],
		["file over default", "logging:\n  level: warn\n", {}, "warn"],
		[
			"env over file",
			"logging:\n  level: warn\n",
			{ TERN_LOGGING__LEVEL: "error" },
			"error",
		],
		["env over default", "", { TERN_LOGGING__LEVEL: "debug" }, "debug"],
	])("%s", (_label, extra, env, level) => {
		const { main } = load(
			{ "tern.yaml": MINIMAL_MAIN + extra },
			{ ...SECRET_ENV, ...env },
		);
		expect(main.logging.level).toBe(level);
	});

	it("applies discord defaults only with a discord section", () => {
		const { main } = load(
			{
				"tern.yaml": `${MINIMAL_MAIN}discord:\n  ownerIds: ["123456789012345678"]\n`,
			},
			{ ...SECRET_ENV, TERN_DISCORD_TOKEN: "t" },
		);
		expect(main.discord).toMatchObject({
			allowedUserIds: [],
			dm: { enabled: false },
			sessions: { idleResetHours: 6 },
		});
	});

	it("returns a frozen config", () => {
		const { main } = load({});
		expect(Object.isFrozen(main.sandbox.network.allowTcpPorts)).toBe(true);
	});
});

describe("errors", () => {
	it.each([
		[
			"an unknown key",
			{ "tern.yaml": `${MINIMAL_MAIN}logging:\n  colour: true\n` },
			"tern.yaml /logging/colour: unknown field",
		],
		[
			"an inline secret key",
			{
				"tern.yaml": `${MINIMAL_MAIN}discord:\n  ownerIds: ["123456789012345678"]\n  token: abc\n`,
			},
			"tern.yaml /discord/token: unknown field",
		],
		[
			"a wrong type",
			{ "tern.yaml": `${MINIMAL_MAIN}budgets:\n  dailyUsdGlobal: lots\n` },
			"tern.yaml /budgets/dailyUsdGlobal: expected number, got string",
		],
		[
			"a missing required key",
			{ "tern.yaml": "version: 1\nproviders: {}\n" },
			"tern.yaml /defaults: missing",
		],
		[
			"a bad model ref",
			{
				"profiles/assistant.yaml": MINIMAL_PROFILE.replace(
					"primary: default",
					"primary: nowhere/model",
				),
			},
			'profiles/assistant.yaml /model/primary: "nowhere/model" names unknown provider nowhere',
		],
		[
			"a model ref without a slash",
			{
				"profiles/assistant.yaml": MINIMAL_PROFILE.replace(
					"primary: default",
					"primary: gpt",
				),
			},
			'profiles/assistant.yaml /model/primary: "gpt" is not <provider>/<model id>',
		],
		[
			"a missing profile",
			{
				"tern.yaml": MINIMAL_MAIN.replace(
					"profile: assistant",
					"profile: helper",
				),
			},
			"tern.yaml /defaults/profile: no profile helper",
		],
		[
			"a missing delegation profile",
			{
				"profiles/assistant.yaml": `${MINIMAL_PROFILE}delegation:\n  maxDepth: 1\n  maxConcurrent: 4\n  allowedProfiles: [ghost]\n`,
			},
			"profiles/assistant.yaml /delegation/allowedProfiles/0: no profile ghost",
		],
		[
			"an invalid regex",
			{
				"profiles/assistant.yaml": `${MINIMAL_PROFILE}tools:\n  bash:\n    default: allow\n    deny: ['(unclosed']\n`,
			},
			"profiles/assistant.yaml /tools/bash/deny/0: invalid regular expression",
		],
		[
			"a missing runner",
			{
				"profiles/assistant.yaml": `${MINIMAL_PROFILE}sandbox:\n  tier: runner:isolated\n  workspace: assistant\n`,
			},
			"profiles/assistant.yaml /sandbox/tier: no runner isolated",
		],
		[
			"a profile name that differs from its file",
			{
				"profiles/assistant.yaml": MINIMAL_PROFILE.replace(
					"name: assistant",
					"name: helper",
				),
			},
			'profiles/assistant.yaml /name: must be "assistant" to match the file name',
		],
		[
			"an openai-compatible provider without baseUrl or models",
			{
				"tern.yaml": MINIMAL_MAIN.replace(
					"providers:\n",
					"providers:\n  local:\n    type: openai-compatible\n",
				),
			},
			"tern.yaml /providers/local: openai-compatible needs baseUrl",
		],
		[
			"a model outside a provider's list",
			{
				"tern.yaml": MINIMAL_MAIN.replace(
					"providers:\n",
					"providers:\n  local:\n    type: openai-compatible\n    baseUrl: http://x/v1\n    models:\n      - id: a\n        contextWindow: 8192\n",
				),
				"profiles/assistant.yaml": MINIMAL_PROFILE.replace(
					"primary: default",
					"primary: local/b",
				),
			},
			'profiles/assistant.yaml /model/primary: "local/b": local lists no model b',
		],
		[
			"a provider name that cannot become a variable",
			{
				"tern.yaml": MINIMAL_MAIN.replace(
					"providers:\n",
					"providers:\n  My_Local:\n    type: anthropic\n",
				),
			},
			"tern.yaml /providers/My_Local: names use a-z, 0-9 and -",
		],
		[
			"an openai-compatible provider without models",
			{
				"tern.yaml": MINIMAL_MAIN.replace(
					"providers:\n",
					"providers:\n  local:\n    type: openai-compatible\n    baseUrl: http://x/v1\n",
				),
			},
			"tern.yaml /providers/local: openai-compatible needs a models list",
		],
		[
			"a default model that refers to itself",
			{
				"tern.yaml": MINIMAL_MAIN.replace(
					"sideModel: openrouter/openrouter/auto",
					"sideModel: default",
				),
			},
			'tern.yaml /defaults/sideModel: "default" cannot refer to itself',
		],
		[
			"a duplicate runner",
			{
				"tern.yaml": `${MINIMAL_MAIN}sandbox:\n  runners:\n${["iso", "iso", "Bad"].map((n) => `    - name: ${n}\n      ssh: { host: h, port: 22, user: u, keyFile: /etc/hostname, hostKeyFingerprint: f }\n`).join("")}`,
			},
			"tern.yaml /sandbox/runners/1/name: duplicate runner iso",
		],
		[
			"a badly named runner",
			{
				"tern.yaml": `${MINIMAL_MAIN}sandbox:\n  runners:\n    - name: Bad\n      ssh: { host: h, port: 22, user: u, keyFile: /etc/hostname, hostKeyFingerprint: f }\n`,
			},
			"tern.yaml /sandbox/runners/0/name: names use a-z, 0-9 and -",
		],
		[
			"a missing DM profile",
			{
				"tern.yaml": `${MINIMAL_MAIN}discord:\n  ownerIds: ["123456789012345678"]\n  tokenFile: /etc/hostname\n  dm: { enabled: true, profile: ghost }\n`,
			},
			"tern.yaml /discord/dm/profile: no profile ghost",
		],
		[
			"a missing channel profile",
			{
				"tern.yaml": `${MINIMAL_MAIN}discord:\n  ownerIds: ["123456789012345678"]\n  tokenFile: /etc/hostname\n  guilds:\n    - id: "123456789012345678"\n      channels:\n        - { id: "123456789012345679", profile: ghost, freeResponse: false }\n`,
			},
			"tern.yaml /discord/guilds/0/channels/0/profile: no profile ghost",
		],
		[
			"no providers",
			{
				"tern.yaml": MINIMAL_MAIN.replace(
					"providers:\n  openrouter:\n    type: openrouter\n",
					"providers: {}\n",
				),
			},
			"tern.yaml /providers: configure at least one provider",
		],
		[
			"a misplaced * in a tool name",
			{
				"profiles/assistant.yaml": `${MINIMAL_PROFILE}tools:\n  "task*x": allow\n`,
			},
			"profiles/assistant.yaml /tools/task*x: * may only end a tool family",
		],
		[
			"invalid YAML",
			{ "tern.yaml": "version: 1\nversion: 2\n" },
			"tern.yaml:2:1: invalid YAML (DUPLICATE_KEY)",
		],
		[
			"a bad env value",
			{ "tern.yaml": MINIMAL_MAIN },
			"TERN_WEB__FETCH__MAX_BYTES: expected integer, got string",
		],
	])("reports %s", (label, files, problem) => {
		const env =
			label === "a bad env value"
				? { ...SECRET_ENV, TERN_WEB__FETCH__MAX_BYTES: "lots" }
				: SECRET_ENV;
		expect(problemsOf(() => load(files, env))).toContain(problem);
	});

	it("reports an inline secret in a profile by path only", () => {
		// Built at run time so secret scanners do not flag a fake key (#2).
		const secret = ["sk", "or", "v1", "0123456789abcdefghijklmn"].join("-");
		const problems = problemsOf(() =>
			load({
				"profiles/assistant.yaml": MINIMAL_PROFILE.replace(
					"persona: test",
					`persona: "key ${secret}"`,
				),
			}),
		);
		expect(problems).toEqual([
			"profiles/assistant.yaml /persona: looks like a secret (sk- API key); secret values never go in config files (use an environment variable or a *File path)",
		]);
	});

	it("collects every problem in one error", () => {
		const problems = problemsOf(() =>
			load(
				{
					"tern.yaml": MINIMAL_MAIN.replace(
						"profile: assistant",
						"profile: helper",
					),
					"profiles/assistant.yaml": MINIMAL_PROFILE.replace(
						"primary: default",
						"primary: x/y",
					),
				},
				{},
			),
		);
		expect(problems).toEqual([
			"tern.yaml /defaults/profile: no profile helper",
			'profiles/assistant.yaml /model/primary: "x/y" names unknown provider x',
			"providers.openrouter.apiKey: no source; set TERN_OPENROUTER_API_KEY, TERN_OPENROUTER_API_KEY_FILE or providers.openrouter.apiKeyFile",
		]);
	});

	it("reports a missing main file and a missing profiles dir", () => {
		expect(problemsOf(() => loadConfig("/nonexistent/tern.yaml", {}))).toEqual([
			"tern.yaml: cannot read /nonexistent/tern.yaml",
		]);
		const dir = configDir({ "tern.yaml": MINIMAL_MAIN });
		expect(
			problemsOf(() => loadConfig(join(dir, "tern.yaml"), SECRET_ENV)),
		).toContain(`instance.profilesDir: cannot read ${join(dir, "profiles")}`);
	});

	it("never puts a secret value in an error", () => {
		const secret = "sentinel-never-shown-1a2b3c";
		const message = String(
			(() => {
				try {
					load(
						{
							"tern.yaml": `${MINIMAL_MAIN}discord:\n  ownerIds: ["123456789012345678"]\n`,
						},
						{
							TERN_OPENROUTER_API_KEY: secret,
							TERN_DISCORD_TOKEN: secret,
							TERN_DISCORD_TOKEN_FILE: secret,
							TERN_LOGGING__LEVEL: secret,
							TERN_UNKNOWN: secret,
						},
					);
				} catch (error) {
					return error;
				}
			})(),
		);
		expect(message).toMatch(
			/TERN_DISCORD_TOKEN and TERN_DISCORD_TOKEN_FILE are both set/,
		);
		expect(message).toMatch(/TERN_LOGGING__LEVEL: /);
		expect(message).not.toContain(secret);
	});
});
