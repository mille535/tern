// A fake DiscordGateway: channels in memory, and helpers that play Discord users.
import type {
	DiscordGateway,
	GatewayHandlers,
	Inbound,
	Outbound,
} from "../../../../src/chat/discord/gateway.js";

export interface Posted extends Outbound {
	readonly id: string;
}

export function fakeGateway() {
	let handlers: GatewayHandlers | undefined;
	let next = 0;
	const channels = new Map<string, Posted[]>();
	const acks: string[] = [];
	const nonces = new Map<string, string>();
	/** Errors the next sends throw, in order. */
	const failures: Error[] = [];
	/** Text of removed messages. */
	const removed: string[] = [];
	const posted = (channelId: string) => channels.get(channelId) ?? [];
	const gateway: DiscordGateway & {
		connected: boolean;
		closed: boolean;
	} = {
		connected: false,
		closed: false,
		async connect(h) {
			handlers = h;
			gateway.connected = true;
		},
		async dmChannel(userId) {
			return `dm-${userId}`;
		},
		async send(channelId, message) {
			// As Discord with enforce_nonce: a repeated nonce returns the first message.
			const repeat =
				message.nonce === undefined ? undefined : nonces.get(message.nonce);
			if (repeat !== undefined) return repeat;
			if (failures.length > 0) throw failures.shift();
			const id = `m${++next}`;
			if (message.nonce !== undefined) nonces.set(message.nonce, id);
			channels.set(channelId, [...posted(channelId), { id, ...message }]);
			return id;
		},
		async edit(channelId, messageId, content) {
			const list = posted(channelId);
			const i = list.findIndex((m) => m.id === messageId);
			if (i < 0) throw new Error("Unknown Message");
			list[i] = { ...list[i], id: messageId, content };
		},
		async remove(channelId, messageId) {
			const list = posted(channelId);
			const i = list.findIndex((m) => m.id === messageId);
			if (i < 0) throw new Error("Unknown Message");
			removed.push(list[i]?.content ?? "");
			list.splice(i, 1);
		},
		async close() {
			gateway.closed = true;
		},
	};
	return {
		gateway,
		/** A user posts a message. */
		say(message: Partial<Inbound> & Pick<Inbound, "authorId" | "content">) {
			handlers?.message({
				id: `in${++next}`,
				fromBot: false,
				guildId: undefined,
				channelId: `dm-${message.authorId}`,
				parentId: undefined,
				mentioned: false,
				...message,
			});
		},
		/** A user presses the button labelled `label` on the message asking `prompt`. */
		press(userId: string, prompt: string, label: string, customId?: string) {
			for (const [channelId, list] of channels) {
				for (const m of list) {
					const button = m.buttons?.find(
						(b) => b.customId.includes(prompt) && b.label === label,
					);
					if (button !== undefined || customId !== undefined) {
						handlers?.press({
							customId: customId ?? (button?.customId as string),
							userId,
							channelId,
							ack: async () => {
								acks.push(customId ?? (button?.customId as string));
							},
						});
						return;
					}
				}
			}
			throw new Error(`no button ${label} for ${prompt}`);
		},
		/** A user runs a slash command; the result records its private reply. */
		command(call: {
			userId: string;
			name: string;
			args?: string;
			guildId?: string;
			channelId?: string;
			parentId?: string;
		}) {
			const result = { deferred: false, answers: [] as string[] };
			handlers?.command({
				id: `cmd${++next}`,
				args: "",
				guildId: undefined,
				channelId: `dm-${call.userId}`,
				parentId: undefined,
				...call,
				defer: async () => {
					result.deferred = true;
				},
				answer: async (text) => {
					result.answers.push(text);
				},
			});
			return result;
		},
		/** Discord ended the connection. */
		end() {
			handlers?.closed();
		},
		posted,
		acks,
		failures,
		removed,
		/** Everything visible in a channel, as text. */
		seen(channelId: string) {
			return posted(channelId)
				.map((m) =>
					[
						m.content,
						m.file?.name,
						...(m.buttons ?? []).map((b) => `[${b.label}]`),
					]
						.filter((x) => x !== undefined)
						.join(" "),
				)
				.join("\n");
		},
	};
}
