// Approval gates (spec: Security principle 4, CHAT-6). A tool call that needs
// approval parks on the `tern.approval` signal until an approver answers or the
// deadline passes. The key is a digest of the exact call, so an approval cannot
// be reused for other arguments; no answer in time blocks the call (fail closed).
import { createHash } from "node:crypto";
import {
	defineExtension,
	defineSignal,
	type Extension,
	hook,
	type ToolHookCall,
	ToolTask,
} from "@earendil-works/pi-durable";
import { bool, obj, str } from "@earendil-works/pi-schema";

/** What an approver answered: allow or not, and who (`cli`, or a chat user id). */
export const Approval = defineSignal({
	name: "tern.approval",
	version: 1,
	schema: obj({ allow: bool(), by: str({ minLength: 1 }) }),
});

/** The signal key for one call: a digest of its tool name and exact arguments. */
export function approvalKey(name: string, args: unknown): string {
	return createHash("sha256")
		.update(canonical({ name, arguments: args }))
		.digest("hex");
}

/** JSON with object keys sorted, so equal arguments give equal keys. */
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (value !== null && typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

export interface ApprovalOptions {
	/** Whether this call needs an approval (TOOL-5 decides this per profile in M1). */
	readonly needsApproval: (call: ToolHookCall) => boolean;
	/** How long an approval request stays open (`approvals.chatExpiryMinutes`). */
	readonly expiryMs: number;
}

export function approvalsExtension(options: ApprovalOptions): Extension {
	return defineExtension({
		name: "tern-approvals",
		hooks: [
			hook(ToolTask, {
				beforeTool: async (call, api, context) => {
					if (!options.needsApproval(call)) return undefined;
					const key = approvalKey(call.name, call.arguments);
					const state = await api.readSignal(Approval, key, context);
					// One deadline per question: every wake reuses the memoized one.
					const until = await api.memo(
						`tern.approval.until.${key}`,
						api.now() + options.expiryMs,
						context,
					);
					if (state === undefined) {
						return { sleep: { signals: [Approval.key(key)], until } };
					}
					if (state.kind === "expired") {
						return {
							block: "No approval arrived in time, so the call was not run.",
						};
					}
					return state.value.allow
						? undefined
						: { block: `Denied by ${state.value.by}.` };
				},
			}),
		],
	});
}
