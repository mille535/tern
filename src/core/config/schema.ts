// Schemas for config/tern.yaml and config/profiles/*.yaml (spec: Configuration).
// Objects are closed, so an unknown key is an error. Secret values have no key:
// only *File path keys exist, so an inline `token:` or `apiKey:` fails as unknown.
import {
	arr,
	bool,
	int,
	lit,
	map,
	nullable,
	num,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	union,
} from "@earendil-works/pi-schema";

const text = str({ minLength: 1 });
const snowflake = str({ pattern: "^[0-9]{17,20}$" });
const port = int({ minimum: 1, maximum: 65535 });
const positive = int({ minimum: 1 });
const nonNegative = num({ minimum: 0 });

export const PROVIDER_TYPES = [
	"openrouter",
	"openai-compatible",
	"anthropic",
	"openai",
	"google",
] as const;
export const SEARCH_BACKENDS = ["searxng", "brave", "tavily", "exa"] as const;

const keyedService = obj({ apiKeyFile: opt(text) });

export const MainConfigSchema = obj({
	version: lit(1),
	instance: obj({
		name: text,
		timezone: text,
		dataDir: text,
		workspacesDir: text,
		profilesDir: text,
		healthPort: port,
	}),
	discord: opt(
		obj({
			tokenFile: opt(text),
			ownerIds: arr(snowflake, { minItems: 1 }),
			allowedUserIds: arr(snowflake),
			dm: obj({ enabled: bool(), profile: opt(text) }),
			guilds: arr(
				obj({
					id: snowflake,
					channels: arr(
						obj({ id: snowflake, profile: text, freeResponse: bool() }),
					),
				}),
			),
			attachAboveChars: positive,
			sessions: obj({
				perUserInSharedChannels: bool(),
				idleResetHours: num({ exclusiveMinimum: 0 }),
				resetAtContextFraction: num({ exclusiveMinimum: 0, maximum: 1 }),
			}),
		}),
	),
	providers: map(
		obj({
			type: oneOf(PROVIDER_TYPES),
			baseUrl: opt(text),
			apiKeyFile: opt(nullable(text)),
			models: opt(
				arr(
					obj({
						id: text,
						contextWindow: positive,
						maxOutputTokens: opt(positive),
						supportsImages: opt(bool()),
						// USD per million tokens, openai-compatible only; 0 for a free or local model.
						// Cached tokens are priced only when the provider bills them (default 0).
						cost: opt(
							obj({
								input: nonNegative,
								output: nonNegative,
								cacheRead: opt(nonNegative),
								cacheWrite: opt(nonNegative),
							}),
						),
					}),
				),
			),
		}),
	),
	defaults: obj({ profile: text, model: text, sideModel: text }),
	sandbox: obj({
		mode: oneOf(["local", "runner", "unconfined"]),
		launcher: obj({ kind: oneOf(["landrun", "builtin"]), path: text }),
		limits: obj({
			timeoutSeconds: positive,
			cpuSeconds: positive,
			memoryMb: positive,
			processes: positive,
			fileSizeMb: positive,
		}),
		network: obj({ allowTcpPorts: arr(port), allowUdpPorts: arr(port) }),
		runners: arr(
			obj({
				name: text,
				ssh: obj({
					host: text,
					port,
					user: text,
					keyFile: opt(text),
					hostKeyFingerprint: text,
				}),
			}),
		),
	}),
	web: obj({
		search: opt(
			obj({
				backend: oneOf(SEARCH_BACKENDS),
				searxng: opt(obj({ baseUrl: text })),
				brave: opt(keyedService),
				tavily: opt(keyedService),
				exa: opt(keyedService),
			}),
		),
		fetch: obj({
			maxBytes: positive,
			timeoutSeconds: positive,
			blockPrivateRanges: bool(),
			allowHosts: arr(text),
		}),
	}),
	approvals: obj({
		chatExpiryMinutes: int({ minimum: 0 }),
		unattended: oneOf(["deny"]),
	}),
	budgets: obj({ dailyUsdGlobal: nonNegative }),
	mcp: obj({
		servers: arr(
			obj({
				name: text,
				transport: oneOf(["stdio", "http"]),
				command: opt(arr(text, { minItems: 1 })),
				url: opt(text),
			}),
		),
	}),
	logging: obj({
		level: oneOf(["debug", "info", "warn", "error"]),
		messageContent: bool(),
		otel: obj({ enabled: bool(), endpoint: opt(text) }),
	}),
});
export type MainConfig = Static<typeof MainConfigSchema>;

const decision = oneOf(["allow", "approve", "deny"]);
export const ToolPolicySchema = union([
	decision,
	obj({
		default: decision,
		approve: opt(arr(text)),
		deny: opt(arr(text)),
	}),
]);
export type ToolPolicy = Static<typeof ToolPolicySchema>;

export const ProfileSchema = obj({
	name: str({ pattern: "^[a-z0-9][a-z0-9._-]*$" }),
	description: text,
	persona: text,
	model: obj({
		primary: text,
		fallbacks: arr(text),
		side: text,
		thinking: oneOf(["none", "low", "medium", "high"]),
	}),
	tools: map(ToolPolicySchema),
	skills: arr(text),
	memory: obj({
		notesChars: positive,
		userChars: positive,
		shareUserProfile: bool(),
		approval: oneOf(["direct", "staged"]),
	}),
	delegation: obj({
		maxDepth: int({ minimum: 0 }),
		maxConcurrent: positive,
		allowedProfiles: arr(text),
	}),
	sandbox: obj({
		tier: str({ pattern: "^(local|runner:.+)$" }),
		workspace: str({ pattern: "^[a-z0-9][a-z0-9._-]*$" }),
	}),
	budget: obj({ dailyUsd: nonNegative, maxTurnsPerRun: positive }),
});
export type Profile = Static<typeof ProfileSchema>;
