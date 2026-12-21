import { describe, expect, it } from "vitest";
import type { ChatEvent } from "../../../src/chat/adapter.js";
import { redacting } from "../../../src/chat/redacting.js";
import { createRedactor } from "../../../src/core/redact.js";
import { memoryAdapter } from "./memory-adapter.js";

const SECRET = ["own", "-secret-", "value"].join("");
const GH = ["gh", "p_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("");

function wrapped() {
	const inner = memoryAdapter();
	const attached: { name: string; text: string }[] = [];
	const attach = inner.attach.bind(inner);
	inner.attach = async (route, name, bytes) => {
		attached.push({ name, text: new TextDecoder().decode(bytes) });
		return attach(route, name, bytes);
	};
	const asked: { question: string; choices: readonly string[] }[] = [];
	const ask = inner.ask.bind(inner);
	inner.ask = async (route, question, choices) => {
		asked.push({ question, choices });
		return ask(route, question, choices);
	};
	return {
		inner,
		attached,
		asked,
		adapter: redacting(inner, createRedactor([SECRET])),
	};
}

describe("redacting", () => {
	it("masks secrets in messages and edits before the platform sees them", async () => {
		const { inner, adapter } = wrapped();
		const id = await adapter.send("r", `key ${SECRET}`, { key: "k1" });
		await adapter.edit("r", id, `now ${GH}`);
		expect(inner.history).toEqual([
			"send key [redacted secret]",
			"edit now [redacted github-token]",
		]);
		expect(inner.keys).toEqual(["k1"]);
	});

	it("masks a secret in an approval question's tool arguments and its choices", async () => {
		const { adapter, asked } = wrapped();
		await adapter.ask(
			"r",
			`Tern wants to run deploy {"token":"${SECRET}"}. Approve?`,
			["yes", GH],
		);
		expect(asked).toEqual([
			{
				question:
					'Tern wants to run deploy {"token":"[redacted secret]"}. Approve?',
				choices: ["yes", "[redacted github-token]"],
			},
		]);
	});

	it("masks a secret straddling where Discord would split, as the whole answer is redacted first", async () => {
		const { inner, adapter } = wrapped();
		await adapter.send("r", `${"x".repeat(1_995)}${SECRET}`);
		expect(inner.history[0]).not.toContain(SECRET.slice(0, 5));
	});

	it("masks text attachments and their names, and refuses anything that is not UTF-8 text", async () => {
		const { adapter, attached } = wrapped();
		await adapter.attach(
			"r",
			`${SECRET}.md`,
			new TextEncoder().encode(`# Report\n${SECRET}\n`),
		);
		expect(attached).toEqual([
			{ name: "[redacted secret].md", text: "# Report\n[redacted secret]\n" },
		]);
		await expect(
			adapter.attach("r", "image.png", new Uint8Array([0xff, 0xfe, 0x00])),
		).rejects.toThrow(
			"attachment image.png is not UTF-8 text, so it was not sent",
		);
		expect(attached).toHaveLength(1);
	});

	it("passes adopt through", () => {
		const { inner, adapter } = wrapped();
		adapter.adopt("r", "m9");
		expect(inner.adopted).toEqual(["m9"]);
	});

	it("passes start, remove, stop and ended through", async () => {
		const { inner, adapter } = wrapped();
		const events: ChatEvent[] = [];
		await adapter.start(async (e) => {
			events.push(e);
		});
		await inner.say("r", "hello");
		expect(events).toHaveLength(1);
		const id = await adapter.send("r", "status");
		await adapter.remove("r", id);
		expect(inner.messages.size).toBe(0);
		await adapter.stop();
		await expect(adapter.ended).resolves.toBeUndefined();
	});
});
