import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONTEXT, openDurable } from "../../../src/core/durable.js";
import { dayOf, openSpend, SpendDoc } from "../../../src/core/spend.js";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
function dbFile(): string {
	const dir = mkdtempSync(join(tmpdir(), "tern-spend-"));
	dirs.push(dir);
	return join(dir, "tern.db");
}
const open = (file: string) =>
	openDurable({ file, extensions: [], onReport: () => {} });

// 2026-12-20 23:30 UTC is already 2026-12-21 in Auckland.
const LATE = Date.UTC(2026, 11, 20, 23, 30);
const HOUR = 60 * 60 * 1000;

describe("dayOf", () => {
	it("uses the instance time zone", () => {
		expect(dayOf(LATE, "UTC")).toBe("2026-12-20");
		expect(dayOf(LATE, "Pacific/Auckland")).toBe("2026-12-21");
	});
});

describe("openSpend", () => {
	it("adds per profile and in total, and keeps the day's spend across a restart", async () => {
		const file = dbFile();
		const first = await open(file);
		const ledger = await openSpend(first.harness, "UTC", () => LATE);
		await ledger.add("assistant", 0.25);
		await ledger.add("researcher", 0.5);
		await ledger.add("assistant", 0);
		expect(ledger.today("assistant")).toEqual({ profile: 0.25, total: 0.75 });
		await first.close();

		const second = await open(file);
		const reopened = await openSpend(
			second.harness,
			"UTC",
			() => LATE + HOUR / 4,
		);
		expect(reopened.today("assistant")).toEqual({ profile: 0.25, total: 0.75 });
		expect(reopened.today("other")).toEqual({ profile: 0, total: 0.75 });
		await second.close();
	});

	it("starts each day at zero, in the instance time zone", async () => {
		const durable = await open(dbFile());
		let clock = LATE - 2 * HOUR; // 21:30 UTC
		const ledger = await openSpend(durable.harness, "UTC", () => clock);
		await ledger.add("assistant", 1);
		clock += 3 * HOUR; // 00:30 UTC the next day
		expect(ledger.today("assistant")).toEqual({ profile: 0, total: 0 });
		await ledger.add("assistant", 0.5);
		expect(await durable.harness.snapshot(SpendDoc, CONTEXT)).toEqual({
			day: "2026-12-21",
			total: 0.5,
			profiles: { assistant: 0.5 },
		});
		await durable.close();
	});
});
