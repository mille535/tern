// The /status and /model text for cases the Discord tests do not reach.
import { join } from "node:path";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { chatInfo, duration } from "../../../src/chat/info.js";
import { loadConfig } from "../../../src/core/config/index.js";
import type { BuiltModels, ProviderSeen } from "../../../src/core/models.js";
import {
	configDir,
	MINIMAL_PROFILE,
	SECRET_ENV,
} from "../core/config/helpers.js";

const MAIN = `version: 1
providers:
  openrouter:
    type: openrouter
  local:
    type: openai-compatible
    baseUrl: http://127.0.0.1:9/v1
    apiKeyFile: null
    models:
      - id: small
        contextWindow: 8192
        cost: { input: 0, output: 0 }
defaults:
  profile: assistant
  model: openrouter/openrouter/auto
  sideModel: local/small
`;

const NOW = 10_000_000;

function info(options: {
	mode?: string;
	abi?: number;
	seen?: Record<string, ProviderSeen>;
	messages?: unknown[];
	conversation?: boolean;
}) {
	const main =
		options.mode === undefined
			? MAIN
			: `${MAIN}sandbox:\n  mode: ${options.mode}\n`;
	const dir = configDir({
		"tern.yaml": main,
		"profiles/assistant.yaml": `${MINIMAL_PROFILE}  fallbacks: [local/small]\n`,
	});
	const config = loadConfig(join(dir, "tern.yaml"), SECRET_ENV);
	const harness = {
		snapshot: async () => undefined,
		conversation: async () =>
			options.conversation === false
				? undefined
				: { context: async () => ({ messages: options.messages ?? [] }) },
	} as unknown as Harness;
	const models = {
		model: (ref: string) => {
			const [provider, ...id] = ref
				.replace(/^default$/, "openrouter/openrouter/auto")
				.split("/");
			return { provider, id: id.join("/") };
		},
		providers: () => new Map(Object.entries(options.seen ?? {})),
	} as unknown as BuiltModels;
	return chatInfo({
		harness,
		config,
		models,
		now: () => NOW,
		startedAt: NOW - 42_000,
		version: "1.2.3",
		landlock: async () => options.abi,
	});
}

const on = { profile: "assistant", conversation: 1 as ConversationId };

describe("chatInfo", () => {
	it("formats durations", () => {
		expect(
			[0, 59_999, 60_000, 3_599_000, 3_600_000, 7_500_000, -5].map(duration),
		).toEqual([
			"0 s",
			"59 s",
			"1 min",
			"59 min",
			"1 h 0 min",
			"2 h 5 min",
			"0 s",
		]);
	});

	it("shows each provider's latest result, cutting a long failure", async () => {
		const status = await info({
			abi: 6,
			seen: {
				openrouter: { at: NOW - 180_000, failure: undefined },
				local: {
					at: NOW - 60_000,
					failure: `429 rate limited ${"x".repeat(200)}`,
				},
			},
		})("status", on);
		expect(status).toContain(
			`Providers: openrouter ok 3 min ago; local failed 1 min ago (429 rate limited ${"x".repeat(63)}).`,
		);
		expect(status).toContain("Tern 1.2.3, up 42 s.");
	});

	it("says when Landlock is not available, and shows other sandbox modes as they are", async () => {
		expect(await info({})("status", on)).toContain(
			"Sandbox: local (Landlock not available, so tools cannot run), profile tier local.",
		);
		expect(await info({ mode: "unconfined" })("status", on)).toContain(
			"Sandbox: unconfined, profile tier local.",
		);
	});

	it("names the fallbacks and the last answering model", async () => {
		const text = await info({
			messages: [
				{ role: "user", content: "hi" },
				{ role: "assistant", provider: "local", model: "small" },
				{ role: "user", content: "more" },
			],
		})("model", on);
		expect(text).toBe(
			"Profile: assistant\nModels: openrouter/openrouter/auto (primary), local/small (fallback)\nLast answer: local/small",
		);
	});

	it("handles a missing profile or conversation", async () => {
		expect(await info({})("model", { ...on, profile: "gone" })).toBe(
			"No profile gone.",
		);
		expect(await info({ conversation: false })("model", on)).toContain(
			"Last answer: none yet",
		);
		expect(await info({})("status", { ...on, profile: "gone" })).toContain(
			"Budget left today: gone $0.0000 of $0.0000",
		);
	});
});
