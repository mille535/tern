// Durable answer delivery (#41, CHAT-4) in a real Harness with the faux model
// and a fake clock.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
} from "@earendil-works/pi-ai";
import {
	type Conversation,
	LiveDoc,
	type LiveState,
} from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { PermanentSendError } from "../../src/chat/adapter.js";
import { RoutesDoc } from "../../src/chat/routes.js";
import { CONTEXT, type Durable, openDurable } from "../../src/core/durable.js";
import { createLogger } from "../../src/core/log.js";
import {
	BACKOFF,
	type Deliverer,
	deliverExtension,
	deliveries,
} from "../../src/extensions/deliver/index.js";
import { fakeClock } from "../durability/harness/clock.js";

const ROUTE = "test:route";
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function setup() {
	const dir = mkdtempSync(join(tmpdir(), "tern-deliver-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	const faux = fauxProvider({ provider: "faux" });
	const models = createModels();
	models.setProvider(faux.provider);
	const clock = fakeClock();
	const logs: string[] = [];
	const registry = deliveries();
	const durable: Durable = await openDurable({
		file: join(dir, "tern.db"),
		models,
		now: clock.now,
		setTimer: clock.setTimer,
		extensions: [
			deliverExtension({
				deliveries: registry,
				log: createLogger("info", (line) => logs.push(line)),
			}),
		],
		onReport: () => {},
	});
	cleanup.push(() => durable.close());
	const harness = durable.harness;
	const conversation = async (route: string | undefined) => {
		const conv = await harness.createConversation(
			{
				ownership: { kind: "ownerless" },
				agent: { model: { provider: "faux", modelId: faux.getModel().id } },
			},
			CONTEXT,
		);
		if (route !== undefined) {
			await harness.commit(async (tx) => {
				(await tx.doc(RoutesDoc)).routes[route] = {
					conversation: conv.id,
					profile: "p",
				};
			}, CONTEXT);
		}
		return conv;
	};
	const busy = async (conv: Conversation) =>
		(((await harness.snapshot(LiveDoc, conv.id, CONTEXT)) ?? {}) as LiveState)
			.run !== undefined;
	const until = async (
		check: () => boolean | Promise<boolean>,
		stepMs = 50,
	) => {
		for (let i = 0; i < 4000; i++) {
			if (await check()) return;
			clock.advance(stepMs);
			await new Promise((r) => setTimeout(r, 1));
		}
		throw new Error("condition not reached");
	};
	return { faux, clock, logs, registry, harness, conversation, busy, until };
}

type Sent = { route: string; text: string; key: string; at: number };

describe("tern.deliver", () => {
	it("posts a chat route's answer once, keyed by its task, and the run ends after", async () => {
		const env = await setup();
		const sent: Sent[] = [];
		env.registry.attach(async (route, text, key) => {
			sent.push({ route, text, key, at: env.clock.now() });
		});
		env.faux.setResponses([fauxAssistantMessage("The answer.")]);
		const conv = await env.conversation(ROUTE);
		await conv.submit({ type: "input", content: "hi" }, CONTEXT);
		await env.until(async () => sent.length > 0 && !(await env.busy(conv)));
		expect(sent).toEqual([
			{
				route: ROUTE,
				text: "The answer.",
				key: expect.stringMatching(/^tern\.deliver:\d+$/),
				at: expect.any(Number),
			},
		]);
		env.clock.advance(BACKOFF.maxMs * 2);
		await new Promise((r) => setTimeout(r, 20));
		expect(sent).toHaveLength(1);
	});

	it("keeps the run open while no chat is attached, so a follow-up waits its turn (Q4)", async () => {
		const env = await setup();
		env.faux.setResponses([
			fauxAssistantMessage("First."),
			fauxAssistantMessage("Second."),
		]);
		const conv = await env.conversation(ROUTE);
		await conv.submit({ type: "input", content: "one" }, CONTEXT);
		await env.until(() =>
			env.logs.some((l) => l.includes("answer delivery failed; retrying")),
		);
		await conv.submit({ type: "input", content: "two" }, CONTEXT);
		env.clock.advance(10 * BACKOFF.baseMs);
		await new Promise((r) => setTimeout(r, 20));
		expect(await env.busy(conv)).toBe(true);
		expect(env.faux.state.callCount).toBe(1);

		const sent: string[] = [];
		env.registry.attach(async (_route, text) => {
			sent.push(text);
		});
		await env.until(async () => sent.length === 2 && !(await env.busy(conv)));
		expect(sent).toEqual(["First.", "Second."]);
	});

	it("retries a failed send with doubling delays", async () => {
		const env = await setup();
		const attempts: number[] = [];
		const deliverer: Deliverer = async () => {
			attempts.push(env.clock.now());
			if (attempts.length < 3) throw new TypeError("fetch failed");
		};
		env.registry.attach(deliverer);
		env.faux.setResponses([fauxAssistantMessage("Eventually.")]);
		const conv = await env.conversation(ROUTE);
		await conv.submit({ type: "input", content: "hi" }, CONTEXT);
		await env.until(
			async () => attempts.length === 3 && !(await env.busy(conv)),
			100,
		);
		const [a, b, c] = attempts as [number, number, number];
		expect(b - a).toBeGreaterThanOrEqual(BACKOFF.baseMs);
		expect(b - a).toBeLessThan(BACKOFF.baseMs * 2);
		expect(c - b).toBeGreaterThanOrEqual(BACKOFF.baseMs * 2);
		expect(c - b).toBeLessThan(BACKOFF.baseMs * 4);
		const retries = env.logs.filter((l) =>
			l.includes("answer delivery failed; retrying"),
		);
		expect(retries).toHaveLength(2);
		expect(retries.join("")).toContain('"error":"TypeError"');
		expect(env.logs.join("")).not.toContain("Eventually.");
	});

	it("gives up on a permanent refusal, logging it without the answer", async () => {
		const env = await setup();
		let calls = 0;
		env.registry.attach(async () => {
			calls += 1;
			throw new PermanentSendError("Discord refused it (50013)");
		});
		env.faux.setResponses([fauxAssistantMessage("Private answer.")]);
		const conv = await env.conversation(ROUTE);
		await conv.submit({ type: "input", content: "hi" }, CONTEXT);
		await env.until(async () => calls === 1 && !(await env.busy(conv)));
		env.clock.advance(BACKOFF.maxMs * 2);
		await new Promise((r) => setTimeout(r, 20));
		expect(calls).toBe(1);
		expect(env.logs.join("")).toContain("Discord refused it (50013)");
		expect(env.logs.join("")).not.toContain("Private answer.");
	});

	it("delivers nothing for a conversation with no chat route", async () => {
		const env = await setup();
		const sent: string[] = [];
		env.registry.attach(async (_r, text) => {
			sent.push(text);
		});
		env.faux.setResponses([fauxAssistantMessage("Nobody hears this.")]);
		const conv = await env.conversation(undefined);
		await conv.submit({ type: "input", content: "hi" }, CONTEXT);
		await env.until(
			async () => !(await env.busy(conv)) && env.faux.state.callCount === 1,
		);
		expect(sent).toEqual([]);
	});

	it("ends when the run is stopped while delivery waits", async () => {
		const env = await setup();
		env.faux.setResponses([fauxAssistantMessage("Undelivered.")]);
		const conv = await env.conversation(ROUTE);
		await conv.submit({ type: "input", content: "hi" }, CONTEXT);
		await env.until(() => env.logs.some((l) => l.includes("retrying")));
		await conv.abort(CONTEXT);
		await env.until(async () => !(await env.busy(conv)));
		const detached: Deliverer = async () => {
			throw new Error("must not be called");
		};
		env.registry.attach(detached);
		env.registry.detach(detached);
		expect(env.registry.current).toBeUndefined();
	});
});
