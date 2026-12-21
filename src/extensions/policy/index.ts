// Tool policy (TOOL-5; spec: Tool policy rules, Approval policy). Every tool call
// is decided by the policy of its conversation's profile, read from the
// conversation's `tern.binding`: deny blocks, approve waits for an approval
// (attended runs only), allow runs. No binding or no policy blocks (fail closed).
// The model is told the tool and profile only; the log also names the rule,
// never the call's arguments.
import {
	defineDoc,
	defineExtension,
	type Extension,
	hook,
	ToolTask,
} from "@earendil-works/pi-durable";
import type { CompiledPolicy } from "../../core/config/policy.js";
import type { Logger } from "../../core/log.js";
import { awaitApproval } from "../approvals/index.js";

type BindingState = {
	/** The profile whose policy decides this conversation's tool calls. */
	profile: string;
	/** Set for runs no person watches (cron, background subagents). */
	unattended?: { allowApprovals: boolean };
};

/** A conversation's profile binding (PROF-2). Forks keep their parent's. */
export const Binding = defineDoc<BindingState>({
	kind: "tern.binding",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ profile: "" }),
	checkpointWhen: () => true,
});

export const NO_POLICY =
	"No tool policy applies to this conversation, so the call was not run.";

export interface PolicyOptions {
	/** Compiled `tools` policy per profile name. */
	readonly policies: ReadonlyMap<string, CompiledPolicy>;
	/** How long an approval request stays open (`approvals.chatExpiryMinutes`). */
	readonly expiryMs: number;
	readonly log: Logger;
}

export function policyExtension(options: PolicyOptions): Extension {
	const { policies, expiryMs, log } = options;
	return defineExtension({
		name: "tern-policy",
		hooks: [
			hook(ToolTask, {
				// Runs again on every wake, so a call parked for approval is decided
				// again under the current config (#42, Q2).
				beforeTool: async (call, api, context) => {
					const binding = await api.snapshot(
						Binding,
						api.conversationId,
						context,
					);
					const profile = binding?.profile ?? "";
					const policy = profile === "" ? undefined : policies.get(profile);
					if (binding === undefined || policy === undefined) {
						log.warn("tool call refused", {
							tool: call.name,
							reason: "no policy",
						});
						return { block: NO_POLICY };
					}
					const { decision, rule } = policy.explain(call.name, call.arguments);
					if (decision === "allow") return undefined;
					const fields = { tool: call.name, profile, rule };
					if (decision === "deny") {
						log.info("tool call denied", fields);
						return {
							block: `Tool \`${call.name}\` is not allowed for profile \`${profile}\`.`,
						};
					}
					if (binding.unattended?.allowApprovals === false) {
						log.info("tool call denied", { ...fields, reason: "unattended" });
						return {
							block: `Tool \`${call.name}\` needs an approval, which an unattended run cannot get, so the call was not run.`,
						};
					}
					return awaitApproval(call, api, context, expiryMs);
				},
			}),
		],
	});
}
