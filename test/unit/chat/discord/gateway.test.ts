// The discord.js gateway, with discord.js's Client replaced by a fake that emits
// the same events; the real builders still shape outgoing messages.
import type { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Inbound, Press } from "../../../../src/chat/discord/gateway.js";
import { discordGateway } from "../../../../src/chat/discord/gateway.js";
import { createLogger } from "../../../../src/core/log.js";

const TOKEN = ["fake", "discord", "token"].join(".");
const BOT = "500000000000000001";

interface Sent {
	content?: string;
	files: { name?: string }[];
	components: {
		toJSON(): { components: { custom_id: string; label: string }[] };
	}[];
}

const state = vi.hoisted(() => ({
	clients: [] as unknown[],
	sendable: true,
	loginError: undefined as Error | undefined,
	sent: [] as unknown[],
	edits: [] as unknown[],
	tokens: [] as string[],
	deleted: [] as unknown[],
	sendError: undefined as Error | undefined,
}));

vi.mock("discord.js", async (importOriginal) => {
	const real = await importOriginal<typeof import("discord.js")>();
	const { EventEmitter: Emitter } = await import("node:events");
	class FakeClient extends Emitter {
		readonly options: unknown;
		destroyed = false;
		constructor(options: unknown) {
			super();
			this.options = options;
			state.clients.push(this);
		}
		channels = {
			fetch: async (id: string) => ({
				id,
				isSendable: () => state.sendable,
				send: async (payload: unknown) => {
					if (state.sendError) throw state.sendError;
					state.sent.push(payload);
					return { id: `sent-${state.sent.length}` };
				},
				messages: {
					edit: async (messageId: string, payload: unknown) => {
						state.edits.push({ id, messageId, payload });
					},
					delete: async (messageId: string) => {
						state.deleted.push({ id, messageId });
					},
				},
			}),
		};
		users = { createDM: async (userId: string) => ({ id: `dm-of-${userId}` }) };
		user = { id: "500000000000000001" };
		async login(token: string) {
			if (state.loginError) throw state.loginError;
			state.tokens.push(token);
			queueMicrotask(() => this.emit(real.Events.ClientReady));
			return token;
		}
		async destroy() {
			this.destroyed = true;
		}
	}
	return { ...real, Client: FakeClient };
});

const { DiscordAPIError, Events, GatewayIntentBits, Partials } = await import(
	"discord.js"
);
const { PermanentSendError } = await import("../../../../src/chat/adapter.js");

afterEach(() => {
	state.clients.length = 0;
	state.sent.length = 0;
	state.edits.length = 0;
	state.tokens.length = 0;
	state.deleted.length = 0;
	state.sendError = undefined;
	state.sendable = true;
	state.loginError = undefined;
});

function connect() {
	const logs: string[] = [];
	const gateway = discordGateway({
		token: () => TOKEN,
		intents: ["Guilds", "DirectMessages"],
		log: createLogger("info", (line) => logs.push(line)),
	});
	const messages: Inbound[] = [];
	const presses: Press[] = [];
	let closed = 0;
	const ready = gateway.connect({
		message: (m) => messages.push(m),
		press: (p) => presses.push(p),
		closed: () => {
			closed += 1;
		},
	});
	const client = state.clients.at(-1) as EventEmitter & {
		options: { intents: unknown; partials: unknown };
		destroyed: boolean;
	};
	return {
		gateway,
		ready,
		client,
		messages,
		presses,
		logs,
		closed: () => closed,
	};
}

describe("discordGateway", () => {
	it("asks for the given intents and the Channel partial for DMs", async () => {
		const { ready, client } = connect();
		await ready;
		expect(client.options.intents).toEqual([
			GatewayIntentBits.Guilds,
			GatewayIntentBits.DirectMessages,
		]);
		expect(client.options.partials).toEqual([Partials.Channel]);
		expect(state.tokens).toEqual([TOKEN]);
	});

	it("passes messages on as Inbound, without mentions of the bot", async () => {
		const { ready, client, messages } = connect();
		await ready;
		const mentions = (...ids: string[]) => ({
			users: new Map(ids.map((id) => [id, {}])),
		});
		const channel = (parentId?: string) => ({
			isThread: () => parentId !== undefined,
			parentId,
		});
		client.emit(Events.MessageCreate, {
			id: "m1",
			author: { id: "u1", bot: false },
			guildId: null,
			channelId: "c1",
			channel: channel(),
			mentions: mentions(),
			content: "hello",
		});
		client.emit(Events.MessageCreate, {
			id: "m2",
			author: { id: "u2", bot: true },
			guildId: "g1",
			channelId: "t1",
			channel: channel("c2"),
			mentions: mentions(BOT, "u3"),
			content: `<@${BOT}> look <@!${BOT}> at <@u3>`,
		});
		expect(messages).toEqual([
			{
				id: "m1",
				authorId: "u1",
				fromBot: false,
				guildId: undefined,
				channelId: "c1",
				parentId: undefined,
				mentioned: false,
				content: "hello",
			},
			{
				id: "m2",
				authorId: "u2",
				fromBot: true,
				guildId: "g1",
				channelId: "t1",
				parentId: "c2",
				mentioned: true,
				content: "look  at <@u3>",
			},
		]);
	});

	it("passes button presses on, acknowledging with deferUpdate, and ignores other interactions", async () => {
		const { ready, client, presses } = connect();
		await ready;
		const deferUpdate = vi.fn(async () => {});
		client.emit(Events.InteractionCreate, { isButton: () => false });
		client.emit(Events.InteractionCreate, {
			isButton: () => true,
			customId: "tern:p:0",
			user: { id: "u1" },
			channelId: "c1",
			deferUpdate,
		});
		expect(presses).toHaveLength(1);
		expect(presses[0]).toMatchObject({
			customId: "tern:p:0",
			userId: "u1",
			channelId: "c1",
		});
		await presses[0]?.ack();
		expect(deferUpdate).toHaveBeenCalledOnce();
	});

	it("sends text, a file and buttons, and edits", async () => {
		const { gateway, ready } = connect();
		await ready;
		expect(await gateway.send("c1", { content: "hi" })).toBe("sent-1");
		await gateway.send("c1", {
			file: { name: "report.md", bytes: new TextEncoder().encode("# R") },
		});
		await gateway.send("c1", {
			content: "Run?",
			replyTo: "m9",
			buttons: [{ customId: "tern:p:0", label: "Approve" }],
		});
		const [text, file, ask] = state.sent as Sent[];
		expect(text).not.toHaveProperty("reply");
		expect(ask).toMatchObject({
			reply: { messageReference: "m9", failIfNotExists: false },
		});
		expect(text).toMatchObject({ content: "hi", files: [], components: [] });
		expect(file?.files[0]?.name).toBe("report.md");
		expect(ask?.components[0]?.toJSON().components[0]).toMatchObject({
			custom_id: "tern:p:0",
			label: "Approve",
		});
		await gateway.edit("c1", "m1", "new text");
		expect(state.edits).toEqual([
			{ id: "c1", messageId: "m1", payload: { content: "new text" } },
		]);
		expect(await gateway.dmChannel("u9")).toBe("dm-of-u9");
	});

	it("refuses a channel it cannot send to, for good", async () => {
		const { gateway, ready } = connect();
		await ready;
		state.sendable = false;
		const error = await gateway.send("c1", { content: "x" }).catch((e) => e);
		expect(error).toBeInstanceOf(PermanentSendError);
		expect(String(error)).toContain("channel c1 cannot receive messages");
	});

	it("sends a nonce Discord enforces, and deletes messages", async () => {
		const { gateway, ready } = connect();
		await ready;
		await gateway.send("c1", { content: "x", nonce: "n-1" });
		await gateway.send("c1", { content: "y" });
		expect(state.sent[0]).toMatchObject({ nonce: "n-1", enforceNonce: true });
		expect(state.sent[1]).not.toHaveProperty("nonce");
		await gateway.remove("c1", "m7");
		expect(state.deleted).toEqual([{ id: "c1", messageId: "m7" }]);
	});

	it.each([
		[403, 50013, true],
		[404, 10003, true],
		[429, 0, false],
		[500, 0, false],
	])(
		"treats Discord's %i as permanent: %s",
		async (status, code, permanent) => {
			const { gateway, ready } = connect();
			await ready;
			state.sendError = new DiscordAPIError(
				{ code, message: "nope" },
				code,
				status,
				"POST",
				"https://discord.invalid/api",
				{},
			);
			const error = await gateway.send("c1", { content: "x" }).catch((e) => e);
			expect(error instanceof PermanentSendError).toBe(permanent);
			if (permanent)
				expect(String(error)).toBe(
					`PermanentSendError: Discord refused it (${code})`,
				);
		},
	);

	it("passes other send errors through for a retry", async () => {
		const { gateway, ready } = connect();
		await ready;
		state.sendError = new TypeError("fetch failed");
		await expect(gateway.send("c1", { content: "x" })).rejects.toThrow(
			TypeError,
		);
	});

	it("reports the end of the connection, logs errors by name, and closes", async () => {
		const { gateway, ready, client, logs, closed } = connect();
		await ready;
		client.emit(Events.Error, Object.assign(new TypeError(`bad ${TOKEN}`)));
		expect(logs.join("")).toContain('"error":"TypeError"');
		expect(logs.join("")).not.toContain(TOKEN);
		client.emit(Events.Invalidated);
		expect(closed()).toBe(1);
		await gateway.close();
		expect(client.destroyed).toBe(true);
	});

	it("fails login without the token or Discord's message in the error", async () => {
		state.loginError = Object.assign(
			new Error(`An invalid token was provided: ${TOKEN}`),
			{
				name: "TokenInvalid",
			},
		);
		const { ready } = connect();
		const error = await ready.catch((e: Error) => e);
		expect(String(error)).toBe("Error: Discord login failed (TokenInvalid)");
		expect(String(error)).not.toContain(TOKEN);
	});
});
