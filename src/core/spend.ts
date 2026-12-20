// Today's spend per profile and in total, for daily budgets (MODEL-4). Kept in
// the `tern.spend` session document; the chain (core/chain.ts) adds each
// response's cost before pi durable commits the response, so a crash between
// the two can only overcount, never let a budget be overrun.
import { defineDoc, type Harness } from "@earendil-works/pi-durable";
import { CONTEXT } from "./durable.js";

export type SpendState = {
	/** The day the totals belong to, YYYY-MM-DD in the instance time zone. */
	day: string;
	total: number;
	profiles: Record<string, number>;
};

export const SpendDoc = defineDoc<SpendState>({
	kind: "tern.spend",
	version: 1,
	scope: "session",
	initial: () => ({ day: "", total: 0, profiles: {} }),
	// Small and rewritten whole: store every change as its own base.
	checkpointWhen: () => true,
});

export interface Spent {
	readonly profile: number;
	readonly total: number;
}

export interface SpendLedger {
	/** What `profile` and every profile together have spent today, in USD. */
	today(profile: string): Spent;
	/** Adds `usd` to today's totals, durably, before it returns. */
	add(profile: string, usd: number): Promise<void>;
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
		return state.day === day ? state : { day, total: 0, profiles: {} };
	};
	return {
		today(profile) {
			const s = current();
			return { profile: s.profiles[profile] ?? 0, total: s.total };
		},
		async add(profile, usd) {
			if (!(usd > 0)) return;
			const day = dayOf(now(), timeZone);
			state = await harness.commit(async (tx) => {
				const doc = await tx.doc(SpendDoc);
				if (doc.day !== day) {
					doc.day = day;
					doc.total = 0;
					doc.profiles = {};
				}
				doc.total += usd;
				doc.profiles[profile] = (doc.profiles[profile] ?? 0) + usd;
				return {
					day: doc.day,
					total: doc.total,
					profiles: { ...doc.profiles },
				};
			}, CONTEXT);
		},
	};
}
