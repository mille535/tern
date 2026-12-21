// The local CLI adapter (CHAT-8): one route, lines in, text out. Edits that
// extend a message, as streaming does, print only the new text; any other edit
// prints the message again; removing a message cannot unprint it. The person
// at the terminal is an owner (#7).
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import {
	type ChatAdapter,
	type ChatEvent,
	PermanentSendError,
	type Sender,
} from "../adapter.js";

const SENDER: Sender = { id: "cli", owner: true };

export interface CliOptions {
	readonly route: string;
	readonly input: Readable;
	readonly write: (text: string) => void;
}

export function cliAdapter(options: CliOptions): ChatAdapter {
	const { route, write } = options;
	const texts = new Map<string, string>();
	const prompts: { id: string; choices: readonly string[] }[] = [];
	let open: string | undefined; // the message the cursor is at the end of
	let next = 0;
	// Ids differ between processes, so one stored by an earlier process matches nothing here.
	const run = randomUUID().slice(0, 8);
	let onEvent: ((event: ChatEvent) => Promise<void>) | undefined;
	let resolveEnded: () => void = () => {};
	const ended = new Promise<void>((resolve) => {
		resolveEnded = resolve;
	});
	const lines = createInterface({ input: options.input, terminal: false });

	const close = () => {
		if (open !== undefined) write("\n");
		open = undefined;
	};
	const check = (r: string) => {
		if (r !== route) throw new Error(`the CLI has only route ${route}`);
	};

	return {
		ended,
		async start(handler) {
			onEvent = handler;
			// Events are handled one at a time, in order.
			let chain = Promise.resolve();
			lines.on("line", (line) => {
				chain = chain.then(async () => {
					const text = line.trim();
					if (text === "" || onEvent === undefined) return;
					close();
					const answer = text.toLowerCase();
					const prompt = prompts.find((p) => p.choices.includes(answer));
					if (prompt !== undefined) {
						prompts.splice(prompts.indexOf(prompt), 1);
						await onEvent({
							kind: "choice",
							route,
							sender: SENDER,
							prompt: prompt.id,
							choice: answer,
						});
						return;
					}
					await onEvent({ kind: "message", route, sender: SENDER, text });
				});
			});
			lines.on("close", () => {
				void chain.then(() => {
					close();
					resolveEnded();
				});
			});
		},
		async send(r, text) {
			check(r);
			close();
			const id = `${run}-m${++next}`;
			texts.set(id, text);
			write(text);
			open = id;
			return id;
		},
		async edit(r, id, text) {
			check(r);
			const old = texts.get(id);
			if (old === undefined) throw new PermanentSendError(`no message ${id}`);
			texts.set(id, text);
			if (open === id && text.startsWith(old)) {
				write(text.slice(old.length));
				return;
			}
			close();
			write(text);
			open = id;
		},
		// The CLI sends no command events: typed commands are messages.
		async reply(_id, text) {
			close();
			write(`${text}\n`);
		},
		// An earlier process's lines are printed and gone: edit and remove refuse them,
		// and Tern prints anew.
		adopt() {},
		// Printed text stays printed; the message is only forgotten.
		async remove(r, id) {
			check(r);
			if (!texts.delete(id)) throw new PermanentSendError(`no message ${id}`);
			if (open === id) close();
		},
		async attach(r, name, bytes) {
			check(r);
			close();
			const id = `${run}-m${++next}`;
			write(`[file ${name}, ${bytes.byteLength} bytes]\n`);
			return id;
		},
		async ask(r, question, choices) {
			check(r);
			close();
			const id = `p${++next}`;
			prompts.push({ id, choices: choices.map((c) => c.toLowerCase()) });
			write(`${question} [${choices.join("/")}]\n`);
			return id;
		},
		async stop() {
			onEvent = undefined;
			lines.close();
		},
	};
}
