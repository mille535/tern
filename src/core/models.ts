// Builds pi-ai's Models from the `providers` config (MODEL-1, MODEL-3, MODEL-6,
// MODEL-7). Every provider gets Tern's own auth: keys come only from the secret
// sources the config names, never from pi-ai's environment lookups or credential
// store, and no provider keeps an OAuth flow.
import {
	type Api,
	createModels,
	createProvider,
	type Model,
	type MutableModels,
	type Provider,
	type ProviderAuth,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { CompactionSettings } from "@earendil-works/pi-durable";
import {
	CHAIN_PROVIDER,
	type Chain,
	type ChainMember,
	chainProvider,
} from "./chain.js";
import {
	ConfigError,
	type LoadedConfig,
	readSecret,
	resolveModelRef,
} from "./config/index.js";
import type { MainConfig } from "./config/schema.js";
import type { SpendLedger } from "./spend.js";

type ProviderConfig = MainConfig["providers"][string];
type ModelConfig = NonNullable<ProviderConfig["models"]>[number];

const CATALOG: Record<
	Exclude<ProviderConfig["type"], "openai-compatible">,
	() => Provider
> = {
	openrouter: openrouterProvider,
	anthropic: anthropicProvider,
	openai: openaiProvider,
	google: googleProvider,
};

/** pi durable's compaction defaults (harness/agent.js), the ceiling for derived values. */
const COMPACTION_DEFAULTS = {
	reserveTokens: 16384,
	keepRecentTokens: 20000,
	backgroundTokens: 32768,
} as const;

export interface BuiltModels {
	readonly models: MutableModels;
	/** Compaction settings derived from each referenced model's context window. */
	readonly compaction: CompactionSettings;
	/** Operator warnings, such as a paid-looking model without a cost. */
	readonly warnings: readonly string[];
	/** The pi-ai model for `default`, `default-side` or `<provider>/<model id>`. */
	model(ref: string): Model<Api>;
	/**
	 * A profile's chain model (core/chain.ts): its primary, then its fallbacks,
	 * within its budget. Conversations use these, so all spend is counted.
	 */
	profileModel(profile: string): Model<Api>;
	/**
	 * Gives the chains the spend ledger once the store is open (until then they
	 * refuse) and a sink for their warnings.
	 */
	attach(ledger: SpendLedger, warn: (message: string) => void): void;
	/** Each provider's latest request since start, by provider name. */
	providers(): ReadonlyMap<string, ProviderSeen>;
}

/** How a provider's latest request ended: `failure` is undefined when it answered. */
export interface ProviderSeen {
	readonly at: number;
	readonly failure: string | undefined;
}

/**
 * pi-ai's OpenAI-compatible client sends nothing without a key, so a keyless
 * server gets this fixed, non-secret placeholder; servers run without an API key
 * ignore the header.
 */
export const NO_KEY = "no-key";

/**
 * Auth that reads the configured secret on every request. pi-ai sends a key
 * containing `sk-ant-oat` as Claude Code OAuth, so such a key is refused (MODEL-6).
 */
function ternAuth(
	config: LoadedConfig,
	name: string,
	env: NodeJS.ProcessEnv,
): ProviderAuth {
	const source = config.secrets.get(`providers.${name}.apiKey`);
	return {
		apiKey: {
			name: `${name} API key`,
			resolve: async () => {
				const apiKey = source ? readSecret(source, env) : NO_KEY;
				if (apiKey.includes("sk-ant-oat")) {
					throw new Error(
						`providers.${name}: the key is a Claude OAuth token; consumer plans cannot be used, so give a Claude Platform API key (MODEL-6)`,
					);
				}
				return { auth: { apiKey }, source: source ? "tern" : "none" };
			},
		},
	};
}

function compatibleModel(
	name: string,
	baseUrl: string,
	m: ModelConfig,
): Model<"openai-completions"> {
	return {
		id: m.id,
		name: m.id,
		api: "openai-completions",
		provider: name,
		baseUrl,
		reasoning: false,
		input: m.supportsImages ? ["text", "image"] : ["text"],
		cost: {
			input: m.cost?.input ?? 0,
			output: m.cost?.output ?? 0,
			cacheRead: m.cost?.cacheRead ?? 0,
			cacheWrite: m.cost?.cacheWrite ?? 0,
		},
		contextWindow: m.contextWindow,
		maxTokens: m.maxOutputTokens ?? Math.min(16384, m.contextWindow),
	};
}

/** One configured provider, re-registered under its config name with Tern's auth. */
function buildProvider(
	config: LoadedConfig,
	name: string,
	entry: ProviderConfig,
	env: NodeJS.ProcessEnv,
	problems: string[],
): Provider {
	const auth = ternAuth(config, name, env);
	if (entry.type === "openai-compatible") {
		const baseUrl = entry.baseUrl ?? "";
		return createProvider({
			id: name,
			name,
			baseUrl,
			auth,
			models: (entry.models ?? []).map((m) =>
				compatibleModel(name, baseUrl, m),
			),
			api: openAICompletionsApi(),
		});
	}
	const base = CATALOG[entry.type]();
	const catalog = new Map(base.getModels().map((m) => [m.id, m]));
	const listed = entry.models;
	const models: Model<Api>[] = [];
	if (listed === undefined) {
		models.push(...catalog.values());
	} else {
		listed.forEach((m, i) => {
			const known = catalog.get(m.id);
			if (known === undefined) {
				problems.push(
					`tern.yaml /providers/${name}/models/${i}: ${entry.type} has no model ${m.id}`,
				);
				return;
			}
			models.push({
				...known,
				contextWindow: m.contextWindow,
				...(m.maxOutputTokens ? { maxTokens: m.maxOutputTokens } : {}),
			});
		});
	}
	return createProvider({
		id: name,
		name: base.name,
		auth,
		models: models.map((m) => ({
			...m,
			provider: name,
			...(entry.baseUrl ? { baseUrl: entry.baseUrl } : {}),
		})),
		api: {
			stream: (model, context, options) => base.stream(model, context, options),
			streamSimple: (model, context, options) =>
				base.streamSimple(model, context, options),
		},
	});
}

/** Smaller windows get proportionally smaller compaction thresholds (MODEL-3). */
export function compactionFor(contextWindow: number) {
	const derived = {
		reserveTokens: Math.min(
			COMPACTION_DEFAULTS.reserveTokens,
			Math.floor(contextWindow / 8),
		),
		keepRecentTokens: Math.min(
			COMPACTION_DEFAULTS.keepRecentTokens,
			Math.floor(contextWindow / 4),
		),
		backgroundTokens: Math.min(
			COMPACTION_DEFAULTS.backgroundTokens,
			Math.floor(contextWindow / 4),
		),
	};
	const same = (Object.keys(derived) as (keyof typeof derived)[]).every(
		(k) => derived[k] === COMPACTION_DEFAULTS[k],
	);
	return same ? undefined : derived;
}

/** Every model reference in the config: defaults and each profile's models. */
function referencedModels(config: LoadedConfig): Map<string, string> {
	const refs = new Map<string, string>([
		["default", "tern.yaml /defaults/model"],
		["default-side", "tern.yaml /defaults/sideModel"],
	]);
	// The first place a reference appears is where a problem with it is reported.
	const add = (ref: string, where: string) => {
		if (!refs.has(ref)) refs.set(ref, where);
	};
	for (const [name, p] of config.profiles) {
		const where = `profiles/${name}.yaml /model`;
		add(p.model.primary, `${where}/primary`);
		add(p.model.side, `${where}/side`);
		p.model.fallbacks.forEach((ref, i) => {
			add(ref, `${where}/fallbacks/${i}`);
		});
	}
	return refs;
}

/**
 * Builds Models for a loaded config. Throws ConfigError when a referenced model
 * is not in its provider's catalog, so a bad reference fails at start-up rather
 * than at the first request.
 */
export function buildModels(
	config: LoadedConfig,
	env: NodeJS.ProcessEnv = process.env,
	now: () => number = Date.now,
): BuiltModels {
	const seen = new Map<string, ProviderSeen>();
	const problems: string[] = [];
	const warnings: string[] = [];
	const models = createModels();
	for (const [name, entry] of Object.entries(config.main.providers)) {
		models.setProvider(buildProvider(config, name, entry, env, problems));
		if (entry.type === "openai-compatible") {
			for (const m of entry.models ?? []) {
				if (m.cost === undefined) {
					warnings.push(
						`providers.${name} model ${m.id} has no cost, so it counts as free and daily budgets will not limit it; set cost (USD per million input and output tokens), or cost: { input: 0, output: 0 } for a free or local model`,
					);
				}
			}
		}
	}

	const lookup = (ref: string): Model<Api> | string => {
		const { value, problem } = resolveModelRef(ref, config.main);
		if (value === undefined) return problem ?? `cannot resolve ${ref}`;
		return (
			models.getModel(value.provider, value.model) ??
			`"${value.provider}/${value.model}": ${value.provider} has no model ${value.model}`
		);
	};

	const modelOverrides: Record<
		string,
		NonNullable<ReturnType<typeof compactionFor>>
	> = {};
	for (const [ref, where] of referencedModels(config)) {
		const found = lookup(ref);
		if (typeof found === "string") {
			problems.push(`${where}: ${found}`);
			continue;
		}
		const override = compactionFor(found.contextWindow);
		if (override) modelOverrides[`${found.provider}/${found.id}`] = override;
	}
	if (CHAIN_PROVIDER in config.main.providers) {
		problems.push(
			`tern.yaml /providers/${CHAIN_PROVIDER}: the name is reserved for profile model chains`,
		);
	}
	if (problems.length > 0) throw new ConfigError([...new Set(problems)]);

	const member = (ref: string): ChainMember => {
		const model = lookup(ref) as Model<Api>;
		const entry = config.main.providers[model.provider];
		const listed = entry?.models?.find((m) => m.id === model.id);
		// A catalog's zero price is not trusted (OpenRouter's routers bill the model
		// they pick), so a catalog model is free only when the config says so.
		const free =
			entry?.type === "openai-compatible"
				? model.cost.input === 0 &&
					model.cost.output === 0 &&
					model.cost.cacheRead === 0 &&
					model.cost.cacheWrite === 0
				: listed?.cost?.input === 0 && listed.cost.output === 0;
		return { model, paid: !free };
	};
	const chains: Chain[] = [...config.profiles].map(([profile, p]) => ({
		profile,
		members: [p.model.primary, ...p.model.fallbacks].map(member),
		dailyUsd: p.budget.dailyUsd,
	}));
	let ledger: SpendLedger | undefined;
	let warn: (message: string) => void = () => {};
	const chain = chainProvider({
		models,
		chains,
		dailyUsdGlobal: config.main.budgets.dailyUsdGlobal,
		ledger: () => ledger,
		warn: (message) => warn(message),
		observe: (provider, failure) => seen.set(provider, { at: now(), failure }),
	});
	models.setProvider(chain);
	for (const m of chain.getModels()) {
		const override = compactionFor(m.contextWindow);
		if (override) modelOverrides[`${CHAIN_PROVIDER}/${m.id}`] = override;
	}

	return {
		models,
		compaction: { modelOverrides },
		warnings,
		model: (ref) => {
			const found = lookup(ref);
			if (typeof found === "string") throw new ConfigError([found]);
			return found;
		},
		profileModel: (profile) => {
			const found = models.getModel(CHAIN_PROVIDER, profile);
			if (found === undefined) throw new ConfigError([`no profile ${profile}`]);
			return found;
		},
		attach: (attached, log) => {
			ledger = attached;
			warn = log;
		},
		providers: () => seen,
	};
}
