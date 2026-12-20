// Real providers, run only by the nightly live workflow (MODEL-7). Each provider
// runs when its variables are set; with none set the file fails, so a broken
// workflow cannot pass by running nothing.
import { describe, expect, it } from "vitest";
import { ask } from "../e2e/ask.js";

const env = process.env;
// A spend cap on top of the provider's own key limit: one short conversation.
const MAX_USD = 0.01;

const cases = [
	{
		name: "openrouter",
		enabled: env.TERN_OPENROUTER_API_KEY !== undefined,
		provider: `  openrouter:\n    type: openrouter\n    models:\n      - id: ${env.TERN_LIVE_OPENROUTER_MODEL ?? "openai/gpt-4o-mini"}\n        contextWindow: 128000\n        maxOutputTokens: 256\n`,
		model: `openrouter/${env.TERN_LIVE_OPENROUTER_MODEL ?? "openai/gpt-4o-mini"}`,
		env: { TERN_OPENROUTER_API_KEY: env.TERN_OPENROUTER_API_KEY },
		paid: true,
	},
	{
		name: "local openai-compatible server",
		enabled: env.TERN_LIVE_LOCAL_URL !== undefined,
		provider: `  local:\n    type: openai-compatible\n    baseUrl: ${env.TERN_LIVE_LOCAL_URL}\n    apiKeyFile: null\n    models:\n      - id: ${env.TERN_LIVE_LOCAL_MODEL ?? "local"}\n        contextWindow: 8192\n        maxOutputTokens: 256\n        cost: { input: 0, output: 0 }\n`,
		model: `local/${env.TERN_LIVE_LOCAL_MODEL ?? "local"}`,
		env: {},
		paid: false,
	},
];

it("has at least one live provider configured", () => {
	expect(cases.filter((c) => c.enabled).map((c) => c.name)).not.toEqual([]);
});

describe.each(cases.filter((c) => c.enabled))("live: $name", (c) => {
	it("answers through a tool call within the spend cap", {
		timeout: 120_000,
	}, async () => {
		const asked = await ask(c.provider, c.model, c.env);
		expect(asked.status).toBe("done");
		expect(asked.calls).toEqual([{ a: 2, b: 3 }]);
		expect(asked.text).toContain("5");
		expect(asked.spent?.input).toBeGreaterThan(0);
		expect(asked.spent?.output).toBeGreaterThan(0);
		if (c.paid) expect(asked.spent?.cost).toBeGreaterThan(0);
		expect(asked.spent?.cost ?? 0).toBeLessThan(MAX_USD);
	});
});
