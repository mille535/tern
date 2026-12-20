import { isAbsolute, normalize } from "node:path";

/** What a confined tool process may touch, besides the fixed system grants below. */
export interface LocalPolicy {
	/** The profile's workspace: the only path the tool may write (SBX-2). */
	readonly workspace: string;
	/** TCP ports the tool may connect to (Landlock ABI 4+). */
	readonly tcpPorts: readonly number[];
	/**
	 * UDP ports the tool may send to, such as 53 for DNS. Enforced on Landlock ABI
	 * 10+ only; on older kernels UDP is not restricted (see LocalSandbox.unenforced).
	 */
	readonly udpPorts: readonly number[];
	/** Value of TZ in the tool's environment. Defaults to UTC. */
	readonly timeZone?: string;
}

/** Read and execute: system binaries and libraries (/bin and /lib link into /usr). */
export const SYSTEM_READ_EXEC: readonly string[] = ["/usr"];
/**
 * Read only. /proc is granted so tools such as ps work; Landlock's ptrace
 * restriction still keeps the agent's /proc/<pid>/environ and mem unreadable.
 */
export const SYSTEM_READ: readonly string[] = ["/etc", "/proc", "/dev"];
/** Read and write: devices tools expect to write. */
export const SYSTEM_READ_WRITE: readonly string[] = ["/dev/null"];

/** The only environment variables a tool process receives (SBX-3). */
export const ENV_ALLOWLIST = ["PATH", "HOME", "LANG", "TERM", "TZ"] as const;
export type ToolEnv = Record<(typeof ENV_ALLOWLIST)[number], string>;

/** First Landlock ABI that restricts UDP; landrun refuses UDP rules below it. */
export const UDP_ABI = 10;

const TOOL_PATH =
	"/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

function checkWorkspace(workspace: string): void {
	if (
		!isAbsolute(workspace) ||
		normalize(workspace) !== workspace ||
		workspace === "/" ||
		workspace.endsWith("/")
	) {
		throw new Error(
			`workspace must be a normalised absolute path other than /: ${JSON.stringify(workspace)}`,
		);
	}
}

function checkPorts(kind: string, ports: readonly number[]): void {
	for (const port of ports) {
		if (!Number.isInteger(port) || port < 1 || port > 65535) {
			throw new Error(`invalid ${kind} port: ${String(port)}`);
		}
	}
}

/** The environment the launcher is started with; it passes exactly these names on. */
export function toolEnv(policy: LocalPolicy): ToolEnv {
	return {
		PATH: TOOL_PATH,
		HOME: policy.workspace,
		LANG: "C.UTF-8",
		TERM: "dumb",
		TZ: policy.timeZone ?? "UTC",
	};
}

/**
 * landrun arguments that run argv under the policy on a kernel with Landlock `abi`.
 * Never uses --best-effort or any --unrestricted-* flag: if the kernel cannot
 * enforce a rule, landrun refuses. UDP rules are passed only from UDP_ABI on.
 */
export function landrunArgs(
	policy: LocalPolicy,
	argv: readonly string[],
	abi: number,
): string[] {
	if (argv.length === 0) {
		throw new Error("command is empty");
	}
	checkWorkspace(policy.workspace);
	checkPorts("TCP", policy.tcpPorts);
	checkPorts("UDP", policy.udpPorts);

	const args: string[] = [];
	for (const path of SYSTEM_READ_EXEC) args.push("--rox", path);
	for (const path of SYSTEM_READ) args.push("--ro", path);
	for (const path of SYSTEM_READ_WRITE) args.push("--rw", path);
	args.push("--rwx", policy.workspace);
	for (const port of policy.tcpPorts) args.push("--connect-tcp", String(port));
	if (abi >= UDP_ABI) {
		for (const port of policy.udpPorts)
			args.push("--connect-udp", String(port));
	}
	for (const name of ENV_ALLOWLIST) args.push("--env", name);
	args.push("--", ...argv);
	return args;
}
