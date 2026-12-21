// Slash commands (#43, CHAT-5) end to end below the CLI: the fake gateway, the
// Discord adapter, redaction, the chat service and a real store on the faux model.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
} from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import {
	discordAdapter,
	discordProfile,
} from "../../../../src/chat/discord/index.js";
import { chatInfo } from "../../../../src/chat/info.js";
import { redacting } from "../../../../src/chat/redacting.js";
import { HELP, startChat } from "../../../../src/chat/service.js";
import { loadConfig, readSecret } from "../../../../src/core/config/index.js";
import { compilePolicy } from "../../../../src/core/config/policy.js";
import { openDurable } from "../../../../src/core/durable.js";
import { createLogger } from "../../../../src/core/log.js";
import { buildModels } from "../../../../src/core/models.js";
import { createRedactor } from "../../../../src/core/redact.js";
import { dayOf, openSpend } from "../../../../src/core/spend.js";
import {
	deliverExtension,
	deliveries,
} from "../../../../src/extensions/deliver/index.js";
import { policyExtension } from "../../../../src/extensions/policy/index.js";
import {
	configDir,
	MINIMAL_MAIN,
	MINIMAL_PROFILE,
	SECRET_ENV,
} from "../../core/config/helpers.js";
import { fakeGateway } from "./fake-gateway.js";

const OWNER = "100000000000000001";
const FRIEND = "100000000000000002";
const STRANGER = "100000000000000003";
const GUILD = "200000000000000001";
const CHANNEL = "300000000000000001";
const TOKEN = ["fake", "commands", "token", "value"].join(".");

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
	for (const step of cleanup.splice(0).reverse()) await step();
});

async function setup() {
	const secrets = mkdtempSync(join(tmpdir(), "tern-commands-secret-"));
	cleanup.push(() => rmSync(secrets, { recursive: true, force: true }));
	const tokenFile = join(secrets, "discord_token");
	writeFileSync(tokenFile, TOKEN);
	const dir = configDir({
		"tern.yaml": `${MINIMAL_MAIN}discord:
  tokenFile: ${tokenFile}
  ownerIds: ["${OWNER}"]
  allowedUserIds: ["${FRIEND}"]
  dm: { enabled: true }
  guilds:
    - id: "${GUILD}"
      channels:
        - { id: "${CHANNEL}", profile: assistant, freeResponse: true }
`,
		"profiles/assistant.yaml": MINIMAL_PROFILE,
		"profiles/researcher.yaml": MINIMAL_PROFILE.replace(
			"assistant",
			"researcher",
		),
	});
	const config = loadConfig(join(dir, "tern.yaml"), SECRET_ENV);
	const discord = config.main.discord;
	if (discord === undefined) throw new Error("no discord config");
	const faux = fauxProvider({ provider: "faux" });
	const piModels = createModels();
	piModels.setProvider(faux.provider);
	const built = buildModels(config, SECRET_ENV);
	const db = mkdtempSync(join(tmpdir(), "tern-commands-"));
	cleanup.push(() => rmSync(db, { recursive: true, force: true }));
	const delivery = deliveries();
	const durable = await openDurable({
		file: join(db, "tern.db"),
		models: piModels,
		extensions: [
			policyExtension({
				policies: new Map(
					[...config.profiles].map(([n, p]) => [n, compilePolicy(p.tools)]),
				),
				expiryMs: 60_000,
				log: createLogger("error", () => {}),
			}),
			deliverExtension({
				deliveries: delivery,
				log: createLogger("error", () => {}),
			}),
		],
		onReport: () => {},
	});
	cleanup.push(() => durable.close());
	const fake = fakeGateway();
	const logs: string[] = [];
	const log = createLogger("info", (line) => logs.push(line));
	const secretValues = [...config.secrets.values()].map((s) =>
		readSecret(s, SECRET_ENV),
	);
	const chat = startChat({
		harness: durable.harness,
		adapter: redacting(
			discordAdapter({ gateway: fake.gateway, access: discord, log }),
			createRedactor(secretValues),
		),
		profiles: config.profiles,
		model: () => ({ provider: "faux", modelId: faux.getModel().id }),
		log,
		deliveries: delivery,
		profileFor: discordProfile(discord, config.main.defaults.profile),
		info: chatInfo({
			harness: durable.harness,
			config,
			models: built,
			now: Date.now,
			startedAt: Date.now() - 3_660_000,
			version: "9.9.9",
			landlock: async () => 6,
		}),
	});
	cleanup.push(() => chat.close());
	await chat.started;
	/** Runs a command and waits for its private reply. */
	const run = async (
		userId: string,
		name: string,
		args = "",
		where: { guildId?: string; channelId?: string } = {},
	) => {
		const result = fake.command({ userId, name, args, ...where });
		const deadline = Date.now() + 5_000;
		while (result.answers.length === 0) {
			if (Date.now() > deadline) throw new Error(`no reply to /${name}`);
			await new Promise((r) => setTimeout(r, 5));
		}
		expect(result.deferred).toBe(true);
		return result.answers.join("\n");
	};
	const seen = (channel: string) => fake.seen(channel);
	return {
		fake,
		faux,
		logs,
		run,
		seen,
		harness: durable.harness,
		config,
		tokenFile,
	};
}

const DM = `dm-${OWNER}`;

describe("Discord slash commands", () => {
	it("/new starts a fresh conversation, answered privately", async () => {
		const t = await setup();
		expect(await t.run(OWNER, "new")).toBe("Started a new conversation.");
		expect(t.seen(DM)).toBe("");
	});

	it("/stop and /steer say when there is nothing to stop or steer", async () => {
		const t = await setup();
		expect(await t.run(OWNER, "stop")).toBe("Nothing to stop.");
		t.faux.setResponses([fauxAssistantMessage("Answered.")]);
		expect(await t.run(OWNER, "steer", "be brief")).toBe(
			"Nothing to steer, so Tern answers it as a new message.",
		);
		await expect.poll(() => t.seen(DM)).toContain("Answered.");
	});

	it("/model shows the profile's chain and the model that answered last", async () => {
		const t = await setup();
		expect(await t.run(FRIEND, "model")).toBe(
			"Profile: assistant\nModels: openrouter/openrouter/auto (primary)\nLast answer: none yet",
		);
		t.faux.setResponses([fauxAssistantMessage("Hi.")]);
		t.fake.say({
			authorId: FRIEND,
			content: "hello",
			guildId: GUILD,
			channelId: CHANNEL,
		});
		await expect.poll(() => t.seen(CHANNEL)).toContain("Hi.");
		expect(
			await t.run(FRIEND, "model", "", { guildId: GUILD, channelId: CHANNEL }),
		).toContain("Last answer: faux/");
	});

	it("/profile lists the profiles for anyone, but only an owner may change it", async () => {
		const t = await setup();
		expect(await t.run(FRIEND, "profile")).toBe(
			"This conversation uses the assistant profile. Profiles: assistant, researcher.",
		);
		expect(await t.run(FRIEND, "profile", "researcher")).toBe(
			"Only an owner can change the profile.",
		);
		expect(await t.run(OWNER, "profile", "nobody")).toBe(
			"No profile nobody. Profiles: assistant, researcher.",
		);
		expect(await t.run(OWNER, "profile", "researcher")).toBe(
			"Started a new conversation on the researcher profile.",
		);
		expect(t.seen(DM)).toBe(
			"Started a new conversation on the researcher profile.",
		);
		expect(await t.run(OWNER, "profile")).toContain(
			"uses the researcher profile",
		);
	});

	it("/usage and /status are for owners only", async () => {
		const t = await setup();
		expect(await t.run(FRIEND, "usage")).toBe("Only an owner can use /usage.");
		expect(await t.run(FRIEND, "status")).toBe(
			"Only an owner can use /status.",
		);
	});

	it("/usage shows today's spend and this conversation's tokens", async () => {
		const t = await setup();
		// Spend 3 days ago and today, through the ledger the chain uses.
		const zone = t.config.main.instance.timezone;
		let clock = Date.now() - 3 * 86_400_000;
		const ledger = await openSpend(t.harness, zone, () => clock);
		const costing = (usd: number) => ({
			model: "openrouter/openrouter/auto",
			failed: false,
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: usd },
			},
		});
		await ledger.add("assistant", costing(1));
		await ledger.add("researcher", costing(2));
		clock = Date.now();
		await ledger.add("assistant", costing(0.25));
		await ledger.add("researcher", costing(0.25));
		const reply = await t.run(OWNER, "usage");
		expect(reply.split("\n").slice(0, 2)).toEqual([
			`Today (${dayOf(Date.now(), zone)}): assistant $0.2500; all profiles $0.5000.`,
			"Last 7 days: assistant $1.2500; all profiles $3.5000.",
		]);
		expect(reply.split("\n")[2]).toMatch(
			/^This conversation \(\d+\): nothing used yet\.$/,
		);
		expect(reply.split("\n")).toHaveLength(3);
		t.faux.setResponses([fauxAssistantMessage("Counted.")]);
		t.fake.say({ authorId: OWNER, content: "count me" });
		await expect.poll(() => t.seen(DM)).toContain("Counted.");
		expect(await t.run(OWNER, "usage")).toMatch(
			/This conversation \(\d+, see tern usage --conversation\):\n- faux\/[^:]+: \d+ in, \d+ out, \d+ cached, \$0\.0000$/,
		);
	});

	it("/status shows version, uptime, sandbox, providers and budget, and no secret or secret path", async () => {
		const t = await setup();
		const status = await t.run(OWNER, "status");
		expect(status).toBe(
			[
				"Tern 9.9.9, up 1 h 1 min.",
				"Sandbox: local (Landlock ABI 6), profile tier local.",
				"Providers: openrouter not used since start.",
				"Budget left today: assistant $5.0000 of $5.0000; all profiles $10.0000 of $10.0000.",
			].join("\n"),
		);
		expect(status).not.toContain(TOKEN);
		expect(status).not.toContain(t.tokenFile);
		expect(status).not.toContain("secret");
		expect(status).not.toContain(SECRET_ENV.TERN_OPENROUTER_API_KEY);
	});

	it("answers an unknown command with the help", async () => {
		const t = await setup();
		expect(await t.run(OWNER, "nonsense")).toBe(HELP);
	});

	it("gives a stranger's command no reply and logs the drop without content", async () => {
		const t = await setup();
		const result = t.fake.command({ userId: STRANGER, name: "status" });
		await new Promise((r) => setTimeout(r, 50));
		expect(result).toEqual({ deferred: false, answers: [] });
		expect(t.logs.at(-1)).toContain('"reason":"user"');
		expect(t.logs.join("")).not.toContain(STRANGER);
	});

	it("drops a command from a channel Tern does not serve", async () => {
		const t = await setup();
		const result = t.fake.command({
			userId: OWNER,
			name: "new",
			guildId: GUILD,
			channelId: "300000000000000009",
		});
		await new Promise((r) => setTimeout(r, 50));
		expect(result.deferred).toBe(false);
		expect(t.logs.at(-1)).toContain('"reason":"channel"');
	});

	it("counts commands toward the rate limit, answering the excess privately", async () => {
		const t = await setup();
		for (let i = 0; i < 15; i++) await t.run(OWNER, "profile");
		expect(await t.run(OWNER, "profile")).toContain(
			"faster than Tern takes them",
		);
	});
});
