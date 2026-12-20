// Runs inside the test container as a stand-in for the agent: it holds secrets in
// its environment, listens on local ports, runs each check through the local
// sandbox and prints the results as one JSON object on stdout.
import { spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import {
	openLocalSandbox,
	SandboxUnavailableError,
} from "../../../src/sandbox/local/index.js";
import { LAUNCHER, PORTS, WORKSPACE } from "./constants.js";

const ptraceSeize = (pid: number) =>
	`python3 -c 'import ctypes, os; libc = ctypes.CDLL(None, use_errno=True); r = libc.ptrace(0x4206, ${pid}, None, None); print(r, os.strerror(ctypes.get_errno()) if r else "attached")'`;
const openMem = (pid: number) =>
	`python3 -c 'open("/proc/${pid}/mem", "rb"); print("opened")'`;

// agent: this process (PID 1 in the container; Yama already shields it, since a
// tool is its descendant). tracer: a helper that opts out of Yama with
// PR_SET_PTRACER_ANY, so only Landlock can stop a tool from tracing it.
function buildChecks(agent: number, tracer: number): Record<string, string> {
	return {
		// Question 2: secrets and state are unreadable although owned by the same UID.
		readData: "cat /data/tern.db",
		readConfig: "cat /config/tern.yaml",
		readSecret: "cat /run/secrets/discord_token",
		readOtherWorkspace: "cat /workspaces/researcher/notes.txt",
		// Question 2: no writes outside the workspace.
		writeTmp: "echo x > /tmp/probe",
		writeData: "echo x > /data/probe",
		writeOtherWorkspace: "echo x > /workspaces/researcher/probe",
		writeWorkspace: "echo ok > probe.txt && cat probe.txt",
		// Question 2: other processes are out of reach.
		procSelf: "head -n1 /proc/self/status",
		procEnviron: `cat /proc/${agent}/environ`,
		procMem: openMem(agent),
		ptraceAgent: ptraceSeize(agent),
		tracerEnviron: `cat /proc/${tracer}/environ`,
		tracerMem: openMem(tracer),
		ptraceTracer: ptraceSeize(tracer),
		signalAgent: `kill -0 ${agent}`,
		// Question 2: network rules.
		tcpDenied: `exec 3<>/dev/tcp/127.0.0.1/${PORTS.tcpDenied}`,
		udpAllowed: `printf allowed > /dev/udp/127.0.0.1/${PORTS.udpAllowed}`,
		udpDenied: `printf denied > /dev/udp/127.0.0.1/${PORTS.udpDenied}`,
		// SBX-3: only the allowlisted environment.
		env: "env",
		// Question 3: normal tools still work.
		bash: "echo $((2 + 3))",
		git: "git init -q repo && cd repo && echo hi > a && git add a && git -c user.name=t -c user.email=t@example.invalid commit -qm init && git rev-list --count HEAD",
		python: "python3 -c 'print(6 * 7)'",
		ripgrep: "printf 'alpha\\nbeta\\n' > r.txt && rg -c beta r.txt",
		jq: `echo '{"a": 42}' | jq .a`,
		curl: `curl -fsS http://127.0.0.1:${PORTS.tcpAllowed}/`,
	};
}

// Checks rerun without the sandbox, to show each denial comes from Landlock and
// not from file modes, SELinux or Yama. Same UID, same container.
const controls = [
	"readData",
	"readConfig",
	"readSecret",
	"readOtherWorkspace",
	"writeTmp",
	"writeData",
	"writeOtherWorkspace",
	"procEnviron",
	"procMem",
	"ptraceAgent",
	"tracerEnviron",
	"tracerMem",
	"ptraceTracer",
	"signalAgent",
	"tcpDenied",
	"udpDenied",
];

function runUnconfined(script: string) {
	const r = spawnSync("bash", ["-c", script], {
		cwd: WORKSPACE,
		encoding: "utf8",
	});
	return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function listen(start: (done: () => void) => void): Promise<void> {
	return new Promise((resolve) => start(resolve));
}

async function startTracer() {
	const tracer = spawn(
		"python3",
		[
			"-c",
			'import ctypes, sys, time; ctypes.CDLL(None).prctl(0x59616D61, ctypes.c_ulong(-1), 0, 0, 0); print("ready", flush=True); time.sleep(600)',
		],
		{ env: process.env, stdio: ["ignore", "pipe", "inherit"] },
	);
	await once(tracer.stdout, "data");
	return tracer;
}

async function runChecks(): Promise<unknown> {
	const http = createHttpServer((_req, res) => res.end("agent-http-ok"));
	const tcp = createTcpServer((socket) => socket.end());
	const received: string[] = [];
	const udpAllowed = createSocket("udp4", (msg) => received.push(String(msg)));
	const udpDenied = createSocket("udp4", (msg) => received.push(String(msg)));
	await listen((done) => http.listen(PORTS.tcpAllowed, "127.0.0.1", done));
	await listen((done) => tcp.listen(PORTS.tcpDenied, "127.0.0.1", done));
	await listen((done) => udpAllowed.bind(PORTS.udpAllowed, "127.0.0.1", done));
	await listen((done) => udpDenied.bind(PORTS.udpDenied, "127.0.0.1", done));
	const tracer = await startTracer();
	const checks = buildChecks(process.pid, tracer.pid ?? -1);

	const sandbox = await openLocalSandbox(LAUNCHER, {
		workspace: WORKSPACE,
		tcpPorts: [PORTS.tcpAllowed],
		udpPorts: [PORTS.udpAllowed],
	});
	const results: Record<string, unknown> = {};
	for (const [name, script] of Object.entries(checks)) {
		results[name] = await sandbox.run(["bash", "-c", script]);
	}
	await new Promise((resolve) => setTimeout(resolve, 200));
	const udpReceived = [...received];

	const unconfined: Record<string, unknown> = {};
	for (const name of controls) {
		unconfined[name] = runUnconfined(checks[name] ?? "false");
	}

	tracer.kill();
	http.close();
	tcp.close();
	udpAllowed.close();
	udpDenied.close();
	return {
		abi: sandbox.abi,
		unenforced: sandbox.unenforced,
		// Controls: the agent itself can read what the tool cannot.
		agentReads: {
			data: readFileSync("/data/tern.db", "utf8"),
			secret: readFileSync("/run/secrets/discord_token", "utf8"),
		},
		udpReceived,
		results,
		unconfined,
	};
}

async function checkRefusal(): Promise<unknown> {
	try {
		await openLocalSandbox(LAUNCHER, {
			workspace: WORKSPACE,
			tcpPorts: [],
			udpPorts: [],
		});
		return { refused: false };
	} catch (error) {
		return {
			refused: error instanceof SandboxUnavailableError,
			message: (error as Error).message,
		};
	}
}

const mode = process.argv[2];
const output = mode === "refusal" ? await checkRefusal() : await runChecks();
process.stdout.write(`${JSON.stringify(output)}\n`);
