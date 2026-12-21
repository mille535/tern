import { describe, expect, it } from "vitest";
import type { ChatEvent } from "../../../../src/chat/adapter.js";
import { intentsFor } from "../../../../src/chat/discord/gateway.js";
import {
	ATTACHED,
	type DiscordAccess,
	discordAdapter,
	discordProfile,
	nonceFor,
	RATE_LIMIT,
	SLOW_DOWN,
} from "../../../../src/chat/discord/index.js";
import { DISCORD_LIMIT } from "../../../../src/chat/discord/split.js";
import { createLogger } from "../../../../src/core/log.js";
import { adapterConformance, type Subject } from "../conformance.js";
import { fakeGateway } from "./fake-gateway.js";

const OWNER = "100000000000000001";
const FRIEND = "100000000000000002";
const STRANGER = "100000000000000003";
const GUILD = "200000000000000001";
const CHANNEL = "300000000000000001";
const OTHER_CHANNEL = "300000000000000002";
const QUIET = "300000000000000003";
const THREAD = "400000000000000001";

/** CHANNEL answers every message; QUIET only mentions. One conversation per channel. */
const ACCESS: DiscordAccess = {
	ownerIds: [OWNER],
	allowedUserIds: [FRIEND],
	dm: { enabled: true },
	guilds: [
		{
			id: GUILD,
			channels: [
				{ id: CHANNEL, profile: "assistant", freeResponse: true },
				{ id: QUIET, profile: "researcher", freeResponse: false },
			],
		},
	],
	sessions: { perUserInSharedChannels: false },
};
const PER_USER: DiscordAccess = {
	...ACCESS,
	sessions: { perUserInSharedChannels: true },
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

describe("Discord routes", () => {
	it("takes a message in a mention-only channel only when it mentions Tern", async () => {
		const t = make();
		await t.start();
		t.fake.say({
			authorId: OWNER,
			content: "hi all",
			guildId: GUILD,
			channelId: QUIET,
		});
		await settle();
		expect(t.events).toEqual([]);
		expect(JSON.parse(t.logs.at(-1) ?? "{}")).toMatchObject({
			reason: "not mentioned",
		});
		t.fake.say({
			authorId: OWNER,
			content: "summarise this",
			guildId: GUILD,
			channelId: QUIET,
			mentioned: true,
		});
		await settle();
		expect(t.events).toMatchObject([
			{ route: `discord:channel:${QUIET}`, text: "summarise this" },
		]);
	});

	it("routes a thread of a configured channel without a mention, and drops other threads", async () => {
		const t = make();
		await t.start();
		t.fake.say({
			authorId: FRIEND,
			content: "more",
			guildId: GUILD,
			channelId: THREAD,
			parentId: QUIET,
		});
		t.fake.say({
			authorId: FRIEND,
			content: "elsewhere",
			guildId: GUILD,
			channelId: "400000000000000002",
			parentId: OTHER_CHANNEL,
		});
		await settle();
		expect(t.events).toMatchObject([
			{ route: `discord:channel:${QUIET}:thread:${THREAD}`, text: "more" },
		]);
		expect(JSON.parse(t.logs.at(-1) ?? "{}")).toMatchObject({
			reason: "channel",
		});
		await t.adapter.send(`discord:channel:${QUIET}:thread:${THREAD}`, "answer");
		expect(t.fake.seen(THREAD)).toBe("answer");
	});

	it("gives each user of a shared channel a route, and replies to their latest message", async () => {
		const t = make(PER_USER);
		await t.start();
		t.fake.say({
			authorId: OWNER,
			content: "one",
			guildId: GUILD,
			channelId: CHANNEL,
			id: "u1",
		});
		t.fake.say({
			authorId: FRIEND,
			content: "two",
			guildId: GUILD,
			channelId: CHANNEL,
			id: "u2",
		});
		await settle();
		const mine = `discord:channel:${CHANNEL}:user:${OWNER}`;
		expect(t.events.map((e) => e.route)).toEqual([
			mine,
			`discord:channel:${CHANNEL}:user:${FRIEND}`,
		]);
		await t.adapter.send(mine, "for you");
		await t.adapter.ask(mine, "Run?", ["yes"]);
		await t.adapter.send(`discord:channel:${CHANNEL}`, "for everyone");
		expect(t.fake.posted(CHANNEL).map((m) => m.replyTo)).toEqual([
			"u1",
			"u1",
			undefined,
		]);
	});

	it("names each route's profile, and none for routes Tern does not serve", () => {
		const profile = discordProfile(
			{ ...ACCESS, dm: { enabled: true, profile: "researcher" } },
			"assistant",
		);
		expect(profile(`discord:dm:${OWNER}`)).toBe("researcher");
		expect(discordProfile(ACCESS, "assistant")(`discord:dm:${OWNER}`)).toBe(
			"assistant",
		);
		expect(profile(`discord:channel:${CHANNEL}`)).toBe("assistant");
		expect(profile(`discord:channel:${QUIET}:thread:${THREAD}`)).toBe(
			"researcher",
		);
		expect(profile(`discord:channel:${QUIET}:user:${OWNER}`)).toBe(
			"researcher",
		);
		for (const route of [
			`discord:channel:${OTHER_CHANNEL}`,
			`discord:channel:${QUIET}:other:1`,
			`discord:channel:${QUIET}:user:`,
			`discord:channel:${QUIET}:user:1:x`,
			`discord:dm:${OWNER}:x`,
			"discord:thread:1",
			"cli:assistant",
		]) {
			expect(profile(route)).toBeUndefined();
		}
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

describe("Discord long answers and delivery keys (CHAT-4)", () => {
	const DM = `discord:dm:${OWNER}`;
	const tenThousand = Array.from({ length: 20 }, (_, i) =>
		`Paragraph ${i}. ${"some words here ".repeat(30)}`.slice(0, 498),
	).join("\n\n");

	it("sends a 10,000-character answer as split messages, each within the limit", async () => {
		const t = make();
		await t.start();
		const text = tenThousand.padEnd(10_000, ".");
		expect(text.length).toBe(10_000);
		const last = await t.adapter.send(DM, text);
		const posted = t.fake.posted(`dm-${OWNER}`);
		expect(posted.length).toBeGreaterThanOrEqual(5);
		expect(posted.every((m) => (m.content?.length ?? 0) <= DISCORD_LIMIT)).toBe(
			true,
		);
		expect(posted.every((m) => m.file === undefined)).toBe(true);
		expect(posted.at(-1)?.id).toBe(last);
		expect(posted.map((m) => m.content).join("\n\n")).toBe(text);
	});

	it("attaches a longer answer as answer.md", async () => {
		const t = make();
		await t.start();
		const text = `${tenThousand}\n\n${"more ".repeat(200)}`;
		expect(text.length).toBeGreaterThan(10_000);
		await t.adapter.send(DM, text);
		const posted = t.fake.posted(`dm-${OWNER}`);
		expect(posted).toHaveLength(1);
		expect(posted[0]?.content).toBe(ATTACHED);
		expect(posted[0]?.file?.name).toBe("answer.md");
		expect(new TextDecoder().decode(posted[0]?.file?.bytes)).toBe(text);
	});

	it("takes the attachment threshold from its options", async () => {
		const fake = fakeGateway();
		const adapter = discordAdapter({
			gateway: fake.gateway,
			access: ACCESS,
			log: createLogger("error", () => {}),
			attachAboveChars: 100,
		});
		await adapter.start(async () => {});
		await adapter.send(DM, "x".repeat(101));
		expect(fake.posted(`dm-${OWNER}`)[0]?.file?.name).toBe("answer.md");
	});

	it("sends each part with a nonce from the key, so a repeat posts nothing new", async () => {
		const t = make();
		await t.start();
		const text = `${"a".repeat(1_500)}\n\n${"b".repeat(1_500)}`;
		const first = await t.adapter.send(DM, text, { key: "tern.deliver:7" });
		const posted = t.fake.posted(`dm-${OWNER}`);
		expect(posted.map((m) => m.nonce)).toEqual([
			nonceFor("tern.deliver:7", 0),
			nonceFor("tern.deliver:7", 1),
		]);
		expect(posted.every((m) => (m.nonce?.length ?? 0) <= 25)).toBe(true);
		const again = await t.adapter.send(DM, text, { key: "tern.deliver:7" });
		expect(again).toBe(first);
		expect(t.fake.posted(`dm-${OWNER}`)).toHaveLength(2);
		await t.adapter.send(DM, "plain");
		expect(t.fake.posted(`dm-${OWNER}`).at(-1)?.nonce).toBeUndefined();
		expect(nonceFor("tern.deliver:7", 0)).not.toBe(
			nonceFor("tern.deliver:8", 0),
		);
	});

	it("removes a message it sent, and refuses one it did not", async () => {
		const t = make();
		await t.start();
		const id = await t.adapter.send(DM, "Thinking…");
		await t.adapter.remove(DM, id);
		expect(t.fake.removed).toEqual(["Thinking…"]);
		await expect(t.adapter.remove(DM, id)).rejects.toThrow(
			"was not sent by Tern",
		);
	});

	it("edits and removes a message an earlier process sent once adopted, and nothing else (#52)", async () => {
		const t = make();
		await t.start();
		const id = await t.adapter.send(DM, "Thinking…");
		// A new adapter, as after a restart, on the same Discord.
		const after = discordAdapter({
			gateway: t.fake.gateway,
			access: ACCESS,
			log: createLogger("error", () => {}),
		});
		await after.start(async () => {});
		await expect(after.edit(DM, id, "Retrying…")).rejects.toThrow(
			"was not sent by Tern",
		);
		after.adopt(DM, id);
		await expect(after.edit(DM, "other", "x")).rejects.toThrow(
			"was not sent by Tern",
		);
		await expect(after.remove(DM, "other")).rejects.toThrow(
			"was not sent by Tern",
		);
		await after.edit(DM, id, "Retrying…");
		await after.remove(DM, id);
		expect(t.fake.removed).toEqual(["Retrying…"]);
	});

	it("cuts an edit longer than the limit", async () => {
		const t = make();
		await t.start();
		const id = await t.adapter.send(DM, "short");
		await t.adapter.edit(DM, id, "y".repeat(3_000));
		const content = t.fake.posted(`dm-${OWNER}`)[0]?.content ?? "";
		expect(content).toHaveLength(DISCORD_LIMIT);
		expect(content.endsWith("…")).toBe(true);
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
