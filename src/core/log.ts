// Structured logs (NFR-4): one JSON object per line. Callers pass IDs, counts and
// fixed words, never message text, tool arguments or error payloads.
export type Level = "debug" | "info" | "warn" | "error";

const RANK: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export type Fields = Readonly<
	Record<string, string | number | boolean | undefined>
>;

export type Logger = Record<Level, (msg: string, fields?: Fields) => void>;

export function createLogger(
	level: Level,
	write: (line: string) => void,
	now: () => number = Date.now,
): Logger {
	const at =
		(lvl: Level) =>
		(msg: string, fields: Fields = {}) => {
			if (RANK[lvl] < RANK[level]) return;
			const time = new Date(now()).toISOString();
			// time, level and msg come first and cannot be overridden by a field.
			const head = { time, level: lvl, msg };
			write(`${JSON.stringify({ ...head, ...fields, ...head })}\n`);
		};
	return {
		debug: at("debug"),
		info: at("info"),
		warn: at("warn"),
		error: at("error"),
	};
}
