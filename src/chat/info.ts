// The text of `/model`, `/usage` and `/status` (CHAT-5, #43). Each reads stored
// state or start-up facts only. None shows a secret value, a secret file path or
// message content; replies also pass the chat's redactor (#41).
import {
	type ConversationId,
	type Harness,
	UsageDoc,
} from "@earendil-works/pi-durable";
import type { LoadedConfig } from "../core/config/index.js";
import { CONTEXT } from "../core/durable.js";
import type { BuiltModels } from "../core/models.js";
import { dayOf, SpendDayDoc, SpendDoc } from "../core/spend.js";

export interface InfoOptions {
	readonly harness: Harness;
	readonly config: LoadedConfig;
	readonly models: BuiltModels;
	readonly now: () => number;
	readonly startedAt: number;
	readonly version: string;
	/** The Landlock ABI the local sandbox would use, or undefined when it cannot. */
	readonly landlock: () => Promise<number | undefined>;
}

type On = { readonly profile: string; readonly conversation: ConversationId };

const usd = (n: number) => `$${n.toFixed(4)}`;
const count = (n: number) => n.toLocaleString("en-US");

/** "42 s", "3 min", "2 h 5 min". */
export function duration(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	if (s < 60) return `${s} s`;
	const min = Math.floor(s / 60);
	if (min < 60) return `${min} min`;
	return `${Math.floor(min / 60)} h ${min % 60} min`;
}

export function chatInfo(options: InfoOptions) {
	const { harness, config, models, now } = options;
	const refName = (ref: string) => {
		const m = models.model(ref);
		return `${m.provider}/${m.id}`;
	};
	const today = async (profile: string) => {
		const spend = await harness.snapshot(SpendDoc, CONTEXT);
		const current = spend?.day === dayOf(now(), config.main.instance.timezone);
		return {
			profile: current ? (spend?.profiles[profile] ?? 0) : 0,
			total: current ? (spend?.total ?? 0) : 0,
		};
	};

	/** Spend over the last `n` days, today included, from the day documents. */
	const lastDays = async (n: number, profile: string) => {
		const zone = config.main.instance.timezone;
		const from = dayOf(now() - (n - 1) * 86_400_000, zone);
		const spend = await harness.snapshot(SpendDoc, CONTEXT);
		const sum = { profile: 0, total: 0 };
		for (const day of spend?.days ?? []) {
			if (day < from) continue;
			const d = await harness.snapshot(SpendDayDoc, day, CONTEXT);
			sum.total += d?.total ?? 0;
			sum.profile += d?.profiles[profile]?.usd ?? 0;
		}
		return sum;
	};

	const model = async ({ profile, conversation }: On) => {
		const p = config.profiles.get(profile);
		if (p === undefined) return `No profile ${profile}.`;
		const chain = [
			`${refName(p.model.primary)} (primary)`,
			...p.model.fallbacks.map((f) => `${refName(f)} (fallback)`),
		];
		const conv = await harness.conversation(conversation, CONTEXT);
		const messages = (await conv?.context(CONTEXT))?.messages ?? [];
		const last = [...messages].reverse().find((m) => m.role === "assistant") as
			| { provider?: string; model?: string }
			| undefined;
		return [
			`Profile: ${profile}`,
			`Models: ${chain.join(", ")}`,
			`Last answer: ${last?.provider === undefined ? "none yet" : `${last.provider}/${last.model}`}`,
		].join("\n");
	};

	const usage = async ({ profile, conversation }: On) => {
		const spent = await today(profile);
		const day = dayOf(now(), config.main.instance.timezone);
		const week = await lastDays(7, profile);
		const lines = [
			`Today (${day}): ${profile} ${usd(spent.profile)}; all profiles ${usd(spent.total)}.`,
			`Last 7 days: ${profile} ${usd(week.profile)}; all profiles ${usd(week.total)}.`,
		];
		const used = await harness.snapshot(UsageDoc, conversation, CONTEXT);
		const entries = Object.entries(used?.models ?? {});
		if (entries.length === 0)
			lines.push(`This conversation (${conversation}): nothing used yet.`);
		else {
			lines.push(
				`This conversation (${conversation}, see tern usage --conversation):`,
			);
			for (const [name, u] of entries) {
				lines.push(
					`- ${name}: ${count(u.input)} in, ${count(u.output)} out, ${count(u.cacheRead + u.cacheWrite)} cached, ${usd(u.cost.total)}`,
				);
			}
		}
		return lines.join("\n");
	};

	const status = async ({ profile }: On) => {
		const p = config.profiles.get(profile);
		const { mode } = config.main.sandbox;
		let sandbox: string = mode;
		if (mode === "local") {
			const abi = await options.landlock();
			sandbox =
				abi === undefined
					? "local (Landlock not available, so tools cannot run)"
					: `local (Landlock ABI ${abi})`;
		}
		if (p !== undefined) sandbox += `, profile tier ${p.sandbox.tier}`;
		const seen = models.providers();
		const providers = Object.keys(config.main.providers).map((name) => {
			const s = seen.get(name);
			if (s === undefined) return `${name} not used since start`;
			const ago = `${duration(now() - s.at)} ago`;
			return s.failure === undefined
				? `${name} ok ${ago}`
				: `${name} failed ${ago} (${s.failure.slice(0, 80)})`;
		});
		const spent = await today(profile);
		const global = config.main.budgets.dailyUsdGlobal;
		const own = p?.budget.dailyUsd ?? 0;
		return [
			`Tern ${options.version}, up ${duration(now() - options.startedAt)}.`,
			`Sandbox: ${sandbox}.`,
			`Providers: ${providers.join("; ")}.`,
			`Budget left today: ${profile} ${usd(Math.max(0, own - spent.profile))} of ${usd(own)}; all profiles ${usd(Math.max(0, global - spent.total))} of ${usd(global)}.`,
		].join("\n");
	};

	return (command: "model" | "usage" | "status", on: On): Promise<string> =>
		command === "model"
			? model(on)
			: command === "usage"
				? usage(on)
				: status(on);
}
