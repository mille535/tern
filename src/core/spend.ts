// Spend per profile and in total, for daily budgets and usage history (MODEL-4).
// `tern.spend` holds today's totals, which budgets read, the free models that
// reported a cost, and an index of the per-day `tern.spend.day` documents. The
// chain (core/chain.ts) records each attempt before pi durable commits the
// response, so a crash between the two can only overcount, never let a budget
// be overrun.
import type { Usage } from "@earendil-works/pi-ai";
import {
	defineDoc,
	defineDocFamily,
	type Harness,
	type JsonObject,
} from "@earendil-works/pi-durable";
import { CONTEXT } from "./durable.js";

/** Day documents are kept this many days, then retired. */
export const RETENTION_DAYS = 400;

export type SpendState = {
	/** The day the totals belong to, YYYY-MM-DD in the instance time zone. */
	day: string;
	total: number;
	profiles: Record<string, number>;
	/** Models marked free that reported a cost, "provider/model" → the day it first did. */
	charged: Record<string, string>;
	/** The days that have a `tern.spend.day` document, oldest first. */
	days: string[];
};

export const SpendDoc = defineDoc<SpendState>({
	kind: "tern.spend",
	version: 2,
	scope: "session",
	initial: () => ({ day: "", total: 0, profiles: {}, charged: {}, days: [] }),
	// v1 had today's totals only; they carry over. No day document exists for them.
	migrate: (value: JsonObject) =>
		({ ...value, charged: {}, days: [] }) as unknown as SpendState,
	// Small and rewritten whole: store every change as its own base.
	checkpointWhen: () => true,
});

/** One model's use in a day, every attempt counted. */
export type ModelDay = {
	requests: number;
	/** Attempts that failed before any output, so the chain moved on. */
	failed: number;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	usd: number;
};

export type DayState = {
	total: number;
	profiles: Record<string, { usd: number; models: Record<string, ModelDay> }>;
};

/** One document per day, keyed YYYY-MM-DD. */
export const SpendDayDoc = defineDocFamily<DayState, null>({
	kind: "tern.spend.day",
	version: 1,
	scope: "session",
	family: true,
	initial: () => ({ total: 0, profiles: {} }),
	checkpointWhen: () => true,
});

export interface Spent {
	readonly profile: number;
	readonly total: number;
}

export interface Attempt {
	/** "provider/model". */
	readonly model: string;
	readonly usage: Usage;
	readonly failed: boolean;
	/** A model marked free reported a cost: it counts as paid from now on, across restarts. */
	readonly charged?: boolean;
}

export interface SpendLedger {
	/** What `profile` and every profile together have spent today, in USD. */
	today(profile: string): Spent;
	/** Whether a model marked free has reported a cost, ever. */
	charged(model: string): boolean;
	/** Records one model attempt for `profile`, durably, before it returns. */
	add(profile: string, attempt: Attempt): Promise<void>;
}

/** The calendar day of `ms` in `timeZone`, as YYYY-MM-DD. */
export function dayOf(ms: number, timeZone: string): string {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(ms);
}

/** Loads today's totals; a stored day other than today counts as nothing spent. */
export async function openSpend(
	harness: Harness,
	timeZone: string,
	now: () => number,
): Promise<SpendLedger> {
	let state: SpendState =
		(await harness.snapshot(SpendDoc, CONTEXT)) ??
		SpendDoc.definition.initial();
	const current = (): SpendState => {
		const day = dayOf(now(), timeZone);
		return state.day === day
			? state
			: { ...state, day, total: 0, profiles: {} };
	};
	return {
		today(profile) {
			const s = current();
			return { profile: s.profiles[profile] ?? 0, total: s.total };
		},
		charged: (model) => model in state.charged,
		async add(profile, attempt) {
			const usd = Math.max(0, attempt.usage.cost.total);
			const at = now();
			const day = dayOf(at, timeZone);
			state = await harness.commit(async (tx) => {
				const doc = await tx.doc(SpendDoc);
				if (doc.day !== day) {
					doc.day = day;
					doc.total = 0;
					doc.profiles = {};
				}
				doc.total += usd;
				doc.profiles[profile] = (doc.profiles[profile] ?? 0) + usd;
				if (attempt.charged) doc.charged[attempt.model] ??= day;
				if (!doc.days.includes(day)) {
					doc.days.push(day);
					const oldest = dayOf(at - RETENTION_DAYS * 86_400_000, timeZone);
					while ((doc.days[0] ?? day) < oldest) {
						await tx.retireDoc(SpendDayDoc, doc.days.shift() as string);
					}
				}
				const today = await tx.doc(SpendDayDoc, day, null);
				today.total += usd;
				// Read back through the draft: `??=` yields the plain object it assigned.
				today.profiles[profile] ??= { usd: 0, models: {} };
				const p = today.profiles[profile];
				p.usd += usd;
				p.models[attempt.model] ??= {
					requests: 0,
					failed: 0,
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					usd: 0,
				};
				const m = p.models[attempt.model] as ModelDay;
				m.requests += 1;
				if (attempt.failed) m.failed += 1;
				m.input += attempt.usage.input;
				m.output += attempt.usage.output;
				m.cacheRead += attempt.usage.cacheRead;
				m.cacheWrite += attempt.usage.cacheWrite;
				m.usd += usd;
				return JSON.parse(JSON.stringify(doc)) as SpendState;
			}, CONTEXT);
		},
	};
}
