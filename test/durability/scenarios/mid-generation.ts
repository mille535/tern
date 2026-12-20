import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { expect } from "vitest";
import { CONTEXT } from "../../../src/core/durable.js";
import { answered, live } from "../harness/read.js";
import { defineScenario } from "../harness/scenario.js";

// The request in flight at the kill is a failed attempt; after the retry
// backoff the next attempt answers.
export default defineScenario({
	name: "kill mid-generation: the next attempt answers",
	killAt: "generating",
	setup: ({ phase, checkpoint }) => ({
		responses:
			phase === "child"
				? [
						async () => {
							await checkpoint("generating");
							return fauxAssistantMessage("never");
						},
					]
				: [fauxAssistantMessage("Resumed answer.")],
	}),
	start: async ({ root }) => {
		await root.submit({ type: "input", content: "hello" }, CONTEXT);
	},
	verify: async (env) => {
		await env.until(() => answered(env, "Resumed answer."));
		expect((await live(env)).runFailure).toBeUndefined();
	},
});
