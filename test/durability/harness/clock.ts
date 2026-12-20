// A fake Harness clock (`now`, `setTimer`) that moves only when told, so retry
// backoff, sleeps and deadlines pass at once and in a fixed order.
import type { SetTimer } from "@earendil-works/pi-durable";

export interface FakeClock {
	readonly now: () => number;
	readonly setTimer: SetTimer;
	/** Moves time forward by `ms`, running every timer that falls due, earliest first. */
	advance(ms: number): void;
	/** Timers armed and not yet run or cancelled. */
	pending(): number;
}

export function fakeClock(start = Date.now()): FakeClock {
	let time = start;
	let seq = 0;
	const timers = new Map<
		number,
		{ at: number; seq: number; run: () => void }
	>();
	return {
		now: () => time,
		setTimer: (run, delayMs) => {
			const id = ++seq;
			timers.set(id, { at: time + Math.max(0, delayMs), seq: id, run });
			return () => {
				timers.delete(id);
			};
		},
		advance(ms) {
			const end = time + ms;
			for (;;) {
				let next:
					| [number, { at: number; seq: number; run: () => void }]
					| undefined;
				for (const entry of timers) {
					if (entry[1].at > end) continue;
					if (
						next === undefined ||
						entry[1].at < next[1].at ||
						(entry[1].at === next[1].at && entry[1].seq < next[1].seq)
					)
						next = entry;
				}
				if (next === undefined) break;
				timers.delete(next[0]);
				time = Math.max(time, next[1].at);
				next[1].run();
			}
			time = end;
		},
		pending: () => timers.size,
	};
}
