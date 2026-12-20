// What a durability scenario is (#8). A scenario file in ../scenarios/ default-
// exports defineScenario({...}); scenarios.test.ts finds and runs each one.
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import type {
	Conversation,
	Extension,
	Harness,
	HarnessSettings,
} from "@earendil-works/pi-durable";
import type { FakeClock } from "./clock.js";

export type Phase = "child" | "verify";

export interface SetupContext {
	/** `child` in the process that is killed, `verify` in the test process after reopening. */
	readonly phase: Phase;
	/** In the child: announces `name` and blocks until the kill. After reopening: returns at once. */
	checkpoint(name: string): Promise<void>;
	/** Records a side effect outside the database, such as a tool run; `verify` reads them back. */
	marker(name: string): void;
}

export interface Built {
	readonly extensions?: readonly Extension[];
	/** The faux model's answers, in order. */
	readonly responses: readonly FauxResponseStep[];
	readonly settings?: HarnessSettings;
}

export interface Env {
	readonly harness: Harness;
	/** The root conversation, set to the faux model. */
	readonly root: Conversation;
}

export interface VerifyEnv extends Env {
	readonly clock: FakeClock;
	/** Markers from both processes, in order, as `child:<name>` or `verify:<name>`. */
	markers(): string[];
	/** Advances the clock and yields until `check` holds; fails after `limitMs` of fake time. */
	until(
		check: () => boolean | Promise<boolean>,
		limitMs?: number,
	): Promise<void>;
}

export interface Scenario {
	readonly name: string;
	/** The checkpoint the child is killed at. */
	readonly killAt: string;
	setup(context: SetupContext): Built;
	/** Child only: starts the work that reaches `killAt`. */
	start(env: Env & Pick<SetupContext, "checkpoint">): Promise<void>;
	/** Test process, after reopening the same file: assert resume or a recorded end. */
	verify(env: VerifyEnv): Promise<void>;
}

export function defineScenario(scenario: Scenario): Scenario {
	return scenario;
}
