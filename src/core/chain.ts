// A profile's model chain (MODEL-2) and its daily budget (MODEL-4), as one pi-ai
// model per profile under the `tern` provider. Each request tries the primary,
// then each fallback, moving on only when a model fails before streaming any
// output. Paid models are skipped once the profile's or the global daily budget
// is spent; free (local) models still run.
import {
	type Api,
	type AssistantMessage,
	type AssistantMessageEvent,
	createAssistantMessageEventStream,
	createProvider,
	type Model,
	type Models,
	type Provider,
	type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import type { SpendLedger } from "./spend.js";

/** The provider id of every profile chain; no configured provider may use it. */
export const CHAIN_PROVIDER = "tern";

export interface ChainMember {
	readonly model: Model<Api>;
	/**
	 * Stopped by budgets. False for a model priced at zero: an openai-compatible
	 * one, or a catalog model the config marks free.
	 */
	readonly paid: boolean;
}

export interface Chain {
	readonly profile: string;
	readonly members: readonly ChainMember[];
	readonly dailyUsd: number;
}

export interface ChainOptions {
	readonly models: Models;
	readonly chains: readonly Chain[];
	readonly dailyUsdGlobal: number;
	/** The spend ledger, once the store is open; until then every request is refused. */
	readonly ledger: () => SpendLedger | undefined;
	/** Logs an operator warning, such as a free model that charged. */
	readonly warn: (message: string) => void;
	/** Told how each member's request ended, for `/status` (#43, Q4). */
	readonly observe?: (provider: string, failure: string | undefined) => void;
}

/** The chain's model: the smallest limits of its members, so compaction suits any of them. */
function chainModel(chain: Chain): Model<Api> {
	const [primary] = chain.members;
	if (primary === undefined)
		throw new Error(`profile ${chain.profile} has no models`);
	const all = chain.members.map((m) => m.model);
	return {
		...primary.model,
		id: chain.profile,
		name: `${chain.profile} (${all.map((m) => `${m.provider}/${m.id}`).join(", ")})`,
		provider: CHAIN_PROVIDER,
		input: primary.model.input.filter((i) =>
			all.every((m) => m.input.includes(i)),
		),
		contextWindow: Math.min(...all.map((m) => m.contextWindow)),
		maxTokens: Math.min(...all.map((m) => m.maxTokens)),
	};
}

function failure(model: Model<Api>, errorMessage: string): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "error",
		errorMessage,
		timestamp: Date.now(),
	};
}

/** Why `chain` may not use a paid model now, or undefined when it may. */
function budgetStop(
	chain: Chain,
	ledger: SpendLedger,
	globalUsd: number,
): string | undefined {
	const spent = ledger.today(chain.profile);
	if (spent.profile >= chain.dailyUsd) {
		return `profile ${chain.profile} has spent $${spent.profile.toFixed(4)} of its $${chain.dailyUsd} daily budget`;
	}
	if (spent.total >= globalUsd) {
		return `Tern has spent $${spent.total.toFixed(4)} of its $${globalUsd} global daily budget`;
	}
	return undefined;
}

export function chainProvider(options: ChainOptions): Provider {
	const byProfile = new Map(options.chains.map((c) => [c.profile, c]));
	const keyOf = (m: ChainMember) => `${m.model.provider}/${m.model.id}`;

	const streamSimple = (
		model: Model<Api>,
		context: Parameters<Models["streamSimple"]>[1],
		streamOptions?: SimpleStreamOptions,
	) => {
		const out = createAssistantMessageEventStream();
		const finish = (message: AssistantMessage) => {
			const reason = message.stopReason === "aborted" ? "aborted" : "error";
			out.push({ type: "error", reason, error: message });
			out.end(message);
		};
		void (async () => {
			const chain = byProfile.get(model.id);
			const ledger = options.ledger();
			if (chain === undefined || ledger === undefined) {
				finish(
					failure(model, `${CHAIN_PROVIDER}/${model.id} is not available`),
				);
				return;
			}
			// The chain's own key is a placeholder; each member resolves its own.
			const { apiKey: _unused, ...memberOptions } = streamOptions ?? {};
			let last: AssistantMessage | undefined;
			let stopped: string | undefined;
			// Free models that reported a cost stay paid, across restarts (tern.spend).
			const paid = (m: ChainMember) => m.paid || ledger.charged(keyOf(m));
			// Every attempt, stored before pi durable commits the response (core/spend.ts).
			const charge = async (
				member: ChainMember,
				message: AssistantMessage,
				failed: boolean,
			) => {
				const usd = message.usage.cost.total;
				const key = keyOf(member);
				const charged = usd > 0 && !paid(member);
				await ledger.add(chain.profile, {
					model: key,
					usage: message.usage,
					failed,
					...(charged ? { charged } : {}),
				});
				if (charged) {
					options.warn(
						`${key} is marked free but reported a cost of $${usd.toFixed(6)}; budgets treat it as paid from now on. Remove its zero cost from the config if it is not free.`,
					);
				}
			};
			for (const member of chain.members) {
				if (streamOptions?.signal?.aborted) break;
				if (paid(member)) {
					stopped = budgetStop(chain, ledger, options.dailyUsdGlobal);
					if (stopped !== undefined) continue;
				}
				const events = options.models.streamSimple(
					member.model,
					context,
					memberOptions,
				);
				const held: AssistantMessageEvent[] = [];
				let streaming = false;
				let result: AssistantMessage | undefined;
				for await (const event of events) {
					if (event.type === "done") result = event.message;
					if (event.type === "error") result = event.error;
					if (!streaming && event.type === "start") {
						held.push(event);
						continue;
					}
					// A failure before any output moves on, unless it is an abort or an
					// overflow, which pi durable answers by compacting.
					if (
						!streaming &&
						event.type === "error" &&
						event.reason === "error" &&
						!isContextOverflow(event.error, member.model.contextWindow)
					) {
						break;
					}
					if (!streaming) {
						streaming = true;
						for (const h of held) out.push(h);
					}
					if (event.type === "done") await charge(member, event.message, false);
					if (event.type === "error") await charge(member, event.error, false);
					out.push(event);
				}
				// An abort says nothing about the provider.
				if (result !== undefined && result.stopReason !== "aborted") {
					options.observe?.(
						member.model.provider,
						result.stopReason === "error"
							? result.errorMessage || "error"
							: undefined,
					);
				}
				if (streaming) {
					out.end(result);
					return;
				}
				if (result !== undefined) {
					await charge(member, result, true);
					last = result;
				}
			}
			if (streamOptions?.signal?.aborted) {
				finish({ ...failure(model, "aborted"), stopReason: "aborted" });
			} else if (last !== undefined) {
				finish(last);
			} else {
				// "out of budget" keeps pi-ai from retrying until the day ends.
				finish(
					failure(
						model,
						`Daily budget reached, out of budget until tomorrow: ${stopped ?? "no model is available"}`,
					),
				);
			}
		})().catch((error: unknown) => {
			finish(
				failure(model, error instanceof Error ? error.message : String(error)),
			);
		});
		return out;
	};

	return createProvider({
		id: CHAIN_PROVIDER,
		name: "Tern profile chains",
		auth: {
			apiKey: {
				name: "none",
				resolve: async () => ({ auth: { apiKey: "chain" }, source: "none" }),
			},
		},
		models: options.chains.map(chainModel),
		api: {
			stream: (model, context, streamOptions) =>
				streamSimple(model, context, streamOptions),
			streamSimple,
		},
	});
}
