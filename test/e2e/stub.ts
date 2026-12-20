// A local stand-in for an OpenAI-style chat completions endpoint: it records each
// request and replays the next fixture stream. Offline, so tests need no keys.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

export interface StubRequest {
	readonly path: string;
	readonly authorization: string | undefined;
	readonly body: {
		model: string;
		messages: { role: string; content: unknown }[];
	};
}

export interface Stub {
	readonly url: string;
	readonly requests: StubRequest[];
	close(): Promise<void>;
}

/**
 * Serves the fixture files in `dir`, in order, one per request; a number is an
 * HTTP error status, and a name starting `hang:` sends that file and then never
 * finishes, like a provider cut off mid-answer.
 */
export async function startStub(
	dir: string,
	files: readonly (string | number)[],
): Promise<Stub> {
	const queue = files.map((file) =>
		typeof file === "number"
			? file
			: {
					body: readFileSync(join(dir, file.replace(/^hang:/, "")), "utf8"),
					hang: file.startsWith("hang:"),
				},
	);
	const requests: StubRequest[] = [];
	const server = createServer((req, res) => {
		let raw = "";
		req.on("data", (chunk) => {
			raw += chunk;
		});
		req.on("end", () => {
			requests.push({
				path: req.url ?? "",
				authorization: req.headers.authorization,
				body: JSON.parse(raw),
			});
			const next = queue.shift();
			if (next === undefined || typeof next === "number") {
				const status = next ?? 500;
				res.writeHead(status, { "content-type": "application/json" });
				res.end(`{"error":{"message":"stub error ${status}"}}`);
				return;
			}
			res.writeHead(200, { "content-type": "text/event-stream" });
			if (next.hang) res.write(next.body);
			else res.end(next.body);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		requests,
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
