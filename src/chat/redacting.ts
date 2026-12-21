// The one outbound redaction point for chats (spec: Security model, Secret
// exfiltration): every message, edit, question and attachment goes through
// `redact` before the platform sees it. Attachments must be UTF-8 text, since
// anything else cannot be checked (fail closed).
import type { ChatAdapter } from "./adapter.js";

export function redacting(
	adapter: ChatAdapter,
	redact: (text: string) => string,
): ChatAdapter {
	return {
		start: (onEvent) => adapter.start(onEvent),
		send: (route, text, options) => adapter.send(route, redact(text), options),
		edit: (route, id, text) => adapter.edit(route, id, redact(text)),
		reply: (id, text) => adapter.reply(id, redact(text)),
		adopt: (route, id) => adapter.adopt(route, id),
		remove: (route, id) => adapter.remove(route, id),
		attach: async (route, name, bytes) => {
			let text: string;
			try {
				text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			} catch {
				throw new Error(
					`attachment ${name} is not UTF-8 text, so it was not sent`,
				);
			}
			return adapter.attach(
				route,
				redact(name),
				new TextEncoder().encode(redact(text)),
			);
		},
		ask: (route, question, choices) =>
			adapter.ask(route, redact(question), choices.map(redact)),
		stop: () => adapter.stop(),
		get ended() {
			return adapter.ended;
		},
	};
}
