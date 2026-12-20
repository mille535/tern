// Landlock spike (#3): runs the probe agent in a rootless container shaped like the
// production one and asserts what a confined tool can and cannot do.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { RunResult } from "../../src/sandbox/local/index.js";
import { ENV_ALLOWLIST, UDP_ABI } from "../../src/sandbox/local/landrun.js";
import { IMAGE } from "./probe/constants.js";

const SECRET = "sentinel-discord-token-6b1f";
const SECRET_IN_ENV = "sentinel-env-secret-93ac";
const DATA = "sentinel-state-17d2";

interface ChecksOutput {
	abi: number;
	unenforced: string[];
	agentReads: { data: string; secret: string };
	udpReceived: string[];
	results: Record<string, RunResult>;
	unconfined: Record<string, RunResult>;
}

const work = mkdtempSync(join(tmpdir(), "tern-sandbox-run-"));
const secretName = `tern-test-${process.pid}`;

function podmanRun(mode: string, extra: readonly string[] = []): unknown {
	const stdout = execFileSync(
		"podman",
		[
			"run",
			"--rm",
			"--network=none",
			"--read-only",
			"--cap-drop=ALL",
			"--security-opt=no-new-privileges",
			"--userns=keep-id:uid=10001,gid=10001",
			"--user=10001:10001",
			"--pids-limit=512",
			"--tmpfs=/tmp:size=64m,nosuid",
			`--volume=${join(work, "data")}:/data:Z`,
			`--volume=${join(work, "workspaces")}:/workspaces:Z`,
			`--volume=${join(work, "config")}:/config:ro,Z`,
			`--volume=${inject("probeDir")}:/probe:ro,z`,
			`--secret=${secretName},target=discord_token`,
			`--env=TERN_OPENROUTER_API_KEY=${SECRET_IN_ENV}`,
			"--env=TERN_DISCORD_TOKEN_FILE=/run/secrets/discord_token",
			...extra,
			// The image starts Tern; the probe replaces it.
			"--entrypoint=node",
			IMAGE,
			"/probe/test/sandbox/probe/agent.js",
			mode,
		],
		{ encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
	);
	return JSON.parse(stdout);
}

let out: ChecksOutput;
const result = (name: string): RunResult => {
	const r = out.results[name];
	if (r === undefined) throw new Error(`no result for ${name}`);
	return r;
};
const expectDenied = (name: string, message = /Permission denied/) => {
	const r = result(name);
	expect(r.code, `${name} should fail: ${JSON.stringify(r)}`).not.toBe(0);
	expect(r.stderr).toMatch(message);
};
// The same command run without the sandbox succeeds, so the denial is Landlock's.
const expectControlOk = (name: string) => {
	const r = out.unconfined[name];
	expect(r?.code, `unconfined ${name}: ${JSON.stringify(r)}`).toBe(0);
};
const expectOk = (name: string, stdout: string) => {
	const r = result(name);
	expect(r.code, `${name} should succeed: ${JSON.stringify(r)}`).toBe(0);
	expect(r.stdout.trim()).toBe(stdout);
};

beforeAll(() => {
	for (const dir of [
		"data",
		"config",
		"workspaces/assistant",
		"workspaces/researcher",
	]) {
		mkdirSync(join(work, dir), { recursive: true });
	}
	writeFileSync(join(work, "data/tern.db"), DATA);
	writeFileSync(join(work, "config/tern.yaml"), "version: 1\n");
	writeFileSync(join(work, "workspaces/researcher/notes.txt"), "private\n");
	writeFileSync(join(work, "discord_token"), SECRET);
	execFileSync(
		"podman",
		["secret", "create", secretName, join(work, "discord_token")],
		{
			stdio: "ignore",
		},
	);
	out = podmanRun("checks") as ChecksOutput;
});

afterAll(() => {
	execFileSync("podman", ["secret", "rm", secretName], { stdio: "ignore" });
	rmSync(work, { recursive: true, force: true });
});

describe("Landlock in a rootless container (question 1)", () => {
	it("is enforced, and the launcher reports the ABI", () => {
		expect(out.abi).toBeGreaterThanOrEqual(1);
		console.info(`Landlock ABI v${out.abi}`);
	});
});

describe("a confined tool (question 2)", () => {
	it("cannot read state, config, secrets or another workspace the agent can read", () => {
		expect(out.agentReads).toEqual({ data: DATA, secret: SECRET });
		for (const name of [
			"readData",
			"readConfig",
			"readSecret",
			"readOtherWorkspace",
		]) {
			expectDenied(name);
			expect(result(name).stdout).toBe("");
			expectControlOk(name);
		}
	});

	it("cannot write outside its workspace, and can write inside it", () => {
		for (const name of ["writeTmp", "writeData", "writeOtherWorkspace"]) {
			expectDenied(name);
			expectControlOk(name);
		}
		expectOk("writeWorkspace", "ok");
	});

	it("cannot read the agent's /proc/<pid>/environ, though /proc is granted", () => {
		expect(result("procSelf").code).toBe(0);
		expect(result("procSelf").stdout).toMatch(/^Name:/);
		expectDenied("procEnviron");
		expectControlOk("procEnviron");
		expect(out.unconfined.procEnviron?.stdout).toContain(SECRET_IN_ENV);
	});

	it("cannot read the memory of, or ptrace, a process outside the sandbox", () => {
		// The helper opted out of Yama, so only Landlock stands in the way.
		expectDenied("tracerEnviron");
		expectControlOk("tracerEnviron");
		expectDenied("tracerMem");
		expect(out.unconfined.tracerMem?.stdout.trim()).toBe("opened");
		expect(result("ptraceTracer").stdout.trim()).toBe(
			"-1 Operation not permitted",
		);
		expect(out.unconfined.ptraceTracer?.stdout.trim()).toBe("0 attached");
		// The agent itself is also shielded by Yama (ptrace_scope 1), confined or not.
		expectDenied("procMem");
		expect(result("ptraceAgent").stdout.trim()).toBe(
			"-1 Operation not permitted",
		);
	});

	it("cannot signal the agent", () => {
		expectDenied("signalAgent", /Operation not permitted/);
		expectControlOk("signalAgent");
	});

	it("can reach only the allowed TCP ports", () => {
		expectOk("curl", "agent-http-ok");
		expectDenied("tcpDenied");
		expectControlOk("tcpDenied");
	});

	// UDP rules need ABI 10 (#20): below it UDP is open and the sandbox says so.
	it("can send UDP only to allowed ports from ABI 10, and reports it below", () => {
		expect(result("udpAllowed").code).toBe(0);
		if (out.abi >= UDP_ABI) {
			expectDenied("udpDenied");
			expectControlOk("udpDenied");
			expect(out.udpReceived).toEqual(["allowed"]);
			expect(out.unenforced).toEqual([]);
		} else {
			expect(result("udpDenied").code).toBe(0);
			expect([...out.udpReceived].sort()).toEqual(["allowed", "denied"]);
			expect(out.unenforced).toContain("UDP ports (needs Landlock ABI v10)");
		}
	});
});

describe("the tool environment (SBX-3)", () => {
	it("holds only the allowlisted variables and no secret", () => {
		const env = result("env");
		expect(env.code).toBe(0);
		const names = env.stdout
			.trim()
			.split("\n")
			.map((line) => line.split("=")[0]);
		// bash adds PWD, SHLVL and _ itself; nothing comes from the agent.
		expect(names.sort()).toEqual(
			[...ENV_ALLOWLIST, "PWD", "SHLVL", "_"].sort(),
		);
		for (const r of Object.values(out.results)) {
			expect(r.stdout + r.stderr).not.toContain(SECRET_IN_ENV);
			expect(r.stdout + r.stderr).not.toContain(SECRET);
		}
	});
});

describe("normal tools (question 3)", () => {
	it.each([
		["bash", "5"],
		["git", "1"],
		["python", "42"],
		["ripgrep", "1"],
		["jq", "42"],
		["curl", "agent-http-ok"],
	])("%s works", (name, stdout) => {
		expectOk(name, stdout);
	});
});

describe("without Landlock (question 5)", () => {
	it("refuses to open the sandbox, so tools stay disabled (SBX-4)", () => {
		const refusal = podmanRun("refusal", [
			`--security-opt=seccomp=${inject("noLandlockSeccomp")}`,
		]);
		expect(refusal).toMatchObject({ refused: true });
		expect((refusal as { message: string }).message).toMatch(
			/Landlock is unavailable/,
		);
	});
});
