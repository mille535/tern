// The Discord boundary (CHAT-1): everything Tern needs from Discord, behind one
// small interface. `discordGateway()` implements it on discord.js; tests use a
// fake. No other file imports discord.js.
import {
	ActionRowBuilder,
	AttachmentBuilder,
	ButtonBuilder,
	ButtonStyle,
	Client,
	DiscordAPIError,
	Events,
	GatewayIntentBits,
	type Interaction,
	type Message,
	Partials,
} from "discord.js";
import type { Logger } from "../../core/log.js";
import { PermanentSendError } from "../adapter.js";

/** A message as the adapter needs it. */
export interface Inbound {
	readonly id: string;
	readonly authorId: string;
	/** Sent by a bot, this one included. */
	readonly fromBot: boolean;
	/** Undefined in a DM. */
	readonly guildId: string | undefined;
	readonly channelId: string;
	/** The channel a thread belongs to; undefined outside threads. */
	readonly parentId: string | undefined;
	/** The message mentions this bot. */
	readonly mentioned: boolean;
	/** The text, without mentions of this bot. */
	readonly content: string;
}

/** A button press, acknowledged by `ack()` so Discord shows no failure. */
export interface Press {
	readonly customId: string;
	readonly userId: string;
	readonly channelId: string;
	ack(): Promise<void>;
}

export interface Outbound {
	readonly content?: string;
	/** A message in the same channel this one answers. */
	readonly replyTo?: string;
	/** Up to 25 characters; Discord posts a repeat with the same nonce once (`enforce_nonce`). */
	readonly nonce?: string;
	readonly file?: { readonly name: string; readonly bytes: Uint8Array };
	readonly buttons?: readonly {
		readonly customId: string;
		readonly label: string;
	}[];
}

export interface GatewayHandlers {
	message(message: Inbound): void;
	press(press: Press): void;
	/** The connection ended for good (not a reconnect). */
	closed(): void;
}

export interface DiscordGateway {
	/** Logs in and resolves once ready. */
	connect(handlers: GatewayHandlers): Promise<void>;
	/** The DM channel with a user. */
	dmChannel(userId: string): Promise<string>;
	/** Posts to a channel; returns the message id. */
	send(channelId: string, message: Outbound): Promise<string>;
	edit(channelId: string, messageId: string, content: string): Promise<void>;
	remove(channelId: string, messageId: string): Promise<void>;
	close(): Promise<void>;
}

/** Discord intent names, so tests can check them without discord.js. */
export type Intent =
	"Guilds" | "GuildMessages" | "DirectMessages" | "MessageContent";

/**
 * The intents Tern asks for. MessageContent is privileged: without it Discord
 * still sends the content of DMs and of messages that mention the bot, so it is
 * asked for only when some channel answers without a mention.
 */
export function intentsFor(freeResponse: boolean): Intent[] {
	const base: Intent[] = ["Guilds", "GuildMessages", "DirectMessages"];
	return freeResponse ? [...base, "MessageContent"] : base;
}

/**
 * Discord's 4xx answers (other than rate limits, which discord.js waits out)
 * mean the message can never be sent, such as Missing Permissions.
 */
function refused(error: unknown): never {
	if (
		error instanceof DiscordAPIError &&
		error.status >= 400 &&
		error.status < 500 &&
		error.status !== 429
	) {
		throw new PermanentSendError(`Discord refused it (${error.code})`);
	}
	throw error;
}

/** The discord.js gateway. `token` is read at connect; it is never logged. */
export function discordGateway(options: {
	readonly token: () => string;
	readonly intents: readonly Intent[];
	readonly log: Logger;
}): DiscordGateway {
	const client = new Client({
		intents: options.intents.map((name) => GatewayIntentBits[name]),
		// DMs arrive on channels discord.js has not cached.
		partials: [Partials.Channel],
	});
	const channel = async (id: string) => {
		const found = await client.channels.fetch(id).catch(refused);
		if (found === null || !found.isSendable()) {
			throw new PermanentSendError(`channel ${id} cannot receive messages`);
		}
		return found;
	};
	return {
		async connect(handlers) {
			client.on(Events.MessageCreate, (message: Message) => {
				const me = client.user?.id;
				const thread = message.channel.isThread() ? message.channel : undefined;
				handlers.message({
					id: message.id,
					authorId: message.author.id,
					fromBot: message.author.bot,
					guildId: message.guildId ?? undefined,
					channelId: message.channelId,
					parentId: thread?.parentId ?? undefined,
					mentioned: me !== undefined && message.mentions.users.has(me),
					content:
						me === undefined
							? message.content
							: message.content
									.replaceAll(`<@${me}>`, "")
									.replaceAll(`<@!${me}>`, "")
									.trim(),
				});
			});
			client.on(Events.InteractionCreate, (interaction: Interaction) => {
				if (!interaction.isButton()) return;
				handlers.press({
					customId: interaction.customId,
					userId: interaction.user.id,
					channelId: interaction.channelId,
					ack: async () => {
						await interaction.deferUpdate();
					},
				});
			});
			// Names only: discord.js errors can quote request details.
			client.on(Events.Error, (error) =>
				options.log.warn("discord error", { error: error.name }),
			);
			client.on(Events.Invalidated, () => handlers.closed());
			const ready = new Promise<void>((resolve) =>
				client.once(Events.ClientReady, () => resolve()),
			);
			try {
				await client.login(options.token());
			} catch (error) {
				throw new Error(
					`Discord login failed (${error instanceof Error ? error.name : "unknown"})`,
				);
			}
			await ready;
		},
		async dmChannel(userId) {
			return (await client.users.createDM(userId)).id;
		},
		async send(channelId, message) {
			const target = await channel(channelId);
			const sent = await target
				.send({
					...(message.content === undefined
						? {}
						: { content: message.content }),
					...(message.nonce === undefined
						? {}
						: { nonce: message.nonce, enforceNonce: true }),
					...(message.replyTo === undefined
						? {}
						: {
								reply: {
									messageReference: message.replyTo,
									failIfNotExists: false,
								},
							}),
					files:
						message.file === undefined
							? []
							: [
									new AttachmentBuilder(Buffer.from(message.file.bytes), {
										name: message.file.name,
									}),
								],
					components:
						message.buttons === undefined
							? []
							: [
									new ActionRowBuilder<ButtonBuilder>().addComponents(
										message.buttons.map((b) =>
											new ButtonBuilder()
												.setCustomId(b.customId)
												.setLabel(b.label)
												.setStyle(ButtonStyle.Secondary),
										),
									),
								],
				})
				.catch(refused);
			return sent.id;
		},
		async edit(channelId, messageId, content) {
			const target = await channel(channelId);
			await target.messages.edit(messageId, { content }).catch(refused);
		},
		async remove(channelId, messageId) {
			const target = await channel(channelId);
			await target.messages.delete(messageId).catch(refused);
		},
		async close() {
			await client.destroy();
		},
	};
}
