import { defineConfig } from "vitest/config";

const layers = [
	"unit",
	"extension",
	"scheduler",
	"contract",
	"durability",
	"sandbox",
	"e2e",
	"live",
] as const;

export default defineConfig({
	test: {
		projects: layers.map((name) => ({
			test: {
				name,
				include: [`test/${name}/**/*.test.ts`],
				...(name === "sandbox"
					? {
							globalSetup: ["test/sandbox/global-setup.ts"],
							hookTimeout: 600_000,
							testTimeout: 120_000,
						}
					: {}),
			},
		})),
		coverage: {
			provider: "v8",
			include: ["src/**/*.ts"],
			thresholds: { lines: 70 },
		},
	},
});
