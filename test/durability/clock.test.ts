import { describe, expect, it } from "vitest";
import { fakeClock } from "./harness/clock.js";

describe("fakeClock", () => {
	it("moves only when advanced", () => {
		const clock = fakeClock(1_000);
		expect(clock.now()).toBe(1_000);
		clock.advance(250);
		expect(clock.now()).toBe(1_250);
	});

	it("runs due timers earliest first, ties in arming order, at their own time", () => {
		const clock = fakeClock(0);
		const ran: string[] = [];
		clock.setTimer(() => ran.push(`b@${clock.now()}`), 20, {
			background: false,
		});
		clock.setTimer(() => ran.push(`a@${clock.now()}`), 10, {
			background: false,
		});
		clock.setTimer(() => ran.push(`c@${clock.now()}`), 20, {
			background: true,
		});
		clock.setTimer(() => ran.push("late"), 31, { background: false });
		clock.advance(30);
		expect(ran).toEqual(["a@10", "b@20", "c@20"]);
		expect(clock.now()).toBe(30);
		expect(clock.pending()).toBe(1);
	});

	it("runs a timer armed by a timer when it falls in the same advance", () => {
		const clock = fakeClock(0);
		const ran: number[] = [];
		clock.setTimer(
			() => {
				ran.push(clock.now());
				clock.setTimer(() => ran.push(clock.now()), 5, { background: false });
			},
			10,
			{ background: false },
		);
		clock.advance(20);
		expect(ran).toEqual([10, 15]);
	});

	it("does not run a cancelled timer, and a negative delay is due now", () => {
		const clock = fakeClock(0);
		const ran: string[] = [];
		const cancel = clock.setTimer(() => ran.push("cancelled"), 5, {
			background: false,
		});
		clock.setTimer(() => ran.push("now"), -1, { background: false });
		cancel?.();
		clock.advance(0);
		expect(ran).toEqual(["now"]);
		expect(clock.pending()).toBe(0);
	});
});
