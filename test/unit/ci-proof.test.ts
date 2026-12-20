import { expect, it } from "vitest";

// Throwaway (#2): proves a failing test turns the test check red. Never merged.
it("fails on purpose", () => {
	expect(1).toBe(2);
});
