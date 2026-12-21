// Connects a ChatAdapter to durable conversations: one conversation per route
// (`tern.routes`), set up from the route's profile; user messages queue as
// follow-ups (CHAT-3), answers stream into one message that is edited as it
// grows, approval requests become questions whose answers are `tern.approval`
// signals. After a crash pi durable retries the cut-off request, and the
// reopened watch shows the rest of the answer.
import {
	type Conversation,
	type ConversationId,
	type ConversationView,
	defineDoc,
	type Harness,
	LiveDoc,
	type LiveState,
	type ModelRef,
	type TaskId,
} from "@earendil-works/pi-durable";
import type { Profile } from "../core/config/index.js";
import { CONTEXT } from "../core/durable.js";
import type { Logger } from "../core/log.js";
import { Approval } from "../extensions/approvals/index.js";
import { Binding } from "../extensions/policy/index.js";
import type { ChatAdapter, ChatEvent } from "./adapter.js";

type RoutesState = {
	routes: Record<string, { conversation: number; profile: string }>;
};

export const RoutesDoc = defineDoc<RoutesState>({
	kind: "tern.routes",
	version: 1,
	scope: "session",
	initial: () => ({ routes: {} }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});

export const HELP =
	"Commands: /new starts a new conversation, /stop stops the current answer, /steer <text> changes it.";

export interface ChatOptions {
	readonly harness: Harness;
	readonly adapter: ChatAdapter;
	readonly profiles: ReadonlyMap<string, Profile>;
	/** The model a profile's conversations use: its chain (core/chain.ts). */
	readonly model: (profile: string) => ModelRef;
	readonly log: Logger;
}

export interface Chat {
	/** Binds `route` to its conversation, creating one for `profile` if it has none. */
	open(route: string, profile: string): Promise<void>;
	close(): Promise<void>;
}

type Message = {
	role: string;
	content?: unknown;
	stopReason?: string;
};

/** The text blocks of an assistant message. */
function textOf(message: Message | undefined): string {
	if (!Array.isArray(message?.content)) return "";
	return message.content
		.flatMap((b: { type?: string; text?: string }) =>
			b.type === "text" && typeof b.text === "string" ? [b.text] : [],
		)
		.join("");
}

/** The arguments of tool call `callId`, from the assistant entries in view. */
function callArguments(view: ConversationView, callId: string): unknown {
	for (const entry of view.entries) {
		const message = entry.model?.[0] as Message | undefined;
		if (entry.kind !== "pi.assistant" || !Array.isArray(message?.content))
			continue;
		for (const block of message.content as {
			type?: string;
			id?: string;
			arguments?: unknown;
		}[]) {
			if (block.type === "toolCall" && block.id === callId)
				return block.arguments;
		}
	}
	return undefined;
}

class Route {
	conversation!: Conversation;
	private stopWatch: (() => Promise<unknown>) | undefined;
	private live: string | undefined; // id of the message the current answer streams into
	private streamed = ""; // its text so far
	private seen = 0; // newest entry id rendered
	private lastFailure: TaskId | undefined;
	private readonly asked = new Set<TaskId>(); // tool tasks already asked about
	readonly prompts = new Map<string, { taskId: TaskId; key: string }>();
	private rendering = Promise.resolve();
	private recheck: NodeJS.Timeout | undefined;

	constructor(
		readonly id: string,
		readonly profile: string,
		private readonly options: ChatOptions,
	) {}

	async bind(conversation: Conversation): Promise<void> {
		await this.unbind();
		this.conversation = conversation;
		this.live = undefined;
		this.streamed = "";
		this.asked.clear();
		this.prompts.clear();
		const watch = await conversation.watch(CONTEXT);
		this.seen = watch.value.entries.at(-1)?.id ?? 0;
		this.lastFailure = this.liveOf(watch.value).runFailure?.taskId;
		this.queue(watch.value);
		watch.start(async (call) => {
			if (call.kind === "value") this.queue(call.value);
		});
		this.stopWatch = () => watch.stop();
	}

	async unbind(): Promise<void> {
		clearTimeout(this.recheck);
		this.recheck = undefined;
		await this.stopWatch?.();
		this.stopWatch = undefined;
		await this.rendering;
	}

	liveOf(view: ConversationView): LiveState {
		return (view.docs["pi.live"] ?? {}) as LiveState;
	}

	/** Renders views one at a time, in order; a failure is logged, not thrown. */
	private queue(view: ConversationView): void {
		this.rendering = this.rendering
			.then(() => this.render(view))
			.catch((error: unknown) =>
				this.options.log.warn("chat render failed", {
					route: this.id,
					error: error instanceof Error ? error.name : "unknown",
				}),
			);
	}

	private recheckSoon(view: ConversationView): void {
		if (this.recheck !== undefined || this.stopWatch === undefined) return;
		this.recheck = setTimeout(() => {
			this.recheck = undefined;
			this.queue(view);
		}, 100);
	}

	private async show(text: string): Promise<void> {
		const { adapter } = this.options;
		if (this.live === undefined) this.live = await adapter.send(this.id, text);
		else if (text !== this.streamed)
			await adapter.edit(this.id, this.live, text);
		this.streamed = text;
	}

	private async render(view: ConversationView): Promise<void> {
		const { adapter, harness } = this.options;
		for (const entry of view.entries) {
			if (entry.id <= this.seen) continue;
			this.seen = entry.id;
			if (entry.kind !== "pi.assistant") continue;
			const message = entry.model?.[0] as Message | undefined;
			if (message?.stopReason === "error" || message?.stopReason === "aborted")
				continue;
			const text = textOf(message);
			if (text !== "") await this.show(text);
			this.live = undefined;
			this.streamed = "";
		}
		const live = this.liveOf(view);
		const partial = textOf(live.generation?.message as Message | undefined);
		if (partial !== "") await this.show(partial);

		for (const slot of live.tools ?? []) {
			if (
				slot.status !== "sleeping" ||
				slot.taskId === undefined ||
				this.asked.has(slot.taskId)
			)
				continue;
			const task = await harness.getTask(slot.taskId, CONTEXT);
			const state = task?.state;
			const wait =
				state?.status === "sleeping"
					? state.signals?.find((s) => s.signal === Approval.name)
					: undefined;
			if (state?.status !== "sleeping") {
				// On reopen a parked gate runs again before it sleeps; going back to
				// sleep changes nothing in the view, so look again shortly.
				this.recheckSoon(view);
				continue;
			}
			if (wait === undefined) continue;
			this.asked.add(slot.taskId);
			const args = JSON.stringify(callArguments(view, slot.callId) ?? {});
			const prompt = await adapter.ask(
				this.id,
				`Tern wants to run ${slot.name} ${args}. Approve?`,
				["yes", "no"],
			);
			this.prompts.set(prompt, { taskId: slot.taskId, key: wait.key });
		}

		const failure = live.runFailure;
		if (failure !== undefined && failure.taskId !== this.lastFailure) {
			this.lastFailure = failure.taskId;
			this.live = undefined;
			this.streamed = "";
			await adapter.send(
				this.id,
				failure.reason === "aborted"
					? "Stopped."
					: `Tern could not answer (${failure.reason})${failure.detail ? `: ${failure.detail}` : "."}`,
			);
		}
	}
}

export function startChat(options: ChatOptions): Chat {
	const { harness, adapter, log } = options;
	const routes = new Map<string, Route>();

	const create = async (
		route: string,
		profile: string,
	): Promise<Conversation> => {
		const p = options.profiles.get(profile);
		if (p === undefined) throw new Error(`no profile ${profile}`);
		// A crash before the route commit leaves an unused, empty conversation.
		const conversation = await harness.createConversation(
			{
				ownership: { kind: "ownerless" },
				agent: {
					model: options.model(profile),
					instructions: p.persona,
					maxTurns: p.budget.maxTurnsPerRun,
				},
			},
			CONTEXT,
		);
		await harness.commit(async (tx) => {
			(await tx.doc(RoutesDoc)).routes[route] = {
				conversation: conversation.id,
				profile,
			};
			(await tx.doc(Binding, conversation.id)).profile = profile;
		}, CONTEXT);
		return conversation;
	};

	const liveOf = async (id: ConversationId) =>
		(await harness.snapshot(LiveDoc, id, CONTEXT)) as LiveState | undefined;
	const busy = async (route: Route) =>
		(await liveOf(route.conversation.id))?.run !== undefined;

	const onMessage = async (route: Route, text: string) => {
		if (text === "/new") {
			await route.bind(await create(route.id, route.profile));
			await adapter.send(route.id, "Started a new conversation.");
			return;
		}
		if (text === "/stop") {
			if (await busy(route)) await route.conversation.abort(CONTEXT);
			else await adapter.send(route.id, "Nothing to stop.");
			return;
		}
		if (text === "/steer" || text.startsWith("/steer ")) {
			const content = text.slice("/steer".length).trim();
			if (content === "") {
				await adapter.send(route.id, HELP);
				return;
			}
			const isBusy = await busy(route);
			await route.conversation.submit(
				{
					type: "input",
					content,
					...(isBusy ? { whenBusy: "steer" as const } : {}),
				},
				CONTEXT,
			);
			if (!isBusy)
				await adapter.send(
					route.id,
					"Nothing to steer, so Tern answers it as a new message.",
				);
			return;
		}
		if (text.startsWith("/")) {
			await adapter.send(route.id, HELP);
			return;
		}
		const isBusy = await busy(route);
		await route.conversation.submit({ type: "input", content: text }, CONTEXT);
		if (isBusy)
			await adapter.send(
				route.id,
				"Queued: Tern answers it after the current reply.",
			);
	};

	const onEvent = async (event: ChatEvent) => {
		const route = routes.get(event.route);
		if (route === undefined) return;
		if (event.kind === "message") {
			await onMessage(route, event.text);
			return;
		}
		const prompt = route.prompts.get(event.prompt);
		if (prompt === undefined) return;
		if (!event.sender.owner) {
			await adapter.send(
				route.id,
				"Only an owner can answer approval requests.",
			);
			return;
		}
		route.prompts.delete(event.prompt);
		const result = await harness.signal(
			prompt.taskId,
			Approval,
			prompt.key,
			{ allow: event.choice === "yes", by: event.sender.id },
			CONTEXT,
		);
		if (result !== "delivered")
			await adapter.send(
				route.id,
				`The approval request is no longer open (${result}).`,
			);
	};
	const started = adapter.start(async (event) => {
		try {
			await onEvent(event);
		} catch (error) {
			log.warn("chat event failed", {
				route: event.route,
				error: error instanceof Error ? error.name : "unknown",
			});
			await adapter
				.send(event.route, "Something went wrong; see the log.")
				.catch(() => {});
		}
	});

	return {
		async open(route, profile) {
			await started;
			const stored = (await harness.snapshot(RoutesDoc, CONTEXT))?.routes[
				route
			];
			const existing =
				stored === undefined
					? undefined
					: await harness.conversation(
							stored.conversation as ConversationId,
							CONTEXT,
						);
			// Conversations made before tern.binding existed (#42) get one now.
			if (
				existing !== undefined &&
				stored !== undefined &&
				!(await harness.snapshot(Binding, existing.id, CONTEXT))?.profile
			) {
				await harness.commit(async (tx) => {
					(await tx.doc(Binding, existing.id)).profile = stored.profile;
				}, CONTEXT);
			}
			const state = new Route(route, stored?.profile ?? profile, options);
			routes.set(route, state);
			await state.bind(existing ?? (await create(route, profile)));
		},
		async close() {
			await adapter.stop();
			for (const route of routes.values()) await route.unbind();
		},
	};
}
