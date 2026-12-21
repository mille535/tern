// One short conversation that needs a tool call, shared by the offline e2e test
// (stubbed providers) and the live test (real providers).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	defineExtension,
	defineTool,
	LiveDoc,
} from "@earendil-works/pi-durable";
import { CONTEXT } from "../../src/core/durable.js";
import { SpendDoc } from "../../src/core/spend.js";
import { startTern } from "../../src/core/start.js";
import { Binding } from "../../src/extensions/policy/index.js";
import { freePort } from "../unit/core/start-helpers.js";

export const QUESTION =
	"What is 2 + 3? Call the add tool, then reply with only the sum.";

interface Usage {
	readonly input: number;
	readonly output: number;
	readonly cost: number;
}

export interface Asked {
	readonly status: string;
	readonly text: string;
	readonly calls: readonly unknown[];
	/** Usage of the only model that answered, when exactly one did. */
	readonly spent: Usage | undefined;
	/** Usage per `provider/model`, as pi durable records it. */
	readonly byModel: Record<string, Usage>;
	/** Today's spend of the profile in `tern.spend`. */
	readonly ledger: number;
	/** Why the run failed, when it did. */
	readonly failure: string | undefined;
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
	/** Extra lines for the profile, such as fallbacks or a budget. */
	profile = "",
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
			`name: assistant\ndescription: test\npersona: test\ntools:\n  add: allow\nmodel:\n  primary: default\n${profile}`,
		);
		const tern = await startTern({
			configPath: join(dir, "tern.yaml"),
			env,
			write: (line) => log.push(line),
			extensions: [defineExtension({ name: "ask-tools", tools: [add] })],
		});
		try {
			const ref = tern.models.profileModel("assistant");
			const harness = tern.durable.harness;
			const root = await harness.root(CONTEXT, {
				agent: { model: { provider: ref.provider, modelId: ref.id } },
			});
			// Tool calls follow the bound profile's policy (#42).
			await harness.commit(async (tx) => {
				(await tx.doc(Binding, root.id)).profile = "assistant";
			}, CONTEXT);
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
			const usage = (await harness.usage(CONTEXT)).models;
			const byModel = Object.fromEntries(
				Object.entries(usage).map(([key, u]) => [
					key,
					{ input: u.input, output: u.output, cost: u.cost.total },
				]),
			);
			const ledger = await harness.snapshot(SpendDoc, CONTEXT);
			const live = await harness.snapshot(LiveDoc, root.id, CONTEXT);
			return {
				status,
				text,
				calls,
				byModel,
				spent: Object.values(byModel)[0],
				ledger: ledger?.profiles.assistant ?? 0,
				failure: live?.runFailure?.detail,
				log: log.join(""),
			};
		} finally {
			await tern.stop();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
