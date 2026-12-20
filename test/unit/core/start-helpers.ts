import { createServer } from "node:net";
import { join } from "node:path";
import {
	configDir,
	MINIMAL_MAIN,
	MINIMAL_PROFILE,
	SECRET_ENV,
} from "./config/helpers.js";

/** A port that was free a moment ago. */
export async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as { port: number };
	await new Promise((resolve) => server.close(resolve));
	return port;
}

/** A valid config in a temp dir with its data dir inside it. */
export async function ternConfig(): Promise<{
	configPath: string;
	dataDir: string;
	port: number;
	env: NodeJS.ProcessEnv;
}> {
	const port = await freePort();
	const dir = configDir({
		"tern.yaml": `${MINIMAL_MAIN}instance:\n  dataDir: data\n  healthPort: ${port}\n`,
		"profiles/assistant.yaml": MINIMAL_PROFILE,
	});
	return {
		configPath: join(dir, "tern.yaml"),
		dataDir: join(dir, "data"),
		port,
		env: { ...SECRET_ENV },
	};
}

export function lines(): {
	write: (line: string) => void;
	logged: () => Record<string, unknown>[];
} {
	const out: string[] = [];
	return {
		write: (line) => out.push(line),
		logged: () =>
			out.map((line) => JSON.parse(line) as Record<string, unknown>),
	};
}
