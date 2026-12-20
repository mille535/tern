import { describe, expect, it } from "vitest";
import { createLogger, type Level } from "../../../src/core/log.js";

function capture(level: Level) {
	const lines: string[] = [];
	const log = createLogger(
		level,
		(line) => lines.push(line),
		() => 0,
	);
	return { log, lines };
}

describe("createLogger", () => {
	it("writes one JSON object per line with time, level and msg first", () => {
		const { log, lines } = capture("info");
		log.info("started", { port: 8090, ok: true, skipped: undefined });
		expect(lines).toEqual([
			'{"time":"1970-01-01T00:00:00.000Z","level":"info","msg":"started","port":8090,"ok":true}\n',
		]);
	});

	it.each<[Level, string[]]>([
		["debug", ["debug", "info", "warn", "error"]],
		["info", ["info", "warn", "error"]],
		["warn", ["warn", "error"]],
		["error", ["error"]],
	])("at %s writes %j", (level, written) => {
		const { log, lines } = capture(level);
		for (const l of ["debug", "info", "warn", "error"] as const) log[l]("m");
		expect(lines.map((line) => JSON.parse(line).level)).toEqual(written);
	});

	it("does not let a field override time, level or msg", () => {
		const { log, lines } = capture("info");
		log.info("real", { msg: "fake", level: "debug", time: "x" });
		expect(JSON.parse(lines[0] as string)).toEqual({
			time: "1970-01-01T00:00:00.000Z",
			level: "info",
			msg: "real",
		});
	});
});
