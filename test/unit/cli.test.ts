import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import {
	configDir,
	MINIMAL_MAIN,
	MINIMAL_PROFILE,
} from "./core/config/helpers.js";

const example = join(import.meta.dirname, "../../config/tern.example.yaml");
const SECRET = "sentinel-cli-secret-5e8d";

function run(argv: string[], env: NodeJS.ProcessEnv) {
	let stdout = "";
	let stderr = "";
	const code = runCli(argv, {
		stdout: (t) => {
			stdout += t;
		},
		stderr: (t) => {
			stderr += t;
		},
		env,
	});
	return { code, stdout, stderr };
}

describe("tern config check", () => {
	it("prints models, policy and secret sources for the examples, never values", () => {
		const dir = configDir({ token: SECRET });
		const { code, stdout, stderr } = run(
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

	it("shows fallbacks, a file key source and a profile without tools", () => {
		const dir = configDir({
			"tern.yaml": `${MINIMAL_MAIN.replace("type: openrouter", "type: openrouter\n    apiKeyFile: key")}`,
			key: SECRET,
			"profiles/assistant.yaml": `${MINIMAL_PROFILE}  fallbacks: [openrouter/fixed/model]\n`,
		});
		const { code, stdout } = run(
			["config", "check", "--config", join(dir, "tern.yaml")],
			{},
		);
		expect(code).toBe(0);
		expect(stdout).toContain("  fallbacks: openrouter/fixed/model\n");
		expect(stdout).toContain("  tools:\n    any other tool: deny\n");
		expect(stdout).toContain(
			`  providers.openrouter.apiKey: file ${join(dir, "key")} (from providers.openrouter.apiKeyFile)\n`,
		);
		expect(stdout).not.toContain(SECRET);
	});

	it("exits 1 with every problem on an invalid config, never echoing secrets", () => {
		const dir = configDir({
			"tern.yaml": MINIMAL_MAIN.replace("profile: assistant", "profile: ghost"),
			"profiles/assistant.yaml": MINIMAL_PROFILE,
		});
		const { code, stdout, stderr } = run(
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
		[["config", "check", "--nope"]],
	])("prints usage and exits 2 for %j", (argv) => {
		const { code, stderr } = run(argv, {});
		expect(code).toBe(2);
		expect(stderr).toBe("Usage: tern config check [--config <path>]\n");
	});
});
