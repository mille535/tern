// Kill `tern chat` mid-answer and start it again: the same conversation finishes
// its answer (#7 acceptance criterion 2).
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type Stub, startStub } from "../e2e/stub.js";
import { freePort } from "../unit/core/start-helpers.js";

const BIN = join(import.meta.dirname, "../../dist/bin/tern.js");
const FIXTURES = join(import.meta.dirname, "../e2e/fixtures/chat");
const work = mkdtempSync(join(tmpdir(), "tern-chat-resume-"));
const stubs: Stub[] = [];
afterAll(async () => {
	for (const stub of stubs) await stub.close();
	rmSync(work, { recursive: true, force: true });
});

function chat(config: string) {
	let out = "";
	const child: ChildProcess = spawn(
		process.execPath,
		[BIN, "chat", "--config", config],
		{
			env: { PATH: process.env.PATH },
			stdio: ["pipe", "pipe", "pipe"],
		},
	);
	child.stdout?.on("data", (d) => {
		out += d;
	});
	child.stderr?.on("data", () => {});
	const exit = new Promise<{
		code: number | null;
		signal: NodeJS.Signals | null;
	}>((resolve) =>
		child.on("exit", (code, signal) => resolve({ code, signal })),
	);
	const waitFor = async (text: string, ms = 20_000) => {
		const deadline = Date.now() + ms;
		while (!out.includes(text)) {
			if (Date.now() > deadline)
				throw new Error(`never saw "${text}" in:\n${out}`);
			await new Promise((r) => setTimeout(r, 20));
		}
	};
	return { child, exit, waitFor, out: () => out };
}

describe("tern chat after a crash", () => {
	it("resumes the same conversation and finishes the answer", async () => {
		const first = await startStub(FIXTURES, ["hang:partial.sse"]);
		const second = await startStub(FIXTURES, ["hello.sse"]);
		stubs.push(first, second);
		const dir = join(work, "instance");
		mkdirSync(join(dir, "profiles"), { recursive: true });
		const yaml = (url: string, port: number) =>
			`version: 1\ninstance:\n  dataDir: data\n  healthPort: ${port}\nproviders:\n  local:\n    type: openai-compatible\n    baseUrl: ${url}/v1\n    apiKeyFile: null\n    models:\n      - id: local-model\n        contextWindow: 32768\n        cost: { input: 0, output: 0 }\ndefaults:\n  profile: assistant\n  model: local/local-model\n  sideModel: local/local-model\n`;
		writeFileSync(
			join(dir, "profiles/assistant.yaml"),
			"name: assistant\ndescription: t\npersona: t\nmodel:\n  primary: default\n",
		);
		const config = join(dir, "tern.yaml");

		writeFileSync(config, yaml(first.url, await freePort()));
		const killed = chat(config);
		await killed.waitFor("Tern chat, profile assistant.");
		killed.child.stdin?.write("hi\n");
		// Answers are no longer printed as they are written (#41, Q2): wait for
		// the status line and the request the stub holds open mid-answer.
		await killed.waitFor("Thinking…");
		while (first.requests.length === 0)
			await new Promise((r) => setTimeout(r, 20));
		// Let the partial answer reach storage, then kill without any shutdown.
		await new Promise((r) => setTimeout(r, 1500));
		killed.child.kill("SIGKILL");
		expect((await killed.exit).signal).toBe("SIGKILL");

		// The same data dir; the provider now answers in full.
		writeFileSync(config, yaml(second.url, await freePort()));
		const resumed = chat(config);
		await resumed.waitFor("Hello from the stub.");
		resumed.child.stdin?.end();
		// The answer is printed once, whole.
		expect(resumed.out().split("Hello from the stub.")).toHaveLength(2);
		expect((await resumed.exit).code).toBe(0);
		// Nothing was typed this time: the request carries the first run's message.
		expect(second.requests).toHaveLength(1);
		expect(
			second.requests[0]?.body.messages.filter((m) => m.role === "user"),
		).toEqual([{ role: "user", content: "hi" }]);
	});
});
