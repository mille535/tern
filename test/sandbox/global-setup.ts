// Builds the shipping image (Containerfile target tern), compiles the probe for it, and writes a seccomp
// profile that hides Landlock, for the no-Landlock check (question 5).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { IMAGE } from "./probe/constants.js";

declare module "vitest" {
	export interface ProvidedContext {
		probeDir: string;
		noLandlockSeccomp: string;
	}
}

interface SeccompProfile {
	syscalls: { names: string[] }[];
}

const here = import.meta.dirname;

export default function setup(project: TestProject): () => void {
	execFileSync(
		"podman",
		[
			"build",
			"-q",
			"--target",
			"tern",
			"-t",
			IMAGE,
			"-f",
			join(here, "../../Containerfile"),
			join(here, "../.."),
		],
		{ stdio: ["ignore", "ignore", "inherit"] },
	);

	const work = mkdtempSync(join(tmpdir(), "tern-sandbox-"));
	const probeDir = join(work, "probe");
	execFileSync(
		"npx",
		["tsc", "-p", join(here, "tsconfig.probe.json"), "--outDir", probeDir],
		{ stdio: "inherit" },
	);
	writeFileSync(join(probeDir, "package.json"), '{ "type": "module" }\n');

	// The default profile for this Podman, minus the Landlock syscalls: they then
	// fall to its default action (ENOSYS), like a kernel without Landlock.
	const defaultPath = execFileSync(
		"podman",
		["info", "--format", "{{.Host.Security.SECCOMPProfilePath}}"],
		{ encoding: "utf8" },
	).trim();
	const profile = JSON.parse(
		readFileSync(defaultPath, "utf8"),
	) as SeccompProfile;
	for (const rule of profile.syscalls) {
		rule.names = rule.names.filter((name) => !name.startsWith("landlock_"));
	}
	profile.syscalls = profile.syscalls.filter((rule) => rule.names.length > 0);
	const noLandlockSeccomp = join(work, "seccomp-no-landlock.json");
	writeFileSync(noLandlockSeccomp, JSON.stringify(profile));

	project.provide("probeDir", probeDir);
	project.provide("noLandlockSeccomp", noLandlockSeccomp);
	return () => rmSync(work, { recursive: true, force: true });
}
