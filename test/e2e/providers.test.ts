// A fresh install with one provider answers a question that needs a tool call,
// through an OpenRouter-format stub and through an OpenAI-compatible stub (MODEL-7).
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ask } from "./ask.js";
import { type Stub, startStub } from "./stub.js";

const KEY = "sentinel-e2e-provider-key";

let stub: Stub | undefined;
afterEach(async () => {
	await stub?.close();
	stub = undefined;
});

const cases = [
	{
		name: "openrouter",
		fixtures: "openrouter",
		provider: (url: string) =>
			`  openrouter:\n    type: openrouter\n    baseUrl: ${url}/api/v1\n`,
		env: "TERN_OPENROUTER_API_KEY",
		model: "openrouter/openrouter/auto",
		requestModel: "openrouter/auto",
		cost: 0.000042 + 0.000051, // as OpenRouter reported it
	},
	{
		name: "openai-compatible",
		fixtures: "openai-compatible",
		provider: (url: string) =>
			`  local:\n    type: openai-compatible\n    baseUrl: ${url}/v1\n    models:\n      - id: local-model\n        contextWindow: 32768\n        cost: { input: 1, output: 2 }\n`,
		env: "TERN_LOCAL_API_KEY",
		model: "local/local-model",
		requestModel: "local-model",
		cost: ((120 + 160) * 1 + (18 + 7) * 2) / 1_000_000, // from the configured price
	},
	{
		name: "a keyless openai-compatible server",
		fixtures: "openai-compatible",
		provider: (url: string) =>
			`  local:\n    type: openai-compatible\n    baseUrl: ${url}/v1\n    apiKeyFile: null\n    models:\n      - id: local-model\n        contextWindow: 32768\n        cost: { input: 0, output: 0 }\n`,
		env: undefined,
		model: "local/local-model",
		requestModel: "local-model",
		cost: 0,
	},
];

describe.each(cases)("a fresh install with only $name", (c) => {
	it("answers through a tool call and records tokens and cost", async () => {
		stub = await startStub(join(import.meta.dirname, "fixtures", c.fixtures), [
			"1-tool-call.sse",
			"2-answer.sse",
		]);
		const asked = await ask(
			c.provider(stub.url),
			c.model,
			c.env ? { [c.env]: KEY } : {},
		);

		expect(asked.status).toBe("done");
		expect(asked.text).toBe("2 + 3 = 5.");
		expect(asked.calls).toEqual([{ a: 2, b: 3 }]);
		expect(stub.requests).toHaveLength(2);
		for (const request of stub.requests) {
			expect(request.path).toMatch(/\/chat\/completions$/);
			// A keyless server gets a fixed placeholder; pi-ai sends nothing without one.
			expect(request.authorization).toBe(`Bearer ${c.env ? KEY : "no-key"}`);
			expect(request.body.model).toBe(c.requestModel);
		}
		const result = stub.requests[1]?.body.messages.find(
			(m) => m.role === "tool",
		);
		expect(result?.content).toEqual(expect.stringContaining("5"));

		expect(asked.spent?.input).toBe(280);
		expect(asked.spent?.output).toBe(25);
		expect(asked.spent?.cost).toBeCloseTo(c.cost, 12);
		// Recorded under the model that answered, and in today's spend.
		expect(Object.keys(asked.byModel)).toEqual([c.model]);
		expect(asked.ledger).toBeCloseTo(c.cost, 12);
		expect(asked.log).not.toContain(KEY);
		expect(asked.log).not.toContain("2 + 3");
	});
});
