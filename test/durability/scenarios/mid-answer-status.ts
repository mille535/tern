import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { Harness } from "@earendil-works/pi-durable";
import { expect } from "vitest";
import {
	type ChatAdapter,
	PermanentSendError,
} from "../../../src/chat/adapter.js";
import { RoutesDoc } from "../../../src/chat/routes.js";
import { startChat } from "../../../src/chat/service.js";
import { CONTEXT } from "../../../src/core/durable.js";
import { createLogger } from "../../../src/core/log.js";
import {
	deliverExtension,
	deliveries,
} from "../../../src/extensions/deliver/index.js";
import { answered } from "../harness/read.js";
import { defineScenario, type Phase } from "../harness/scenario.js";

// #52: the kill comes mid-answer, after the status message was posted. After
// reopening, the chat service reuses that message while the run resumes (no
// second status message) and deletes it once the answer is posted.
const ROUTE = "test:status";
const registry = deliveries();
let phase: Phase = "child";
let mark: (name: string) => void = () => {};
let harness: Harness | undefined;

const statusOf = async (h: Harness) =>
	(await h.snapshot(RoutesDoc, CONTEXT))?.routes[ROUTE]?.status;

/** A platform that records what it is asked to do as markers; ids are per process. */
function recording(): ChatAdapter {
	const known = new Set<string>();
	let next = 0;
	let stop: () => void = () => {};
	const ended = new Promise<void>((resolve) => {
		stop = resolve;
	});
	const own = (id: string) => {
		if (!known.has(id)) throw new PermanentSendError(`no message ${id}`);
	};
	return {
		ended,
		async start() {},
		async send(_route, text) {
			const id = `${phase}-m${++next}`;
			known.add(id);
			mark(`send ${id} ${text}`);
			return id;
		},
		async edit(_route, id, text) {
			own(id);
			mark(`edit ${id} ${text}`);
		},
		async remove(_route, id) {
			own(id);
			known.delete(id);
			mark(`remove ${id}`);
		},
		adopt(_route, id) {
			known.add(id);
			mark(`adopt ${id}`);
		},
		async reply() {},
		async attach() {
			return `${phase}-file`;
		},
		async ask() {
			return `${phase}-prompt`;
		},
		async stop() {
			stop();
		},
	};
}

function chat(h: Harness) {
	return startChat({
		harness: h,
		adapter: recording(),
		profiles: new Map(),
		model: () => ({ provider: "faux", modelId: "faux-1" }),
		log: createLogger("error", () => {}),
		deliveries: registry,
	});
}

export default defineScenario({
	name: "kill mid-answer after the status message: it is reused, then deleted",
	killAt: "answering",
	setup: (context) => {
		phase = context.phase;
		mark = context.marker;
		return {
			extensions: [
				deliverExtension({
					deliveries: registry,
					log: createLogger("error", () => {}),
				}),
			],
			responses:
				context.phase === "child"
					? [
							async () => {
								// Hold the answer until the status message's id is stored.
								while (
									harness === undefined ||
									(await statusOf(harness)) === undefined
								) {
									await new Promise((r) => setTimeout(r, 10));
								}
								await context.checkpoint("answering");
								return fauxAssistantMessage("never");
							},
						]
					: [fauxAssistantMessage("The resumed answer.")],
		};
	},
	start: async (env) => {
		harness = env.harness;
		await env.harness.commit(async (tx) => {
			(await tx.doc(RoutesDoc)).routes[ROUTE] = {
				conversation: env.root.id,
				profile: "assistant",
			};
		}, CONTEXT);
		await chat(env.harness).open(ROUTE, "assistant");
		await env.root.submit({ type: "input", content: "hi" }, CONTEXT);
	},
	verify: async (env) => {
		const service = chat(env.harness);
		await service.started;
		await env.until(
			async () =>
				(await answered(env, "The resumed answer.")) &&
				env.markers().some((m) => m.startsWith("verify:remove ")) &&
				(await statusOf(env.harness)) === undefined,
		);
		await service.close();
		const markers = env.markers();
		const child = markers.filter((m) => m.startsWith("child:"));
		const after = markers.filter((m) => m.startsWith("verify:"));
		// One status message, posted before the kill.
		expect(child.filter((m) => m.startsWith("child:send "))).toEqual([
			"child:send child-m1 Thinking…",
		]);
		// After reopening: adopted and edited in place, never a second status
		// message; the answer is posted, then the status message is deleted.
		expect(after[0]).toBe("verify:adopt child-m1");
		const sends = after.filter((m) => m.startsWith("verify:send "));
		expect(sends).toEqual([
			expect.stringMatching(/^verify:send verify-m1 The resumed answer\.$/),
		]);
		expect(
			after
				.filter((m) => m.startsWith("verify:edit "))
				.every((m) => m.startsWith("verify:edit child-m1 ")),
		).toBe(true);
		expect(after.at(-1)).toBe("verify:remove child-m1");
		expect(after.indexOf(sends[0] as string)).toBeLessThan(after.length - 1);
	},
});
