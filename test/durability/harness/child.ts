// The killed process: `node dist-test/test/durability/harness/child.js <scenario> <db> <markers>`.
// It runs the scenario's start() and blocks at checkpoints until SIGKILL.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openScenario, PERSIST_WITHIN_MS } from "./open.js";
import type { Scenario } from "./scenario.js";

const [name, file, markers] = process.argv.slice(2);
if (
	name === undefined ||
	file === undefined ||
	markers === undefined ||
	!/^[a-z0-9-]+$/.test(name)
) {
	throw new Error("usage: child.js <scenario name> <db file> <marker file>");
}
// Only a scenario file of this test tree, never a path from outside.
const url = pathToFileURL(
	join(import.meta.dirname, "../scenarios", `${name}.js`),
).href;
const scenario = ((await import(url)) as { default: Scenario }).default;

async function checkpoint(name: string): Promise<void> {
	// Let deferred progress commits reach storage first.
	await new Promise((resolve) => setTimeout(resolve, PERSIST_WITHIN_MS * 3));
	process.stdout.write(`${JSON.stringify({ checkpoint: name })}\n`);
	await new Promise(() => {});
}

const env = await openScenario(scenario, file, {
	phase: "child",
	checkpoint,
	marker: (marker) => appendFileSync(markers, `child:${marker}\n`),
});
await scenario.start({ ...env, checkpoint });
process.stdout.write(`${JSON.stringify({ started: true })}\n`);
await new Promise(() => {});
