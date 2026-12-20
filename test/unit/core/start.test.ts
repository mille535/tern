import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineDoc, type Report } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { ConfigError } from "../../../src/core/config/index.js";
import { CONTEXT } from "../../../src/core/durable.js";
import { startHealth } from "../../../src/core/health.js";
import { DataDirLockedError, lockDataDir } from "../../../src/core/lock.js";
import { reportFields, startTern } from "../../../src/core/start.js";
import { lines, ternConfig } from "./start-helpers.js";

const Notes = defineDoc<{ items: string[] }>({
	kind: "tern.test-notes",
	version: 1,
	scope: "session",
	initial: () => ({ items: [] }),
	checkpointWhen: () => false,
});

const status = async (port: number, path: string) =>
	(await fetch(`http://127.0.0.1:${port}${path}`)).status;

describe("startTern", () => {
	it("starts ready, stops cleanly and keeps state across a restart", async () => {
		const config = await ternConfig();
		const log = lines();
		const first = await startTern({ ...config, write: log.write });
		expect(await status(first.healthPort, "/healthz")).toBe(200);
		expect(await status(first.healthPort, "/readyz")).toBe(200);
		await first.durable.harness.commit(async (tx) => {
			(await tx.doc(Notes)).items.push("kept");
		}, CONTEXT);

		await Promise.all([first.stop(), first.stop()]);
		expect(await first.done).toBe(0);
		await expect(status(first.healthPort, "/healthz")).rejects.toThrow();
		lockDataDir(config.dataDir).release(); // the lock was released

		const started = log.logged().find((l) => l.msg === "started");
		expect(started).toMatchObject({
			level: "info",
			dataDir: config.dataDir,
			healthPort: first.healthPort,
		});
		expect(started?.coldStartMs).toEqual(expect.any(Number));
		expect(log.logged().map((l) => l.msg)).toEqual([
			"started",
			"stopping",
			"stopped",
		]);

		const second = await startTern({ ...config, write: () => {} });
		expect(await second.durable.harness.snapshot(Notes, CONTEXT)).toEqual({
			items: ["kept"],
		});
		await second.stop();
	});

	it("refuses a second instance on the same data dir and leaves the first running", async () => {
		const config = await ternConfig();
		const first = await startTern({ ...config, write: () => {} });
		const log = lines();
		await expect(
			startTern({ ...config, write: log.write }),
		).rejects.toBeInstanceOf(DataDirLockedError);
		expect(log.logged()).toEqual([
			expect.objectContaining({
				level: "error",
				msg: "start failed",
				error: `another Tern process holds ${config.dataDir} (lock ${config.dataDir}/tern.lock)`,
			}),
		]);
		expect(await status(first.healthPort, "/readyz")).toBe(200);
		await first.stop();
	});

	it("releases the lock when the health port is taken", async () => {
		const config = await ternConfig();
		const blocker = await startHealth(config.port, {
			healthy: () => true,
			ready: () => true,
		});
		try {
			const log = lines();
			await expect(startTern({ ...config, write: log.write })).rejects.toThrow(
				/EADDRINUSE/,
			);
			expect(log.logged()).toEqual([
				expect.objectContaining({ msg: "start failed", code: "EADDRINUSE" }),
			]);
			lockDataDir(config.dataDir).release();
		} finally {
			await blocker.close();
		}
	});

	it("releases the lock and health port when the store cannot open", async () => {
		const config = await ternConfig();
		mkdirSync(config.dataDir);
		writeFileSync(
			join(config.dataDir, "tern.db"),
			"not a database, long enough to be read as one",
		);
		await expect(startTern({ ...config, write: () => {} })).rejects.toThrow();
		lockDataDir(config.dataDir).release();
		const blocker = await startHealth(config.port, {
			healthy: () => true,
			ready: () => true,
		});
		await blocker.close();
	});

	it("throws ConfigError before logging or touching the data dir", async () => {
		const config = await ternConfig();
		const log = lines();
		await expect(
			startTern({ ...config, env: {}, write: log.write }),
		).rejects.toBeInstanceOf(ConfigError);
		expect(log.logged()).toEqual([]);
	});
});

describe("reportFields", () => {
	const SENTINEL = "sentinel-report-payload";
	it.each<[Report, Record<string, unknown>]>([
		[
			{ kind: "storage_failed", error: new Error(SENTINEL) },
			{ kind: "storage_failed" },
		],
		[
			{
				kind: "task_faulted",
				task: { id: "t1", kind: "tern.x", conversationId: "c1" } as never,
				extension: "ext",
				reason: "threw",
				error: SENTINEL,
			},
			{ kind: "task_faulted", reason: "threw", extension: "ext", task: "t1" },
		],
		[
			{ kind: "host_error", callback: "now", error: { message: SENTINEL } },
			{ kind: "host_error", callback: "now" },
		],
	])("logs only kind and IDs for %j", (report, fields) => {
		const out = reportFields(report);
		expect(
			Object.fromEntries(
				Object.entries(out).filter(([, v]) => v !== undefined),
			),
		).toEqual(fields);
		expect(JSON.stringify(out)).not.toContain(SENTINEL);
	});
});
