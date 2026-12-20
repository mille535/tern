// Builds dist/ so the lifecycle tests run the real `tern` binary, and dist-test/
// so scenario children run compiled scenarios (#8).
import { execFileSync } from "node:child_process";

export default function setup(): void {
	for (const project of ["tsconfig.build.json", "tsconfig.durability.json"]) {
		execFileSync("npx", ["tsc", "-p", project], { stdio: "inherit" });
	}
}
