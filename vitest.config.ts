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
					: name === "durability"
						? {
								globalSetup: ["test/durability/global-setup.ts"],
								hookTimeout: 120_000,
								testTimeout: 30_000,
							}
						: {}),
			},
		})),
		coverage: {
			provider: "v8",
			include: ["src/**/*.ts"],
			// 70% of src/ lines; 90% for policy (AGENTS.md section 14). Redaction, the SSRF
			// guard and memory scanning join this list when they land.
			thresholds: { lines: 70, "src/core/config/policy.ts": { lines: 90 } },
		},
	},
});
