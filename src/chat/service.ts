// Connects a ChatAdapter to durable conversations: one conversation per route
// (`tern.routes`), set up from the route's profile; user messages queue as
// follow-ups (CHAT-3), answers stream into one message that is edited as it
// grows, approval requests become questions whose answers are `tern.approval`
// signals. After a crash pi durable retries the cut-off request, and the
// reopened watch shows the rest of the answer. Routes open up front (the CLI)
// or on their first message (Discord, through `profileFor`); a route starts a
// new conversation when its profile changed, and with `resets` after idling or
// once compaction no longer keeps its context small (spec: Session boundaries).
import {
	CompactionEntry,
	type Conversation,
	type ConversationId,
	type ConversationView,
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
import type { Deliverer, Deliveries } from "../extensions/deliver/index.js";
import { Binding } from "../extensions/policy/index.js";
import {
	type ChatAdapter,
	type ChatEvent,
	PermanentSendError,
	type Sender,
} from "./adapter.js";
import { type Chosen, RoutesDoc } from "./routes.js";

export { RoutesDoc } from "./routes.js";

export const HELP =
	"Commands: /new starts a new conversation, /stop stops the current answer, /steer <text> changes it, /profile [name] shows or changes the profile, /model shows the models, /usage shows today's spend, /status shows how Tern is running.";

export interface ChatOptions {
	readonly harness: Harness;
	readonly adapter: ChatAdapter;
	readonly profiles: ReadonlyMap<string, Profile>;
	/** The model a profile's conversations use: its chain (core/chain.ts). */
	readonly model: (profile: string) => ModelRef;
	readonly log: Logger;
	/** The clock the durable store uses (`HarnessOptions.now`); Date.now by default. */
	readonly now?: () => number;
	/** The text of `/model`, `/usage` and `/status` (chat/info.ts). */
	readonly info?: (
		command: "model" | "usage" | "status",
		on: { readonly profile: string; readonly conversation: ConversationId },
	) => Promise<string>;
	/** Where tern.deliver tasks post answers; the chat attaches once listening. */
	readonly deliveries?: Deliveries;
	/** The profile of a route not open yet; undefined ignores its events. */
	readonly profileFor?: (route: string) => string | undefined;
	/** When a route starts afresh before its next message (discord.sessions). */
	readonly resets?: {
		readonly idleHours: number;
		readonly contextFraction: number;
		/** The context window of a profile's model, in tokens. */
		readonly contextWindow: (profile: string) => number;
	};
}

export interface Chat {
	/** Resolves once the adapter is listening; rejects if it cannot start. */
	readonly started: Promise<void>;
	/** Binds `route` to its conversation, creating one for `profile` if it has none. */
	open(route: string, profile: string): Promise<void>;
	close(): Promise<void>;
}

type Message = {
	role: string;
	content?: unknown;
};

/** The status line while a run works (CHAT-4); undefined once it has ended. */
function statusLine(live: LiveState): string | undefined {
	if (live.run === undefined) return undefined;
	if (live.generation?.retry !== undefined) return "Retrying…";
	const names = (status: readonly string[]) => {
		const found = [
			...new Set(
				(live.tools ?? [])
					.filter((t) => status.includes(t.status))
					.map((t) => `\`${t.name}\``),
			),
		];
		return found.length === 0 ? undefined : found.join(", ");
	};
	const running = names(["pending", "running"]);
	if (running !== undefined) return `Running ${running}…`;
	const parked = names(["sleeping", "waiting"]);
	if (parked !== undefined) return `Waiting to run ${parked}…`;
	return "Thinking…";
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

/**
 * Tokens the newest request after a compaction used, or 0 before any: the
 * context reset applies once compaction no longer keeps the context small
 * (spec: Session boundaries).
 */
function tokensAfterCompaction(view: ConversationView | undefined): number {
	let compacted = false;
	let tokens = 0;
	for (const entry of view?.entries ?? []) {
		if (entry.kind === CompactionEntry.kind) {
			compacted = true;
			tokens = 0;
		} else if (compacted && entry.kind === "pi.assistant") {
			const usage = (entry.model?.[0] as { usage?: { totalTokens?: number } })
				?.usage;
			if (typeof usage?.totalTokens === "number") tokens = usage.totalTokens;
		}
	}
	return tokens;
}

class Route {
	conversation!: Conversation;
	/** Time of the latest message, when known. */
	lastAt: number | undefined;
	/** A `/profile` choice in force, if any. */
	chosen: Chosen | undefined;
	/** The newest view, for the context reset. */
	view: ConversationView | undefined;
	private stopWatch: (() => Promise<unknown>) | undefined;
	private status: string | undefined; // id of the status message
	private statusText = "";
	private lastFailure: TaskId | undefined;
	private readonly asked = new Set<TaskId>(); // tool tasks already asked about
	readonly prompts = new Map<string, { taskId: TaskId; key: string }>();
	private rendering = Promise.resolve();
	private recheck: NodeJS.Timeout | undefined;

	constructor(
		readonly id: string,
		public profile: string,
		private readonly options: ChatOptions,
	) {}

	/** `status`: a status message a previous process left, to reuse or delete (#52). */
	async bind(conversation: Conversation, status?: string): Promise<void> {
		await this.unbind();
		await this.clearStatus();
		if (status !== undefined) {
			this.options.adapter.adopt(this.id, status);
			this.status = status; // the first render edits it to the current line, or deletes it
		}
		this.conversation = conversation;
		this.asked.clear();
		this.prompts.clear();
		const watch = await conversation.watch(CONTEXT);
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
		this.view = view;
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

	private async showStatus(text: string): Promise<void> {
		const { adapter } = this.options;
		if (this.status !== undefined && text !== this.statusText) {
			try {
				await adapter.edit(this.id, this.status, text);
			} catch (error) {
				// Deleted by hand, or left by a process the platform cannot edit for: post anew.
				if (!(error instanceof PermanentSendError)) throw error;
				this.status = undefined;
			}
		}
		if (this.status === undefined) {
			this.status = await adapter.send(this.id, text);
			await this.storeStatus(this.status);
		}
		this.statusText = text;
	}

	/** Deletes the status message: the answer, posted by tern.deliver, stands alone (#41, Q1). */
	private async clearStatus(): Promise<void> {
		const id = this.status;
		this.status = undefined;
		this.statusText = "";
		if (id === undefined) return;
		try {
			await this.options.adapter.remove(this.id, id);
		} catch (error) {
			if (!(error instanceof PermanentSendError)) throw error; // already gone
		}
		await this.storeStatus(undefined);
	}

	/** Keeps the status message's id with the route, so a restart can find it (#52). */
	private async storeStatus(id: string | undefined): Promise<void> {
		await this.options.harness.commit(async (tx) => {
			const record = (await tx.doc(RoutesDoc)).routes[this.id];
			if (record === undefined) return;
			if (id === undefined) delete record.status;
			else record.status = id;
		}, CONTEXT);
	}

	/** The answer itself is posted by the tern.deliver task, not here. */
	private async render(view: ConversationView): Promise<void> {
		const { adapter, harness } = this.options;
		const live = this.liveOf(view);
		const line = statusLine(live);
		if (line !== undefined) await this.showStatus(line);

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
			await adapter.send(
				this.id,
				failure.reason === "aborted"
					? "Stopped."
					: `Tern could not answer (${failure.reason})${failure.detail ? `: ${failure.detail}` : "."}`,
			);
		}
		if (line === undefined) await this.clearStatus();
	}
}

export function startChat(options: ChatOptions): Chat {
	const { harness, adapter, log } = options;
	const routes = new Map<string, Route>();
	const now = options.now ?? Date.now;

	/**
	 * Gives `route` a new conversation. The route record, the profile binding and
	 * the first message, if any, are stored in one commit (Message flow step 2);
	 * a crash before it leaves an unused, empty conversation.
	 */
	const create = async (
		route: Route,
		profile: string,
		first?: string,
	): Promise<void> => {
		const p = options.profiles.get(profile);
		if (p === undefined) throw new Error(`no profile ${profile}`);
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
		route.profile = profile;
		// Watch first, so the answer to `first` cannot slip past the watch.
		await route.bind(conversation);
		const at = now();
		await harness.commit(async (tx) => {
			if (first !== undefined) {
				await conversation.admit(tx, { type: "input", content: first });
			}
			(await tx.doc(RoutesDoc)).routes[route.id] = {
				conversation: conversation.id,
				profile,
				...(first === undefined ? {} : { lastAt: at }),
				...(route.chosen === undefined ? {} : { chosen: route.chosen }),
			};
			(await tx.doc(Binding, conversation.id)).profile = profile;
		}, CONTEXT);
		if (first !== undefined) route.lastAt = at;
	};

	/** Admits a message and records when it came, in one commit. */
	const submit = async (
		route: Route,
		draft: { type: "input"; content: string; whenBusy?: "steer" },
	): Promise<void> => {
		const at = now();
		await harness.commit(async (tx) => {
			await route.conversation.admit(tx, draft);
			const stored = (await tx.doc(RoutesDoc)).routes[route.id];
			if (stored !== undefined) stored.lastAt = at;
		}, CONTEXT);
		route.lastAt = at;
	};

	/**
	 * The profile the route should use: a `/profile` choice while the configured
	 * profile is still the one it replaced; otherwise the configured one, since a
	 * config change wins (#40 Q3, #43 Q2).
	 */
	const desired = (route: Route): string => {
		const configured = options.profileFor?.(route.id);
		const chosen = route.chosen;
		if (chosen !== undefined) {
			if (configured === undefined || configured === chosen.base) {
				return chosen.profile;
			}
			route.chosen = undefined; // stored with the next conversation
		}
		return configured ?? route.profile;
	};

	/** Why the route's next message starts a new conversation, if it does. */
	const staleBecause = (route: Route): string | undefined => {
		const profile = desired(route);
		if (profile !== route.profile) {
			return `this channel now uses the ${profile} profile`;
		}
		const resets = options.resets;
		if (resets === undefined) return undefined;
		if (
			route.lastAt !== undefined &&
			now() - route.lastAt >= resets.idleHours * 3_600_000
		) {
			return `idle for ${resets.idleHours} hours`;
		}
		if (
			tokensAfterCompaction(route.view) >
			resets.contextFraction * resets.contextWindow(route.profile)
		) {
			return "the last one was nearly full";
		}
		return undefined;
	};

	const liveOf = async (id: ConversationId) =>
		(await harness.snapshot(LiveDoc, id, CONTEXT)) as LiveState | undefined;
	const busy = async (route: Route) =>
		(await liveOf(route.conversation.id))?.run !== undefined;

	/**
	 * Runs a command (CHAT-5): a Discord slash command, or a `/` line typed in
	 * any chat. `reply` answers the sender, privately where the platform can.
	 */
	const onCommand = async (
		route: Route,
		sender: Sender,
		name: string,
		args: string,
		reply: (text: string) => Promise<void>,
		privately: boolean,
	) => {
		switch (name) {
			case "new":
				await create(route, desired(route));
				await reply("Started a new conversation.");
				return;
			case "stop":
				if (await busy(route)) {
					await route.conversation.abort(CONTEXT);
					if (privately) await reply("Stopping the current answer.");
				} else await reply("Nothing to stop.");
				return;
			case "steer": {
				if (args === "") {
					await reply(HELP);
					return;
				}
				const isBusy = await busy(route);
				await submit(route, {
					type: "input",
					content: args,
					...(isBusy ? { whenBusy: "steer" as const } : {}),
				});
				if (!isBusy) {
					await reply("Nothing to steer, so Tern answers it as a new message.");
				} else if (privately) await reply("Steering the current answer.");
				return;
			}
			case "profile":
				await onProfile(route, sender, args, reply, privately);
				return;
			case "model":
			case "usage":
			case "status": {
				if (name !== "model" && !sender.owner) {
					await reply(`Only an owner can use /${name}.`);
					return;
				}
				const text = await options.info?.(name, {
					profile: route.profile,
					conversation: route.conversation.id,
				});
				await reply(text ?? `/${name} is not available here.`);
				return;
			}
			default:
				await reply(HELP);
		}
	};

	/** `/profile [name|default]`: owners only (#43 Q1); the choice sticks (Q2). */
	const onProfile = async (
		route: Route,
		sender: Sender,
		args: string,
		reply: (text: string) => Promise<void>,
		privately: boolean,
	) => {
		const names = [...options.profiles.keys()].sort();
		if (args === "") {
			await reply(
				`This conversation uses the ${route.profile} profile. Profiles: ${names.join(", ")}.`,
			);
			return;
		}
		if (!sender.owner) {
			await reply("Only an owner can change the profile.");
			return;
		}
		const base =
			route.chosen?.base ?? options.profileFor?.(route.id) ?? route.profile;
		const target = args === "default" ? base : args;
		if (!options.profiles.has(target)) {
			await reply(`No profile ${target}. Profiles: ${names.join(", ")}.`);
			return;
		}
		route.chosen = target === base ? undefined : { profile: target, base };
		await create(route, target);
		const notice = `Started a new conversation on the ${target} profile.`;
		await adapter.send(route.id, notice);
		if (privately) await reply(notice);
	};

	const onMessage = async (route: Route, sender: Sender, text: string) => {
		if (text.startsWith("/")) {
			const command = text.slice(1).split(/\s+/)[0] ?? "";
			const args = text.slice(1 + command.length).trim();
			await onCommand(
				route,
				sender,
				command,
				args,
				(t) => adapter.send(route.id, t).then(() => {}),
				false,
			);
			return;
		}
		const isBusy = await busy(route);
		const stale = isBusy ? undefined : staleBecause(route);
		if (stale !== undefined) {
			await adapter.send(route.id, `Started a new conversation (${stale}).`);
			await create(route, desired(route), text);
			return;
		}
		await submit(route, { type: "input", content: text });
		if (isBusy)
			await adapter.send(
				route.id,
				"Queued: Tern answers it after the current reply.",
			);
	};

	const onEvent = async (event: ChatEvent) => {
		let route = routes.get(event.route);
		if (route === undefined) {
			const profile = options.profileFor?.(event.route);
			if (profile === undefined || event.kind === "choice") return;
			// A first message that is not a command goes in the route's first commit.
			const first =
				event.kind === "message" && !event.text.startsWith("/")
					? event.text
					: undefined;
			const opened = await open(event.route, profile, first);
			if (opened.admitted) return;
			route = opened.route;
		}
		if (event.kind === "message") {
			await onMessage(route, event.sender, event.text);
			return;
		}
		if (event.kind === "command") {
			const { id } = event;
			await onCommand(
				route,
				event.sender,
				event.name,
				event.args.trim(),
				(text) => adapter.reply(id, text),
				true,
			);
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
	/** Binds `id` to its stored conversation, or creates one, admitting `first`. */
	const open = async (
		id: string,
		profile: string,
		first?: string,
	): Promise<{ route: Route; admitted: boolean }> => {
		const stored = (await harness.snapshot(RoutesDoc, CONTEXT))?.routes[id];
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
		const route = new Route(id, stored?.profile ?? profile, options);
		route.lastAt = stored?.lastAt;
		route.chosen = stored?.chosen;
		routes.set(id, route);
		if (existing !== undefined) {
			await route.bind(existing, stored?.status);
			return { route, admitted: false };
		}
		await create(route, profile, first);
		return { route, admitted: first !== undefined };
	};

	// One event at a time per route, so a route opens and resets once.
	const pending = new Map<string, Promise<void>>();
	const serial = async (id: string, work: () => Promise<void>) => {
		const next = (pending.get(id) ?? Promise.resolve()).then(work);
		pending.set(id, next);
		try {
			await next;
		} finally {
			if (pending.get(id) === next) pending.delete(id);
		}
	};
	const handle = async (event: ChatEvent) => {
		try {
			await onEvent(event);
		} catch (error) {
			log.warn("chat event failed", {
				route: event.route,
				error: error instanceof Error ? error.name : "unknown",
			});
			const sorry = "Something went wrong; see the log.";
			// A command waits for its reply (a Discord interaction would hang).
			await (event.kind === "command"
				? adapter.reply(event.id, sorry)
				: adapter.send(event.route, sorry)
			).catch(() => {});
		}
	};
	const listening = adapter.start((event) =>
		serial(event.route, () => handle(event)),
	);

	const deliverer: Deliverer = async (route, text, key) => {
		await adapter.send(route, text, { key });
	};
	void listening.then(
		() => options.deliveries?.attach(deliverer),
		() => {},
	);

	// A route whose record has a status message had a run working when the last
	// process stopped: open it now, so the run's status, prompts and the old
	// message are dealt with before anyone writes again (#52).
	const started = listening.then(async () => {
		const stored = (await harness.snapshot(RoutesDoc, CONTEXT))?.routes ?? {};
		for (const [id, record] of Object.entries(stored)) {
			if (record.status === undefined) continue;
			await serial(id, async () => {
				if (!routes.has(id)) await open(id, record.profile);
			}).catch((error: unknown) =>
				log.warn("chat route did not reopen", {
					route: id,
					error: error instanceof Error ? error.name : "unknown",
				}),
			);
		}
	});

	return {
		started,
		async open(route, profile) {
			await started;
			await serial(route, async () => {
				if (!routes.has(route)) await open(route, profile);
			});
		},
		async close() {
			options.deliveries?.detach(deliverer);
			await adapter.stop();
			for (const route of routes.values()) await route.unbind();
		},
	};
}
