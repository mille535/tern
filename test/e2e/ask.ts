// One short conversation that needs a tool call, shared by the offline e2e test
// (stubbed providers) and the live test (real providers).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { CONTEXT } from "../../src/core/durable.js";
import { startTern } from "../../src/core/start.js";
import { freePort } from "../unit/core/start-helpers.js";

export const QUESTION =
	"What is 2 + 3? Call the add tool, then reply with only the sum.";

export interface Asked {
	readonly status: string;
	readonly text: string;
	readonly calls: readonly unknown[];
	readonly spent: { input: number; output: number; cost: number } | undefined;
	readonly log: string;
}

/**
 * Starts a fresh install whose only provider is `provider` (YAML lines under
 * `providers:`), asks QUESTION with the add tool, and stops it again.
 */
export async function ask(
	provider: string,
	model: string,
	env: NodeJS.ProcessEnv,
): Promise<Asked> {
	const calls: unknown[] = [];
	const add = defineTool({
		name: "add",
		description: "Add two numbers",
		parameters: {
			type: "object",
			properties: { a: { type: "number" }, b: { type: "number" } },
			required: ["a", "b"],
			additionalProperties: false,
		},
		execute: async (args: unknown) => {
			calls.push(args);
			const { a, b } = args as { a: number; b: number };
			return { output: [{ type: "text" as const, text: String(a + b) }] };
		},
	});
	const dir = mkdtempSync(join(tmpdir(), "tern-ask-"));
	const log: string[] = [];
	try {
		mkdirSync(join(dir, "profiles"));
		writeFileSync(
			join(dir, "tern.yaml"),
			`version: 1\ninstance:\n  dataDir: data\n  healthPort: ${await freePort()}\nproviders:\n${provider}defaults:\n  profile: assistant\n  model: ${model}\n  sideModel: ${model}\n`,
		);
		writeFileSync(
			join(dir, "profiles/assistant.yaml"),
			"name: assistant\ndescription: test\npersona: test\nmodel:\n  primary: default\n",
		);
		const tern = await startTern({
			configPath: join(dir, "tern.yaml"),
			env,
			write: (line) => log.push(line),
			extensions: [defineExtension({ name: "ask-tools", tools: [add] })],
		});
		try {
			const ref = tern.models.model("default");
			const harness = tern.durable.harness;
			const root = await harness.root(CONTEXT, {
				agent: { model: { provider: ref.provider, modelId: ref.id } },
			});
			const submission = await root.submit(
				{ type: "input", content: QUESTION },
				CONTEXT,
			);
			const { status } = await submission.wait(CONTEXT);
			const last = (await root.context(CONTEXT)).messages.at(-1);
			const text =
				last?.role === "assistant"
					? last.content
							.flatMap((b) => (b.type === "text" ? [b.text] : []))
							.join("")
					: "";
			const usage = (await harness.usage(CONTEXT)).models[
				`${ref.provider}/${ref.id}`
			];
			const spent = usage && {
				input: usage.input,
				output: usage.output,
				cost: usage.cost.total,
			};
			return { status, text, calls, spent, log: log.join("") };
		} finally {
			await tern.stop();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
