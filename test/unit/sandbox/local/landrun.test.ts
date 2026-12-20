import { describe, expect, it } from "vitest";
import {
	ENV_ALLOWLIST,
	type LocalPolicy,
	landrunArgs,
	toolEnv,
} from "../../../../src/sandbox/local/landrun.js";

const policy: LocalPolicy = {
	workspace: "/workspaces/assistant",
	tcpPorts: [80, 443],
	udpPorts: [53],
};

describe("landrunArgs", () => {
	it("grants system paths, the workspace, ports and the env allowlist", () => {
		expect(landrunArgs(policy, ["bash", "-c", "true"])).toEqual([
			"--rox",
			"/usr",
			"--ro",
			"/etc",
			"--ro",
			"/proc",
			"--ro",
			"/dev",
			"--rw",
			"/dev/null",
			"--rwx",
			"/workspaces/assistant",
			"--connect-tcp",
			"80",
			"--connect-tcp",
			"443",
			"--connect-udp",
			"53",
			"--env",
			"PATH",
			"--env",
			"HOME",
			"--env",
			"LANG",
			"--env",
			"TERM",
			"--env",
			"TZ",
			"--",
			"bash",
			"-c",
			"true",
		]);
	});

	it("omits network grants when no ports are allowed", () => {
		const args = landrunArgs({ ...policy, tcpPorts: [], udpPorts: [] }, ["x"]);
		expect(args).not.toContain("--connect-tcp");
		expect(args).not.toContain("--connect-udp");
	});

	it("never weakens the sandbox", () => {
		const args = landrunArgs(policy, ["x"]);
		expect(args.filter((a) => /best-effort|unrestricted/.test(a))).toEqual([]);
	});

	it("keeps the command after the separator, even if it looks like a flag", () => {
		const args = landrunArgs(policy, ["--unrestricted-filesystem"]);
		expect(args.slice(-2)).toEqual(["--", "--unrestricted-filesystem"]);
	});

	it.each([
		["relative", "workspaces/a"],
		["root", "/"],
		["trailing slash", "/workspaces/a/"],
		["dot-dot", "/workspaces/a/../b"],
		["double slash", "/workspaces//a"],
		["empty", ""],
	])("rejects a %s workspace", (_label, workspace) => {
		expect(() => landrunArgs({ ...policy, workspace }, ["x"])).toThrow(
			/workspace/,
		);
	});

	it.each([0, -1, 65536, 1.5, Number.NaN])("rejects port %s", (port) => {
		expect(() => landrunArgs({ ...policy, tcpPorts: [port] }, ["x"])).toThrow(
			/TCP port/,
		);
		expect(() => landrunArgs({ ...policy, udpPorts: [port] }, ["x"])).toThrow(
			/UDP port/,
		);
	});

	it("rejects an empty command", () => {
		expect(() => landrunArgs(policy, [])).toThrow(/empty/);
	});
});

describe("toolEnv", () => {
	it("holds exactly the allowlisted names", () => {
		expect(Object.keys(toolEnv(policy)).sort()).toEqual(
			[...ENV_ALLOWLIST].sort(),
		);
	});

	it("puts HOME in the workspace and defaults TZ to UTC", () => {
		expect(toolEnv(policy)).toMatchObject({
			HOME: "/workspaces/assistant",
			TZ: "UTC",
		});
		expect(toolEnv({ ...policy, timeZone: "Europe/Berlin" }).TZ).toBe(
			"Europe/Berlin",
		);
	});
});
