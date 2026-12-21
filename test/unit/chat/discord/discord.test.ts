import { describe, expect, it } from "vitest";
import type { ChatEvent } from "../../../../src/chat/adapter.js";
import { intentsFor } from "../../../../src/chat/discord/gateway.js";
import {
	type DiscordAccess,
	discordAdapter,
	RATE_LIMIT,
	SLOW_DOWN,
} from "../../../../src/chat/discord/index.js";
import { createLogger } from "../../../../src/core/log.js";
import { adapterConformance, type Subject } from "../conformance.js";
import { fakeGateway } from "./fake-gateway.js";

const OWNER = "100000000000000001";
const FRIEND = "100000000000000002";
const STRANGER = "100000000000000003";
const GUILD = "200000000000000001";
const CHANNEL = "300000000000000001";
const OTHER_CHANNEL = "300000000000000002";

const ACCESS: DiscordAccess = {
	ownerIds: [OWNER],
	allowedUserIds: [FRIEND],
	dm: { enabled: true },
	guilds: [{ id: GUILD, channels: [{ id: CHANNEL }] }],
};

function make(access: DiscordAccess = ACCESS) {
	const fake = fakeGateway();
	const logs: string[] = [];
	let time = 1_000_000;
	const adapter = discordAdapter({
		gateway: fake.gateway,
		access,
		log: createLogger("info", (line) => logs.push(line)),
		now: () => time,
	});
	const events: ChatEvent[] = [];
	return {
		fake,
		adapter,
		logs,
		events,
		advance: (ms: number) => {
			time += ms;
		},
		start: () =>
			adapter.start(async (e) => {
				events.push(e);
			}),
	};
}

const settle = () => new Promise((r) => setTimeout(r, 10));

adapterConformance("the Discord adapter", (): Subject => {
	const { fake, adapter } = make();
	return {
		adapter,
		route: `discord:dm:${OWNER}`,
		driver: {
			say: async (text) => fake.say({ authorId: OWNER, content: text }),
			choose: async (prompt, choice) => fake.press(OWNER, prompt, choice),
			seen: () => fake.seen(`dm-${OWNER}`),
		},
	};
});

describe("Discord allowlists", () => {
	it("routes a DM and a configured channel, and marks owners", async () => {
		const t = make();
		await t.start();
		t.fake.say({ authorId: OWNER, content: "hi" });
		t.fake.say({
			authorId: FRIEND,
			content: "yo",
			guildId: GUILD,
			channelId: CHANNEL,
		});
		await settle();
		expect(t.events).toEqual([
			{
				kind: "message",
				route: `discord:dm:${OWNER}`,
				sender: { id: OWNER, owner: true },
				text: "hi",
			},
			{
				kind: "message",
				route: `discord:channel:${CHANNEL}`,
				sender: { id: FRIEND, owner: false },
				text: "yo",
			},
		]);
	});

	it.each([
		["a stranger", { authorId: STRANGER, content: "hi" }, "user"],
		[
			"a bot, this one included",
			{ authorId: OWNER, content: "hi", fromBot: true },
			"bot",
		],
		[
			"an unconfigured channel",
			{
				authorId: OWNER,
				content: "hi",
				guildId: GUILD,
				channelId: OTHER_CHANNEL,
			},
			"channel",
		],
		[
			"a channel of another guild",
			{
				authorId: OWNER,
				content: "hi",
				guildId: "200000000000000009",
				channelId: CHANNEL,
			},
			"channel",
		],
		[
			"an empty message (no content intent, no mention)",
			{ authorId: OWNER, content: " ", guildId: GUILD, channelId: CHANNEL },
			"empty",
		],
	] as const)(
		"drops a message from %s, logging why without its content",
		async (_name, message, reason) => {
			const t = make();
			await t.start();
			t.fake.say(message);
			await settle();
			expect(t.events).toEqual([]);
			const line = JSON.parse(t.logs.at(-1) ?? "{}");
			expect(line).toMatchObject({ msg: "discord message dropped", reason });
			expect(t.logs.join("")).not.toContain(STRANGER);
		},
	);

	it("drops DMs when they are disabled", async () => {
		const t = make({ ...ACCESS, dm: { enabled: false } });
		await t.start();
		t.fake.say({ authorId: OWNER, content: "hi" });
		await settle();
		expect(t.events).toEqual([]);
		expect(JSON.parse(t.logs.at(-1) ?? "{}")).toMatchObject({ reason: "dm" });
	});

	it("never logs message content", async () => {
		const t = make();
		await t.start();
		t.fake.say({ authorId: OWNER, content: "secret plans" });
		t.fake.say({ authorId: STRANGER, content: "secret plans" });
		await settle();
		expect(t.logs.join("")).not.toContain("secret plans");
	});
});

describe("Discord rate limit", () => {
	it(`takes ${RATE_LIMIT.messages} messages a minute per user, owners included, and warns once`, async () => {
		const t = make();
		await t.start();
		for (let i = 0; i < RATE_LIMIT.messages + 3; i++) {
			t.fake.say({ authorId: OWNER, content: `m${i}` });
		}
		t.fake.say({
			authorId: FRIEND,
			content: "other user",
			guildId: GUILD,
			channelId: CHANNEL,
		});
		await settle();
		expect(t.events.filter((e) => e.sender.id === OWNER)).toHaveLength(
			RATE_LIMIT.messages,
		);
		expect(t.events.filter((e) => e.sender.id === FRIEND)).toHaveLength(1);
		expect(t.fake.posted(`dm-${OWNER}`).map((m) => m.content)).toEqual([
			SLOW_DOWN,
		]);

		t.advance(RATE_LIMIT.windowMs);
		t.fake.say({ authorId: OWNER, content: "after a minute" });
		await settle();
		expect(t.events.at(-1)).toMatchObject({ text: "after a minute" });
	});
});

describe("Discord approval buttons", () => {
	it("acknowledges a press and marks only owners as owners", async () => {
		const t = make();
		await t.start();
		const route = `discord:channel:${CHANNEL}`;
		const prompt = await t.adapter.ask(route, "Run deploy?", [
			"Approve",
			"Deny",
		]);
		t.fake.press(FRIEND, prompt, "Approve");
		t.fake.press(OWNER, prompt, "Deny");
		await settle();
		expect(t.events).toEqual([
			{
				kind: "choice",
				route,
				sender: { id: FRIEND, owner: false },
				prompt,
				choice: "Approve",
			},
			{
				kind: "choice",
				route,
				sender: { id: OWNER, owner: true },
				prompt,
				choice: "Deny",
			},
		]);
		expect(t.fake.acks).toHaveLength(2);
	});

	it("ignores presses by strangers and on buttons it did not make", async () => {
		const t = make();
		await t.start();
		const prompt = await t.adapter.ask(`discord:dm:${OWNER}`, "Run?", [
			"Approve",
		]);
		t.fake.press(STRANGER, prompt, "Approve");
		t.fake.press(OWNER, prompt, "Approve", "other:thing:0");
		t.fake.press(OWNER, prompt, "Approve", `tern:${prompt}:7`);
		await settle();
		expect(t.events).toEqual([]);
		expect(JSON.parse(t.logs.at(-1) ?? "{}")).toMatchObject({
			msg: "discord press ignored",
		});
	});
});

describe("Discord adapter lifecycle", () => {
	it("ends when Discord closes the connection, and on stop", async () => {
		const t = make();
		await t.start();
		let ended = false;
		void t.adapter.ended.then(() => {
			ended = true;
		});
		t.fake.end();
		await settle();
		expect(ended).toBe(true);
		await t.adapter.stop();
		expect(t.fake.gateway.closed).toBe(true);
	});

	it("refuses routes that are not Discord's", async () => {
		const t = make();
		await t.start();
		await expect(t.adapter.send("cli:assistant", "x")).rejects.toThrow(
			"not a Discord route",
		);
		await expect(t.adapter.send("discord:thread:1", "x")).rejects.toThrow(
			"not a Discord route",
		);
	});

	it("opens a DM channel once per user", async () => {
		const t = make();
		await t.start();
		await t.adapter.send(`discord:dm:${OWNER}`, "one");
		await t.adapter.send(`discord:dm:${OWNER}`, "two");
		expect(t.fake.posted(`dm-${OWNER}`).map((m) => m.content)).toEqual([
			"one",
			"two",
		]);
	});
});

describe("Discord intents", () => {
	it("asks for MessageContent only when a channel answers without a mention", () => {
		expect(intentsFor(false)).toEqual([
			"Guilds",
			"GuildMessages",
			"DirectMessages",
		]);
		expect(intentsFor(true)).toContain("MessageContent");
	});
});
