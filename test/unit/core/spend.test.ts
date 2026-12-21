import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONTEXT, openDurable } from "../../../src/core/durable.js";
import {
	type Attempt,
	dayOf,
	openSpend,
	RETENTION_DAYS,
	SpendDayDoc,
	SpendDoc,
} from "../../../src/core/spend.js";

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
const DAY = 24 * HOUR;

/** One attempt costing `usd`, with a few tokens. */
const spend = (usd: number, model = "cloud/big", failed = false): Attempt => ({
	model,
	failed,
	usage: {
		input: 10,
		output: 5,
		cacheRead: 2,
		cacheWrite: 1,
		totalTokens: 18,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: usd },
	},
});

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
		await ledger.add("assistant", spend(0.25));
		await ledger.add("researcher", spend(0.5));
		await ledger.add("assistant", spend(0));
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
		await ledger.add("assistant", spend(1));
		clock += 3 * HOUR; // 00:30 UTC the next day
		expect(ledger.today("assistant")).toEqual({ profile: 0, total: 0 });
		await ledger.add("assistant", spend(0.5));
		expect(await durable.harness.snapshot(SpendDoc, CONTEXT)).toEqual({
			day: "2026-12-21",
			total: 0.5,
			profiles: { assistant: 0.5 },
			charged: {},
			days: ["2026-12-20", "2026-12-21"],
		});
		await durable.close();
	});

	it("keeps each day's use per profile and model, failed attempts included", async () => {
		const durable = await open(dbFile());
		let clock = LATE - 2 * HOUR;
		const ledger = await openSpend(durable.harness, "UTC", () => clock);
		await ledger.add("assistant", spend(0.1, "cloud/big", true));
		await ledger.add("assistant", spend(0.2, "local/small"));
		await ledger.add("assistant", spend(0.3, "local/small"));
		clock += DAY;
		await ledger.add("researcher", spend(0.4));
		const day1 = await durable.harness.snapshot(
			SpendDayDoc,
			"2026-12-20",
			CONTEXT,
		);
		expect(day1?.total).toBeCloseTo(0.6, 12);
		expect(day1?.profiles.assistant?.models).toEqual({
			"cloud/big": {
				requests: 1,
				failed: 1,
				input: 10,
				output: 5,
				cacheRead: 2,
				cacheWrite: 1,
				usd: 0.1,
			},
			"local/small": {
				requests: 2,
				failed: 0,
				input: 20,
				output: 10,
				cacheRead: 4,
				cacheWrite: 2,
				usd: expect.closeTo(0.5, 12),
			},
		});
		expect(
			(await durable.harness.snapshot(SpendDayDoc, "2026-12-21", CONTEXT))
				?.profiles,
		).toEqual({
			researcher: {
				usd: 0.4,
				models: {
					"cloud/big": {
						requests: 1,
						failed: 0,
						input: 10,
						output: 5,
						cacheRead: 2,
						cacheWrite: 1,
						usd: 0.4,
					},
				},
			},
		});
		await durable.close();
	});

	it("records a free model's tokens even when it costs nothing, and a negative cost as 0", async () => {
		const durable = await open(dbFile());
		const ledger = await openSpend(durable.harness, "UTC", () => LATE);
		await ledger.add("assistant", spend(0, "local/small"));
		await ledger.add("assistant", spend(-1, "local/small"));
		expect(ledger.today("assistant")).toEqual({ profile: 0, total: 0 });
		const day = await durable.harness.snapshot(
			SpendDayDoc,
			"2026-12-20",
			CONTEXT,
		);
		expect(day?.profiles.assistant?.models["local/small"]).toMatchObject({
			requests: 2,
			input: 20,
			usd: 0,
		});
		await durable.close();
	});

	it(`retires day documents ${RETENTION_DAYS} days old, even across gaps`, async () => {
		const durable = await open(dbFile());
		let clock = LATE;
		const ledger = await openSpend(durable.harness, "UTC", () => clock);
		await ledger.add("assistant", spend(1)); // 2026-12-20
		clock += 10 * DAY;
		await ledger.add("assistant", spend(1)); // 2026-12-30
		clock = LATE + RETENTION_DAYS * DAY; // the first day is now just old enough to stay
		await ledger.add("assistant", spend(1));
		expect(
			(await durable.harness.snapshot(SpendDoc, CONTEXT))?.days,
		).toHaveLength(3);
		clock += 5 * DAY; // past it, but not past the second
		await ledger.add("assistant", spend(1));
		const { days } = (await durable.harness.snapshot(SpendDoc, CONTEXT)) ?? {
			days: [],
		};
		expect(days[0]).toBe("2026-12-30");
		expect(days).toHaveLength(3);
		expect(
			await durable.harness.snapshot(SpendDayDoc, "2026-12-20", CONTEXT),
		).toBeUndefined();
		expect(
			await durable.harness.snapshot(SpendDayDoc, "2026-12-30", CONTEXT),
		).toBeDefined();
		await durable.close();
	});

	it("remembers a free model that charged across a restart (#24)", async () => {
		const file = dbFile();
		const first = await open(file);
		const ledger = await openSpend(first.harness, "UTC", () => LATE);
		expect(ledger.charged("local/small")).toBe(false);
		await ledger.add("assistant", {
			...spend(0.002, "local/small"),
			charged: true,
		});
		await ledger.add("assistant", {
			...spend(0.002, "local/small"),
			charged: true,
		});
		expect(ledger.charged("local/small")).toBe(true);
		await first.close();
		const second = await open(file);
		const reopened = await openSpend(
			second.harness,
			"UTC",
			() => LATE + 3 * DAY,
		);
		expect(reopened.charged("local/small")).toBe(true);
		expect(reopened.charged("cloud/big")).toBe(false);
		expect((await second.harness.snapshot(SpendDoc, CONTEXT))?.charged).toEqual(
			{
				"local/small": "2026-12-20",
			},
		);
		await second.close();
	});
});
