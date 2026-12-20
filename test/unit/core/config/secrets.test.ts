import { chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { MainConfig } from "../../../../src/core/config/schema.js";
import {
	looksLikeSecretName,
	readSecret,
	resolveSecrets,
	type SecretSpec,
	scanInlineSecrets,
	secretSpecs,
} from "../../../../src/core/config/secrets.js";
import { configDir } from "./helpers.js";

const SECRET = "sentinel-secret-value-7f3a";

const spec = (over: Partial<SecretSpec> = {}): Map<string, SecretSpec> =>
	new Map([
		[
			"discord.token",
			{
				variable: "TERN_DISCORD_TOKEN",
				configKey: "discord.tokenFile",
				configPath: undefined,
				required: true,
				...over,
			},
		],
	]);

describe("resolveSecrets", () => {
	it("reads the source from the value variable", () => {
		const { sources, problems } = resolveSecrets(
			spec(),
			{ TERN_DISCORD_TOKEN: SECRET },
			"/",
		);
		expect(problems).toEqual([]);
		expect(sources.get("discord.token")).toEqual({
			kind: "env",
			variable: "TERN_DISCORD_TOKEN",
		});
	});

	it("reads the source from the _FILE variable", () => {
		const dir = configDir({ token: `${SECRET}\n` });
		const env = { TERN_DISCORD_TOKEN_FILE: join(dir, "token") };
		const { sources, problems } = resolveSecrets(spec(), env, "/");
		expect(problems).toEqual([]);
		const source = sources.get("discord.token");
		expect(source).toEqual({
			kind: "file",
			path: join(dir, "token"),
			from: "TERN_DISCORD_TOKEN_FILE",
		});
		expect(source && readSecret(source)).toBe(SECRET);
	});

	it("reads the source from the *File key, relative to the config dir", () => {
		const dir = configDir({ "secrets/token": SECRET });
		const { sources } = resolveSecrets(
			spec({ configPath: "secrets/token" }),
			{},
			dir,
		);
		expect(sources.get("discord.token")).toEqual({
			kind: "file",
			path: join(dir, "secrets/token"),
			from: "discord.tokenFile",
		});
	});

	it("prefers an environment variable over the *File key", () => {
		const { sources } = resolveSecrets(
			spec({ configPath: "/nope" }),
			{ TERN_DISCORD_TOKEN: SECRET },
			"/",
		);
		expect(sources.get("discord.token")?.kind).toBe("env");
	});

	it("rejects a value and its _FILE form together, naming only the variables", () => {
		const { problems } = resolveSecrets(
			spec(),
			{ TERN_DISCORD_TOKEN: SECRET, TERN_DISCORD_TOKEN_FILE: `/run/${SECRET}` },
			"/",
		);
		expect(problems).toEqual([
			"TERN_DISCORD_TOKEN and TERN_DISCORD_TOKEN_FILE are both set; set only one",
		]);
	});

	it.each([
		[
			"no source",
			{},
			undefined,
			/discord\.token: no source; set TERN_DISCORD_TOKEN, TERN_DISCORD_TOKEN_FILE or discord\.tokenFile/,
		],
		[
			"an empty value",
			{ TERN_DISCORD_TOKEN: "" },
			undefined,
			/TERN_DISCORD_TOKEN: is empty/,
		],
		[
			"a missing file",
			{},
			"/nonexistent/token",
			/discord\.tokenFile: \/nonexistent\/token is missing or unreadable/,
		],
		["a directory", {}, "/", /discord\.tokenFile: \/ is not a file/],
	])("rejects %s", (_label, env, configPath, message) => {
		const { problems } = resolveSecrets(spec({ configPath }), env, "/");
		expect(problems).toEqual([expect.stringMatching(message)]);
	});

	it("rejects an unreadable file", () => {
		const dir = configDir({ token: SECRET });
		chmodSync(join(dir, "token"), 0o000);
		const { problems } = resolveSecrets(
			spec({ configPath: join(dir, "token") }),
			{},
			"/",
		);
		expect(problems).toEqual([
			expect.stringMatching(/is missing or unreadable/),
		]);
	});

	it("allows an optional secret to have no source", () => {
		expect(resolveSecrets(spec({ required: false }), {}, "/").problems).toEqual(
			[],
		);
	});

	it("rejects secret variables that match no configured secret", () => {
		const { problems } = resolveSecrets(
			spec(),
			{ TERN_DISCORD_TOKEN: SECRET, TERN_GONE_API_KEY_FILE: "/x" },
			"/",
		);
		expect(problems).toEqual([
			"TERN_GONE_API_KEY_FILE: matches no configured secret",
		]);
	});

	it("rejects two secrets with the same flat name, naming both keys", () => {
		const specs = new Map<string, SecretSpec>([
			[
				"providers.brave.apiKey",
				{
					variable: "TERN_BRAVE_API_KEY",
					configKey: "providers.brave.apiKeyFile",
					configPath: undefined,
					required: false,
				},
			],
			[
				"web.search.brave.apiKey",
				{
					variable: "TERN_BRAVE_API_KEY",
					configKey: "web.search.brave.apiKeyFile",
					configPath: undefined,
					required: false,
				},
			],
		]);
		expect(resolveSecrets(specs, {}, "/").problems).toEqual([
			"providers.brave.apiKeyFile and web.search.brave.apiKeyFile both use the secret name TERN_BRAVE_API_KEY; rename one",
		]);
	});
});

describe("secretSpecs", () => {
	const config = {
		discord: { tokenFile: "/run/secrets/discord_token" },
		providers: {
			openrouter: { type: "openrouter" },
			"my-local": { type: "openai-compatible", apiKeyFile: null },
		},
		web: { search: { backend: "brave", exa: {} } },
		sandbox: { runners: [{ name: "isolated", ssh: { keyFile: "/k" } }] },
	} as unknown as MainConfig;

	it("lists every secret with its flat name and requirement", () => {
		const specs = [...secretSpecs(config)].map(([id, s]) => [
			id,
			s.variable,
			s.configKey,
			s.required,
		]);
		expect(specs).toEqual([
			["discord.token", "TERN_DISCORD_TOKEN", "discord.tokenFile", true],
			[
				"providers.openrouter.apiKey",
				"TERN_OPENROUTER_API_KEY",
				"providers.openrouter.apiKeyFile",
				true,
			],
			[
				"providers.my-local.apiKey",
				"TERN_MY_LOCAL_API_KEY",
				"providers.my-local.apiKeyFile",
				false,
			],
			[
				"web.search.brave.apiKey",
				"TERN_BRAVE_API_KEY",
				"web.search.brave.apiKeyFile",
				true,
			],
			[
				"web.search.exa.apiKey",
				"TERN_EXA_API_KEY",
				"web.search.exa.apiKeyFile",
				false,
			],
			[
				"sandbox.runners.isolated.sshKey",
				"TERN_RUNNER_ISOLATED_SSH_KEY",
				"sandbox.runners[0].ssh.keyFile",
				true,
			],
		]);
	});
});

describe("looksLikeSecretName", () => {
	it.each([
		["TERN_DISCORD_TOKEN", true],
		["TERN_DISCORD_TOKEN_FILE", true],
		["TERN_MY_LOCAL_API_KEY", true],
		["TERN_RUNNER_ISOLATED_SSH_KEY_FILE", true],
		["TERN_LOGGING__LEVEL", false],
		["TERN_WEB__SEARCH__X_API_KEY", false],
		["TERN_DISCORD", false],
	])("%s → %s", (name, expected) => {
		expect(looksLikeSecretName(name)).toBe(expected);
	});
});

describe("readSecret", () => {
	it("reads an environment source on use", () => {
		expect(
			readSecret({ kind: "env", variable: "TERN_X" }, { TERN_X: SECRET }),
		).toBe(SECRET);
		expect(() => readSecret({ kind: "env", variable: "TERN_X" }, {})).toThrow(
			"TERN_X is no longer set",
		);
	});
});

describe("scanInlineSecrets", () => {
	// Fake credentials, joined at run time so no credential-shaped literal sits in
	// the source for secret scanners (GitHub push protection) to flag.
	const fake = (...parts: string[]) => parts.join("");
	it.each([
		[fake("sk-", "or-v1-", "0123456789abcdef0123"), "sk- API key"],
		[fake("sk-", "ant-api03-", "abcdefghijklmnopqrst"), "sk- API key"],
		[fake("ghp", "_", "0123456789abcdefghijklmnopqrstuvwx"), "GitHub token"],
		[fake("github", "_pat_", "0123456789abcdefghijkl"), "GitHub token"],
		[fake("AKIA", "ABCDEFGHIJKLMNOP"), "AWS access key"],
		[fake("AIza", "SyA0123456789abcdefghijklmnopqrstuv"), "Google API key"],
		[fake("xoxb", "-0123456789-abcdef"), "Slack token"],
		[fake("-----BEGIN OPENSSH ", "PRIVATE KEY-----"), "private key"],
		[
			fake(
				"MTIzNDU2Nzg5MDEyMzQ1Njc4",
				".",
				"GaBcDe",
				".",
				"abcdefghijklmnopqrstuvwxyz0123",
			),
			"Discord bot token",
		],
	])("flags %s as a %s, by path only", (value, kind) => {
		const problems = scanInlineSecrets(
			{ discord: { tokenFile: value }, list: ["ok"] },
			"tern.yaml",
		);
		expect(problems).toEqual([
			`tern.yaml /discord/tokenFile: looks like a secret (${kind}); secret values never go in config files (use an environment variable or a *File path)`,
		]);
		expect(problems[0]).not.toContain(value);
	});

	it("passes ordinary values", () => {
		expect(
			scanInlineSecrets(
				{
					a: "openrouter/openrouter/auto",
					b: ["/run/secrets/discord_token", "git\\s+push"],
					c: 3,
					d: "skip-this",
				},
				"x",
			),
		).toEqual([]);
	});

	it("checks list items", () => {
		expect(
			scanInlineSecrets(
				{ a: ["ok", fake("AKIA", "ABCDEFGHIJKLMNOP")] },
				"x",
			)[0],
		).toMatch(/^x \/a\/1: /);
	});
});
