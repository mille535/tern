// `tern usage` text for the cases the e2e test does not reach.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageDoc } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { CONTEXT, openDurable } from "../../../src/core/durable.js";
import { openSpend } from "../../../src/core/spend.js";
import { usageReport } from "../../../src/core/usage.js";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
async function store() {
	const dir = mkdtempSync(join(tmpdir(), "tern-usage-unit-"));
	dirs.push(dir);
	return openDurable({
		file: join(dir, "tern.db"),
		extensions: [],
		onReport: () => {},
	});
}

const usage = (usd: number) => ({
	input: 100,
	output: 10,
	cacheRead: 50,
	cacheWrite: 5,
	totalTokens: 165,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: usd },
});

describe("usageReport", () => {
	it("lists tool costs and says when a conversation used nothing", async () => {
		const durable = await store();
		const { harness } = durable;
		const root = await harness.root(CONTEXT);
		expect(
			await usageReport(harness, {
				kind: "conversation",
				conversation: root.id,
			}),
		).toBe(
			`Conversation ${root.id}\n  nothing used yet\nTotal $0.0000\nAttempts that failed before a fallback answered are not included; see tern usage --profile.\n`,
		);
		await harness.commit(async (tx) => {
			const doc = await tx.doc(UsageDoc, root.id);
			doc.models["cloud/big"] = usage(0.5);
			doc.tools.web_search = usage(0.01);
		}, CONTEXT);
		expect(
			await usageReport(harness, {
				kind: "conversation",
				conversation: root.id,
			}),
		).toContain(
			"  cloud/big: 100 in, 10 out, 50 cache read, 5 cache write, $0.5000\n  tool web_search: $0.0100\nTotal $0.5100\n",
		);
		await durable.close();
	});

	it("shows failed attempts, keeps to the range, and says when a profile has nothing", async () => {
		const durable = await store();
		const { harness } = durable;
		let clock = Date.UTC(2026, 11, 1, 12);
		const ledger = await openSpend(harness, "UTC", () => clock);
		await ledger.add("assistant", {
			model: "cloud/big",
			usage: usage(1),
			failed: true,
		});
		clock = Date.UTC(2026, 11, 3, 12);
		await ledger.add("assistant", {
			model: "cloud/big",
			usage: usage(0.25),
			failed: false,
		});
		const range = { since: "2026-12-02", until: "2026-12-03" };
		expect(
			await usageReport(harness, {
				kind: "profile",
				profile: "assistant",
				...range,
			}),
		).toBe(
			[
				"Profile assistant, 2026-12-02 to 2026-12-03",
				"  2026-12-03  $0.2500",
				"    cloud/big: 1 requests, 100 in, 10 out, 50 cache read, 5 cache write, $0.2500",
				"Total",
				"    cloud/big: 1 requests, 100 in, 10 out, 50 cache read, 5 cache write, $0.2500",
				"Total $0.2500",
				"",
			].join("\n"),
		);
		expect(
			await usageReport(harness, {
				kind: "profile",
				profile: "assistant",
				since: "2026-12-01",
				until: "2026-12-01",
			}),
		).toContain("cloud/big: 1 requests (1 failed), 100 in");
		expect(
			await usageReport(harness, {
				kind: "profile",
				profile: "researcher",
				...range,
			}),
		).toBe(
			"Profile researcher, 2026-12-02 to 2026-12-03\n  nothing recorded\nTotal $0.0000\n",
		);
		expect(
			await usageReport(harness, {
				kind: "days",
				since: "2027-01-01",
				until: "2027-01-07",
			}),
		).toBe(
			"Spend from 2027-01-01 to 2027-01-07\n  nothing recorded\nTotal $0.0000\n",
		);
		await durable.close();
	});
});
