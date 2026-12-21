// `tern start` on Discord end to end: a fake gateway in place of discord.js, a
// stub provider, the real CLI, config and store (CHAT-1, CHAT-2).
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import type { Intent } from "../../src/chat/discord/gateway.js";
import { runCli } from "../../src/cli.js";
import { fakeGateway } from "../unit/chat/discord/fake-gateway.js";
import { freePort } from "../unit/core/start-helpers.js";
import { type Stub, startStub } from "./stub.js";

const OWNER = "100000000000000001";
const TOKEN = ["fake", "e2e", "token"].join(".");

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
	for (const step of cleanup.splice(0).reverse()) await step();
});

async function install(stub: Stub) {
	const dir = mkdtempSync(join(tmpdir(), "tern-discord-e2e-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "profiles"));
	writeFileSync(
		join(dir, "tern.yaml"),
		`version: 1
instance:
  dataDir: data
  healthPort: ${await freePort()}
discord:
  ownerIds: ["${OWNER}"]
  dm: { enabled: true }
  guilds:
    - id: "200000000000000001"
      channels:
        - { id: "300000000000000001", profile: assistant, freeResponse: false }
providers:
  local:
    type: openai-compatible
    baseUrl: ${stub.url}/v1
    apiKeyFile: null
    models:
      - id: local-model
        contextWindow: 32768
        cost: { input: 0, output: 0 }
defaults:
  profile: assistant
  model: local/local-model
  sideModel: local/local-model
`,
	);
	writeFileSync(
		join(dir, "profiles/assistant.yaml"),
		"name: assistant\ndescription: e2e\npersona: e2e\nmodel:\n  primary: default\n",
	);
	return join(dir, "tern.yaml");
}

function start(config: string, fake: ReturnType<typeof fakeGateway>) {
	let out = "";
	let signal: () => void = () => {};
	const seen: { token?: string; intents?: readonly Intent[] } = {};
	const code = runCli(["start", "--config", config], {
		stdin: new PassThrough(),
		stdout: (t) => {
			out += t;
		},
		stderr: (t) => {
			out += t;
		},
		env: { TERN_DISCORD_TOKEN: TOKEN },
		onSignal: (handler) => {
			signal = handler;
		},
		exit: () => {},
		landlock: async () => ({
			available: true,
			abi: 7,
			detail: "Landlock ABI v7",
		}),
		discordGateway: (options) => {
			seen.token = options.token();
			seen.intents = options.intents;
			return fake.gateway;
		},
	});
	const until = async (check: () => boolean, what: string) => {
		const deadline = Date.now() + 10_000;
		while (!check()) {
			if (Date.now() > deadline)
				throw new Error(`never saw ${what} in:\n${out}`);
			await new Promise((r) => setTimeout(r, 20));
		}
	};
	return { code, until, seen, out: () => out, stop: () => signal() };
}

describe("tern start on Discord", () => {
	it("answers a DM through the stub provider and stops cleanly", async () => {
		const stub = await startStub(join(import.meta.dirname, "fixtures/chat"), [
			"hello.sse",
		]);
		cleanup.push(() => stub.close());
		const fake = fakeGateway();
		const t = start(await install(stub), fake);
		await t.until(
			() => t.out().includes('"msg":"discord connected"'),
			"discord connected",
		);
		expect(t.seen.token).toBe(TOKEN);
		expect(t.seen.intents).not.toContain("MessageContent");

		fake.say({ authorId: OWNER, content: "hi" });
		await t.until(
			() => fake.seen(`dm-${OWNER}`).includes("Hello from the stub."),
			"the answer",
		);
		// The status message goes once the answer is posted.
		await t.until(() => fake.removed.length > 0, "the status removed");
		expect(fake.removed).toEqual(["Thinking…"]);
		expect(fake.seen(`dm-${OWNER}`)).toBe("Hello from the stub.");
		expect(stub.requests[0]?.body.messages.at(-1)).toMatchObject({
			role: "user",
			content: "hi",
		});

		t.stop();
		expect(await t.code).toBe(0);
		expect(fake.gateway.closed).toBe(true);
		expect(t.out()).not.toContain(TOKEN);
		expect(t.out()).not.toContain("Hello from the stub.");
	});

	it("answers /status privately with the version, and no token", async () => {
		const stub = await startStub(
			join(import.meta.dirname, "fixtures/chat"),
			[],
		);
		cleanup.push(() => stub.close());
		const fake = fakeGateway();
		const t = start(await install(stub), fake);
		await t.until(
			() => t.out().includes('"msg":"discord connected"'),
			"discord connected",
		);
		const result = fake.command({ userId: OWNER, name: "status" });
		await t.until(() => result.answers.length > 0, "the /status reply");
		const { version } = JSON.parse(
			readFileSync(join(import.meta.dirname, "../../package.json"), "utf8"),
		) as { version: string };
		expect(result.deferred).toBe(true);
		expect(result.answers[0]).toContain(`Tern ${version}, up `);
		expect(result.answers[0]).toContain("Sandbox: local (Landlock ABI 7)");
		expect(result.answers[0]).not.toContain(TOKEN);
		expect(fake.seen(`dm-${OWNER}`)).toBe("");
		t.stop();
		expect(await t.code).toBe(0);
	});

	it("exits 1 when Discord cannot connect, without the token in the log", async () => {
		const stub = await startStub(
			join(import.meta.dirname, "fixtures/chat"),
			[],
		);
		cleanup.push(() => stub.close());
		const fake = fakeGateway();
		fake.gateway.connect = async () => {
			throw new Error("Discord login failed (TokenInvalid)");
		};
		const t = start(await install(stub), fake);
		expect(await t.code).toBe(1);
		expect(t.out()).toContain("Discord login failed (TokenInvalid)");
		expect(t.out()).not.toContain(TOKEN);
	});

	it("exits 1 when Discord ends the session", async () => {
		const stub = await startStub(
			join(import.meta.dirname, "fixtures/chat"),
			[],
		);
		cleanup.push(() => stub.close());
		const fake = fakeGateway();
		const t = start(await install(stub), fake);
		await t.until(
			() => t.out().includes('"msg":"discord connected"'),
			"discord connected",
		);
		fake.end();
		expect(await t.code).toBe(1);
		expect(t.out()).toContain('"msg":"discord connection ended"');
	});
});
