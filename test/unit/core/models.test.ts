import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../../../src/core/config/index.js";
import {
	buildModels,
	compactionFor,
	NO_KEY,
} from "../../../src/core/models.js";
import { configDir, MINIMAL_PROFILE } from "./config/helpers.js";

// One provider of every type, under names that differ from their types.
const MAIN = `version: 1
providers:
  or:
    type: openrouter
  claude:
    type: anthropic
    apiKeyFile: claude.key
  gpt:
    type: openai
  gem:
    type: google
  local:
    type: openai-compatible
    baseUrl: http://127.0.0.1:9/v1
    apiKeyFile: null
    models:
      - id: small
        contextWindow: 32768
        cost: { input: 0, output: 0 }
      - id: unpriced
        contextWindow: 131072
defaults:
  profile: assistant
  model: or/openrouter/auto
  sideModel: local/small
`;

const ENV = {
	TERN_OR_API_KEY: "sentinel-or",
	TERN_GPT_API_KEY: "sentinel-gpt",
	TERN_GEM_API_KEY: "sentinel-gem",
	// pi-ai's own variables must never be used (MODEL-6).
	ANTHROPIC_OAUTH_TOKEN: "sentinel-oauth-token",
	ANTHROPIC_API_KEY: "sentinel-ambient-anthropic",
	OPENAI_API_KEY: "sentinel-ambient-openai",
};

function load(main = MAIN, profile = MINIMAL_PROFILE, env = ENV) {
	const dir = configDir({
		"tern.yaml": main,
		"claude.key": "sentinel-claude-file\n",
		"profiles/assistant.yaml": profile,
	});
	return { config: loadConfig(join(dir, "tern.yaml"), env), dir };
}

describe("buildModels", () => {
	it("registers every provider under its config name, with no OAuth flow", () => {
		const { config } = load();
		const { models } = buildModels(config, ENV);
		const ids = models
			.getProviders()
			.map((p) => p.id)
			.sort();
		expect(ids).toEqual(["claude", "gem", "gpt", "local", "or", "tern"]);
		for (const provider of models.getProviders()) {
			expect(provider.auth.oauth).toBeUndefined();
			for (const model of provider.getModels())
				expect(model.provider).toBe(provider.id);
		}
	});

	it("refuses an OAuth login for anthropic (MODEL-6)", async () => {
		const { config } = load();
		const { models } = buildModels(config, ENV);
		await expect(
			models.login("claude", "oauth", {
				prompt: async () => "x",
				notify: () => {},
			}),
		).rejects.toThrow();
	});

	it.each([
		["claude", "sentinel-claude-file"],
		["or", "sentinel-or"],
		["gpt", "sentinel-gpt"],
		["gem", "sentinel-gem"],
	])(
		"sends only the configured key for %s, ignoring pi-ai's variables",
		async (id, key) => {
			const { config } = load();
			const { models } = buildModels(config, ENV);
			const auth = await models.getAuth(id);
			expect(auth?.auth.apiKey).toBe(key);
			expect(auth?.source).toBe("tern");
		},
	);

	it("refuses an Anthropic OAuth token in the key file (MODEL-6)", async () => {
		const { config, dir } = load();
		const { models } = buildModels(config, ENV);
		const token = ["sk", "ant", "oat01", "x".repeat(24)].join("-");
		writeFileSync(join(dir, "claude.key"), `${token}\n`);
		const failure = models.getAuth("claude");
		await expect(failure).rejects.toThrow(
			"providers.claude: the key is a Claude OAuth token; consumer plans cannot be used, so give a Claude Platform API key (MODEL-6)",
		);
		await failure.catch((e: Error) => expect(e.message).not.toContain(token));
	});

	it("sends only the placeholder to a keyless openai-compatible server", async () => {
		const { config } = load();
		const auth = await buildModels(config, ENV).models.getAuth("local");
		expect(auth?.auth.apiKey).toBe(NO_KEY);
		expect(auth?.source).toBe("none");
	});

	it("reads a key file on every request, so a rotated key is used", async () => {
		const { config, dir } = load();
		const { models } = buildModels(config, ENV);
		writeFileSync(join(dir, "claude.key"), "sentinel-rotated\n");
		expect((await models.getAuth("claude"))?.auth.apiKey).toBe(
			"sentinel-rotated",
		);
	});

	it("resolves default, default-side and provider/model references", () => {
		const { config } = load();
		const built = buildModels(config, ENV);
		expect(built.model("default")).toMatchObject({
			provider: "or",
			id: "openrouter/auto",
		});
		expect(built.model("default-side")).toMatchObject({
			provider: "local",
			id: "small",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:9/v1",
			contextWindow: 32768,
		});
		expect(built.model("gpt/gpt-4o-mini")).toMatchObject({
			provider: "gpt",
			id: "gpt-4o-mini",
		});
		expect(() => built.model("gpt/no-such")).toThrow(ConfigError);
	});

	it("keeps a configured price and treats a missing one as free, with a warning", () => {
		const { config } = load();
		const built = buildModels(config, ENV);
		expect(built.model("local/small").cost).toMatchObject({
			input: 0,
			output: 0,
		});
		expect(built.model("local/unpriced").cost).toMatchObject({
			input: 0,
			output: 0,
		});
		expect(built.warnings).toEqual([
			"providers.local model unpriced has no cost, so it counts as free and daily budgets will not limit it; set cost (USD per million input and output tokens), or cost: { input: 0, output: 0 } for a free or local model",
		]);
	});

	it("prices cached tokens only when configured", () => {
		const main = MAIN.replace(
			"        cost: { input: 0, output: 0 }\n",
			"        cost: { input: 0, output: 0 }\n      - id: cached\n        contextWindow: 8192\n        cost: { input: 0, output: 0, cacheRead: 0.5, cacheWrite: 1.25 }\n",
		);
		const built = buildModels(load(main).config, ENV);
		expect(built.model("local/cached").cost).toEqual({
			input: 0,
			output: 0,
			cacheRead: 0.5,
			cacheWrite: 1.25,
		});
		expect(built.model("local/small").cost).toMatchObject({
			cacheRead: 0,
			cacheWrite: 0,
		});
	});

	it("derives compaction overrides for small referenced models only", () => {
		const { config } = load();
		expect(buildModels(config, ENV).compaction).toEqual({
			modelOverrides: {
				"local/small": {
					reserveTokens: 4096,
					keepRecentTokens: 8192,
					backgroundTokens: 8192,
				},
			},
		});
	});

	it("narrows a catalog provider to its listed models, with their limits", () => {
		const main = MAIN.replace(
			"  gpt:\n    type: openai\n",
			"  gpt:\n    type: openai\n    models:\n      - id: gpt-4o-mini\n        contextWindow: 16000\n        maxOutputTokens: 2000\n",
		);
		const built = buildModels(load(main).config, ENV);
		expect(built.models.getModels("gpt").map((m) => m.id)).toEqual([
			"gpt-4o-mini",
		]);
		expect(built.model("gpt/gpt-4o-mini")).toMatchObject({
			contextWindow: 16000,
			maxTokens: 2000,
		});
	});

	it("reports every unknown model at once", () => {
		const main = MAIN.replace(
			"  gpt:\n    type: openai\n",
			"  gpt:\n    type: openai\n    models:\n      - id: gpt-nope\n        contextWindow: 16000\n",
		).replace("model: or/openrouter/auto", "model: or/no/such");
		let error: unknown;
		try {
			buildModels(load(main).config, ENV);
		} catch (e) {
			error = e;
		}
		expect(error).toBeInstanceOf(ConfigError);
		expect((error as ConfigError).problems).toEqual([
			"tern.yaml /providers/gpt/models/0: openai has no model gpt-nope",
			'tern.yaml /defaults/model: "or/no/such": or has no model no/such',
		]);
	});

	it("overrides a catalog provider's endpoint with baseUrl", () => {
		const main = MAIN.replace(
			"  or:\n    type: openrouter\n",
			"  or:\n    type: openrouter\n    baseUrl: http://127.0.0.1:9/api/v1\n",
		);
		expect(buildModels(load(main).config, ENV).model("default").baseUrl).toBe(
			"http://127.0.0.1:9/api/v1",
		);
	});
});

describe("profile chains", () => {
	const PROFILE = `${MINIMAL_PROFILE}  fallbacks: [local/small, gpt/gpt-4o-mini]\n`;

	it("gives each profile a tern/<profile> model with its smallest window", () => {
		const built = buildModels(load(MAIN, PROFILE).config, ENV);
		expect(built.profileModel("assistant")).toMatchObject({
			provider: "tern",
			id: "assistant",
			contextWindow: 32768,
		});
		expect(built.compaction.modelOverrides?.["tern/assistant"]).toEqual({
			reserveTokens: 4096,
			keepRecentTokens: 8192,
			backgroundTokens: 8192,
		});
		expect(() => built.profileModel("nobody")).toThrow(ConfigError);
	});

	it("lets a catalog model be marked free, and nothing else priced", () => {
		const listed = (cost: string) =>
			MAIN.replace(
				"  gpt:\n    type: openai\n",
				`  gpt:\n    type: openai\n    models:\n      - id: gpt-4o-mini\n        contextWindow: 128000\n        cost: ${cost}\n`,
			);
		expect(() => load(listed("{ input: 0, output: 0 }"))).not.toThrow();
		expect(() => load(listed("{ input: 0, output: 0, cacheRead: 1 }"))).toThrow(
			"prices its own models",
		);
		expect(() => load(listed("{ input: 1, output: 0 }"))).toThrow(
			"tern.yaml /providers/gpt/models/0/cost: openai prices its own models; only cost: { input: 0, output: 0 } (marking a free model) is allowed",
		);
	});

	it("refuses a provider named tern", () => {
		const main = MAIN.replace(
			"  or:\n",
			"  tern:\n    type: openrouter\n  or:\n",
		);
		const env = { ...ENV, TERN_TERN_API_KEY: "sentinel-tern" };
		expect(() =>
			buildModels(load(main, MINIMAL_PROFILE, env).config, env),
		).toThrow(
			"tern.yaml /providers/tern: the name is reserved for profile model chains",
		);
	});
});

describe("compactionFor", () => {
	it.each([
		[
			8192,
			{ reserveTokens: 1024, keepRecentTokens: 2048, backgroundTokens: 2048 },
		],
		[
			32768,
			{ reserveTokens: 4096, keepRecentTokens: 8192, backgroundTokens: 8192 },
		],
		[
			65536,
			{ reserveTokens: 8192, keepRecentTokens: 16384, backgroundTokens: 16384 },
		],
		[131072, undefined],
		[2_000_000, undefined],
	])("window %i → %j", (window, expected) => {
		expect(compactionFor(window)).toEqual(expected);
	});
});
