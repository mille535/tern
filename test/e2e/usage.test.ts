// `tern usage` (#24) beside a running Tern: it reads the store read-only while
// `tern start`'s process holds it, and its totals match pi durable's.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { UsageDoc } from "@earendil-works/pi-durable";
import { afterEach, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import { CONTEXT } from "../../src/core/durable.js";
import { dayOf } from "../../src/core/spend.js";
import { startTern } from "../../src/core/start.js";
import { Binding } from "../../src/extensions/policy/index.js";
import { freePort } from "../unit/core/start-helpers.js";
import { type Stub, startStub } from "./stub.js";

const DAY = 86_400_000;
const QUESTION = "a question nobody else should see";
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
	for (const step of cleanup.splice(0).reverse()) await step();
});

async function install(stub: Stub): Promise<string> {
	const dir = mkdtempSync(join(tmpdir(), "tern-usage-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "profiles"));
	// Priced high enough to show at four decimals: 20 in, 5 out → $0.0300.
	writeFileSync(
		join(dir, "tern.yaml"),
		`version: 1\ninstance:\n  dataDir: data\n  healthPort: ${await freePort()}\n  timezone: UTC\nproviders:\n  local:\n    type: openai-compatible\n    baseUrl: ${stub.url}/v1\n    apiKeyFile: null\n    models:\n      - id: local-model\n        contextWindow: 32768\n        cost: { input: 1000, output: 2000 }\ndefaults:\n  profile: assistant\n  model: local/local-model\n  sideModel: local/local-model\n`,
	);
	writeFileSync(
		join(dir, "profiles/assistant.yaml"),
		"name: assistant\ndescription: e2e\npersona: e2e\nmodel:\n  primary: default\nbudget:\n  dailyUsd: 100\n",
	);
	return join(dir, "tern.yaml");
}

/** Starts Tern on `config` with clock `now` and answers one question. */
async function converse(config: string, now: () => number) {
	const tern = await startTern({
		configPath: config,
		env: {},
		write: () => {},
		now,
	});
	const ref = tern.models.profileModel("assistant");
	const harness = tern.durable.harness;
	const root = await harness.root(CONTEXT, {
		agent: { model: { provider: ref.provider, modelId: ref.id } },
	});
	await harness.commit(async (tx) => {
		(await tx.doc(Binding, root.id)).profile = "assistant";
	}, CONTEXT);
	const submission = await root.submit(
		{ type: "input", content: QUESTION },
		CONTEXT,
	);
	expect((await submission.wait(CONTEXT)).status).toBe("done");
	return { tern, harness, id: root.id };
}

async function usage(...argv: string[]) {
	let stdout = "";
	let stderr = "";
	const code = await runCli(["usage", ...argv], {
		stdin: Readable.from([]),
		stdout: (t) => {
			stdout += t;
		},
		stderr: (t) => {
			stderr += t;
		},
		env: {},
		onSignal: () => {},
		exit: () => {},
	});
	return { code, stdout, stderr };
}

it("matches pi.usage for a conversation, and keeps an earlier day's spend across a restart", async () => {
	const stub = await startStub(join(import.meta.dirname, "fixtures/chat"), [
		"hello.sse",
		"hello.sse",
	]);
	cleanup.push(() => stub.close());
	const config = await install(stub);
	const yesterday = dayOf(Date.now() - DAY, "UTC");
	const today = dayOf(Date.now(), "UTC");

	const first = await converse(config, () => Date.now() - DAY);
	// Read beside the running process, which keeps the store open.
	const used = await first.harness.snapshot(UsageDoc, first.id, CONTEXT);
	const u = used?.models["local/local-model"];
	expect(u).toMatchObject({ input: 20, output: 5 });
	const conversation = await usage(
		"--config",
		config,
		"--conversation",
		String(first.id),
	);
	expect(conversation).toEqual({
		code: 0,
		stderr: "",
		stdout: `Conversation ${first.id}\n  local/local-model: 20 in, 5 out, 0 cache read, 0 cache write, $${u?.cost.total.toFixed(4)}\nTotal $0.0300\nAttempts that failed before a fallback answered are not included; see tern usage --profile.\n`,
	});
	await first.tern.stop();

	const second = await converse(config, Date.now);
	const byProfile = await usage(
		"--config",
		config,
		"--profile",
		"assistant",
		"--since",
		yesterday,
	);
	expect(byProfile.code).toBe(0);
	expect(byProfile.stdout).toBe(
		[
			`Profile assistant, ${yesterday} to ${today}`,
			`  ${yesterday}  $0.0300`,
			"    local/local-model: 1 requests, 20 in, 5 out, 0 cache read, 0 cache write, $0.0300",
			`  ${today}  $0.0300`,
			"    local/local-model: 1 requests, 20 in, 5 out, 0 cache read, 0 cache write, $0.0300",
			"Total",
			"    local/local-model: 2 requests, 40 in, 10 out, 0 cache read, 0 cache write, $0.0600",
			"Total $0.0600",
			"",
		].join("\n"),
	);
	const days = await usage("--config", config);
	expect(days.stdout).toBe(
		`Spend from ${dayOf(Date.now() - 6 * DAY, "UTC")} to ${today}\n  ${yesterday}  $0.0300  assistant $0.0300\n  ${today}  $0.0300  assistant $0.0300\nTotal $0.0600\n`,
	);
	const missing = await usage("--config", config, "--conversation", "999999");
	expect(missing).toEqual({
		code: 1,
		stdout: "",
		stderr: "No conversation 999999.\n",
	});
	// Only names and numbers: no message content in any view.
	for (const out of [conversation.stdout, byProfile.stdout, days.stdout]) {
		expect(out).not.toContain(QUESTION);
		expect(out).not.toContain("the stub");
	}
	// The running process still writes after the reads.
	const again = await second.harness.root(CONTEXT);
	expect(again.id).toBeDefined();
	await second.tern.stop();
});
