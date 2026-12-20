import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { expect } from "vitest";
import { CONTEXT } from "../../../src/core/durable.js";
import { answered, messages } from "../harness/read.js";
import { defineScenario } from "../harness/scenario.js";

// A tool with the default replay ("unsafe") is not run again: the model gets an
// interrupted error result and answers.
export default defineScenario({
	name: "kill mid-tool, replay unsafe: not rerun, the model is told",
	killAt: "tool-running",
	setup: ({ phase, checkpoint, marker }) => ({
		extensions: [
			defineExtension({
				name: "scenario-tools",
				tools: [
					defineTool({
						name: "charge_card",
						description: "Charge a card",
						parameters: { type: "object", properties: {} },
						execute: async () => {
							marker("tool-run");
							await checkpoint("tool-running");
							return { output: [{ type: "text" as const, text: "charged" }] };
						},
					}),
				],
			}),
		],
		// Each process has its own faux queue: the child asks for the call, the
		// reopened process gives the answer after it.
		responses:
			phase === "child"
				? [
						fauxAssistantMessage(fauxToolCall("charge_card", {}), {
							stopReason: "toolUse",
						}),
					]
				: [fauxAssistantMessage("The charge was interrupted.")],
	}),
	start: async ({ root }) => {
		await root.submit({ type: "input", content: "charge it" }, CONTEXT);
	},
	verify: async (env) => {
		await env.until(() => answered(env, "The charge was interrupted."));
		expect(env.markers()).toEqual(["child:tool-run"]);
		const result = (await messages(env)).find((m) => m.role === "toolResult");
		expect(result?.isError).toBe(true);
		expect(JSON.stringify(result?.content)).toContain("interrupted");
	},
});
