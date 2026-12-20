import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { CompactionEntry } from "@earendil-works/pi-durable";
import { expect } from "vitest";
import { CONTEXT } from "../../../src/core/durable.js";
import { answered, live } from "../harness/read.js";
import { defineScenario } from "../harness/scenario.js";

// A compaction cut off mid-summary finishes after reopening, and the
// conversation still answers.
export default defineScenario({
	name: "kill mid-compaction: the summary is written, the conversation answers",
	killAt: "compacting",
	setup: ({ phase, checkpoint }) => ({
		settings: { compaction: { keepRecentTokens: 1 } },
		responses: [
			...(phase === "child" ? [fauxAssistantMessage("First answer.")] : []),
			async () => {
				await checkpoint("compacting");
				return fauxAssistantMessage("Summary: the user said hello.");
			},
			fauxAssistantMessage("After compaction."),
		],
	}),
	start: async ({ root }) => {
		const first = await root.submit(
			{ type: "input", content: "hello" },
			CONTEXT,
		);
		await first.wait(CONTEXT);
		await root.compact(undefined, CONTEXT);
	},
	verify: async (env) => {
		const compacted = async () => {
			const entries = (
				await env.root.entries({ order: "ascending" }, 100, undefined, CONTEXT)
			).items;
			return entries.some((e) => CompactionEntry.is(e));
		};
		await env.until(
			async () =>
				(await compacted()) && (await live(env)).compactions === undefined,
		);
		expect((await live(env)).compactionFailure).toBeUndefined();
		await env.root.submit({ type: "input", content: "still there?" }, CONTEXT);
		await env.until(() => answered(env, "After compaction."));
	},
});
