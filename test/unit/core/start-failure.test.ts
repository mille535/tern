import type { SessionEnd } from "@earendil-works/pi-durable";
import { describe, expect, it, vi } from "vitest";
import { lockDataDir } from "../../../src/core/lock.js";
import { lines, ternConfig } from "./start-helpers.js";

// A store whose `closed` the test settles, to drive a storage failure.
let fail: (end: SessionEnd) => void = () => {};
const close = vi.fn(async () => {});
let openError: unknown;
vi.mock("../../../src/core/durable.js", () => ({
	CONTEXT: {},
	openDurable: async () => {
		if (openError !== undefined) throw openError;
		return {
			// Start reads the day's spend (core/spend.ts); an empty store has none.
			harness: { snapshot: async () => undefined },
			closed: new Promise<SessionEnd>((resolve) => {
				fail = resolve;
			}),
			close,
		};
	},
}));
const { startTern } = await import("../../../src/core/start.js");

describe("startTern after a durable store failure", () => {
	it("logs it without the error, stops serving, releases the lock and exits 1", async () => {
		const config = await ternConfig();
		const log = lines();
		const tern = await startTern({ ...config, write: log.write });
		fail({ kind: "failed", error: new Error("sentinel-storage-detail") });
		expect(await tern.done).toBe(1);
		await expect(
			fetch(`http://127.0.0.1:${tern.healthPort}/healthz`),
		).rejects.toThrow();
		lockDataDir(config.dataDir).release();
		await tern.stop(); // a later stop does nothing
		expect(close).not.toHaveBeenCalled();
		expect(log.logged().map((l) => [l.level, l.msg])).toEqual([
			["info", "started"],
			["error", "durable store failed"],
		]);
		expect(JSON.stringify(log.logged())).not.toContain("sentinel");
	});

	it("exits 1 and still releases the lock when closing the store throws", async () => {
		const config = await ternConfig();
		const log = lines();
		const tern = await startTern({ ...config, write: log.write });
		close.mockRejectedValueOnce(new Error("sentinel-close-detail"));
		await tern.stop();
		expect(await tern.done).toBe(1);
		lockDataDir(config.dataDir).release();
		expect(log.logged().map((l) => [l.msg, l.error])).toEqual([
			["started", undefined],
			["stopping", undefined],
			["stop failed", "Error"],
		]);
	});

	it("logs only the name of an error that is not a lock or system error", async () => {
		const config = await ternConfig();
		const log = lines();
		openError = new TypeError("sentinel-stored-content");
		try {
			await expect(startTern({ ...config, write: log.write })).rejects.toBe(
				openError,
			);
		} finally {
			openError = undefined;
		}
		expect(log.logged()).toEqual([
			expect.objectContaining({
				level: "error",
				msg: "start failed",
				error: "TypeError",
			}),
		]);
		expect(JSON.stringify(log.logged())).not.toContain("sentinel");
		lockDataDir(config.dataDir).release();
	});

	it("ignores the store closing during stop", async () => {
		const config = await ternConfig();
		const log = lines();
		const tern = await startTern({ ...config, write: log.write });
		close.mockImplementationOnce(async () =>
			fail({ kind: "failed", error: "x" }),
		);
		await tern.stop();
		expect(await tern.done).toBe(0);
		expect(log.logged().map((l) => l.msg)).toEqual([
			"started",
			"stopping",
			"stopped",
		]);
	});
});
