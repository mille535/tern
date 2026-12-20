// Start, stop and restart the built `tern start` as a child process (NFR-1, NFR-3).
import { type ChildProcess, spawn } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineDoc } from "@earendil-works/pi-durable";
import { afterAll, describe, expect, it } from "vitest";
import { CONTEXT, openDurable } from "../../src/core/durable.js";
import { freePort } from "../unit/core/start-helpers.js";

const BIN = join(import.meta.dirname, "../../dist/bin/tern.js");
const work = mkdtempSync(join(tmpdir(), "tern-lifecycle-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const Notes = defineDoc<{ items: string[] }>({
	kind: "tern.test-notes",
	version: 1,
	scope: "session",
	initial: () => ({ items: [] }),
	checkpointWhen: () => false,
});

interface Run {
	readonly child: ChildProcess;
	readonly exit: Promise<{
		code: number | null;
		signal: NodeJS.Signals | null;
	}>;
	stdout(): string;
	stderr(): string;
}

async function instance(name: string): Promise<{ dir: string; port: number }> {
	const dir = join(work, name);
	mkdirSync(join(dir, "profiles"), { recursive: true });
	const port = await freePort();
	writeFileSync(
		join(dir, "tern.yaml"),
		`version: 1
instance:
  dataDir: data
  healthPort: ${port}
providers:
  openrouter:
    type: openrouter
defaults:
  profile: assistant
  model: openrouter/openrouter/auto
  sideModel: openrouter/openrouter/auto
`,
	);
	writeFileSync(
		join(dir, "profiles/assistant.yaml"),
		"name: assistant\ndescription: test\npersona: test\nmodel:\n  primary: default\n",
	);
	return { dir, port };
}

function run(dir: string): Run {
	let out = "";
	let err = "";
	const child = spawn(
		process.execPath,
		[BIN, "start", "--config", join(dir, "tern.yaml")],
		{
			env: {
				PATH: process.env.PATH,
				TERN_OPENROUTER_API_KEY: "sentinel-lifecycle-key",
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	child.stdout?.on("data", (d) => {
		out += d;
	});
	child.stderr?.on("data", (d) => {
		err += d;
	});
	const exit = new Promise<{
		code: number | null;
		signal: NodeJS.Signals | null;
	}>((resolve) =>
		child.on("exit", (code, signal) => resolve({ code, signal })),
	);
	return { child, exit, stdout: () => out, stderr: () => err };
}

/** Milliseconds from spawn until /readyz answers 200. */
async function untilReady(port: number, since: number): Promise<number> {
	for (let i = 0; i < 300; i++) {
		try {
			if ((await fetch(`http://127.0.0.1:${port}/readyz`)).status === 200) {
				return performance.now() - since;
			}
		} catch {}
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error("tern never became ready");
}

function logLines(run: Run): Record<string, unknown>[] {
	return run
		.stdout()
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("tern start lifecycle", () => {
	it("keeps state across start, stop and restart, and logs only JSON", async () => {
		const { dir, port } = await instance("restart");
		const dataDir = join(dir, "data");
		mkdirSync(dataDir);
		const seed = await openDurable({
			file: join(dataDir, "tern.db"),
			extensions: [],
			onReport: () => {},
		});
		await seed.harness.commit(async (tx) => {
			(await tx.doc(Notes)).items.push("before");
		}, CONTEXT);
		await seed.close();

		for (let round = 0; round < 2; round++) {
			const tern = run(dir);
			await untilReady(port, performance.now());
			tern.child.kill("SIGTERM");
			expect(await tern.exit).toEqual({ code: 0, signal: null });
			expect(tern.stderr()).toBe("");
			expect(logLines(tern).map((l) => l.msg)).toEqual(
				expect.arrayContaining(["started", "stopping", "stopped"]),
			);
			expect(tern.stdout()).not.toContain("sentinel");
		}

		const reopened = await openDurable({
			file: join(dataDir, "tern.db"),
			extensions: [],
			onReport: () => {},
		});
		expect(await reopened.harness.snapshot(Notes, CONTEXT)).toEqual({
			items: ["before"],
		});
		await reopened.close();
	});

	it("refuses a second instance on the same data dir with a clear error", async () => {
		const { dir, port } = await instance("second");
		const first = run(dir);
		await untilReady(port, performance.now());
		const second = run(dir);
		expect(await second.exit).toEqual({ code: 1, signal: null });
		expect(logLines(second)).toContainEqual(
			expect.objectContaining({
				level: "error",
				msg: "start failed",
				error: `another Tern process holds ${join(dir, "data")} (lock ${join(dir, "data", "tern.lock")})`,
			}),
		);
		expect((await fetch(`http://127.0.0.1:${port}/readyz`)).status).toBe(200);
		first.child.kill("SIGTERM");
		expect(await first.exit).toEqual({ code: 0, signal: null });
	});

	it("starts again after kill -9: the lock is never stale", async () => {
		const { dir, port } = await instance("kill");
		const first = run(dir);
		await untilReady(port, performance.now());
		first.child.kill("SIGKILL");
		expect((await first.exit).signal).toBe("SIGKILL");
		const second = run(dir);
		await untilReady(port, performance.now());
		second.child.kill("SIGTERM");
		expect(await second.exit).toEqual({ code: 0, signal: null });
	});

	it("cold-starts in under 5 s and idles under 200 MB (NFR-1)", async () => {
		const { dir, port } = await instance("nfr1");
		const since = performance.now();
		const tern = run(dir);
		const coldStartMs = await untilReady(port, since);
		await new Promise((r) => setTimeout(r, 2_000));
		const status = readFileSync(`/proc/${tern.child.pid}/status`, "utf8");
		const rssMb = Number(/^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1]) / 1024;
		console.log(
			`NFR-1: cold start ${Math.round(coldStartMs)} ms (spawn to /readyz 200), idle RSS ${rssMb.toFixed(1)} MB`,
		);
		tern.child.kill("SIGTERM");
		expect(await tern.exit).toEqual({ code: 0, signal: null });
		expect(coldStartMs).toBeLessThan(5_000);
		expect(rssMb).toBeGreaterThan(0);
		expect(rssMb).toBeLessThan(200);
	});
});
