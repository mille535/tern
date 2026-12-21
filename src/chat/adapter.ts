// The chat platform boundary (CHAT-7). The chat service (chat/service.ts) talks
// only to this interface; Discord, the CLI and later platforms implement it.

/** Who sent an event. Only owners may answer approval requests. */
export interface Sender {
	readonly id: string;
	readonly owner: boolean;
}

/** A user's message, or a user's answer to an `ask()`. Routes name a chat place, such as `cli:assistant`. */
export type ChatEvent =
	| {
			readonly kind: "message";
			readonly route: string;
			readonly sender: Sender;
			readonly text: string;
	  }
	| {
			readonly kind: "choice";
			readonly route: string;
			readonly sender: Sender;
			readonly prompt: string;
			readonly choice: string;
	  }
	| {
			/** A platform command, such as a Discord slash command; answer it with `reply(id)`. */
			readonly kind: "command";
			readonly route: string;
			readonly sender: Sender;
			readonly id: string;
			readonly name: string;
			readonly args: string;
	  };

/** The platform refused a message for good (such as missing permissions); retrying cannot help. */
export class PermanentSendError extends Error {
	override readonly name = "PermanentSendError";
}

export interface SendOptions {
	/**
	 * The same key on a repeated send means the same message: a platform that can
	 * (Discord's nonce) posts it once, so a delivery rerun after a crash is not doubled.
	 */
	readonly key?: string;
}

export interface ChatAdapter {
	/** Starts delivering events; resolves once the adapter is listening. */
	start(onEvent: (event: ChatEvent) => Promise<void>): Promise<void>;
	/**
	 * Posts a message and returns its id. A platform with a length limit splits a
	 * long message or attaches it, and returns the last part's id.
	 */
	send(route: string, text: string, options?: SendOptions): Promise<string>;
	/** Replaces the text of a message `send()` returned. */
	edit(route: string, id: string, text: string): Promise<void>;
	/** Answers a `command` event, seen only by its sender where the platform allows. */
	reply(id: string, text: string): Promise<void>;
	/** Deletes a message `send()` returned, such as a finished status message. */
	remove(route: string, id: string): Promise<void>;
	/**
	 * Accepts a message an earlier Tern process sent on `route`, from Tern's own
	 * store, for `edit` and `remove` (#52). One the platform no longer has makes
	 * them throw `PermanentSendError`.
	 */
	adopt(route: string, id: string): void;
	/** Sends a file and returns its message id. */
	attach(route: string, name: string, bytes: Uint8Array): Promise<string>;
	/** Shows a question with buttons; the answer arrives as a `choice` event with the returned prompt id. */
	ask(
		route: string,
		question: string,
		choices: readonly string[],
	): Promise<string>;
	/** Stops delivering events. */
	stop(): Promise<void>;
	/** Settles when the platform side ends, such as end of input on the CLI. */
	readonly ended: Promise<void>;
}
