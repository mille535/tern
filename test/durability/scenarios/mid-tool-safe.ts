import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { expect } from "vitest";
import { CONTEXT } from "../../../src/core/durable.js";
import { answered, messages } from "../harness/read.js";
import { defineScenario } from "../harness/scenario.js";

// A tool declared replay "safe" runs again after the kill and succeeds.
export default defineScenario({
	name: "kill mid-tool, replay safe: rerun to success",
	killAt: "tool-running",
	setup: ({ phase, checkpoint, marker }) => ({
		extensions: [
			defineExtension({
				name: "scenario-tools",
				tools: [
					defineTool({
						name: "read_clock",
						description: "Read a clock",
						parameters: { type: "object", properties: {} },
						replay: "safe",
						execute: async () => {
							marker("tool-run");
							await checkpoint("tool-running");
							return { output: [{ type: "text" as const, text: "12:00" }] };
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
						fauxAssistantMessage(fauxToolCall("read_clock", {}), {
							stopReason: "toolUse",
						}),
					]
				: [fauxAssistantMessage("It is noon.")],
	}),
	start: async ({ root }) => {
		await root.submit({ type: "input", content: "what time is it" }, CONTEXT);
	},
	verify: async (env) => {
		await env.until(() => answered(env, "It is noon."));
		expect(env.markers()).toEqual(["child:tool-run", "verify:tool-run"]);
		const result = (await messages(env)).find((m) => m.role === "toolResult");
		expect(result?.isError).toBeFalsy();
		expect(JSON.stringify(result?.content)).toContain("12:00");
	},
});
