import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { expect } from "vitest";
import { CONTEXT } from "../../../src/core/durable.js";
import { live } from "../harness/read.js";
import { defineScenario } from "../harness/scenario.js";

// With no retry left, the cut-off run ends with a recorded reason and nothing
// is asked again (NFR-3).
export default defineScenario({
	name: "kill mid-generation without retries: the run ends interrupted",
	killAt: "generating",
	setup: ({ phase, checkpoint, marker }) => ({
		settings: { retry: { maxRetries: 0 } },
		responses: [
			async () => {
				if (phase === "child") await checkpoint("generating");
				marker("asked-again");
				return fauxAssistantMessage("never");
			},
		],
	}),
	start: async ({ root }) => {
		await root.submit({ type: "input", content: "hello" }, CONTEXT);
	},
	verify: async (env) => {
		await env.until(async () => (await live(env)).runFailure !== undefined);
		const state = await live(env);
		expect(state.run).toBeUndefined();
		expect(state.runFailure?.reason).toBe("interrupted");
		expect(env.markers()).toEqual([]);
	},
});
