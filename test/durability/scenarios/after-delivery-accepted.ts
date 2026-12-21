import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { expect } from "vitest";
import { RoutesDoc } from "../../../src/chat/routes.js";
import { CONTEXT } from "../../../src/core/durable.js";
import { createLogger } from "../../../src/core/log.js";
import {
	deliverExtension,
	deliveries,
} from "../../../src/extensions/deliver/index.js";
import { live } from "../harness/read.js";
import { defineScenario } from "../harness/scenario.js";

// The platform accepted the answer but the kill comes before the task stored
// that: the rerun sends with the same key, so a platform that honours it
// (Discord's nonce) posts the answer once.
const KEY_PATTERN = /^tern\.deliver:\d+$/;
export default defineScenario({
	name: "kill after the platform accepted the answer: the rerun repeats its key",
	killAt: "accepted",
	setup: ({ phase, checkpoint, marker }) => {
		const registry = deliveries();
		registry.attach(async (_route, text, key) => {
			expect(text).toBe("The answer.");
			expect(key).toMatch(KEY_PATTERN);
			if (phase === "child") {
				marker(`accepted ${key}`);
				await checkpoint("accepted");
				return;
			}
			marker(`sent ${key}`);
		});
		return {
			extensions: [
				deliverExtension({
					deliveries: registry,
					log: createLogger("error", () => {}),
				}),
			],
			// Only the child asks the model; the answer is already stored when the
			// verifying process reopens.
			responses: phase === "child" ? [fauxAssistantMessage("The answer.")] : [],
		};
	},
	start: async (env) => {
		await env.harness.commit(async (tx) => {
			(await tx.doc(RoutesDoc)).routes["test:route"] = {
				conversation: env.root.id,
				profile: "assistant",
			};
		}, CONTEXT);
		await env.root.submit({ type: "input", content: "hi" }, CONTEXT);
	},
	verify: async (env) => {
		await env.until(
			async () =>
				env.markers().some((m) => m.startsWith("verify:sent")) &&
				(await live(env)).run === undefined,
		);
		const [accepted] = env.markers();
		const key = accepted?.replace("child:accepted ", "");
		expect(key).toMatch(KEY_PATTERN);
		expect(env.markers()).toEqual([
			`child:accepted ${key}`,
			`verify:sent ${key}`,
		]);
	},
});
