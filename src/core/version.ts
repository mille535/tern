// Tern's version, from the package.json shipped beside dist/ (also in the image).
import { readFileSync } from "node:fs";

export const VERSION: string = (
	JSON.parse(
		readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
	) as { version: string }
).version;
