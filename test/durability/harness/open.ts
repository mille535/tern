// Opens a Harness on a scenario's SQLite file the same way in both processes.
import { createModels, fauxProvider } from "@earendil-works/pi-ai";
import {
	createRegistry,
	Harness,
	type HarnessOptions,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { CONTEXT } from "../../../src/core/durable.js";
import type { Env, Scenario, SetupContext } from "./scenario.js";

export const MODEL = { provider: "faux", modelId: "faux-model" } as const;

/** Partial answers reach storage within this, so a checkpoint after it sees them stored. */
export const PERSIST_WITHIN_MS = 50;

export async function openScenario(
	scenario: Scenario,
	file: string,
	context: SetupContext,
	clock?: Pick<HarnessOptions, "now" | "setTimer">,
): Promise<Env & { close(): Promise<void> }> {
	const built = scenario.setup(context);
	const faux = fauxProvider({
		provider: MODEL.provider,
		models: [{ id: MODEL.modelId, contextWindow: 32_768, maxTokens: 4096 }],
	});
	faux.setResponses([...built.responses]);
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	for (const extension of built.extensions ?? []) registry.install(extension);
	const harness = await Harness.open(
		await openNodeSqliteStorage(file),
		{
			models,
			registry,
			settings: {
				...built.settings,
				progress: {
					persistWithinMs: PERSIST_WITHIN_MS,
					...built.settings?.progress,
				},
			},
			...clock,
		},
		CONTEXT,
	);
	harness.resume();
	const root = await harness.root(CONTEXT, { agent: { model: MODEL } });
	return { harness, root, close: () => harness.close(CONTEXT) };
}
