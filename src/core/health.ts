// Health endpoint on loopback only: /healthz (alive) and /readyz (open and serving).
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface HealthState {
	healthy(): boolean;
	ready(): boolean;
}

export interface HealthServer {
	readonly port: number;
	close(): Promise<void>;
}

export async function startHealth(
	port: number,
	state: HealthState,
): Promise<HealthServer> {
	const server: Server = createServer((req, res) => {
		const path = (req.url ?? "").split("?")[0];
		const ok =
			path === "/healthz"
				? state.healthy()
				: path === "/readyz"
					? state.ready()
					: undefined;
		res.writeHead(ok === undefined ? 404 : ok ? 200 : 503, {
			"content-type": "text/plain",
			connection: "close",
		});
		res.end(ok === undefined ? "not found\n" : ok ? "ok\n" : "unavailable\n");
		req.resume();
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", () => resolve());
	});
	return {
		port: (server.address() as AddressInfo).port,
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	};
}
