// Built-in defaults: the lowest layer, below the files and the environment. Values
// match the generic ones in config/tern.example.yaml and the spec's profile defaults.
// Settings without a sensible default (version, providers, defaults.*, discord
// owners) have none, so leaving them out is an error.

export const MAIN_DEFAULTS = {
	instance: {
		name: "tern",
		timezone: "UTC",
		dataDir: "/data",
		workspacesDir: "/workspaces",
		profilesDir: "profiles",
		healthPort: 8090,
	},
	sandbox: {
		mode: "local",
		launcher: { kind: "landrun", path: "/usr/local/bin/landrun" },
		limits: {
			timeoutSeconds: 600,
			cpuSeconds: 300,
			memoryMb: 1024,
			processes: 128,
			fileSizeMb: 512,
		},
		network: { allowTcpPorts: [53, 80, 443], allowUdpPorts: [53] },
		runners: [],
	},
	web: {
		fetch: {
			maxBytes: 2_000_000,
			timeoutSeconds: 20,
			blockPrivateRanges: true,
			allowHosts: [],
		},
	},
	approvals: { chatExpiryMinutes: 60, unattended: "deny" },
	budgets: { dailyUsdGlobal: 10 },
	mcp: { servers: [] },
	logging: { level: "info", messageContent: false, otel: { enabled: false } },
};

/** Applied only when the file has a `discord` section. */
export const DISCORD_DEFAULTS = {
	allowedUserIds: [],
	attachAboveChars: 10_000,
	dm: { enabled: false },
	guilds: [],
	sessions: {
		perUserInSharedChannels: true,
		idleResetHours: 6,
		resetAtContextFraction: 0.6,
	},
};

/** Profile defaults; `sandbox.workspace` defaults to the profile's name. */
export const PROFILE_DEFAULTS = {
	model: { fallbacks: [], side: "default-side", thinking: "medium" },
	tools: {},
	skills: [],
	memory: {
		notesChars: 2200,
		userChars: 1375,
		shareUserProfile: true,
		approval: "direct",
	},
	delegation: { maxDepth: 1, maxConcurrent: 4, allowedProfiles: [] },
	sandbox: { tier: "local" },
	budget: { dailyUsd: 5, maxTurnsPerRun: 50 },
};
