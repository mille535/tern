// Builds the shipping image (Containerfile target tern), compiles the probe for it, and writes a seccomp
// profile that hides Landlock, for the no-Landlock check (question 5). At the end it removes the
// images the previous run left untagged (#57), so local runs do not fill the disk.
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
/** The build stage, tagged too so its old copies can be found and removed. */
const BUILD_IMAGE = IMAGE.replace(/:[^:]*$/, ":build");

/** The image id a tag names, or undefined when there is none. */
function imageId(tag: string): string | undefined {
	try {
		return execFileSync(
			"podman",
			["image", "inspect", "--format", "{{.Id}}", tag],
			{
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
			},
		).trim();
	} catch {
		return undefined;
	}
}

function build(target: string, tag: string): void {
	execFileSync(
		"podman",
		[
			"build",
			"-q",
			"--target",
			target,
			"-t",
			tag,
			"-f",
			join(here, "../../Containerfile"),
			join(here, "../.."),
		],
		{ stdio: ["ignore", "ignore", "inherit"] },
	);
}

/**
 * Removes the images `tags` named before this run that no longer carry them.
 * Only this suite's own images: never a global prune. One still in use, or
 * already gone, is left alone.
 */
function removeReplaced(before: ReadonlyMap<string, string | undefined>): void {
	for (const [tag, old] of before) {
		if (old === undefined || imageId(tag) === old) continue;
		try {
			execFileSync("podman", ["rmi", old], { stdio: "ignore" });
		} catch {
			// In use by a container, or removed meanwhile: not this run's business.
		}
	}
}

export default function setup(project: TestProject): () => void {
	const before = new Map(
		[BUILD_IMAGE, IMAGE].map((tag) => [tag, imageId(tag)]),
	);
	build("build", BUILD_IMAGE);
	build("tern", IMAGE); // reuses the build stage's layers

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
	return () => {
		rmSync(work, { recursive: true, force: true });
		removeReplaced(before);
	};
}
