import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** Writes files (relative path → content) into a fresh temp dir; returns its path. */
export function configDir(files: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpdir(), "tern-config-"));
	dirs.push(dir);
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), content);
	}
	return dir;
}

export const MINIMAL_MAIN = `version: 1
providers:
  openrouter:
    type: openrouter
defaults:
  profile: assistant
  model: openrouter/openrouter/auto
  sideModel: openrouter/openrouter/auto
`;

export const MINIMAL_PROFILE = `name: assistant
description: test
persona: test
model:
  primary: default
`;

/** Env with the minimal config's one required secret. */
export const SECRET_ENV = { TERN_OPENROUTER_API_KEY: "sentinel-or-key" };
