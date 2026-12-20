// An in-memory ChatAdapter for chat service tests: it records what a user would
// see and lets a test speak as the user.
import type {
	ChatAdapter,
	ChatEvent,
	Sender,
} from "../../../src/chat/adapter.js";

export interface MemoryAdapter extends ChatAdapter {
	/** Current text of each message, in send order. */
	readonly messages: Map<string, string>;
	/** Open questions by prompt id. */
	readonly prompts: Map<string, string>;
	say(route: string, text: string, sender?: Sender): Promise<void>;
	choose(
		route: string,
		prompt: string,
		choice: string,
		sender?: Sender,
	): Promise<void>;
	/** Resolves once a message containing `text` is visible. */
	waitFor(text: string, timeoutMs?: number): Promise<void>;
	/** All visible text, messages and questions, one per line. */
	visible(): string;
}

export const OWNER: Sender = { id: "owner", owner: true };

export function memoryAdapter(): MemoryAdapter {
	const messages = new Map<string, string>();
	const prompts = new Map<string, string>();
	let handler: ((event: ChatEvent) => Promise<void>) | undefined;
	let next = 0;
	let end: () => void = () => {};
	const ended = new Promise<void>((resolve) => {
		end = resolve;
	});
	const visible = () => [...messages.values(), ...prompts.values()].join("\n");
	return {
		messages,
		prompts,
		ended,
		visible,
		async start(h) {
			handler = h;
		},
		async send(_route, text) {
			const id = `m${++next}`;
			messages.set(id, text);
			return id;
		},
		async edit(_route, id, text) {
			if (!messages.has(id)) throw new Error(`no message ${id}`);
			messages.set(id, text);
		},
		async attach(_route, name) {
			const id = `m${++next}`;
			messages.set(id, `[file ${name}]`);
			return id;
		},
		async ask(_route, question) {
			const id = `p${++next}`;
			prompts.set(id, question);
			return id;
		},
		async stop() {
			handler = undefined;
			end();
		},
		async say(route, text, sender = OWNER) {
			await handler?.({ kind: "message", route, sender, text });
		},
		async choose(route, prompt, choice, sender = OWNER) {
			await handler?.({ kind: "choice", route, sender, prompt, choice });
		},
		async waitFor(text, timeoutMs = 5000) {
			const deadline = Date.now() + timeoutMs;
			while (!visible().includes(text)) {
				if (Date.now() > deadline)
					throw new Error(`never saw "${text}"; saw:\n${visible()}`);
				await new Promise((r) => setTimeout(r, 10));
			}
		},
	};
}
