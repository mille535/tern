// Tool policy compiler (TOOL-5; spec: Tool policy rules). A profile's `tools` map
// becomes one decide() function. Unlisted tools are denied.
import type { ToolPolicy } from "./schema.js";

export type Decision = "allow" | "approve" | "deny";

interface Rule {
	readonly key: string;
	readonly default: Decision;
	readonly approve: readonly RegExp[];
	readonly deny: readonly RegExp[];
}

/** A decision and the rule that made it, for logs: never the call's arguments. */
export interface Explained {
	readonly decision: Decision;
	/** `unlisted`, or `<key> default`, `<key> deny[i]`, `<key> approve[i]`. */
	readonly rule: string;
}

export interface CompiledPolicy {
	/** The decision for one call. `args` is matched as the spec describes. */
	decide(tool: string, args: unknown): Decision;
	/** decide(), with the rule that matched. */
	explain(tool: string, args: unknown): Explained;
	/** The rules as written, sorted by key, for `tern config check`. */
	readonly rules: readonly Rule[];
}

export class PolicyError extends Error {
	override readonly name = "PolicyError";
	constructor(readonly problems: readonly string[]) {
		super(problems.join("; "));
	}
}

function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (typeof value === "object" && value !== null) {
		const entries = Object.entries(value)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

/** What patterns match: the command line for bash, else canonical JSON of the arguments. */
export function policySubject(tool: string, args: unknown): string {
	if (
		tool === "bash" &&
		typeof args === "object" &&
		args !== null &&
		typeof (args as { command?: unknown }).command === "string"
	) {
		return (args as { command: string }).command;
	}
	return canonicalJson(args);
}

/**
 * Compiles a `tools` map. A key ending in `*` is a family (`task_*`); an exact
 * name beats any family, and the longest family prefix wins. Throws PolicyError
 * on a misplaced `*` or an invalid regular expression (fail closed).
 */
export function compilePolicy(
	tools: Readonly<Record<string, ToolPolicy>>,
): CompiledPolicy {
	const problems: string[] = [];
	const rules: Rule[] = [];
	for (const key of Object.keys(tools).sort()) {
		const policy = tools[key] as ToolPolicy;
		if (key.slice(0, -1).includes("*")) {
			problems.push(`/tools/${key}: * may only end a tool family`);
			continue;
		}
		const compileList = (list: "approve" | "deny"): RegExp[] => {
			if (typeof policy === "string") return [];
			return (policy[list] ?? []).flatMap((pattern, i) => {
				try {
					return [new RegExp(pattern)];
				} catch {
					problems.push(
						`/tools/${key}/${list}/${i}: invalid regular expression`,
					);
					return [];
				}
			});
		};
		rules.push({
			key,
			default: typeof policy === "string" ? policy : policy.default,
			approve: compileList("approve"),
			deny: compileList("deny"),
		});
	}
	if (problems.length > 0) throw new PolicyError(problems);

	const exact = new Map(
		rules.filter((r) => !r.key.endsWith("*")).map((r) => [r.key, r]),
	);
	const families = rules
		.filter((r) => r.key.endsWith("*"))
		.map((r) => ({ prefix: r.key.slice(0, -1), rule: r }))
		.sort((a, b) => b.prefix.length - a.prefix.length);

	const explain = (tool: string, args: unknown): Explained => {
		const rule =
			exact.get(tool) ?? families.find((f) => tool.startsWith(f.prefix))?.rule;
		if (rule === undefined) return { decision: "deny", rule: "unlisted" };
		const byDefault = { decision: rule.default, rule: `${rule.key} default` };
		if (rule.deny.length === 0 && rule.approve.length === 0) return byDefault;
		const subject = policySubject(tool, args);
		const deny = rule.deny.findIndex((re) => re.test(subject));
		if (deny >= 0)
			return { decision: "deny", rule: `${rule.key} deny[${deny}]` };
		const approve = rule.approve.findIndex((re) => re.test(subject));
		if (approve >= 0) {
			return { decision: "approve", rule: `${rule.key} approve[${approve}]` };
		}
		return byDefault;
	};

	return {
		rules,
		explain,
		decide: (tool, args) => explain(tool, args).decision,
	};
}
