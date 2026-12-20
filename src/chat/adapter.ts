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
	  };

export interface ChatAdapter {
	/** Starts delivering events; resolves once the adapter is listening. */
	start(onEvent: (event: ChatEvent) => Promise<void>): Promise<void>;
	/** Posts a message and returns its id. */
	send(route: string, text: string): Promise<string>;
	/** Replaces the text of a message `send()` returned. */
	edit(route: string, id: string, text: string): Promise<void>;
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
