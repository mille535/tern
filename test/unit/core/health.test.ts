import { describe, expect, it } from "vitest";
import { startHealth } from "../../../src/core/health.js";

describe("startHealth", () => {
	it("answers /healthz and /readyz from the state, 404 otherwise, on loopback", async () => {
		let healthy = true;
		let ready = false;
		const health = await startHealth(0, {
			healthy: () => healthy,
			ready: () => ready,
		});
		const get = async (path: string) =>
			(await fetch(`http://127.0.0.1:${health.port}${path}`)).status;
		try {
			expect(await get("/healthz")).toBe(200);
			expect(await get("/readyz")).toBe(503);
			ready = true;
			expect(await get("/readyz?verbose=1")).toBe(200);
			healthy = false;
			expect(await get("/healthz")).toBe(503);
			expect(await get("/")).toBe(404);
			expect(await get("/healthz/x")).toBe(404);
			const post = await fetch(`http://127.0.0.1:${health.port}/readyz`, {
				method: "POST",
				body: "x".repeat(100_000),
			});
			expect(post.status).toBe(200);
		} finally {
			await health.close();
		}
		await expect(get("/healthz")).rejects.toThrow();
	});

	it("rejects when the port is taken", async () => {
		const first = await startHealth(0, {
			healthy: () => true,
			ready: () => true,
		});
		try {
			await expect(
				startHealth(first.port, { healthy: () => true, ready: () => true }),
			).rejects.toThrow(/EADDRINUSE/);
		} finally {
			await first.close();
		}
	});
});
