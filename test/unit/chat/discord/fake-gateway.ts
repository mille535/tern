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
			const id = `m${++next}`;
			channels.set(channelId, [...posted(channelId), { id, ...message }]);
			return id;
		},
		async edit(channelId, messageId, content) {
			const list = posted(channelId);
			const i = list.findIndex((m) => m.id === messageId);
			if (i < 0) throw new Error("Unknown Message");
			list[i] = { ...list[i], id: messageId, content };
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
		/** Discord ended the connection. */
		end() {
			handlers?.closed();
		},
		posted,
		acks,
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
