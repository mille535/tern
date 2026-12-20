import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
	detectLandlock,
	openLocalSandbox,
	SandboxUnavailableError,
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
	it("fails closed on a Landlock ABI older than v10", async () => {
		await expect(
			openLocalSandbox(join(fixtures, "old-abi.sh"), policy),
		).rejects.toThrow(/ABI v9 cannot restrict UDP/);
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
