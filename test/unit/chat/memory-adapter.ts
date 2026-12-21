// An in-memory ChatAdapter for chat service tests: it records what a user would
// see and lets a test speak as the user.
import {
	type ChatAdapter,
	type ChatEvent,
	PermanentSendError,
	type Sender,
} from "../../../src/chat/adapter.js";

export interface MemoryAdapter extends ChatAdapter {
	/** Current text of each message, in send order. */
	readonly messages: Map<string, string>;
	/** Open questions by prompt id. */
	readonly prompts: Map<string, string>;
	/** Every send, edit and removal in order, as `send <text>`, `edit <text>`, `remove <text>`. */
	readonly history: string[];
	/** The key of each send that had one. */
	readonly keys: string[];
	/** Replies to command events, by event id. */
	readonly replies: { id: string; text: string }[];
	/** Message ids handed to `adopt`, in order. */
	readonly adopted: string[];
	/** The user runs a platform command; resolves with its replies. */
	command(
		route: string,
		name: string,
		args?: string,
		sender?: Sender,
	): Promise<string[]>;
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

/**
 * `messages`: the platform's messages, shared to restart a chat service against
 * the same channel; each adapter's ids are its own (`a1-m1`, `a2-m1`, ...).
 */
let adapters = 0;
export function memoryAdapter(
	messages = new Map<string, string>(),
): MemoryAdapter {
	const run = `a${++adapters}`;
	const adopted: string[] = [];
	const prompts = new Map<string, string>();
	const history: string[] = [];
	const keys: string[] = [];
	const replies: { id: string; text: string }[] = [];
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
		history,
		keys,
		replies,
		adopted,
		adopt(_route, id) {
			adopted.push(id);
		},
		async command(route, name, args = "", sender = OWNER) {
			const id = `c${++next}`;
			await handler?.({ kind: "command", route, sender, id, name, args });
			return replies.filter((r) => r.id === id).map((r) => r.text);
		},
		ended,
		visible,
		async start(h) {
			handler = h;
		},
		async send(_route, text, options) {
			const id = `${run}-m${++next}`;
			messages.set(id, text);
			history.push(`send ${text}`);
			if (options?.key !== undefined) keys.push(options.key);
			return id;
		},
		async reply(id, text) {
			replies.push({ id, text });
		},
		async remove(_route, id) {
			const text = messages.get(id);
			if (text === undefined) throw new PermanentSendError(`no message ${id}`);
			messages.delete(id);
			history.push(`remove ${text}`);
		},
		async edit(_route, id, text) {
			if (!messages.has(id)) throw new PermanentSendError(`no message ${id}`);
			messages.set(id, text);
			history.push(`edit ${text}`);
		},
		async attach(_route, name) {
			const id = `${run}-m${++next}`;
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
