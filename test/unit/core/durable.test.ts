import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	defineDoc,
	defineExtension,
	defineTask,
	type Report,
} from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { CONTEXT, openDurable } from "../../../src/core/durable.js";

const HOUR = 60 * 60 * 1000;

const Notes = defineDoc<{ items: string[] }>({
	kind: "tern.test-notes",
	version: 1,
	scope: "session",
	initial: () => ({ items: [] }),
	checkpointWhen: () => false,
});

// Sleeps an hour on the Harness clock, then completes: in-flight work across a restart.
const Nap = defineTask<null, { phase: "sleep" } | { phase: "wake" }, string>({
	name: "tern.test-nap",
	version: 1,
	initial: () => ({ phase: "sleep" }),
	phases: {
		sleep: (_task, runtime, context) =>
			runtime.commit(
				() => ({
					status: "sleeping",
					until: runtime.now() + HOUR,
					checkpoint: { phase: "wake" },
				}),
				context,
			),
		wake: (_task, runtime, context) =>
			runtime.commit(
				() => ({
					status: "terminal",
					outcome: { status: "completed", result: "woke" },
				}),
				context,
			),
	},
	abort: (_task, runtime, context) =>
		runtime.commit(
			() => ({ status: "terminal", outcome: { status: "aborted" } }),
			context,
		),
});
const NapExtension = defineExtension({ name: "tern-test", tasks: [Nap] });

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
function dbFile(): string {
	const dir = mkdtempSync(join(tmpdir(), "tern-durable-"));
	dirs.push(dir);
	return join(dir, "tern.db");
}

describe("openDurable", () => {
	it("keeps committed documents across close and reopen", async () => {
		const file = dbFile();
		const reports: Report[] = [];
		const first = await openDurable({
			file,
			extensions: [],
			onReport: (r) => reports.push(r),
		});
		await first.harness.commit(async (tx) => {
			(await tx.doc(Notes)).items.push("kept");
		}, CONTEXT);
		await first.close();
		expect((await first.closed).kind).toBe("closed");

		const second = await openDurable({
			file,
			extensions: [],
			onReport: (r) => reports.push(r),
		});
		expect(await second.harness.snapshot(Notes, CONTEXT)).toEqual({
			items: ["kept"],
		});
		await second.close();
		expect(reports).toEqual([]);
	});

	it("resumes a sleeping task after reopen, on the Harness clock", async () => {
		const file = dbFile();
		let clock = 1_000_000;
		const now = () => clock;
		const first = await openDurable({
			file,
			extensions: [NapExtension],
			onReport: () => {},
			now,
		});
		const root = await first.harness.root(CONTEXT);
		const taskId = await root.commit(
			(tx) =>
				tx.createTask(Nap, null, {
					ownership: { kind: "conversation" },
					conversationId: root.id,
				}),
			CONTEXT,
		);
		for (
			let i = 0;
			i < 100 &&
			(await first.harness.getTask(taskId, CONTEXT))?.state.status !==
				"sleeping";
			i++
		) {
			await new Promise((r) => setTimeout(r, 10));
		}
		expect((await first.harness.getTask(taskId, CONTEXT))?.state.status).toBe(
			"sleeping",
		);
		await first.close();

		clock += 2 * HOUR;
		const second = await openDurable({
			file,
			extensions: [NapExtension],
			onReport: () => {},
			now,
		});
		const settled = await second.harness.waitForTask(taskId, CONTEXT);
		expect(settled.state).toMatchObject({
			status: "terminal",
			outcome: { status: "completed", result: "woke" },
		});
		await second.close();
	});
});
