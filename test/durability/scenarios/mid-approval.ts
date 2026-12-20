import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { expect } from "vitest";
import { CONTEXT } from "../../../src/core/durable.js";
import {
	Approval,
	approvalsExtension,
} from "../../../src/extensions/approvals/index.js";
import { answered, live } from "../harness/read.js";
import { defineScenario } from "../harness/scenario.js";

// A call parked on tern.approval survives the kill: after reopening, the
// approval still releases it and it runs once.
export default defineScenario({
	name: "kill mid-approval: the parked call still runs once approved",
	killAt: "parked",
	setup: ({ phase, marker }) => ({
		extensions: [
			approvalsExtension({
				needsApproval: (call) => call.name === "deploy",
				expiryMs: 24 * 60 * 60_000,
			}),
			defineExtension({
				name: "scenario-tools",
				tools: [
					defineTool({
						name: "deploy",
						description: "Deploy",
						parameters: { type: "object", properties: {} },
						execute: async () => {
							marker("deployed");
							return { output: [{ type: "text" as const, text: "deployed" }] };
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
						fauxAssistantMessage(fauxToolCall("deploy", {}), {
							stopReason: "toolUse",
						}),
					]
				: [fauxAssistantMessage("Deployed.")],
	}),
	start: async (env) => {
		await env.root.submit({ type: "input", content: "deploy" }, CONTEXT);
		for (;;) {
			const slot = (await live(env)).tools?.[0];
			const task =
				slot?.taskId === undefined
					? undefined
					: await env.harness.getTask(slot.taskId, CONTEXT);
			if (task?.state.status === "sleeping") break;
			await new Promise((r) => setTimeout(r, 10));
		}
		await env.checkpoint("parked");
	},
	verify: async (env) => {
		let parked:
			| { taskId: Parameters<typeof env.harness.signal>[0]; key: string }
			| undefined;
		await env.until(async () => {
			const slot = (await live(env)).tools?.[0];
			if (slot?.taskId === undefined) return false;
			const state = (await env.harness.getTask(slot.taskId, CONTEXT))?.state;
			const key =
				state?.status === "sleeping"
					? state.signals?.find((s) => s.signal === Approval.name)?.key
					: undefined;
			if (key !== undefined) parked = { taskId: slot.taskId, key };
			return key !== undefined;
		});
		expect(env.markers()).toEqual([]);
		if (parked === undefined) throw new Error("no parked call");
		expect(
			await env.harness.signal(
				parked.taskId,
				Approval,
				parked.key,
				{ allow: true, by: "test" },
				CONTEXT,
			),
		).toBe("delivered");
		await env.until(() => answered(env, "Deployed."));
		expect(env.markers()).toEqual(["verify:deployed"]);
	},
});
