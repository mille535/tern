import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createModels,
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import {
	defineExtension,
	defineTool,
	type Harness,
} from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import {
	type Chat,
	type ChatOptions,
	RoutesDoc,
	startChat,
} from "../../../src/chat/service.js";
import { loadConfig } from "../../../src/core/config/index.js";
import { compilePolicy } from "../../../src/core/config/policy.js";
import {
	CONTEXT,
	type Durable,
	openDurable,
} from "../../../src/core/durable.js";
import { createLogger } from "../../../src/core/log.js";
import {
	deliverExtension,
	deliveries,
} from "../../../src/extensions/deliver/index.js";
import {
	Binding,
	policyExtension,
} from "../../../src/extensions/policy/index.js";
import { configDir, MINIMAL_MAIN, SECRET_ENV } from "../core/config/helpers.js";
import { memoryAdapter } from "./memory-adapter.js";

const ROUTE = "test:1";
const PROFILE = `name: assistant
description: test
persona: You are a test persona.
model:
  primary: default
tools:
  deploy: approve
`;

const deployed: unknown[] = [];
const deploy = defineTool({
	name: "deploy",
	description: "Deploy a service",
	parameters: {
		type: "object",
		properties: { service: { type: "string" } },
		required: ["service"],
	},
	execute: async (args: unknown) => {
		deployed.push(args);
		return { output: [{ type: "text" as const, text: "deployed" }] };
	},
});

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
	deployed.length = 0;
});

async function setup(
	options: {
		file?: string;
		expiryMs?: number;
		chat?: Partial<ChatOptions>;
		/** Open ROUTE up front, as the CLI does (default true). */
		open?: boolean;
		compaction?: { keepRecentTokens: number };
	} = {},
) {
	const dir = configDir({
		"tern.yaml": MINIMAL_MAIN,
		"profiles/assistant.yaml": PROFILE,
		"profiles/researcher.yaml": PROFILE.replace("assistant", "researcher"),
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
	const delivery = deliveries();
	const durable: Durable = await openDurable({
		file,
		models,
		extensions: [
			policyExtension({
				policies: new Map(
					[...config.profiles].map(([n, p]) => [n, compilePolicy(p.tools)]),
				),
				expiryMs: options.expiryMs ?? 60_000,
				log: createLogger("error", () => {}),
			}),
			defineExtension({ name: "test-tools", tools: [deploy] }),
			deliverExtension({
				deliveries: delivery,
				log: createLogger("error", () => {}),
			}),
		],
		onReport: () => {},
		...(options.compaction ? { compaction: options.compaction } : {}),
	});
	const adapter = memoryAdapter();
	// Counts the service's commits, for the one-commit admission.
	let commits = 0;
	const counted = new Proxy(durable.harness, {
		get(target, key) {
			const value = Reflect.get(target, key, target);
			if (typeof value !== "function") return value;
			return (...args: unknown[]) => {
				if (key === "commit") commits += 1;
				return value.apply(target, args);
			};
		},
	});
	const chat: Chat = startChat({
		harness: counted,
		adapter,
		profiles: config.profiles,
		model: () => ({ provider: "faux", modelId: faux.getModel().id }),
		log: createLogger("error", () => {}),
		deliveries: delivery,
		...options.chat,
	});
	let closed = false;
	const close = async () => {
		if (closed) return;
		closed = true;
		await chat.close();
		await durable.close();
	};
	cleanup.push(close);
	if (options.open ?? true) await chat.open(ROUTE, "assistant");
	else await chat.started;
	return {
		commits: () => commits,
		faux,
		adapter,
		chat,
		harness: durable.harness as Harness,
		file,
		close,
	};
}

/** Yields until `check` holds, for at most 5 seconds. */
async function until(check: () => boolean) {
	const deadline = Date.now() + 5_000;
	while (!check()) {
		if (Date.now() > deadline) throw new Error("condition not reached");
		await new Promise((r) => setTimeout(r, 10));
	}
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
		const route = await routeOf(harness);
		expect(route).toMatchObject({ profile: "assistant" });
		expect(
			await harness.snapshot(Binding, route?.conversation as never, CONTEXT),
		).toEqual({ profile: "assistant" });
	});

	it("shows a status message while working, posts the answer, then removes the status (CHAT-4)", async () => {
		const { faux, adapter } = await setup();
		const answer = held("word ".repeat(400).trim());
		faux.setResponses([answer.step]);
		await adapter.say(ROUTE, "talk");
		await adapter.waitFor("Thinking…");
		// The answer is not streamed into the chat as it is written.
		await new Promise((r) => setTimeout(r, 100));
		expect(adapter.history).toEqual(["send Thinking…"]);
		answer.release();
		await adapter.waitFor("word word");
		await until(() => adapter.history.length === 3);
		expect(adapter.history).toEqual([
			"send Thinking…",
			`send ${"word ".repeat(400).trim()}`,
			"remove Thinking…",
		]);
		expect(adapter.keys).toEqual([
			expect.stringMatching(/^tern\.deliver:\d+$/),
		]);
	});

	it("names the tool a run waits on in its status", async () => {
		const { faux, adapter } = await setup();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("deploy", { service: "web" }), {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Deployed."),
		]);
		await adapter.say(ROUTE, "deploy web");
		await adapter.waitFor("Approve?");
		expect(adapter.history).toContain("edit Waiting to run `deploy`…");
		const [prompt] = [...adapter.prompts.keys()];
		await adapter.choose(ROUTE, prompt as string, "yes");
		await adapter.waitFor("Deployed.");
		await until(() => adapter.history.at(-1)?.startsWith("remove ") ?? false);
		expect([...adapter.messages.values()]).toEqual(["Deployed."]);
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

	it("binds a conversation made before tern.binding existed when its route opens", async () => {
		const first = await setup();
		// Point the route at a conversation with no binding, as before #42.
		const old = await first.harness.createConversation(
			{
				ownership: { kind: "ownerless" },
				agent: {
					model: { provider: "faux", modelId: first.faux.getModel().id },
				},
			},
			CONTEXT,
		);
		await first.harness.commit(async (tx) => {
			(await tx.doc(RoutesDoc)).routes[ROUTE] = {
				conversation: old.id,
				profile: "assistant",
			};
		}, CONTEXT);
		expect(
			await first.harness.snapshot(Binding, old.id, CONTEXT),
		).toBeUndefined();
		await first.close();

		const second = await setup({ file: first.file });
		expect((await routeOf(second.harness))?.conversation).toBe(old.id);
		expect(await second.harness.snapshot(Binding, old.id, CONTEXT)).toEqual({
			profile: "assistant",
		});
	});
});

describe("approval prompts", () => {
	const callDeploy = () =>
		fauxAssistantMessage(fauxToolCall("deploy", { service: "web" }), {
			stopReason: "toolUse",
		});

	it("asks, and runs the call once an owner approves", async () => {
		const { faux, adapter } = await setup();
		faux.setResponses([callDeploy(), fauxAssistantMessage("Deployed web.")]);
		await adapter.say(ROUTE, "deploy web");
		await adapter.waitFor(
			'Tern wants to run deploy {"service":"web"}. Approve?',
		);
		expect(deployed).toEqual([]);
		const [prompt] = adapter.prompts.keys();
		await adapter.choose(ROUTE, prompt as string, "yes");
		await adapter.waitFor("Deployed web.");
		expect(deployed).toEqual([{ service: "web" }]);
	});

	it("blocks the call when denied, and tells the model who denied it", async () => {
		const { faux, adapter } = await setup();
		let result = "";
		faux.setResponses([
			callDeploy(),
			(context) => {
				const tool = (
					context as {
						messages: { role: string; content: { text?: string }[] }[];
					}
				).messages.find((m) => m.role === "toolResult");
				result = tool?.content.map((c) => c.text ?? "").join("") ?? "";
				return fauxAssistantMessage("Not deployed.");
			},
		]);
		await adapter.say(ROUTE, "deploy web");
		await adapter.waitFor("Approve?");
		await adapter.choose(ROUTE, [...adapter.prompts.keys()][0] as string, "no");
		await adapter.waitFor("Not deployed.");
		expect(deployed).toEqual([]);
		expect(result).toContain("Denied by owner.");
	});

	it("ignores an answer from someone who is not an owner", async () => {
		const { faux, adapter } = await setup();
		faux.setResponses([callDeploy(), fauxAssistantMessage("Deployed.")]);
		await adapter.say(ROUTE, "deploy web");
		await adapter.waitFor("Approve?");
		const prompt = [...adapter.prompts.keys()][0] as string;
		await adapter.choose(ROUTE, prompt, "yes", {
			id: "stranger",
			owner: false,
		});
		await adapter.waitFor("Only an owner can answer approval requests.");
		expect(deployed).toEqual([]);
		await adapter.choose(ROUTE, prompt, "yes");
		await adapter.waitFor("Deployed.");
	});

	it("blocks the call when nobody answers in time (fail closed)", async () => {
		const { faux, adapter } = await setup({ expiryMs: 100 });
		let result = "";
		faux.setResponses([
			callDeploy(),
			(context) => {
				const tool = (
					context as {
						messages: { role: string; content: { text?: string }[] }[];
					}
				).messages.find((m) => m.role === "toolResult");
				result = tool?.content.map((c) => c.text ?? "").join("") ?? "";
				return fauxAssistantMessage("Timed out.");
			},
		]);
		await adapter.say(ROUTE, "deploy web");
		await adapter.waitFor("Timed out.");
		expect(deployed).toEqual([]);
		expect(result).toContain("No approval arrived in time");
	});

	it("asks again after a restart, and the answer still reaches the waiting call", async () => {
		const first = await setup();
		first.faux.setResponses([callDeploy()]);
		await first.adapter.say(ROUTE, "deploy web");
		await first.adapter.waitFor("Approve?");
		await first.close();

		const second = await setup({ file: first.file });
		second.faux.setResponses([fauxAssistantMessage("Deployed after restart.")]);
		await second.adapter.waitFor("Approve?");
		await second.adapter.choose(
			ROUTE,
			[...second.adapter.prompts.keys()][0] as string,
			"yes",
		);
		await second.adapter.waitFor("Deployed after restart.");
		expect(deployed).toEqual([{ service: "web" }]);
	});
});

describe("routes opened by their first message (CHAT-2)", () => {
	const lazy = (
		chat: Partial<ChatOptions>,
		compaction?: { keepRecentTokens: number },
	) =>
		setup({
			open: false,
			...(compaction ? { compaction } : {}),
			chat: {
				profileFor: (r) => (r === ROUTE ? "assistant" : undefined),
				...chat,
			},
		});
	const conversationOf = async (harness: Harness) => {
		const id = (await routeOf(harness))?.conversation;
		return id === undefined
			? undefined
			: harness.conversation(id as never, CONTEXT);
	};

	it("opens a route on its first message, storing it, its binding and the message in one commit", async () => {
		let time = 5_000;
		const { faux, adapter, harness, commits } = await lazy({ now: () => time });
		faux.setResponses([fauxAssistantMessage("First answer.")]);
		await adapter.say(ROUTE, "first");
		expect(commits()).toBe(1);
		await adapter.waitFor("First answer.");
		const route = await routeOf(harness);
		expect(route).toMatchObject({ profile: "assistant", lastAt: 5_000 });
		expect(
			await harness.snapshot(Binding, route?.conversation as never, CONTEXT),
		).toEqual({
			profile: "assistant",
		});
		time = 6_000;
		await adapter.say(ROUTE, "second");
		expect(await routeOf(harness)).toMatchObject({ lastAt: 6_000 });
	});

	it("ignores events on routes it does not serve", async () => {
		const { adapter, harness } = await lazy({});
		await adapter.say("test:unknown", "hello");
		await adapter.choose("test:unknown", "p1", "yes");
		expect(adapter.visible()).toBe("");
		expect((await harness.snapshot(RoutesDoc, CONTEXT))?.routes ?? {}).toEqual(
			{},
		);
	});

	it("opens a route on a first command without sending it to the model", async () => {
		const { adapter, harness } = await lazy({});
		await adapter.say(ROUTE, "/help");
		expect(adapter.visible()).toContain("Commands:");
		expect(await routeOf(harness)).toMatchObject({ profile: "assistant" });
	});

	it("keeps a route opened by a message across a restart", async () => {
		const first = await lazy({});
		first.faux.setResponses([fauxAssistantMessage("One.")]);
		await first.adapter.say(ROUTE, "one");
		await first.adapter.waitFor("One.");
		const before = (await routeOf(first.harness))?.conversation;
		await first.close();
		const again = await setup({
			file: first.file,
			open: false,
			chat: { profileFor: () => "assistant" },
		});
		again.faux.setResponses([fauxAssistantMessage("Two.")]);
		await again.adapter.say(ROUTE, "two");
		await again.adapter.waitFor("Two.");
		expect((await routeOf(again.harness))?.conversation).toBe(before);
	});

	it("starts a new conversation after the idle time, and says so", async () => {
		let time = 0;
		const { faux, adapter, harness } = await lazy({
			now: () => time,
			resets: {
				idleHours: 6,
				contextFraction: 0.6,
				contextWindow: () => 1_000_000,
			},
		});
		faux.setResponses([
			fauxAssistantMessage("One."),
			fauxAssistantMessage("Two."),
			fauxAssistantMessage("Three."),
		]);
		await adapter.say(ROUTE, "one");
		await adapter.waitFor("One.");
		const first = (await routeOf(harness))?.conversation;
		time = 6 * 3_600_000 - 1;
		await adapter.say(ROUTE, "two");
		await adapter.waitFor("Two.");
		expect((await routeOf(harness))?.conversation).toBe(first);
		time += 6 * 3_600_000;
		await adapter.say(ROUTE, "three");
		await adapter.waitFor("Three.");
		expect(adapter.visible()).toContain(
			"Started a new conversation (idle for 6 hours).",
		);
		expect((await routeOf(harness))?.conversation).not.toBe(first);
		const view = (await (
			await conversationOf(harness)
		)?.context(CONTEXT)) as unknown as {
			messages: { role: string; content: unknown }[];
		};
		expect(userTexts(view)).toEqual(["three"]);
	});

	it("starts a new conversation once a request after compaction used most of the window", async () => {
		const { faux, adapter, harness } = await lazy(
			{
				resets: {
					idleHours: 6,
					contextFraction: 0.6,
					contextWindow: () => 100,
				},
			},
			{ keepRecentTokens: 1 },
		);
		const long = "word ".repeat(200).trim();
		faux.setResponses([
			fauxAssistantMessage(long),
			fauxAssistantMessage("Still here."),
			fauxAssistantMessage("Summary."),
			fauxAssistantMessage(`${long} again`),
			fauxAssistantMessage("Fresh."),
		]);
		await adapter.say(ROUTE, "talk");
		await adapter.waitFor(long);
		const first = (await routeOf(harness))?.conversation;
		// Before any compaction a full context is compaction's job, not a reset's.
		await adapter.say(ROUTE, "more");
		await adapter.waitFor("Still here.");
		expect((await routeOf(harness))?.conversation).toBe(first);

		const conversation = await conversationOf(harness);
		const task = await conversation?.compact(undefined, CONTEXT);
		await harness.waitForTask(task as never, CONTEXT);
		await conversation?.waitForIdle(CONTEXT);
		await adapter.say(ROUTE, "after compaction");
		await adapter.waitFor(`${long} again`);
		expect((await routeOf(harness))?.conversation).toBe(first);
		await new Promise((r) => setTimeout(r, 100));

		await adapter.say(ROUTE, "again");
		await adapter.waitFor("Fresh.");
		expect(adapter.visible()).toContain(
			"Started a new conversation (the last one was nearly full).",
		);
		expect((await routeOf(harness))?.conversation).not.toBe(first);
	});

	it("starts a new conversation on the configured profile when it changed", async () => {
		let profile = "assistant";
		const { faux, adapter, harness } = await lazy({
			profileFor: () => profile,
		});
		faux.setResponses([
			fauxAssistantMessage("One."),
			fauxAssistantMessage("Two."),
			fauxAssistantMessage("Three."),
		]);
		await adapter.say(ROUTE, "one");
		await adapter.waitFor("One.");
		profile = "researcher";
		await adapter.say(ROUTE, "two");
		await adapter.waitFor("Two.");
		expect(adapter.visible()).toContain(
			"Started a new conversation (this channel now uses the researcher profile).",
		);
		const route = await routeOf(harness);
		expect(route).toMatchObject({ profile: "researcher" });
		expect(
			await harness.snapshot(Binding, route?.conversation as never, CONTEXT),
		).toEqual({
			profile: "researcher",
		});
		await adapter.say(ROUTE, "/new");
		expect((await routeOf(harness))?.profile).toBe("researcher");
	});
});

describe("/profile choices (#43, Q2)", () => {
	const setupWith = (configured: () => string, file?: string) =>
		setup({
			open: false,
			...(file === undefined ? {} : { file }),
			chat: { profileFor: (r) => (r === ROUTE ? configured() : undefined) },
		});

	it("keeps a choice through /new, until /profile default", async () => {
		const { adapter, harness } = await setupWith(() => "assistant");
		expect(await adapter.command(ROUTE, "profile", "researcher")).toEqual([
			"Started a new conversation on the researcher profile.",
		]);
		expect(await routeOf(harness)).toMatchObject({
			profile: "researcher",
			chosen: { profile: "researcher", base: "assistant" },
		});
		await adapter.command(ROUTE, "new");
		expect((await routeOf(harness))?.profile).toBe("researcher");
		await adapter.command(ROUTE, "profile", "default");
		const route = await routeOf(harness);
		expect(route?.profile).toBe("assistant");
		expect(route?.chosen).toBeUndefined();
	});

	it("keeps a choice across a restart", async () => {
		const first = await setupWith(() => "assistant");
		await first.adapter.command(ROUTE, "profile", "researcher");
		await first.close();
		const again = await setupWith(() => "assistant", first.file);
		again.faux.setResponses([fauxAssistantMessage("Still researcher.")]);
		await again.adapter.say(ROUTE, "hello");
		await again.adapter.waitFor("Still researcher.");
		expect((await routeOf(again.harness))?.profile).toBe("researcher");
		expect(again.adapter.visible()).not.toContain("Started a new conversation");
	});

	it("lets a config change of the channel's profile win over a choice", async () => {
		let configured = "assistant";
		const { adapter, faux, harness } = await setupWith(() => configured);
		await adapter.command(ROUTE, "profile", "researcher");
		faux.setResponses([
			fauxAssistantMessage("One."),
			fauxAssistantMessage("Back."),
		]);
		// The config now names the chosen profile itself: the choice is spent.
		configured = "researcher";
		await adapter.say(ROUTE, "one");
		await adapter.waitFor("One.");
		// Moving the config back to the old profile does not revive the choice.
		configured = "assistant";
		await adapter.say(ROUTE, "two");
		await adapter.waitFor("Back.");
		expect(adapter.visible()).toContain(
			"Started a new conversation (this channel now uses the assistant profile).",
		);
		const route = await routeOf(harness);
		expect(route?.profile).toBe("assistant");
		expect(route?.chosen).toBeUndefined();
	});

	it("takes typed commands from the sender, so a non-owner cannot change the profile", async () => {
		const { adapter, harness } = await setupWith(() => "assistant");
		await adapter.say(ROUTE, "/profile researcher", {
			id: "guest",
			owner: false,
		});
		expect(adapter.visible()).toContain(
			"Only an owner can change the profile.",
		);
		await adapter.say(ROUTE, "/profile researcher");
		expect((await routeOf(harness))?.profile).toBe("researcher");
		await adapter.say(ROUTE, "/status");
		expect(adapter.visible()).toContain("/status is not available here.");
	});
});
