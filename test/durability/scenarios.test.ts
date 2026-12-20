/// <reference types="vite/client" />
// Every file in scenarios/ is one kill-and-reopen test (#8): adding one needs no
// change here. Scenarios run from dist-test/, compiled by global-setup.ts.
import { basename } from "node:path";
import { describe, it } from "vitest";
import { runScenario } from "./harness/run.js";
import type { Scenario } from "./harness/scenario.js";

const files = import.meta.glob<{ default: Scenario }>("./scenarios/*.ts", {
	eager: true,
});

describe("durability scenarios", () => {
	for (const [path, module] of Object.entries(files)) {
		const name = basename(path, ".ts");
		it(`${name}: ${module.default.name}`, () =>
			runScenario(name, module.default));
	}
});
