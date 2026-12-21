// Durable answer delivery (CHAT-4; spec: Message flow step 5). When a run on a
// chat route answers, an `afterRun` hook starts a `tern.deliver` task, which
// pi durable creates once per run. The task posts the answer through the chat
// that is attached, retrying with backoff until it is accepted; a permanent
// refusal is logged and given up. Its key is the task ID, so a rerun after a
// crash sends with the same key and the platform posts the answer once. The run
// stays open until the task ends, so later messages queue (#41, Q4).
import {
	defineExtension,
	defineTask,
	type EntryId,
	type Extension,
	GenerationTask,
	hook,
	hookTask,
} from "@earendil-works/pi-durable";
import { PermanentSendError } from "../../chat/adapter.js";
import { RoutesDoc } from "../../chat/routes.js";
import type { Logger } from "../../core/log.js";

/** Posts `text` on `route`; the same `key` means the same message. */
export type Deliverer = (
	route: string,
	text: string,
	key: string,
) => Promise<void>;

/** Where delivery tasks send: the chat attaches once it is listening. */
export interface Deliveries {
	attach(deliverer: Deliverer): void;
	detach(deliverer: Deliverer): void;
	readonly current: Deliverer | undefined;
}

export function deliveries(): Deliveries {
	let current: Deliverer | undefined;
	return {
		attach(deliverer) {
			current = deliverer;
		},
		detach(deliverer) {
			if (current === deliverer) current = undefined;
		},
		get current() {
			return current;
		},
	};
}

/** Retry delays: 2 s, doubling, at most 5 minutes. */
export const BACKOFF = { baseMs: 2_000, maxMs: 300_000 } as const;

type Input = { route: string; entry: number };
type State = { phase: "send"; attempt: number };
type Result = { delivered: boolean };

/** The text blocks of an assistant entry. */
function textOf(model: readonly unknown[] | undefined): string {
	const content = (model?.[0] as { content?: unknown } | undefined)?.content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((b: { type?: string; text?: string }) =>
			b.type === "text" && typeof b.text === "string" ? [b.text] : [],
		)
		.join("");
}

export function deliverExtension(options: {
	readonly deliveries: Deliveries;
	readonly log: Logger;
}): Extension {
	const { log } = options;
	const done = (delivered: boolean) => () => ({
		status: "terminal" as const,
		outcome: { status: "completed" as const, result: { delivered } },
	});
	const DeliverTask = defineTask<Input, State, Result>({
		name: "tern.deliver",
		version: 1,
		initial: () => ({ phase: "send", attempt: 0 }),
		phases: {
			send: async (task, runtime, context) => {
				const { attempt } = task.state.checkpoint;
				const entry = await runtime.entry(task.input.entry as EntryId, context);
				const text = textOf(entry?.model);
				if (text === "") {
					await runtime.commit(done(false), context);
					return;
				}
				const send = options.deliveries.current;
				try {
					if (send === undefined) throw new Error("no chat is attached");
					await send(task.input.route, text, `tern.deliver:${runtime.taskId}`);
				} catch (error) {
					if (error instanceof PermanentSendError) {
						log.warn("answer not delivered", {
							task: runtime.taskId,
							error: error.message,
						});
						await runtime.commit(done(false), context);
						return;
					}
					log.info("answer delivery failed; retrying", {
						task: runtime.taskId,
						attempt,
						error: error instanceof Error ? error.name : "unknown",
					});
					const delay = Math.min(BACKOFF.maxMs, BACKOFF.baseMs * 2 ** attempt);
					await runtime.sleepUntil(
						runtime.now() + delay,
						{ phase: "send", attempt: attempt + 1 },
						context,
					);
					return;
				}
				await runtime.commit(done(true), context);
			},
		},
		abort: async (_task, runtime, context) => {
			await runtime.commit(
				() => ({ status: "terminal", outcome: { status: "aborted" } }),
				context,
			);
		},
	});
	return defineExtension({
		name: "tern-deliver",
		tasks: [DeliverTask],
		hooks: [
			hook(GenerationTask, {
				afterRun: async (run, api, context) => {
					const routes = (await api.snapshot(RoutesDoc, context))?.routes ?? {};
					const route = Object.entries(routes).find(
						([, r]) => r.conversation === api.conversationId,
					)?.[0];
					if (route === undefined) return undefined;
					return {
						tasks: [hookTask(DeliverTask, { route, entry: run.answer })],
					};
				},
			}),
		],
	});
}
