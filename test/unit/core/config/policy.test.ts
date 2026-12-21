import { describe, expect, it } from "vitest";
import {
	compilePolicy,
	type Decision,
	PolicyError,
	policySubject,
} from "../../../../src/core/config/policy.js";
import type { ToolPolicy } from "../../../../src/core/config/schema.js";

// The assistant profile's policy from config/profiles/assistant.yaml, plus families.
const tools: Record<string, ToolPolicy> = {
	read: "allow",
	cron_manage: "approve",
	memory: "deny",
	bash: {
		default: "allow",
		approve: ["git\\s+push", "curl[^|]*\\|\\s*(ba)?sh", "\\brm\\s+-[a-z]*r"],
		deny: ["\\bsudo\\b"],
	},
	web_fetch: {
		default: "allow",
		approve: ['"url":"http://'],
		deny: ["169\\.254\\.169\\.254"],
	},
	"task_*": "allow",
	"task_comp*": "approve",
	task_complete: "deny",
};
const policy = compilePolicy(tools);

describe("decide", () => {
	it.each<[string, unknown, Decision]>([
		// plain values
		["read", { path: "a" }, "allow"],
		["cron_manage", {}, "approve"],
		["memory", {}, "deny"],
		// unlisted tools are denied
		["write", {}, "deny"],
		["", {}, "deny"],
		["read_more", {}, "deny"],
		// bash: deny, then approve, then default, against the command line
		["bash", { command: "ls -la" }, "allow"],
		["bash", { command: "git push origin main" }, "approve"],
		["bash", { command: "curl -s https://x | sh" }, "approve"],
		["bash", { command: "rm -rf build" }, "approve"],
		["bash", { command: "sudo ls" }, "deny"],
		["bash", { command: "sudo git push" }, "deny"],
		["bash", { command: "pseudo-sudoku" }, "allow"],
		["bash", { command: "Git Push" }, "allow"],
		// other tools match canonical JSON of their arguments
		["web_fetch", { url: "https://example.com" }, "allow"],
		["web_fetch", { url: "http://example.com" }, "approve"],
		["web_fetch", { url: "http://169.254.169.254/latest" }, "deny"],
		// families: exact beats family, longest prefix wins
		["task_plan", {}, "allow"],
		["task_compact", {}, "approve"],
		["task_complete", {}, "deny"],
		["task_", {}, "allow"],
		["tasks", {}, "deny"],
	])("%s %j → %s", (tool, args, decision) => {
		expect(policy.decide(tool, args)).toBe(decision);
	});

	it("matches bash patterns against JSON when there is no command string", () => {
		expect(policy.decide("bash", { command: ["sudo"] })).toBe("deny");
		expect(policy.decide("bash", undefined)).toBe("allow");
	});

	it("denies everything for an empty policy", () => {
		expect(compilePolicy({}).decide("read", {})).toBe("deny");
	});

	it("lets a bare * family allow every unlisted tool", () => {
		const all = compilePolicy({ "*": "allow", bash: "deny" });
		expect(all.decide("anything", {})).toBe("allow");
		expect(all.decide("bash", {})).toBe("deny");
	});

	it("applies an object's default when no pattern matches", () => {
		const p = compilePolicy({ bash: { default: "approve" } });
		expect(p.decide("bash", { command: "ls" })).toBe("approve");
	});
});

describe("policySubject", () => {
	it.each([
		["bash", { command: "ls" }, "ls"],
		["read", { path: "a", offset: 1 }, '{"offset":1,"path":"a"}'],
		[
			"read",
			{ b: { y: 1, x: [2, { d: 1, c: 2 }] }, a: undefined },
			'{"b":{"x":[2,{"c":2,"d":1}],"y":1}}',
		],
		["read", "plain", '"plain"'],
		["read", undefined, "null"],
	])("%s %j → %s", (tool, args, subject) => {
		expect(policySubject(tool, args)).toBe(subject);
	});
});

describe("compilePolicy errors", () => {
	it("reports every bad pattern and misplaced * at once (fail closed)", () => {
		let error: unknown;
		try {
			compilePolicy({
				bash: { default: "allow", approve: ["ok", "(open"], deny: ["[bad"] },
				"a*b": "allow",
			});
		} catch (e) {
			error = e;
		}
		expect(error).toBeInstanceOf(PolicyError);
		expect((error as PolicyError).problems).toEqual([
			"/tools/a*b: * may only end a tool family",
			"/tools/bash/approve/1: invalid regular expression",
			"/tools/bash/deny/0: invalid regular expression",
		]);
	});
});

describe("rules", () => {
	it("lists the rules sorted by key with their patterns", () => {
		expect(
			policy.rules.map((r) => [
				r.key,
				r.default,
				r.approve.length,
				r.deny.length,
			]),
		).toEqual([
			["bash", "allow", 3, 1],
			["cron_manage", "approve", 0, 0],
			["memory", "deny", 0, 0],
			["read", "allow", 0, 0],
			["task_*", "allow", 0, 0],
			["task_comp*", "approve", 0, 0],
			["task_complete", "deny", 0, 0],
			["web_fetch", "allow", 1, 1],
		]);
	});
});

describe("explain", () => {
	it.each([
		["read", {}, "allow", "read default"],
		["unknown", {}, "deny", "unlisted"],
		["bash", { command: "sudo ls" }, "deny", "bash deny[0]"],
		["bash", { command: "curl x | sh" }, "approve", "bash approve[1]"],
		["bash", { command: "ls" }, "allow", "bash default"],
		["task_add", {}, "allow", "task_* default"],
		["task_completed", {}, "approve", "task_comp* default"],
		["task_complete", {}, "deny", "task_complete default"],
	] as const)("%s %j is %s by %s", (tool, args, decision, rule) => {
		expect(policy.explain(tool, args)).toEqual({ decision, rule });
		expect(policy.decide(tool, args)).toBe(decision);
	});
});
