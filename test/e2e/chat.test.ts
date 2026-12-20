// `tern chat` end to end: a fresh install, piped input, a stub provider (CHAT-8).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import { freePort } from "../unit/core/start-helpers.js";
import { type Stub, startStub } from "./stub.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
	for (const step of cleanup.splice(0).reverse()) await step();
});

async function install(stub: Stub) {
	const dir = mkdtempSync(join(tmpdir(), "tern-chat-e2e-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "profiles"));
	writeFileSync(
		join(dir, "tern.yaml"),
		`version: 1\ninstance:\n  dataDir: data\n  healthPort: ${await freePort()}\nproviders:\n  local:\n    type: openai-compatible\n    baseUrl: ${stub.url}/v1\n    apiKeyFile: null\n    models:\n      - id: local-model\n        contextWindow: 32768\n        cost: { input: 0, output: 0 }\ndefaults:\n  profile: assistant\n  model: local/local-model\n  sideModel: local/local-model\n`,
	);
	writeFileSync(
		join(dir, "profiles/assistant.yaml"),
		"name: assistant\ndescription: e2e\npersona: e2e\nmodel:\n  primary: default\n",
	);
	return join(dir, "tern.yaml");
}

function chat(argv: string[]) {
	const stdin = new PassThrough();
	let stdout = "";
	let stderr = "";
	const code = runCli(argv, {
		stdin,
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
	const waitFor = async (text: string) => {
		const deadline = Date.now() + 10_000;
		while (!stdout.includes(text)) {
			if (Date.now() > deadline)
				throw new Error(`never saw "${text}" in:\n${stdout}\n${stderr}`);
			await new Promise((r) => setTimeout(r, 20));
		}
	};
	return { stdin, code, waitFor, out: () => stdout, err: () => stderr };
}

describe("tern chat", () => {
	it("answers a piped question, keeps logs on stderr, and exits 0 at end of input", async () => {
		const stub = await startStub(join(import.meta.dirname, "fixtures/chat"), [
			"hello.sse",
		]);
		cleanup.push(() => stub.close());
		const config = await install(stub);
		const c = chat(["chat", "--config", config]);
		await c.waitFor("Tern chat, profile assistant.");
		c.stdin.write("hi\n");
		await c.waitFor("Hello from the stub.");
		c.stdin.end();
		expect(await c.code).toBe(0);
		expect(c.out()).not.toContain('"level"');
		expect(c.err()).toContain('"msg":"started"');
		expect(stub.requests[0]?.body.messages.at(-1)).toMatchObject({
			role: "user",
			content: "hi",
		});
	});

	it("rejects an unknown profile before starting", async () => {
		const stub = await startStub(
			join(import.meta.dirname, "fixtures/chat"),
			[],
		);
		cleanup.push(() => stub.close());
		const c = chat([
			"chat",
			"--config",
			await install(stub),
			"--profile",
			"nobody",
		]);
		expect(await c.code).toBe(1);
		expect(c.err()).toContain("no profile nobody; profiles: assistant");
	});
});
