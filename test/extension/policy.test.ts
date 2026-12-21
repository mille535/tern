// The tool policy gate (#42, TOOL-5) in a real Harness with the faux model.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import {
	type Conversation,
	defineExtension,
	defineTool,
	LiveDoc,
	type LiveState,
	type TaskId,
} from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolPolicy } from "../../src/core/config/index.js";
import { compilePolicy } from "../../src/core/config/policy.js";
import { CONTEXT, type Durable, openDurable } from "../../src/core/durable.js";
import { createLogger } from "../../src/core/log.js";
import { Approval, approvalKey } from "../../src/extensions/approvals/index.js";
import {
	Binding,
	NO_POLICY,
	policyExtension,
} from "../../src/extensions/policy/index.js";
import { fakeClock } from "../durability/harness/clock.js";

const PROFILE = "assistant";
const ran: string[] = [];
const tool = (name: string) =>
	defineTool({
		name,
		description: name,
		parameters: { type: "object", properties: { command: { type: "string" } } },
		execute: async () => {
			ran.push(name);
			return { output: [{ type: "text" as const, text: `${name} ok` }] };
		},
	});
const TOOLS = ["deploy", "bash", "task_add", "other"].map(tool);

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const fn of cleanup.splice(0).reverse()) await fn();
	ran.length = 0;
});

interface Setup {
	readonly tools: Readonly<Record<string, ToolPolicy>>;
	readonly file?: string;
	readonly binding?: {
		profile: string;
		unattended?: { allowApprovals: boolean };
	} | null;
}

async function setup(options: Setup) {
	const file =
		options.file ??
		(() => {
			const d = mkdtempSync(join(tmpdir(), "tern-policy-"));
			cleanup.push(() => rmSync(d, { recursive: true, force: true }));
			return join(d, "tern.db");
		})();
	const faux = fauxProvider({ provider: "faux" });
	const models = createModels();
	models.setProvider(faux.provider);
	const clock = fakeClock();
	const logs: Record<string, unknown>[] = [];
	const durable: Durable = await openDurable({
		file,
		models,
		now: clock.now,
		setTimer: clock.setTimer,
		extensions: [
			policyExtension({
				policies: new Map([[PROFILE, compilePolicy(options.tools)]]),
				expiryMs: 60_000,
				log: createLogger("info", (line) => logs.push(JSON.parse(line))),
			}),
			defineExtension({ name: "test-tools", tools: TOOLS }),
		],
		onReport: () => {},
	});
	let closed = false;
	const close = async () => {
		if (closed) return;
		closed = true;
		await durable.close();
	};
	cleanup.push(close);
	return { file, faux, clock, logs, harness: durable.harness, close };
}

type Env = Awaited<ReturnType<typeof setup>>;

async function conversation(env: Env, binding: Setup["binding"]) {
	const conv = await env.harness.createConversation(
		{
			ownership: { kind: "ownerless" },
			agent: { model: { provider: "faux", modelId: env.faux.getModel().id } },
		},
		CONTEXT,
	);
	if (binding !== null) {
		await env.harness.commit(async (tx) => {
			const doc = await tx.doc(Binding, conv.id);
			doc.profile = binding?.profile ?? PROFILE;
			if (binding?.unattended) doc.unattended = binding.unattended;
		}, CONTEXT);
	}
	return conv;
}

/** Has the model call `name` with `args`, then answer "done". */
function callThenAnswer(env: Env, name: string, args: Record<string, string>) {
	env.faux.setResponses([
		fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" }),
		fauxAssistantMessage("done"),
	]);
}

async function live(env: Env, conv: Conversation): Promise<LiveState> {
	return ((await env.harness.snapshot(LiveDoc, conv.id, CONTEXT)) ??
		{}) as LiveState;
}

/** Yields, moving the fake clock, until `check` holds. */
async function until(env: Env, check: () => Promise<boolean>) {
	for (let i = 0; i < 2000; i++) {
		if (await check()) return;
		env.clock.advance(50);
		await new Promise((r) => setTimeout(r, 1));
	}
	throw new Error("condition not reached");
}

/** The text of the tool result the model saw. */
async function toolResult(conv: Conversation) {
	const messages = (await conv.context(CONTEXT)).messages as unknown as {
		role: string;
		content: { type: string; text?: string }[];
		isError?: boolean;
	}[];
	const result = messages.find((m) => m.role === "toolResult");
	return {
		text: result?.content.map((c) => c.text ?? "").join("") ?? "",
		isError: result?.isError ?? false,
	};
}

/** Waits for the run to finish with a real tool result, not the placeholder for a pending call. */
async function settled(env: Env, conv: Conversation) {
	await until(
		env,
		async () =>
			(await live(env, conv)).run === undefined &&
			(await toolResult(conv)).text !== "",
	);
	return toolResult(conv);
}

async function runToEnd(env: Env, conv: Conversation) {
	await conv.submit({ type: "input", content: "go" }, CONTEXT);
	await until(env, async () => {
		const state = await live(env, conv);
		return state.run === undefined && (await toolResult(conv)).text !== "";
	});
	return toolResult(conv);
}

/** Submits and waits until the call is parked on tern.approval; returns its task. */
async function parked(env: Env, conv: Conversation): Promise<TaskId> {
	await conv.submit({ type: "input", content: "go" }, CONTEXT);
	let task: TaskId | undefined;
	await until(env, async () => {
		const slot = (await live(env, conv)).tools?.[0];
		if (slot?.taskId === undefined) return false;
		const state = (await env.harness.getTask(slot.taskId, CONTEXT))?.state;
		const waiting =
			state?.status === "sleeping" &&
			state.signals?.some((s) => s.signal === Approval.name) === true;
		if (waiting) task = slot.taskId;
		return waiting;
	});
	return task as TaskId;
}

const NOT_ALLOWED = (name: string) =>
	`Tool \`${name}\` is not allowed for profile \`${PROFILE}\`.`;

describe("tool policy gate", () => {
	it("runs an allowed tool", async () => {
		const env = await setup({ tools: { deploy: "allow" } });
		const conv = await conversation(env, undefined);
		callThenAnswer(env, "deploy", {});
		expect(await runToEnd(env, conv)).toEqual({
			text: "deploy ok",
			isError: false,
		});
		expect(ran).toEqual(["deploy"]);
	});

	it("blocks a denied tool, naming the tool and profile, and logs the rule", async () => {
		const env = await setup({ tools: { deploy: "deny" } });
		const conv = await conversation(env, undefined);
		callThenAnswer(env, "deploy", {});
		const result = await runToEnd(env, conv);
		expect(result.isError).toBe(true);
		expect(result.text).toContain(NOT_ALLOWED("deploy"));
		expect(ran).toEqual([]);
		expect(env.logs).toContainEqual(
			expect.objectContaining({
				msg: "tool call denied",
				tool: "deploy",
				profile: PROFILE,
				rule: "deploy default",
			}),
		);
	});

	it("answers an unlisted tool exactly like a denied one", async () => {
		const env = await setup({ tools: { deploy: "allow" } });
		const conv = await conversation(env, undefined);
		callThenAnswer(env, "other", {});
		const result = await runToEnd(env, conv);
		expect(result.text).toContain(NOT_ALLOWED("other"));
		expect(ran).toEqual([]);
		expect(env.logs).toContainEqual(
			expect.objectContaining({ msg: "tool call denied", rule: "unlisted" }),
		);
	});

	it("never shows the model the pattern, and logs it by index without arguments", async () => {
		const env = await setup({
			tools: { bash: { default: "allow", deny: ["\\bsudo\\b"] } },
		});
		const conv = await conversation(env, undefined);
		callThenAnswer(env, "bash", { command: "sudo reboot" });
		const result = await runToEnd(env, conv);
		expect(result.text).toContain(NOT_ALLOWED("bash"));
		expect(result.text).not.toContain("sudo");
		const line = env.logs.find((l) => l.msg === "tool call denied");
		expect(line).toMatchObject({ rule: "bash deny[0]" });
		expect(JSON.stringify(env.logs)).not.toContain("reboot");
		expect(ran).toEqual([]);
	});

	it("lets an argument pattern turn allow into approve", async () => {
		const env = await setup({
			tools: { bash: { default: "allow", approve: ["git\\s+push"] } },
		});
		const conv = await conversation(env, undefined);
		callThenAnswer(env, "bash", { command: "git push origin main" });
		await parked(env, conv);
		expect(ran).toEqual([]);
	});

	it("matches a tool family", async () => {
		const env = await setup({ tools: { "task_*": "allow" } });
		const conv = await conversation(env, undefined);
		callThenAnswer(env, "task_add", {});
		expect((await runToEnd(env, conv)).isError).toBe(false);
		expect(ran).toEqual(["task_add"]);
	});

	it("runs an approved call once", async () => {
		const env = await setup({ tools: { deploy: "approve" } });
		const conv = await conversation(env, undefined);
		callThenAnswer(env, "deploy", { service: "web" });
		const task = await parked(env, conv);
		const key = approvalKey("deploy", { service: "web" });
		expect(
			await env.harness.signal(
				task,
				Approval,
				key,
				{ allow: true, by: "owner" },
				CONTEXT,
			),
		).toBe("delivered");
		expect(await runToEnd(env, conv)).toEqual({
			text: "deploy ok",
			isError: false,
		});
		expect(ran).toEqual(["deploy"]);
	});

	it("blocks a denied approval, naming who denied it", async () => {
		const env = await setup({ tools: { deploy: "approve" } });
		const conv = await conversation(env, undefined);
		callThenAnswer(env, "deploy", {});
		const task = await parked(env, conv);
		await env.harness.signal(
			task,
			Approval,
			approvalKey("deploy", {}),
			{ allow: false, by: "owner" },
			CONTEXT,
		);
		expect((await settled(env, conv)).text).toContain("Denied by owner.");
		expect(ran).toEqual([]);
	});

	it("blocks a call whose approval expires", async () => {
		const env = await setup({ tools: { deploy: "approve" } });
		const conv = await conversation(env, undefined);
		callThenAnswer(env, "deploy", {});
		await parked(env, conv);
		env.clock.advance(61_000);
		expect((await settled(env, conv)).text).toContain(
			"No approval arrived in time",
		);
		expect(ran).toEqual([]);
	});

	it("refuses every call in a conversation with no binding", async () => {
		const env = await setup({ tools: { deploy: "allow" } });
		const conv = await conversation(env, null);
		callThenAnswer(env, "deploy", {});
		expect((await runToEnd(env, conv)).text).toContain(NO_POLICY);
		expect(ran).toEqual([]);
	});

	it("refuses every call when the bound profile has no policy", async () => {
		const env = await setup({ tools: { deploy: "allow" } });
		const conv = await conversation(env, { profile: "gone" });
		callThenAnswer(env, "deploy", {});
		expect((await runToEnd(env, conv)).text).toContain(NO_POLICY);
		expect(ran).toEqual([]);
	});

	it("denies approve in an unattended run unless it allows approvals", async () => {
		const env = await setup({ tools: { deploy: "approve" } });
		const strict = await conversation(env, {
			profile: PROFILE,
			unattended: { allowApprovals: false },
		});
		callThenAnswer(env, "deploy", {});
		expect((await runToEnd(env, strict)).text).toContain(
			"which an unattended run cannot get",
		);
		const opted = await conversation(env, {
			profile: PROFILE,
			unattended: { allowApprovals: true },
		});
		callThenAnswer(env, "deploy", {});
		await parked(env, opted);
		expect(ran).toEqual([]);
	});

	it("decides a parked call again after a restart, so a tightened policy blocks it", async () => {
		const first = await setup({ tools: { deploy: "approve" } });
		const conv = await conversation(first, undefined);
		callThenAnswer(first, "deploy", {});
		await parked(first, conv);
		await first.close();

		const second = await setup({ file: first.file, tools: { deploy: "deny" } });
		second.faux.setResponses([fauxAssistantMessage("done")]);
		const reopened = await second.harness.conversation(conv.id, CONTEXT);
		if (reopened === undefined) throw new Error("conversation lost");
		expect((await settled(second, reopened)).text).toContain(
			NOT_ALLOWED("deploy"),
		);
		expect(ran).toEqual([]);
	});
});
