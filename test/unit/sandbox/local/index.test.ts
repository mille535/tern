import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
	detectLandlock,
	openLocalSandbox,
	SandboxUnavailableError,
	unenforcedOn,
} from "../../../../src/sandbox/local/index.js";

const fixtures = join(import.meta.dirname, "fixtures");
const workspace = mkdtempSync(join(tmpdir(), "tern-ws-"));
const policy = { workspace, tcpPorts: [443], udpPorts: [53] };

afterAll(() => rmSync(workspace, { recursive: true, force: true }));

describe("detectLandlock", () => {
	it("reports the ABI the launcher detected", async () => {
		const status = await detectLandlock(join(fixtures, "echo-launcher.sh"));
		expect(status).toMatchObject({ available: true, abi: 11 });
	});

	it("reports unavailable when the launcher refuses", async () => {
		const status = await detectLandlock(join(fixtures, "no-landlock.sh"));
		expect(status.available).toBe(false);
		expect(status.detail).toMatch(/not supported/);
	});

	it("reports unavailable when the launcher is missing", async () => {
		const status = await detectLandlock(join(fixtures, "missing"));
		expect(status.available).toBe(false);
		expect(status.detail).toMatch(/cannot start launcher/);
	});
});

describe("openLocalSandbox", () => {
	it("fails closed on a Landlock ABI older than v6", async () => {
		await expect(
			openLocalSandbox(join(fixtures, "old-abi.sh"), policy),
		).rejects.toThrow(
			new SandboxUnavailableError(
				"Landlock ABI v5 cannot keep tools from signalling the agent (needs v6), so shell and file tools are disabled",
			),
		);
	});

	it("opens on ABI 8, reporting UDP and pathname sockets as unenforced", async () => {
		const sandbox = await openLocalSandbox(
			join(fixtures, "abi8-launcher.sh"),
			policy,
		);
		expect(sandbox.abi).toBe(8);
		expect(sandbox.unenforced).toEqual([
			"pathname UNIX socket connections (needs Landlock ABI v9)",
			"UDP ports (needs Landlock ABI v10)",
		]);
		const result = await sandbox.run(["true"]);
		expect(result.stdout).toContain("ARG:--connect-tcp\nARG:443\n");
		expect(result.stdout).not.toContain("--connect-udp");
	});

	it("fails closed without Landlock", async () => {
		await expect(
			openLocalSandbox(join(fixtures, "no-landlock.sh"), policy),
		).rejects.toBeInstanceOf(SandboxUnavailableError);
	});

	it("runs through the launcher in the workspace with only the allowlisted env", async () => {
		process.env.TERN_DISCORD_TOKEN = "sentinel-unit-secret";
		try {
			const sandbox = await openLocalSandbox(
				join(fixtures, "echo-launcher.sh"),
				policy,
			);
			const result = await sandbox.run(["bash", "-c", "true"]);
			expect(result.code).toBe(0);
			expect(sandbox.unenforced).toEqual([]);
			expect(result.stdout).toContain("ARG:--connect-udp\nARG:53\n");
			expect(result.stdout).toContain(`ARG:--rwx\nARG:${workspace}\n`);
			expect(result.stdout).toContain("ARG:--\nARG:bash\nARG:-c\nARG:true\n");
			expect(result.stdout).toContain(`ENV:HOME=${workspace}\n`);
			expect(result.stdout).toContain(`PWD:${workspace}\n`);
			expect(result.stdout).not.toContain("TERN_");
			expect(result.stdout).not.toContain("sentinel-unit-secret");
		} finally {
			delete process.env.TERN_DISCORD_TOKEN;
		}
	});
});

describe("unenforcedOn", () => {
	it.each([
		[
			6,
			[
				"pathname UNIX socket connections (needs Landlock ABI v9)",
				"UDP ports (needs Landlock ABI v10)",
			],
		],
		[9, ["UDP ports (needs Landlock ABI v10)"]],
		[10, []],
		[11, []],
	])("ABI %i → %j", (abi, gaps) => {
		expect(unenforcedOn(abi)).toEqual(gaps);
	});
});
