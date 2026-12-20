import type { Schema } from "@earendil-works/pi-schema";
import { describe, expect, it } from "vitest";
import {
	applyEnv,
	envIndex,
	envName,
} from "../../../../src/core/config/env.js";
import { MainConfigSchema } from "../../../../src/core/config/schema.js";

const schema = MainConfigSchema as Schema;
const noSecrets = () => false;

describe("envName", () => {
	it.each([
		[["logging", "level"], "TERN_LOGGING__LEVEL"],
		[["web", "fetch", "maxBytes"], "TERN_WEB__FETCH__MAX_BYTES"],
		[["budgets", "dailyUsdGlobal"], "TERN_BUDGETS__DAILY_USD_GLOBAL"],
		[
			["discord", "sessions", "perUserInSharedChannels"],
			"TERN_DISCORD__SESSIONS__PER_USER_IN_SHARED_CHANNELS",
		],
		[["providers", "my-local", "type"], "TERN_PROVIDERS__MY_LOCAL__TYPE"],
		[["sandbox", "limits", "memoryMb"], "TERN_SANDBOX__LIMITS__MEMORY_MB"],
	])("%j → %s", (path, name) => {
		expect(envName(path)).toBe(name);
	});
});

describe("envIndex", () => {
	const { settings, containers } = envIndex(schema);

	it("indexes scalars inside fixed objects", () => {
		expect(settings.get("TERN_LOGGING__LEVEL")?.path).toEqual([
			"logging",
			"level",
		]);
		expect(settings.has("TERN_DISCORD__DM__ENABLED")).toBe(true);
		expect(settings.has("TERN_WEB__SEARCH__SEARXNG__BASE_URL")).toBe(true);
	});

	it("treats lists and maps as containers", () => {
		expect(containers.get("TERN_DISCORD__OWNER_IDS")).toBe("list");
		expect(containers.get("TERN_PROVIDERS")).toBe("map");
		expect(containers.get("TERN_SANDBOX__RUNNERS")).toBe("list");
	});

	it("leaves out *File keys and top-level keys", () => {
		expect(settings.has("TERN_DISCORD__TOKEN_FILE")).toBe(false);
		expect(settings.has("TERN_VERSION")).toBe(false);
	});
});

describe("applyEnv", () => {
	const base = { logging: { level: "info", messageContent: false } };

	it("overrides file values with coerced scalars", () => {
		const { config, problems } = applyEnv(
			base,
			{
				TERN_LOGGING__LEVEL: "debug",
				TERN_LOGGING__MESSAGE_CONTENT: "true",
				TERN_WEB__FETCH__MAX_BYTES: "1000",
				TERN_BUDGETS__DAILY_USD_GLOBAL: "2.5",
			},
			schema,
			noSecrets,
		);
		expect(problems).toEqual([]);
		expect(config).toMatchObject({
			logging: { level: "debug", messageContent: true },
			web: { fetch: { maxBytes: 1000 } },
			budgets: { dailyUsdGlobal: 2.5 },
		});
		expect(base.logging.level).toBe("info");
	});

	it.each([
		["TERN_LOGGING__LEVEL", "verbose", /expected one of/],
		["TERN_WEB__FETCH__MAX_BYTES", "lots", /expected integer/],
		["TERN_WEB__FETCH__MAX_BYTES", "1.5", /expected integer/],
		["TERN_WEB__FETCH__MAX_BYTES", "0", /expected >= 1/],
		["TERN_LOGGING__MESSAGE_CONTENT", "yes", /expected boolean/],
		["TERN_LOGGING__MESSAGE_CONTENT", "1", /expected boolean/],
		["TERN_LOGGING__LEVEL", "", /is empty/],
	])("rejects %s=%j", (name, value, message) => {
		const { config, problems } = applyEnv(
			base,
			{ [name]: value },
			schema,
			noSecrets,
		);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toMatch(new RegExp(`^${name}: `));
		expect(problems[0]).toMatch(message);
		expect(config).toEqual(base);
	});

	it.each([
		["TERN_DISCORD__OWNER_IDS", "list"],
		["TERN_PROVIDERS__OPENROUTER__TYPE", "map"],
		["TERN_SANDBOX__RUNNERS__0__NAME", "list"],
		["TERN_WEB__FETCH__ALLOW_HOSTS", "list"],
	])("rejects %s, which names a %s", (name, kind) => {
		const { problems } = applyEnv(base, { [name]: "x" }, schema, noSecrets);
		expect(problems).toEqual([
			expect.stringMatching(new RegExp(`^${name}: names a ${kind}`)),
		]);
	});

	it.each(["TERN_LOGGING__LEVELS", "TERN_VERSION", "TERN_DISCORD__TOKEN_FILE"])(
		"rejects unknown variable %s",
		(name) => {
			const { problems } = applyEnv(base, { [name]: "x" }, schema, noSecrets);
			expect(problems).toEqual([
				`${name}: unknown variable; settings use TERN_<SECTION>__<KEY>`,
			]);
		},
	);

	it("never echoes a value", () => {
		// Built at run time so secret scanners do not flag a fake key (#2).
		const secret = ["sk", "or", "v1", "0123456789abcdefghij"].join("-");
		const { problems } = applyEnv(
			base,
			{
				TERN_LOGGING__LEVEL: secret,
				TERN_NOPE: secret,
				TERN_PROVIDERS__X__TYPE: secret,
			},
			schema,
			noSecrets,
		);
		expect(problems).toHaveLength(3);
		expect(problems.join("\n")).not.toContain(secret);
	});

	it("ignores other variables and secret names", () => {
		const { problems } = applyEnv(
			base,
			{ HOME: "/x", TERNARY: "1", TERN_DISCORD_TOKEN: "t" },
			schema,
			(name) => name === "TERN_DISCORD_TOKEN",
		);
		expect(problems).toEqual([]);
	});
});
