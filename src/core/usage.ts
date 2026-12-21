// `tern usage` (#24, MODEL-4): spend per day, per profile and model, or one
// conversation's `pi.usage`. Reads a store through a read-only Harness. The text
// holds only dates, profile and model names, tool names and numbers, never
// message content.
import {
	type ConversationId,
	type Harness,
	UsageDoc,
} from "@earendil-works/pi-durable";
import { CONTEXT } from "./durable.js";
import { type ModelDay, SpendDayDoc, SpendDoc } from "./spend.js";

export type UsageQuery =
	| { readonly kind: "days"; readonly since: string; readonly until: string }
	| {
			readonly kind: "profile";
			readonly profile: string;
			readonly since: string;
			readonly until: string;
	  }
	| { readonly kind: "conversation"; readonly conversation: ConversationId };

const usd = (n: number) => `$${n.toFixed(4)}`;
const count = (n: number) => n.toLocaleString("en-US");

type Tokens = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
};
const tokens = (t: Tokens) =>
	`${count(t.input)} in, ${count(t.output)} out, ${count(t.cacheRead)} cache read, ${count(t.cacheWrite)} cache write`;

/** The days from `since` to `until` that have records, oldest first. */
async function days(harness: Harness, since: string, until: string) {
	const spend = await harness.snapshot(SpendDoc, CONTEXT);
	const found = [];
	for (const day of spend?.days ?? []) {
		if (day < since || day > until) continue;
		const doc = await harness.snapshot(SpendDayDoc, day, CONTEXT);
		if (doc !== undefined) found.push({ day, doc });
	}
	return found;
}

/** The report for `query`; undefined when the conversation does not exist. */
export async function usageReport(
	harness: Harness,
	query: UsageQuery,
): Promise<string | undefined> {
	if (query.kind === "conversation") {
		if (
			(await harness.conversation(query.conversation, CONTEXT)) === undefined
		) {
			return undefined;
		}
		const used = await harness.snapshot(UsageDoc, query.conversation, CONTEXT);
		const lines = [`Conversation ${query.conversation}`];
		const models = Object.entries(used?.models ?? {});
		if (models.length === 0) lines.push("  nothing used yet");
		let total = 0;
		for (const [name, u] of models) {
			lines.push(`  ${name}: ${tokens(u)}, ${usd(u.cost.total)}`);
			total += u.cost.total;
		}
		for (const [name, u] of Object.entries(used?.tools ?? {})) {
			lines.push(`  tool ${name}: ${usd(u.cost.total)}`);
			total += u.cost.total;
		}
		lines.push(`Total ${usd(total)}`);
		lines.push(
			"Attempts that failed before a fallback answered are not included; see tern usage --profile.",
		);
		return `${lines.join("\n")}\n`;
	}
	const found = await days(harness, query.since, query.until);
	const range = `${query.since} to ${query.until}`;
	if (query.kind === "days") {
		const lines = [`Spend from ${range}`];
		let total = 0;
		for (const { day, doc } of found) {
			const profiles = Object.entries(doc.profiles)
				.map(([name, p]) => `${name} ${usd(p.usd)}`)
				.join(", ");
			lines.push(`  ${day}  ${usd(doc.total)}  ${profiles}`);
			total += doc.total;
		}
		if (found.length === 0) lines.push("  nothing recorded");
		lines.push(`Total ${usd(total)}`);
		return `${lines.join("\n")}\n`;
	}
	const lines = [`Profile ${query.profile}, ${range}`];
	const sum = new Map<string, ModelDay>();
	for (const { day, doc } of found) {
		const p = doc.profiles[query.profile];
		if (p === undefined) continue;
		lines.push(`  ${day}  ${usd(p.usd)}`);
		for (const [name, m] of Object.entries(p.models)) {
			lines.push(`    ${model(name, m)}`);
			const s = sum.get(name);
			sum.set(
				name,
				s === undefined
					? { ...m }
					: {
							requests: s.requests + m.requests,
							failed: s.failed + m.failed,
							input: s.input + m.input,
							output: s.output + m.output,
							cacheRead: s.cacheRead + m.cacheRead,
							cacheWrite: s.cacheWrite + m.cacheWrite,
							usd: s.usd + m.usd,
						},
			);
		}
	}
	if (sum.size === 0) lines.push("  nothing recorded");
	else {
		lines.push("Total");
		for (const [name, m] of sum) lines.push(`    ${model(name, m)}`);
	}
	let total = 0;
	for (const m of sum.values()) total += m.usd;
	lines.push(`Total ${usd(total)}`);
	return `${lines.join("\n")}\n`;
}

function model(name: string, m: ModelDay): string {
	const failed = m.failed === 0 ? "" : ` (${m.failed} failed)`;
	return `${name}: ${count(m.requests)} requests${failed}, ${tokens(m)}, ${usd(m.usd)}`;
}
