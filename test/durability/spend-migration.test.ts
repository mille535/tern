// tern.spend v1 → v2 (#24): today's spend survives the upgrade and budgets
// still read it. v1 is written by its own definition, then the store reopens
// under the current one.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineDoc } from "@earendil-works/pi-durable";
import { afterEach, expect, it } from "vitest";
import { CONTEXT, openDurable } from "../../src/core/durable.js";
import {
	dayOf,
	openSpend,
	SpendDayDoc,
	SpendDoc,
} from "../../src/core/spend.js";

const SpendV1 = defineDoc<{
	day: string;
	total: number;
	profiles: Record<string, number>;
}>({
	kind: "tern.spend",
	version: 1,
	scope: "session",
	initial: () => ({ day: "", total: 0, profiles: {} }),
	checkpointWhen: () => true,
});

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

it("migrates a v1 tern.spend without losing today's spend", async () => {
	const dir = mkdtempSync(join(tmpdir(), "tern-spend-v1-"));
	dirs.push(dir);
	const file = join(dir, "tern.db");
	const now = Date.UTC(2026, 11, 20, 12);
	const today = dayOf(now, "UTC");

	const v1 = await openDurable({ file, extensions: [], onReport: () => {} });
	await v1.harness.commit(async (tx) => {
		const doc = await tx.doc(SpendV1);
		doc.day = today;
		doc.total = 4.5;
		doc.profiles = { assistant: 1.25, researcher: 3.25 };
	}, CONTEXT);
	await v1.close();

	const v2 = await openDurable({ file, extensions: [], onReport: () => {} });
	expect(await v2.harness.snapshot(SpendDoc, CONTEXT)).toEqual({
		day: today,
		total: 4.5,
		profiles: { assistant: 1.25, researcher: 3.25 },
		charged: {},
		days: [],
	});
	const ledger = await openSpend(v2.harness, "UTC", () => now);
	expect(ledger.today("assistant")).toEqual({ profile: 1.25, total: 4.5 });
	await ledger.add("assistant", {
		model: "cloud/big",
		failed: false,
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
		},
	});
	expect(ledger.today("assistant")).toEqual({ profile: 1.5, total: 4.75 });
	// History starts at the upgrade: today's day document holds what came after it.
	expect((await v2.harness.snapshot(SpendDoc, CONTEXT))?.days).toEqual([today]);
	expect((await v2.harness.snapshot(SpendDayDoc, today, CONTEXT))?.total).toBe(
		0.25,
	);
	await v2.close();
});
