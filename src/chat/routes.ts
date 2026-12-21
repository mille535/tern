// Which conversation serves each chat route, and on which profile (`tern.routes`).
// The chat service writes it; the delivery task reads it to find an answer's route.
import { defineDoc } from "@earendil-works/pi-durable";

export type RoutesState = {
	/** `lastAt`: the time of the route's latest message, for idle resets. */
	routes: Record<
		string,
		{ conversation: number; profile: string; lastAt?: number }
	>;
};

export const RoutesDoc = defineDoc<RoutesState>({
	kind: "tern.routes",
	version: 1,
	scope: "session",
	initial: () => ({ routes: {} }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});
