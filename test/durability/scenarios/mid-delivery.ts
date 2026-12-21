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

// The answer is committed and its tern.deliver task is sending when the kill
// comes, before the platform took it: after reopening the task runs again and
// the answer is delivered once.
const KEY_PATTERN = /^tern\.deliver:\d+$/;
export default defineScenario({
	name: "kill after the answer, before delivery: delivered once after reopening",
	killAt: "delivering",
	setup: ({ phase, checkpoint, marker }) => {
		const registry = deliveries();
		registry.attach(async (_route, text, key) => {
			expect(text).toBe("The answer.");
			expect(key).toMatch(KEY_PATTERN);
			if (phase === "child") {
				marker("send-started");
				await checkpoint("delivering");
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
		expect(env.markers()).toEqual([
			"child:send-started",
			expect.stringMatching(/^verify:sent tern\.deliver:\d+$/),
		]);
	},
});
