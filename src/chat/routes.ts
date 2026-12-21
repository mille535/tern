// Which conversation serves each chat route, and on which profile (`tern.routes`).
// The chat service writes it; the delivery task reads it to find an answer's route.
import { defineDoc } from "@earendil-works/pi-durable";

/** A `/profile` choice: it holds while the route's configured profile is still `base`. */
export type Chosen = { profile: string; base: string };

export type RoutesState = {
	/**
	 * `lastAt`: the time of the route's latest message, for idle resets.
	 * `chosen`: a `/profile` choice and the profile it replaced (#43, Q2).
	 * `status`: the id of the status message while a run works (#52).
	 */
	routes: Record<
		string,
		{
			conversation: number;
			profile: string;
			lastAt?: number;
			chosen?: Chosen;
			status?: string;
		}
	>;
};

export const RoutesDoc = defineDoc<RoutesState>({
	kind: "tern.routes",
	version: 1,
	scope: "session",
	initial: () => ({ routes: {} }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});
