// Runs one scenario: the child until its kill checkpoint, SIGKILL, then verify()
// on the same SQLite file in this process with a fake clock.
import { spawn } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClock } from "./clock.js";
import { openScenario } from "./open.js";
import type { Scenario } from "./scenario.js";

const CHILD = join(
	import.meta.dirname,
	"../../../dist-test/test/durability/harness/child.js",
);

/** Starts the child and resolves once it announces `killAt`, after killing it. */
async function runUntilKilled(
	name: string,
	scenario: Scenario,
	file: string,
	markers: string,
): Promise<void> {
	const child = spawn(process.execPath, [CHILD, name, file, markers], {
		env: { PATH: process.env.PATH },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let out = "";
	let err = "";
	child.stderr.on("data", (d) => {
		err += d;
	});
	const exited = new Promise<NodeJS.Signals | null>((resolve) =>
		child.on("exit", (_code, signal) => resolve(signal)),
	);
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(
			() =>
				reject(
					new Error(`no checkpoint ${scenario.killAt} in 20 s:\n${out}${err}`),
				),
			20_000,
		);
		child.stdout.on("data", (d) => {
			out += d;
			for (const line of out.split("\n")) {
				if (line === JSON.stringify({ checkpoint: scenario.killAt })) {
					clearTimeout(timer);
					resolve();
				}
			}
		});
		child.on("exit", () => {
			clearTimeout(timer);
			reject(
				new Error(`child exited before ${scenario.killAt}:\n${out}${err}`),
			);
		});
	});
	child.kill("SIGKILL");
	if ((await exited) !== "SIGKILL")
		throw new Error("child was not killed by SIGKILL");
}

export async function runScenario(
	name: string,
	scenario: Scenario,
): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), `tern-durability-${name}-`));
	try {
		const file = join(dir, "tern.db");
		const markers = join(dir, "markers");
		await runUntilKilled(name, scenario, file, markers);
		const clock = fakeClock();
		const env = await openScenario(
			scenario,
			file,
			{
				phase: "verify",
				checkpoint: async () => {},
				marker: (m) => appendFileSync(markers, `verify:${m}\n`),
			},
			{ now: clock.now, setTimer: clock.setTimer },
		);
		try {
			await scenario.verify({
				...env,
				clock,
				markers: () =>
					existsSync(markers)
						? readFileSync(markers, "utf8").split("\n").filter(Boolean)
						: [],
				until: async (check, limitMs = 10 * 60_000) => {
					for (let spent = 0; ; spent += 250) {
						if (await check()) return;
						if (spent > limitMs)
							throw new Error("condition not reached in fake time");
						clock.advance(250);
						await new Promise((resolve) => setTimeout(resolve, 2));
					}
				},
			});
		} finally {
			await env.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
