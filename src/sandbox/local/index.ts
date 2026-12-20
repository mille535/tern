import { spawn } from "node:child_process";
import { type LocalPolicy, landrunArgs, toolEnv, UDP_ABI } from "./landrun.js";

export type { LocalPolicy } from "./landrun.js";

export interface RunResult {
	readonly code: number | null;
	readonly signal: NodeJS.Signals | null;
	readonly stdout: string;
	readonly stderr: string;
}

export interface LandlockStatus {
	readonly available: boolean;
	/** Landlock ABI version the launcher detected, when available. */
	readonly abi?: number;
	readonly detail: string;
}

/**
 * Oldest Landlock ABI the sandbox accepts: v6 restricts files (v1) and TCP ports
 * (v4), and scopes signals and abstract UNIX sockets so a tool cannot reach the
 * agent process. On an older kernel tools stay disabled (fail closed, SBX-4).
 */
export const MIN_LANDLOCK_ABI = 6;

/** Restrictions newer than MIN_LANDLOCK_ABI, with the ABI that first enforces each. */
const NEWER_RESTRICTIONS: readonly (readonly [number, string])[] = [
	[9, "pathname UNIX socket connections"],
	[UDP_ABI, "UDP ports"],
];

/** What the sandbox cannot enforce on this ABI, for the operator's start-up warning. */
export function unenforcedOn(abi: number): string[] {
	return NEWER_RESTRICTIONS.filter(([since]) => abi < since).map(
		([since, what]) => `${what} (needs Landlock ABI v${since})`,
	);
}

/** Thrown when tools must stay disabled because Landlock cannot be enforced (SBX-4). */
export class SandboxUnavailableError extends Error {
	override readonly name = "SandboxUnavailableError";
}

export interface LocalSandbox {
	readonly abi: number;
	/** Restrictions this kernel cannot enforce; empty on ABI 10+. Log them at start. */
	readonly unenforced: readonly string[];
	/** Runs argv confined, in the workspace, with only the allowlisted environment. */
	run(argv: readonly string[]): Promise<RunResult>;
}

function exec(
	file: string,
	args: readonly string[],
	env: NodeJS.ProcessEnv,
	cwd?: string,
): Promise<RunResult> {
	return new Promise((resolve, reject) => {
		const child = spawn(file, args, {
			env,
			stdio: ["ignore", "pipe", "pipe"],
			...(cwd === undefined ? {} : { cwd }),
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("close", (code, signal) => {
			resolve({ code, signal, stdout, stderr });
		});
	});
}

/** Asks the launcher, in strict mode, whether it can enforce Landlock here. */
export async function detectLandlock(
	launcher: string,
): Promise<LandlockStatus> {
	let result: RunResult;
	try {
		result = await exec(
			launcher,
			["--log-level", "debug", "--rox", "/usr", "--", "/usr/bin/true"],
			{},
		);
	} catch (error) {
		return {
			available: false,
			detail: `cannot start launcher ${launcher}: ${(error as Error).message}`,
		};
	}
	const match = /Detected Landlock ABI v(\d+)/.exec(result.stderr);
	if (result.code !== 0 || match?.[1] === undefined) {
		const lastLine = result.stderr.trim().split("\n").at(-1) ?? "";
		return {
			available: false,
			detail: `launcher exited with ${String(result.code)}: ${lastLine}`,
		};
	}
	return {
		available: true,
		abi: Number(match[1]),
		detail: `Landlock ABI v${match[1]}`,
	};
}

/**
 * Opens the local Landlock sandbox. Fails closed: if Landlock cannot be enforced,
 * it throws and no command can be run through it.
 */
export async function openLocalSandbox(
	launcher: string,
	policy: LocalPolicy,
): Promise<LocalSandbox> {
	const status = await detectLandlock(launcher);
	if (!status.available || status.abi === undefined) {
		throw new SandboxUnavailableError(
			`Landlock is unavailable, so shell and file tools are disabled: ${status.detail}`,
		);
	}
	if (status.abi < MIN_LANDLOCK_ABI) {
		throw new SandboxUnavailableError(
			`Landlock ABI v${status.abi} cannot keep tools from signalling the agent (needs v${MIN_LANDLOCK_ABI}), so shell and file tools are disabled`,
		);
	}
	const env = toolEnv(policy);
	const { abi } = status;
	return {
		abi: status.abi,
		unenforced: unenforcedOn(status.abi),
		run: (argv) =>
			exec(launcher, landrunArgs(policy, argv, abi), env, policy.workspace),
	};
}
