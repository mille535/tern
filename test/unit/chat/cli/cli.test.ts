import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { PermanentSendError } from "../../../../src/chat/adapter.js";
import { cliAdapter } from "../../../../src/chat/cli/index.js";
import { adapterConformance, type Subject } from "../conformance.js";

function subject(): Subject & { input: PassThrough; output: () => string } {
	const input = new PassThrough();
	let out = "";
	const adapter = cliAdapter({
		route: "cli:assistant",
		input,
		write: (t) => {
			out += t;
		},
	});
	return {
		adapter,
		route: "cli:assistant",
		input,
		output: () => out,
		driver: {
			say: async (text) => {
				input.write(`${text}\n`);
			},
			choose: async (_prompt, choice) => {
				input.write(`${choice}\n`);
			},
			seen: () => out,
		},
	};
}

adapterConformance("the CLI adapter", subject);

describe("cliAdapter", () => {
	it("prints only the new text of a streamed message, then ends its line", async () => {
		const s = subject();
		const id = await s.adapter.send("cli:assistant", "Hel");
		await s.adapter.edit("cli:assistant", id, "Hello.");
		await s.adapter.send("cli:assistant", "Next");
		expect(s.output()).toBe("Hello.\nNext");
	});

	it("forgets a removed message, which stays printed, and ends its line", async () => {
		const s = subject();
		const id = await s.adapter.send("cli:assistant", "Thinking…");
		await s.adapter.remove("cli:assistant", id);
		await s.adapter.send("cli:assistant", "The answer.");
		expect(s.output()).toBe("Thinking…\nThe answer.");
		await expect(s.adapter.remove("cli:assistant", id)).rejects.toThrow(
			"no message",
		);
	});

	it("refuses for good a message an earlier process printed, even if adopted (#52)", async () => {
		const earlier = subject();
		const old = await earlier.adapter.send("cli:assistant", "Thinking…");
		const s = subject();
		const id = await s.adapter.send("cli:assistant", "Hello");
		expect(id).not.toBe(old);
		s.adapter.adopt("cli:assistant", old);
		await expect(
			s.adapter.edit("cli:assistant", old, "x"),
		).rejects.toBeInstanceOf(PermanentSendError);
		await expect(s.adapter.remove("cli:assistant", old)).rejects.toBeInstanceOf(
			PermanentSendError,
		);
	});

	it("prints an edit that does not extend the message as the message again", async () => {
		const s = subject();
		const id = await s.adapter.send("cli:assistant", "Working");
		await s.adapter.edit("cli:assistant", id, "Done");
		expect(s.output()).toBe("Working\nDone");
	});

	it("treats a line matching an open prompt as its answer, and anything else as a message", async () => {
		const s = subject();
		const events: unknown[] = [];
		await s.adapter.start(async (e) => {
			events.push(e);
		});
		const prompt = await s.adapter.ask("cli:assistant", "Approve?", [
			"Yes",
			"No",
		]);
		s.input.write("what is this?\nYES\nyes\n");
		await new Promise((r) => setTimeout(r, 20));
		expect(events).toEqual([
			expect.objectContaining({ kind: "message", text: "what is this?" }),
			expect.objectContaining({ kind: "choice", prompt, choice: "yes" }),
			// The prompt was answered, so a second yes is a message.
			expect.objectContaining({ kind: "message", text: "yes" }),
		]);
		await s.adapter.stop();
	});

	it("settles ended at end of input, and refuses other routes", async () => {
		const s = subject();
		await s.adapter.start(async () => {});
		await expect(s.adapter.send("discord:1", "x")).rejects.toThrow(
			"the CLI has only route cli:assistant",
		);
		s.input.end();
		await s.adapter.ended;
	});
});
