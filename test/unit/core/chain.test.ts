import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	createModels,
	createProvider,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
} from "@earendil-works/pi-ai";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import { describe, expect, it } from "vitest";
import { type Chain, chainProvider } from "../../../src/core/chain.js";
import type { Attempt, SpendLedger } from "../../../src/core/spend.js";

const PAID = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 };
const FREE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** Three providers, a cloud one twice over and a local one, and a ledger in memory. */
function setup(
	options: {
		dailyUsd?: number;
		global?: number;
		spent?: number;
		ledger?: boolean;
		paidOnly?: boolean;
		/** What the free local model reports each answer cost. */
		localCharges?: number;
		/** Free models the ledger already knows reported a cost. */
		charged?: string[];
	} = {},
) {
	const models = createModels();
	const cloud = fauxProvider({
		provider: "cloud",
		models: [
			{ id: "big", contextWindow: 200_000, maxTokens: 8000, cost: PAID },
		],
	});
	const backup = fauxProvider({
		provider: "backup",
		models: [{ id: "mid", contextWindow: 64_000, maxTokens: 4000, cost: PAID }],
	});
	const local = fauxProvider({
		provider: "local",
		models: [
			{ id: "small", contextWindow: 32_768, maxTokens: 2000, cost: FREE },
		],
	});
	for (const p of [cloud, backup]) models.setProvider(p.provider);
	// The faux provider always reports a zero cost; this one adds a reported one.
	const charges = options.localCharges ?? 0;
	models.setProvider(
		createProvider({
			id: "local",
			auth: local.provider.auth,
			models: local.provider.getModels(),
			api: {
				stream: (m, c, o) => local.provider.streamSimple(m, c, o),
				streamSimple: (m, c, o) => {
					const out = createAssistantMessageEventStream();
					void (async () => {
						const events = local.provider.streamSimple(m, c, o);
						for await (const e of events) {
							if (e.type === "done") e.message.usage.cost.total = charges;
							out.push(e);
						}
						out.end(await events.result());
					})();
					return out;
				},
			},
		}),
	);
	const spent = { profile: options.spent ?? 0, total: options.spent ?? 0 };
	const added: number[] = [];
	const attempts: Attempt[] = [];
	const charged = new Set(options.charged ?? []);
	const ledger: SpendLedger = {
		today: () => ({ ...spent }),
		charged: (model) => charged.has(model),
		add: async (_profile, attempt) => {
			const usd = attempt.usage.cost.total;
			attempts.push(attempt);
			added.push(usd);
			if (attempt.charged) charged.add(attempt.model);
			spent.profile += usd;
			spent.total += usd;
		},
	};
	const chain: Chain = {
		profile: "assistant",
		members: [
			{ model: cloud.getModel(), paid: true },
			{ model: backup.getModel(), paid: true },
			...(options.paidOnly ? [] : [{ model: local.getModel(), paid: false }]),
		],
		dailyUsd: options.dailyUsd ?? 5,
	};
	const warnings: string[] = [];
	const observed: [string, string | undefined][] = [];
	const provider = chainProvider({
		models,
		chains: [chain],
		dailyUsdGlobal: options.global ?? 10,
		ledger: () => (options.ledger === false ? undefined : ledger),
		warn: (message) => warnings.push(message),
		observe: (provider, failure) => observed.push([provider, failure]),
	});
	models.setProvider(provider);
	const model = provider.getModels()[0];
	if (model === undefined) throw new Error("no chain model");
	const ask = async (
		signal?: AbortSignal,
	): Promise<{ message: AssistantMessage; types: string[] }> => {
		const events = models.streamSimple(
			model,
			{ messages: [{ role: "user", content: "hi", timestamp: 0 }] },
			signal ? { signal } : {},
		);
		const types: string[] = [];
		for await (const e of events) types.push(e.type);
		return { message: await events.result(), types };
	};
	return {
		cloud,
		backup,
		local,
		model,
		ask,
		added,
		attempts,
		spent,
		warnings,
		observed,
	};
}

const fail = (text: string, content = "") =>
	fauxAssistantMessage(content ? [fauxText(content)] : [], {
		stopReason: "error",
		errorMessage: text,
	});

describe("chainProvider", () => {
	it("exposes one model per profile with the smallest limits of its members", () => {
		const { model } = setup();
		expect(model).toMatchObject({
			provider: "tern",
			id: "assistant",
			contextWindow: 32_768,
			maxTokens: 2000,
		});
	});

	it("answers from the primary when it works, and records its cost", async () => {
		const { cloud, backup, ask, added } = setup();
		cloud.setResponses([fauxAssistantMessage("from cloud")]);
		const { message } = await ask();
		expect(message).toMatchObject({
			provider: "cloud",
			model: "big",
			stopReason: "stop",
		});
		expect(backup.state.callCount).toBe(0);
		// Once, with the answer's cost (the faux provider's is 0; e2e covers real costs).
		expect(added).toEqual([message.usage.cost.total]);
	});

	it("tells the observer how each member's request ended, for /status", async () => {
		const { cloud, backup, local, ask, observed } = setup();
		cloud.setResponses([fail("503 service unavailable")]);
		backup.setResponses([fail("")]);
		local.setResponses([fauxAssistantMessage("from local")]);
		await ask();
		expect(observed).toEqual([
			["cloud", "503 service unavailable"],
			["backup", "error"],
			["local", undefined],
		]);
	});

	it("falls back across providers when a model fails before any output", async () => {
		const { cloud, backup, local, ask, added } = setup();
		cloud.setResponses([fail("503 service unavailable")]);
		backup.setResponses([fail("401 invalid key")]);
		local.setResponses([fauxAssistantMessage("from local")]);
		const { message, types } = await ask();
		expect(message).toMatchObject({
			provider: "local",
			model: "small",
			stopReason: "stop",
		});
		expect([
			cloud.state.callCount,
			backup.state.callCount,
			local.state.callCount,
		]).toEqual([1, 1, 1]);
		// One opening event: the failed attempts' are dropped.
		expect(types.filter((t) => t === "start")).toHaveLength(1);
		expect(types.at(-1)).toBe("done");
		// Failed attempts are counted too.
		expect(added).toHaveLength(3);
	});

	it("keeps a failure after output streamed, for pi durable to retry", async () => {
		const { cloud, backup, ask } = setup();
		cloud.setResponses([fail("connection reset", "half an ans")]);
		const { message } = await ask();
		expect(message).toMatchObject({
			provider: "cloud",
			stopReason: "error",
			errorMessage: "connection reset",
		});
		expect(backup.state.callCount).toBe(0);
	});

	it("keeps a context overflow, which pi durable answers by compacting", async () => {
		const { cloud, backup, ask } = setup();
		cloud.setResponses([
			fail("prompt is too long: 250000 tokens > 200000 maximum"),
		]);
		const { message } = await ask();
		expect(message.errorMessage).toContain("prompt is too long");
		expect(backup.state.callCount).toBe(0);
	});

	it("ends with the last failure when every model fails", async () => {
		const { cloud, backup, local, ask } = setup();
		cloud.setResponses([fail("503 a")]);
		backup.setResponses([fail("503 b")]);
		local.setResponses([fail("503 c")]);
		const { message, types } = await ask();
		expect(message).toMatchObject({
			provider: "local",
			stopReason: "error",
			errorMessage: "503 c",
		});
		expect(types).toEqual(["error"]);
	});

	it("skips paid models once the profile budget is spent, and still runs free ones", async () => {
		const { cloud, backup, local, ask } = setup({ dailyUsd: 1, spent: 1 });
		local.setResponses([fauxAssistantMessage("from local")]);
		const { message } = await ask();
		expect(message.provider).toBe("local");
		expect([cloud.state.callCount, backup.state.callCount]).toEqual([0, 0]);
	});

	it("skips paid models once the global budget is spent", async () => {
		const { cloud, local, ask } = setup({ dailyUsd: 5, global: 2, spent: 2 });
		local.setResponses([fauxAssistantMessage("from local")]);
		expect((await ask()).message.provider).toBe("local");
		expect(cloud.state.callCount).toBe(0);
	});

	it("stops with a budget error pi-ai does not retry when only paid models are left", async () => {
		const { cloud, ask } = setup({ dailyUsd: 1, spent: 1.5, paidOnly: true });
		const { message } = await ask();
		expect(message.errorMessage).toBe(
			"Daily budget reached, out of budget until tomorrow: profile assistant has spent $1.5000 of its $1 daily budget",
		);
		expect(isRetryableAssistantError(message)).toBe(false);
		expect(cloud.state.callCount).toBe(0);
	});

	it("treats a free model that reports a cost as paid from then on, with a warning", async () => {
		const { local, ask, added, warnings, spent } = setup({
			dailyUsd: 1,
			spent: 1,
			localCharges: 0.002,
		});
		local.setResponses([
			fauxAssistantMessage("first"),
			fauxAssistantMessage("second"),
		]);
		expect((await ask()).message.provider).toBe("local");
		expect(added).toEqual([0.002]);
		expect(spent.profile).toBeCloseTo(1.002, 12);
		expect(warnings).toEqual([
			"local/small is marked free but reported a cost of $0.002000; budgets treat it as paid from now on. Remove its zero cost from the config if it is not free.",
		]);
		// Over budget and now paid: nothing is left to run.
		const { message } = await ask();
		expect(message.errorMessage).toMatch(/^Daily budget reached/);
		expect(local.state.callCount).toBe(1);
	});

	it("records every attempt with its model and tokens, marking the ones that failed", async () => {
		const { cloud, local, ask, attempts } = setup();
		cloud.setResponses([fail("503 service unavailable")]);
		local.setResponses([fauxAssistantMessage("from local")]);
		const { message } = await ask();
		expect(attempts.map((a) => [a.model, a.failed, a.charged])).toEqual([
			["cloud/big", true, undefined],
			["backup/mid", true, undefined],
			["local/small", false, undefined],
		]);
		expect(attempts[2]?.usage).toEqual(message.usage);
	});

	it("marks the attempt that shows a free model charges, once", async () => {
		const { local, ask, attempts } = setup({ localCharges: 0.002 });
		local.setResponses([fauxAssistantMessage("a"), fauxAssistantMessage("b")]);
		await ask();
		await ask();
		expect(
			attempts.filter((a) => a.model === "local/small").map((a) => a.charged),
		).toEqual([true, undefined]);
	});

	it("keeps a free model the ledger knows charges paid, as after a restart (#24)", async () => {
		const { local, ask, warnings } = setup({
			dailyUsd: 1,
			spent: 1,
			charged: ["local/small"],
		});
		const { message } = await ask();
		expect(message.errorMessage).toMatch(/^Daily budget reached/);
		expect(local.state.callCount).toBe(0);
		expect(warnings).toEqual([]);
	});

	it("refuses every request until the ledger is attached", async () => {
		const { cloud, ask } = setup({ ledger: false });
		const { message } = await ask();
		expect(message).toMatchObject({
			stopReason: "error",
			errorMessage: "tern/assistant is not available",
		});
		expect(cloud.state.callCount).toBe(0);
	});

	it("does not fall back after an abort", async () => {
		const { cloud, backup, ask } = setup();
		cloud.setResponses([fauxAssistantMessage("never")]);
		const controller = new AbortController();
		controller.abort();
		const { message } = await ask(controller.signal);
		expect(message.stopReason).toBe("aborted");
		expect(backup.state.callCount).toBe(0);
	});
});
