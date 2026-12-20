// The suite itself is checked against the reference in-memory adapter.
import { adapterConformance } from "./conformance.js";
import { memoryAdapter } from "./memory-adapter.js";

adapterConformance("the in-memory test adapter", () => {
	const adapter = memoryAdapter();
	return {
		adapter,
		route: "test:1",
		driver: {
			say: (text) => adapter.say("test:1", text),
			choose: (prompt, choice) => adapter.choose("test:1", prompt, choice),
			seen: () => adapter.visible(),
		},
	};
});
