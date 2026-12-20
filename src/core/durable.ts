// The one place that opens pi durable (spec: How durable state is laid out). Later
// extensions get the Harness; nothing else imports pi-durable's open or storage APIs.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, type Models } from "@earendil-works/pi-ai/models";
import {
	type CompactionSettings,
	createRegistry,
	type Extension,
	Harness,
	type HarnessOptions,
	type Report,
	type SessionEnd,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

export const CONTEXT = BACKGROUND_CONTEXT;

export interface DurableOptions {
	/** The SQLite file, `<dataDir>/tern.db`. The caller holds the data dir lock. */
	readonly file: string;
	readonly extensions: readonly Extension[];
	/** The configured providers (core/models.ts); none when omitted. */
	readonly models?: Models;
	/** Compaction settings, such as the per-model overrides from core/models.ts. */
	readonly compaction?: CompactionSettings;
	readonly onReport: (report: Report) => void;
	readonly now?: HarnessOptions["now"];
	readonly setTimer?: HarnessOptions["setTimer"];
}

export interface Durable {
	readonly harness: Harness;
	/** Settles when the Harness closes, by close() or after a storage failure. */
	readonly closed: Promise<SessionEnd>;
	/** Stores pending commits and waits for running task code, then closes storage. */
	close(): Promise<void>;
}

/** Opens the store and starts any work the last process left unfinished. */
export async function openDurable(options: DurableOptions): Promise<Durable> {
	const registry = createRegistry();
	for (const extension of options.extensions) registry.install(extension);
	const harness = await Harness.open(
		await openNodeSqliteStorage(options.file),
		{
			models: options.models ?? createModels(),
			registry,
			...(options.compaction
				? { settings: { compaction: options.compaction } }
				: {}),
			onReport: options.onReport,
			...(options.now ? { now: options.now } : {}),
			...(options.setTimer ? { setTimer: options.setTimer } : {}),
		},
		CONTEXT,
	);
	harness.resume();
	return {
		harness,
		closed: harness.closed,
		close: () => harness.close(CONTEXT),
	};
}
