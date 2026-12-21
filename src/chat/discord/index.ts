// The Discord ChatAdapter (CHAT-1, CHAT-6, CHAT-7). Allowlists run before
// anything else (spec: Security model, Unauthorised user): a message is dropped
// unless its author is an owner or allowed user and it comes from an enabled DM
// or a configured guild channel. Drops are logged without content. Approval
// requests are buttons; a press counts as an owner's only for discord.ownerIds.
// Routes (CHAT-2): `discord:dm:<user>`; `discord:channel:<id>`, or
// `discord:channel:<id>:user:<user>` with per-user sessions in shared channels;
// and `discord:channel:<parent>:thread:<id>`. A channel that is not free-response
// takes only messages that mention Tern; its threads need no mention.
import { createHash, randomUUID } from "node:crypto";
import type { Logger } from "../../core/log.js";
import type { ChatAdapter, ChatEvent } from "../adapter.js";
import type { CommandCall, DiscordGateway, Inbound, Press } from "./gateway.js";
import { DISCORD_LIMIT, splitMessage } from "./split.js";

/** The `discord` config section, as far as the adapter uses it. */
export interface DiscordAccess {
	readonly ownerIds: readonly string[];
	readonly allowedUserIds: readonly string[];
	readonly dm: {
		readonly enabled: boolean;
		readonly profile?: string | undefined;
	};
	readonly guilds: readonly {
		readonly id: string;
		readonly channels: readonly {
			readonly id: string;
			readonly profile: string;
			readonly freeResponse: boolean;
		}[];
	}[];
	readonly sessions: { readonly perUserInSharedChannels: boolean };
}

/** The profile a route's conversations use, or undefined for a route Tern does not serve. */
export function discordProfile(
	access: DiscordAccess,
	defaultProfile: string,
): (route: string) => string | undefined {
	const channels = new Map(
		access.guilds.flatMap((g) =>
			g.channels.map((c) => [c.id, c.profile] as const),
		),
	);
	return (route) => {
		const parts = parseRoute(route);
		if (parts === undefined) return undefined;
		if (parts.kind === "dm") return access.dm.profile ?? defaultProfile;
		return channels.get(parts.channel);
	};
}

type RouteParts =
	| { kind: "dm"; user: string }
	| { kind: "channel"; channel: string; target: string; user?: string };

function parseRoute(route: string): RouteParts | undefined {
	const [platform, kind, id, sub, subId, ...rest] = route.split(":");
	if (
		platform !== "discord" ||
		id === undefined ||
		id === "" ||
		rest.length > 0
	) {
		return undefined;
	}
	if (kind === "dm" && sub === undefined) return { kind: "dm", user: id };
	if (kind !== "channel") return undefined;
	if (sub === undefined) return { kind: "channel", channel: id, target: id };
	if (subId === undefined || subId === "") return undefined;
	if (sub === "thread") return { kind: "channel", channel: id, target: subId };
	if (sub === "user")
		return { kind: "channel", channel: id, target: id, user: subId };
	return undefined;
}

/** Per user, owners included (#39, Q2): fixed in v1. */
export const RATE_LIMIT = { messages: 15, windowMs: 60_000 } as const;
export const SLOW_DOWN =
	"You are sending messages faster than Tern takes them (15 a minute); the rest of this minute's messages were not read.";

export interface DiscordOptions {
	readonly gateway: DiscordGateway;
	readonly access: DiscordAccess;
	readonly log: Logger;
	readonly now?: () => number;
	/** Longer messages go as `answer.md` (`discord.attachAboveChars`). */
	readonly attachAboveChars?: number;
}

const PREFIX = "tern";
export const ATTACHED = "The answer is long, so it is attached.";

/** Discord's nonce for part `part` of the send keyed `key`: 25 characters at most. */
export function nonceFor(key: string, part: number): string {
	return createHash("sha256")
		.update(`${key}\0${part}`)
		.digest("base64url")
		.slice(0, 25);
}

export function discordAdapter(options: DiscordOptions): ChatAdapter {
	const { gateway, access, log, attachAboveChars = 10_000 } = options;
	const now = options.now ?? Date.now;
	const owners = new Set(access.ownerIds);
	const allowed = new Set([...access.ownerIds, ...access.allowedUserIds]);
	const channels = new Map(
		access.guilds.flatMap((g) =>
			g.channels.map(
				(c) => [c.id, { guild: g.id, freeResponse: c.freeResponse }] as const,
			),
		),
	);
	/** The latest message id per per-user route, which answers reply to. */
	const latest = new Map<string, string>();
	/** Message ids this adapter sent, per route, so edits of others are refused. */
	const sent = new Map<string, Set<string>>();
	/** Open prompts: id → route and choices. */
	const prompts = new Map<
		string,
		{ route: string; choices: readonly string[] }
	>();
	/** Recent message times per user, for the rate limit; and who was told to slow down. */
	const recent = new Map<string, number[]>();
	const warned = new Map<string, number>();
	/** DM channel per user id. */
	const dms = new Map<string, string>();
	let onEvent: ((event: ChatEvent) => Promise<void>) | undefined;
	let stopped = false;
	let resolveEnded: () => void = () => {};
	const ended = new Promise<void>((resolve) => {
		resolveEnded = resolve;
	});

	// A DM channel identifies its user, so only guild channels are logged.
	const drop = (reason: string, message: Inbound) =>
		log.info("discord message dropped", {
			reason,
			guild: message.guildId,
			channel: message.guildId === undefined ? undefined : message.channelId,
		});

	/** The message's route, or why it has none. */
	const routeOf = (
		message: Inbound,
	): { route: string } | { reason: string } => {
		if (message.guildId === undefined) {
			return access.dm.enabled
				? { route: `discord:dm:${message.authorId}` }
				: { reason: "dm" };
		}
		const channelId = message.parentId ?? message.channelId;
		const channel = channels.get(channelId);
		if (channel?.guild !== message.guildId) return { reason: "channel" };
		if (message.parentId !== undefined) {
			return {
				route: `discord:channel:${channelId}:thread:${message.channelId}`,
			};
		}
		if (!channel.freeResponse && !message.mentioned)
			return { reason: "not mentioned" };
		return {
			route: access.sessions.perUserInSharedChannels
				? `discord:channel:${channelId}:user:${message.authorId}`
				: `discord:channel:${channelId}`,
		};
	};

	/** True when the user is within the limit; records the message. */
	const admit = (user: string): boolean => {
		const t = now();
		const times = (recent.get(user) ?? []).filter(
			(at) => t - at < RATE_LIMIT.windowMs,
		);
		if (times.length >= RATE_LIMIT.messages) {
			recent.set(user, times);
			return false;
		}
		times.push(t);
		recent.set(user, times);
		return true;
	};

	const channelOf = async (route: string): Promise<string> => {
		const parts = parseRoute(route);
		if (parts === undefined) throw new Error(`not a Discord route: ${route}`);
		if (parts.kind === "channel") return parts.target;
		const known = dms.get(parts.user);
		if (known !== undefined) return known;
		const channel = await gateway.dmChannel(parts.user);
		dms.set(parts.user, channel);
		return channel;
	};
	/** On a per-user route in a shared channel, answers reply to the user's latest message. */
	const reply = (route: string) => {
		const id =
			parseRoute(route)?.kind === "channel" ? latest.get(route) : undefined;
		return id === undefined ? {} : { replyTo: id };
	};

	const deliver = (event: ChatEvent) => {
		if (stopped || onEvent === undefined) return;
		void onEvent(event).catch((error: unknown) =>
			log.warn("discord event failed", {
				error: error instanceof Error ? error.name : "unknown",
			}),
		);
	};

	const onMessage = (message: Inbound) => {
		if (message.fromBot) return drop("bot", message);
		if (!allowed.has(message.authorId)) return drop("user", message);
		const routed = routeOf(message);
		if ("reason" in routed) return drop(routed.reason, message);
		const { route } = routed;
		if (message.content.trim() === "") return drop("empty", message);
		if (!admit(message.authorId)) {
			drop("rate", message);
			const t = now();
			// One notice per window, not one per dropped message.
			if (
				t - (warned.get(message.authorId) ?? -Infinity) >=
				RATE_LIMIT.windowMs
			) {
				warned.set(message.authorId, t);
				void gateway
					.send(message.channelId, { content: SLOW_DOWN })
					.catch(() => {});
			}
			return;
		}
		if (route.includes(":user:")) latest.set(route, message.id);
		deliver({
			kind: "message",
			route,
			sender: { id: message.authorId, owner: owners.has(message.authorId) },
			text: message.content,
		});
	};

	/** Commands waiting for their reply, by event id. */
	const pending = new Map<string, CommandCall>();

	/**
	 * A slash command passes the same allowlist, routes and rate limit as a
	 * message, without a mention. Others get no reply (fail closed).
	 */
	const onCommand = (call: CommandCall) => {
		const as: Inbound = {
			id: call.id,
			authorId: call.userId,
			fromBot: false,
			guildId: call.guildId,
			channelId: call.channelId,
			parentId: call.parentId,
			mentioned: true,
			content: call.name,
		};
		if (!allowed.has(call.userId)) return drop("user", as);
		const routed = routeOf(as);
		if ("reason" in routed) return drop(routed.reason, as);
		const limited = !admit(call.userId);
		if (limited) drop("rate", as);
		void call
			.defer()
			.then(() => {
				if (limited) return call.answer(SLOW_DOWN);
				pending.set(call.id, call);
				deliver({
					kind: "command",
					route: routed.route,
					sender: { id: call.userId, owner: owners.has(call.userId) },
					id: call.id,
					name: call.name,
					args: call.args,
				});
			})
			.catch((error: unknown) =>
				log.warn("discord command failed", {
					error: error instanceof Error ? error.name : "unknown",
				}),
			);
	};

	const onPress = (press: Press) => {
		const [prefix, prompt, index] = press.customId.split(":");
		const open = prompt === undefined ? undefined : prompts.get(prompt);
		const choice = open?.choices[Number(index)];
		if (prefix !== PREFIX || open === undefined || choice === undefined) return;
		void press.ack().catch(() => {});
		if (!allowed.has(press.userId)) {
			log.info("discord press ignored", { reason: "user" });
			return;
		}
		deliver({
			kind: "choice",
			route: open.route,
			sender: { id: press.userId, owner: owners.has(press.userId) },
			prompt: prompt as string,
			choice,
		});
	};

	const remember = (route: string, id: string) => {
		const ids = sent.get(route) ?? new Set<string>();
		ids.add(id);
		sent.set(route, ids);
		return id;
	};

	return {
		async start(handler) {
			onEvent = handler;
			await gateway.connect({
				message: onMessage,
				press: onPress,
				command: onCommand,
				closed: () => resolveEnded(),
			});
		},
		async send(route, text, options) {
			const channel = await channelOf(route);
			const nonce = (part: number) =>
				options?.key === undefined
					? {}
					: { nonce: nonceFor(options.key, part) };
			if (text.length > attachAboveChars) {
				return remember(
					route,
					await gateway.send(channel, {
						content: ATTACHED,
						file: { name: "answer.md", bytes: new TextEncoder().encode(text) },
						...reply(route),
						...nonce(0),
					}),
				);
			}
			let id = "";
			for (const [i, part] of splitMessage(text).entries()) {
				id = remember(
					route,
					await gateway.send(channel, {
						content: part,
						...(i === 0 ? reply(route) : {}),
						...nonce(i),
					}),
				);
			}
			return id;
		},
		async edit(route, id, text) {
			if (!sent.get(route)?.has(id)) {
				throw new Error(`message ${id} was not sent by Tern on ${route}`);
			}
			// Edits are status lines; a longer one is cut rather than split.
			const content =
				text.length > DISCORD_LIMIT
					? `${text.slice(0, DISCORD_LIMIT - 1)}…`
					: text;
			await gateway.edit(await channelOf(route), id, content);
		},
		async reply(id, text) {
			const call = pending.get(id);
			if (call === undefined) throw new Error(`no command ${id} is waiting`);
			pending.delete(id);
			await call.answer(
				text.length > DISCORD_LIMIT
					? `${text.slice(0, DISCORD_LIMIT - 1)}…`
					: text,
			);
		},
		adopt(route, id) {
			remember(route, id);
		},
		async remove(route, id) {
			if (!sent.get(route)?.delete(id)) {
				throw new Error(`message ${id} was not sent by Tern on ${route}`);
			}
			await gateway.remove(await channelOf(route), id);
		},
		async attach(route, name, bytes) {
			return remember(
				route,
				await gateway.send(await channelOf(route), {
					file: { name, bytes },
					...reply(route),
				}),
			);
		},
		async ask(route, question, choices) {
			const prompt = randomUUID();
			prompts.set(prompt, { route, choices });
			await gateway.send(await channelOf(route), {
				content: question,
				...reply(route),
				buttons: choices.map((label, i) => ({
					customId: `${PREFIX}:${prompt}:${i}`,
					label,
				})),
			});
			return prompt;
		},
		async stop() {
			if (stopped) return;
			stopped = true;
			await gateway.close();
			resolveEnded();
		},
		ended,
	};
}
