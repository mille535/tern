// A profile's chain across providers (MODEL-2) and its daily budget (MODEL-4),
// through `tern start` with stubbed providers.
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ask } from "./ask.js";
import { type Stub, startStub } from "./stub.js";

const FIXTURES = join(import.meta.dirname, "fixtures");
const stubs: Stub[] = [];
afterEach(async () => {
	for (const stub of stubs.splice(0)) await stub.close();
});
async function stub(dir: string, files: (string | number)[]) {
	const s = await startStub(join(FIXTURES, dir), files);
	stubs.push(s);
	return s;
}
const ENV = { TERN_OPENROUTER_API_KEY: "sentinel-fallback-key" };
const providers = (cloud: Stub, local: Stub) =>
	`  openrouter:\n    type: openrouter\n    baseUrl: ${cloud.url}/api/v1\n  local:\n    type: openai-compatible\n    baseUrl: ${local.url}/v1\n    apiKeyFile: null\n    models:\n      - id: local-model\n        contextWindow: 32768\n        cost: { input: 0, output: 0 }\n`;

describe("a profile with an OpenRouter primary and a local fallback", () => {
	it("answers from the local server while OpenRouter fails", async () => {
		const cloud = await stub("openrouter", [503, 503]);
		const local = await stub("openai-compatible", [
			"1-tool-call.sse",
			"2-answer.sse",
		]);
		const asked = await ask(
			providers(cloud, local),
			"openrouter/openrouter/auto",
			ENV,
			"  fallbacks: [local/local-model]\n",
		);
		expect(asked.status).toBe("done");
		expect(asked.text).toBe("2 + 3 = 5.");
		expect(asked.calls).toEqual([{ a: 2, b: 3 }]);
		// Each request tries the primary first.
		expect(cloud.requests).toHaveLength(2);
		expect(local.requests).toHaveLength(2);
		// Recorded under the model that answered; a failed attempt before output reaches pi durable only as the answer that replaced it.
		expect(Object.keys(asked.byModel)).toEqual(["local/local-model"]);
		expect(asked.byModel["local/local-model"]).toMatchObject({
			input: 280,
			output: 25,
		});
	});

	it("goes back to OpenRouter for the next request once it recovers", async () => {
		const cloud = await stub("openrouter", [503, "2-answer.sse"]);
		const local = await stub("openai-compatible", ["1-tool-call.sse"]);
		const asked = await ask(
			providers(cloud, local),
			"openrouter/openrouter/auto",
			ENV,
			"  fallbacks: [local/local-model]\n",
		);
		expect(asked.status).toBe("done");
		expect(asked.calls).toEqual([{ a: 2, b: 3 }]);
		expect([cloud.requests.length, local.requests.length]).toEqual([2, 1]);
		expect(asked.ledger).toBeCloseTo(0.000051, 12);
	});

	it("uses only the free local model once the daily budget is spent", async () => {
		const cloud = await stub("openrouter", []);
		const local = await stub("openai-compatible", [
			"1-tool-call.sse",
			"2-answer.sse",
		]);
		const asked = await ask(
			providers(cloud, local),
			"openrouter/openrouter/auto",
			ENV,
			"  fallbacks: [local/local-model]\nbudget:\n  dailyUsd: 0\n",
		);
		expect(asked.status).toBe("done");
		expect(cloud.requests).toHaveLength(0);
	});

	it("keeps running an OpenRouter :free model marked free once the budget is spent", async () => {
		const cloud = await stub("openrouter-free", [
			"1-tool-call.sse",
			"2-answer.sse",
		]);
		const local = await stub("openai-compatible", []);
		const free = providers(cloud, local).replace(
			`baseUrl: ${cloud.url}/api/v1\n`,
			`baseUrl: ${cloud.url}/api/v1\n    models:\n      - id: google/gemma-4-31b-it:free\n        contextWindow: 131072\n        cost: { input: 0, output: 0 }\n`,
		);
		const asked = await ask(
			free,
			"openrouter/google/gemma-4-31b-it:free",
			ENV,
			"budget:\n  dailyUsd: 0\n",
		);
		expect(asked.status).toBe("done");
		expect(cloud.requests).toHaveLength(2);
		expect(asked.ledger).toBe(0);
		expect(asked.log).not.toContain("marked free but reported a cost");
	});

	it("stops a model marked free once it reports a cost, with a warning", async () => {
		// The paid fixtures report OpenRouter costs; the config wrongly marks the model free.
		const cloud = await stub("openrouter", ["1-tool-call.sse", "2-answer.sse"]);
		const local = await stub("openai-compatible", []);
		const mislabelled = providers(cloud, local).replace(
			`baseUrl: ${cloud.url}/api/v1\n`,
			`baseUrl: ${cloud.url}/api/v1\n    models:\n      - id: openai/gpt-4o-mini\n        contextWindow: 128000\n        cost: { input: 0, output: 0 }\n`,
		);
		const asked = await ask(
			mislabelled,
			"openrouter/openai/gpt-4o-mini",
			ENV,
			"budget:\n  dailyUsd: 0\n",
		);
		expect(asked.status).toBe("unanswered");
		expect(cloud.requests).toHaveLength(1);
		expect(asked.ledger).toBeCloseTo(0.000042, 12);
		expect(asked.failure).toMatch(/^Daily budget reached/);
		expect(asked.log).toContain(
			"openrouter/openai/gpt-4o-mini is marked free but reported a cost of $0.000042",
		);
	});

	it("counts a local model priced only for cached tokens as paid", async () => {
		const cloud = await stub("openrouter", []);
		const local = await stub("openai-compatible", []);
		const asked = await ask(
			providers(cloud, local).replace(
				"cost: { input: 0, output: 0 }",
				"cost: { input: 0, output: 0, cacheRead: 0.1 }",
			),
			"local/local-model",
			ENV,
			"budget:\n  dailyUsd: 0\n",
		);
		expect(asked.status).toBe("unanswered");
		expect(asked.failure).toMatch(/^Daily budget reached/);
		expect(local.requests).toHaveLength(0);
	});

	it("ends the run with a budget error, without retrying, when only paid models are left", async () => {
		const cloud = await stub("openrouter", []);
		const local = await stub("openai-compatible", []);
		const asked = await ask(
			providers(cloud, local),
			"openrouter/openrouter/auto",
			ENV,
			"budget:\n  dailyUsd: 0\n",
		);
		expect(asked.status).toBe("unanswered");
		expect(asked.failure).toBe(
			"Daily budget reached, out of budget until tomorrow: profile assistant has spent $0.0000 of its $0 daily budget",
		);
		expect(cloud.requests).toHaveLength(0);
	});
});
