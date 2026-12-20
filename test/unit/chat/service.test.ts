import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createModels,
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
} from "@earendil-works/pi-ai";
import type { Harness } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { type Chat, RoutesDoc, startChat } from "../../../src/chat/service.js";
import { loadConfig } from "../../../src/core/config/index.js";
import {
	CONTEXT,
	type Durable,
	openDurable,
} from "../../../src/core/durable.js";
import { createLogger } from "../../../src/core/log.js";
import { configDir, MINIMAL_MAIN, SECRET_ENV } from "../core/config/helpers.js";
import { memoryAdapter } from "./memory-adapter.js";

const ROUTE = "test:1";
const PROFILE = `name: assistant
description: test
persona: You are a test persona.
model:
  primary: default
`;

/** Lets a test hold a faux answer until it calls release(). */
function held(text: string) {
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	// Ends early, as a real provider stream does, when the request is aborted.
	const step: FauxResponseStep = async (_context, options) => {
		const signal = options?.signal;
		const aborted = new Promise<void>((resolve) =>
			signal?.addEventListener("abort", () => resolve()),
		);
		await Promise.race([gate, aborted]);
		return signal?.aborted
			? fauxAssistantMessage("", { stopReason: "aborted" })
			: fauxAssistantMessage(text);
	};
	return { step, release };
}

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
	for (const step of cleanup.splice(0).reverse()) await step();
});

async function setup(options: { file?: string } = {}) {
	const dir = configDir({
		"tern.yaml": MINIMAL_MAIN,
		"profiles/assistant.yaml": PROFILE,
	});
	const config = loadConfig(join(dir, "tern.yaml"), SECRET_ENV);
	const faux = fauxProvider({ provider: "faux" });
	const models = createModels();
	models.setProvider(faux.provider);
	const file =
		options.file ??
		(() => {
			const d = mkdtempSync(join(tmpdir(), "tern-chat-"));
			cleanup.push(() => rmSync(d, { recursive: true, force: true }));
			return join(d, "tern.db");
		})();
	const durable: Durable = await openDurable({
		file,
		models,
		extensions: [],
		onReport: () => {},
	});
	const adapter = memoryAdapter();
	const chat: Chat = startChat({
		harness: durable.harness,
		adapter,
		profiles: config.profiles,
		model: () => ({ provider: "faux", modelId: faux.getModel().id }),
		log: createLogger("error", () => {}),
	});
	let closed = false;
	const close = async () => {
		if (closed) return;
		closed = true;
		await chat.close();
		await durable.close();
	};
	cleanup.push(close);
	await chat.open(ROUTE, "assistant");
	return {
		faux,
		adapter,
		chat,
		harness: durable.harness as Harness,
		file,
		close,
	};
}

const routeOf = async (harness: Harness) =>
	(await harness.snapshot(RoutesDoc, CONTEXT))?.routes[ROUTE];
const userTexts = (context: {
	messages: { role: string; content: unknown }[];
}) =>
	context.messages
		.filter((m) => m.role === "user")
		.map((m) =>
			typeof m.content === "string" ? m.content : JSON.stringify(m.content),
		);

describe("startChat", () => {
	it("answers in one message, from a conversation bound to the profile", async () => {
		const { faux, adapter, harness } = await setup();
		let system = "";
		faux.setResponses([
			(context) => {
				system = JSON.stringify(
					(context as { messages: { role: string }[] }).messages.filter(
						(m) => m.role === "system",
					),
				);
				return fauxAssistantMessage("Hello there.");
			},
		]);
		await adapter.say(ROUTE, "hi");
		await adapter.waitFor("Hello there.");
		expect([...adapter.messages.values()]).toEqual(["Hello there."]);
		expect(system).toContain("You are a test persona.");
		expect(await routeOf(harness)).toMatchObject({ profile: "assistant" });
	});

	it("streams a long answer by editing the same message", async () => {
		const faux2 = await setup();
		faux2.faux.setResponses([
			fauxAssistantMessage(fauxText("word ".repeat(400).trim())),
		]);
		await faux2.adapter.say(ROUTE, "talk");
		await faux2.adapter.waitFor("word word");
		await new Promise((r) => setTimeout(r, 300));
		expect(faux2.adapter.messages.size).toBe(1);
		expect([...faux2.adapter.messages.values()][0]).toBe(
			"word ".repeat(400).trim(),
		);
	});

	it("queues a message sent while busy and answers it next (CHAT-3)", async () => {
		const { faux, adapter } = await setup();
		const first = held("First answer.");
		const inputs: string[][] = [];
		faux.setResponses([
			(context, options, state, model) => {
				inputs.push(userTexts(context as never));
				return (first.step as (...a: unknown[]) => Promise<never>)(
					context,
					options,
					state,
					model,
				);
			},
			(context) => {
				inputs.push(userTexts(context as never));
				return fauxAssistantMessage("Second answer.");
			},
		]);
		await adapter.say(ROUTE, "one");
		await new Promise((r) => setTimeout(r, 50));
		await adapter.say(ROUTE, "two");
		await adapter.waitFor("Queued: Tern answers it after the current reply.");
		first.release();
		await adapter.waitFor("Second answer.");
		const texts = [...adapter.messages.values()];
		expect(texts.indexOf("First answer.")).toBeLessThan(
			texts.indexOf("Second answer."),
		);
		expect(inputs[1]).toEqual(["one", "two"]);
	});

	it("steers the current run with /steer", async () => {
		const { faux, adapter, harness } = await setup();
		const first = held("Working on it.");
		faux.setResponses([first.step, fauxAssistantMessage("Steered.")]);
		await adapter.say(ROUTE, "start");
		await new Promise((r) => setTimeout(r, 50));
		await adapter.say(ROUTE, "/steer use the other approach");
		first.release();
		await adapter.waitFor("Steered.");
		const conversation = await harness.conversation(
			(await routeOf(harness))?.conversation as never,
			CONTEXT,
		);
		const { messages } = (await conversation?.context(CONTEXT)) ?? {
			messages: [],
		};
		expect(userTexts({ messages } as never)).toContain(
			"use the other approach",
		);
	});

	it("starts a fresh conversation with /new", async () => {
		const { faux, adapter, harness } = await setup();
		faux.setResponses([
			fauxAssistantMessage("Old."),
			(context) =>
				fauxAssistantMessage(`Saw ${userTexts(context as never).length}.`),
		]);
		await adapter.say(ROUTE, "first");
		await adapter.waitFor("Old.");
		const before = await routeOf(harness);
		await adapter.say(ROUTE, "/new");
		await adapter.waitFor("Started a new conversation.");
		expect((await routeOf(harness))?.conversation).not.toBe(
			before?.conversation,
		);
		await adapter.say(ROUTE, "second");
		await adapter.waitFor("Saw 1.");
	});

	it("stops the current answer with /stop", async () => {
		const { faux, adapter } = await setup();
		const first = held("Never shown.");
		faux.setResponses([first.step]);
		await adapter.say(ROUTE, "start");
		await new Promise((r) => setTimeout(r, 50));
		await adapter.say(ROUTE, "/stop");
		await adapter.waitFor("Stopped.");
		first.release();
		await adapter.say(ROUTE, "/stop");
		await adapter.waitFor("Nothing to stop.");
		expect(adapter.visible()).not.toContain("Never shown.");
	});

	it("explains the commands for an unknown one", async () => {
		const { adapter } = await setup();
		await adapter.say(ROUTE, "/frobnicate");
		await adapter.waitFor("Commands: /new");
	});

	it("keeps the route's conversation across a restart", async () => {
		const first = await setup();
		first.faux.setResponses([fauxAssistantMessage("Remembered.")]);
		await first.adapter.say(ROUTE, "note this");
		await first.adapter.waitFor("Remembered.");
		const id = (await routeOf(first.harness))?.conversation;
		await first.close();

		const second = await setup({ file: first.file });
		expect((await routeOf(second.harness))?.conversation).toBe(id);
	});
});
