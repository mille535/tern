import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import { CONTEXT, openDurable } from "../../src/core/durable.js";
import { lockDataDir } from "../../src/core/lock.js";
import { SpendDoc } from "../../src/core/spend.js";
import {
	configDir,
	MINIMAL_MAIN,
	MINIMAL_PROFILE,
	SECRET_ENV,
} from "./core/config/helpers.js";
import { ternConfig } from "./core/start-helpers.js";

const example = join(import.meta.dirname, "../../config/tern.example.yaml");
const SECRET = "sentinel-cli-secret-5e8d";

async function run(argv: string[], env: NodeJS.ProcessEnv) {
	let stdout = "";
	let stderr = "";
	const code = await runCli(argv, {
		stdin: Readable.from([]),
		stdout: (t) => {
			stdout += t;
		},
		stderr: (t) => {
			stderr += t;
		},
		env,
		onSignal: () => {},
		exit: () => {},
	});
	return { code, stdout, stderr };
}

describe("tern config check", () => {
	it("prints models, policy and secret sources for the examples, never values", async () => {
		const dir = configDir({ token: SECRET });
		const { code, stdout, stderr } = await run(
			["config", "check", "--config", example],
			{
				TERN_INSTANCE__PROFILES_DIR: "profiles",
				TERN_DISCORD_TOKEN_FILE: join(dir, "token"),
				TERN_OPENROUTER_API_KEY: SECRET,
			},
		);
		expect(stderr).toBe("");
		expect(code).toBe(0);
		expect(stdout).toContain(`Configuration OK: ${example}`);
		expect(stdout).toContain(
			"Profile assistant\n  model: openrouter/openrouter/auto (default)\n",
		);
		expect(stdout).toContain(
			"    bash: allow; approve if git\\s+push | curl[^|]*\\|\\s*(ba)?sh | \\brm\\s+-[a-z]*r; deny if \\bsudo\\b\n",
		);
		expect(stdout).toContain("Profile researcher\n");
		expect(stdout).toContain("    bash: approve\n");
		expect(stdout).toContain("    any other tool: deny\n");
		expect(stdout).toContain(
			`  discord.token: file ${join(dir, "token")} (from TERN_DISCORD_TOKEN_FILE)\n`,
		);
		expect(stdout).toContain(
			"  providers.openrouter.apiKey: environment TERN_OPENROUTER_API_KEY\n",
		);
		expect(stdout).not.toContain(SECRET);
	});

	it("shows fallbacks, a file key source and a profile without tools", async () => {
		const dir = configDir({
			"tern.yaml": `${MINIMAL_MAIN.replace("type: openrouter", "type: openrouter\n    apiKeyFile: key")}`,
			key: SECRET,
			"profiles/assistant.yaml": `${MINIMAL_PROFILE}  fallbacks: [openrouter/openai/gpt-4o-mini]\n`,
		});
		const { code, stdout } = await run(
			["config", "check", "--config", join(dir, "tern.yaml")],
			{},
		);
		expect(code).toBe(0);
		expect(stdout).toContain("  fallbacks: openrouter/openai/gpt-4o-mini\n");
		expect(stdout).toContain("  tools:\n    any other tool: deny\n");
		expect(stdout).toContain(
			`  providers.openrouter.apiKey: file ${join(dir, "key")} (from providers.openrouter.apiKeyFile)\n`,
		);
		expect(stdout).not.toContain(SECRET);
	});

	it("warns about an openai-compatible model without a cost", async () => {
		const dir = configDir({
			"tern.yaml": MINIMAL_MAIN.replace(
				"defaults:",
				`  grok:
    type: openai-compatible
    baseUrl: https://api.example.invalid/v1
    models:
      - id: priced
        contextWindow: 131072
        cost: { input: 3, output: 15 }
      - id: unpriced
        contextWindow: 131072
defaults:`,
			),
			"profiles/assistant.yaml": MINIMAL_PROFILE,
		});
		const { code, stdout } = await run(
			["config", "check", "--config", join(dir, "tern.yaml")],
			SECRET_ENV,
		);
		expect(code).toBe(0);
		expect(stdout).toContain(
			"Warnings\n  - providers.grok model unpriced has no cost, so it counts as free and daily budgets will not limit it;",
		);
		expect(stdout).not.toContain("model priced has no cost");
	});

	it("exits 1 on a model its provider's catalog lacks", async () => {
		const dir = configDir({
			"tern.yaml": MINIMAL_MAIN.replace(
				"openrouter/openrouter/auto\n  sideModel",
				"openrouter/no/such-model\n  sideModel",
			),
			"profiles/assistant.yaml": MINIMAL_PROFILE,
		});
		const { code, stderr } = await run(
			["config", "check", "--config", join(dir, "tern.yaml")],
			SECRET_ENV,
		);
		expect(code).toBe(1);
		expect(stderr).toContain(
			'"openrouter/no/such-model": openrouter has no model no/such-model',
		);
	});

	it("exits 1 with every problem on an invalid config, never echoing secrets", async () => {
		const dir = configDir({
			"tern.yaml": MINIMAL_MAIN.replace("profile: assistant", "profile: ghost"),
			"profiles/assistant.yaml": MINIMAL_PROFILE,
		});
		const { code, stdout, stderr } = await run(
			["config", "check", "--config", join(dir, "tern.yaml")],
			{
				TERN_OPENROUTER_API_KEY: SECRET,
				TERN_OPENROUTER_API_KEY_FILE: SECRET,
				TERN_LOGGING__LEVEL: SECRET,
			},
		);
		expect(code).toBe(1);
		expect(stdout).toBe("");
		expect(stderr).toContain("Invalid configuration:\n");
		expect(stderr).toContain(
			"  - tern.yaml /defaults/profile: no profile ghost\n",
		);
		expect(stderr).toContain(
			"TERN_OPENROUTER_API_KEY and TERN_OPENROUTER_API_KEY_FILE are both set",
		);
		expect(stderr).toContain("TERN_LOGGING__LEVEL: ");
		expect(stderr).not.toContain(SECRET);
	});

	it.each([
		[[]],
		[["config"]],
		[["config", "check", "extra"]],
		[["status"]],
		[["start", "now"]],
		[["config", "check", "--nope"]],
	])("prints usage and exits 2 for %j", async (argv) => {
		const { code, stderr } = await run(argv, {});
		expect(code).toBe(2);
		expect(stderr).toBe(
			"Usage: tern start [--config <path>]\n       tern chat [--config <path>] [--profile <name>]\n       tern config check [--config <path>]\n       tern usage [--config <path>] [--profile <name> | --conversation <id>] [--since <YYYY-MM-DD>]\n",
		);
	});

	it("lists models marked free that reported a cost, from a store it only reads", async () => {
		const { configPath, dataDir, env } = await ternConfig();
		mkdirSync(dataDir);
		const durable = await openDurable({
			file: join(dataDir, "tern.db"),
			extensions: [],
			onReport: () => {},
		});
		await durable.harness.commit(async (tx) => {
			(await tx.doc(SpendDoc)).charged["local/small"] = "2026-12-01";
		}, CONTEXT);
		// Still open: config check reads beside it.
		const { code, stdout } = await run(
			["config", "check", "--config", configPath],
			env,
		);
		expect(code).toBe(0);
		expect(stdout).toContain(
			"  - local/small is marked free but reported a cost on 2026-12-01, so budgets treat it as paid; remove its zero cost from the config if it is not free\n",
		);
		await durable.close();
	});
});

describe("tern usage", () => {
	it("refuses both --profile and --conversation, a bad id and a bad date", async () => {
		const { configPath, env } = await ternConfig();
		for (const extra of [
			["--profile", "assistant", "--conversation", "1"],
			["--conversation", "0"],
			["--conversation", "abc"],
			["--conversation", "1.5"],
			["--since", "2026-13-45"],
			["--since", "yesterday"],
		]) {
			const { code, stderr } = await run(
				["usage", "--config", configPath, ...extra],
				env,
			);
			expect([extra, code]).toEqual([extra, 2]);
			expect(stderr).toContain("tern usage [--config <path>]");
		}
	});

	it("says nothing is recorded yet, without creating the store", async () => {
		const { configPath, dataDir, env } = await ternConfig();
		expect(await run(["usage", "--config", configPath], env)).toEqual({
			code: 0,
			stdout: "Nothing recorded yet.\n",
			stderr: "",
		});
		expect(existsSync(dataDir)).toBe(false);
	});

	it("reports a configuration error like the other commands", async () => {
		const { code, stderr } = await run(
			["usage", "--config", "/nonexistent/tern.yaml"],
			{},
		);
		expect(code).toBe(1);
		expect(stderr).toContain("/nonexistent/tern.yaml");
	});
});

describe("tern start", () => {
	function startCli(argv: string[], env: NodeJS.ProcessEnv) {
		let stdout = "";
		let stderr = "";
		const handlers: (() => void)[] = [];
		const exits: number[] = [];
		const code = runCli(argv, {
			stdin: Readable.from([]),
			stdout: (t) => {
				stdout += t;
			},
			stderr: (t) => {
				stderr += t;
			},
			env,
			onSignal: (handler) => handlers.push(handler),
			exit: (c) => exits.push(c),
		});
		const signal = () => {
			for (const handler of handlers) handler();
		};
		const started = async () => {
			for (let i = 0; i < 200 && !stdout.includes('"msg":"started"'); i++) {
				await new Promise((r) => setTimeout(r, 10));
			}
		};
		return {
			code,
			signal,
			started,
			exits,
			out: () => stdout,
			err: () => stderr,
		};
	}

	it("runs until a signal, then shuts down cleanly and exits 0", async () => {
		const config = await ternConfig();
		const cli = startCli(["start", "--config", config.configPath], config.env);
		await cli.started();
		cli.signal();
		expect(await cli.code).toBe(0);
		expect(cli.exits).toEqual([]);
		expect(cli.err()).toBe("");
		const msgs = cli
			.out()
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l).msg);
		expect(msgs).toEqual(["started", "stopping", "stopped"]);
	});

	it("exits 130 at once on a second signal", async () => {
		const config = await ternConfig();
		const cli = startCli(["start", "--config", config.configPath], config.env);
		await cli.started();
		cli.signal();
		cli.signal();
		expect(cli.exits).toEqual([130]);
		expect(await cli.code).toBe(0);
		expect(cli.out()).toContain(
			'"msg":"second signal; exiting without a clean shutdown"',
		);
	});

	it("exits 1 when another process holds the data dir", async () => {
		const config = await ternConfig();
		mkdirSync(config.dataDir);
		const lock = lockDataDir(config.dataDir);
		try {
			const cli = startCli(
				["start", "--config", config.configPath],
				config.env,
			);
			expect(await cli.code).toBe(1);
			expect(cli.out()).toContain("another Tern process holds");
		} finally {
			lock.release();
		}
	});

	it("exits 1 with every problem on an invalid config", async () => {
		const config = await ternConfig();
		const cli = startCli(["start", "--config", config.configPath], {});
		expect(await cli.code).toBe(1);
		expect(cli.err()).toContain("Invalid configuration:\n");
		expect(cli.out()).toBe("");
	});
});
