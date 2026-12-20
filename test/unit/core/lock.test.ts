import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DataDirLockedError, lockDataDir } from "../../../src/core/lock.js";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
function dataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "tern-lock-"));
	dirs.push(dir);
	return dir;
}

describe("lockDataDir", () => {
	it("refuses a second holder with a clear error until the first releases", () => {
		const dir = dataDir();
		const first = lockDataDir(dir);
		expect(() => lockDataDir(dir)).toThrow(
			new DataDirLockedError(dir, join(dir, "tern.lock")),
		);
		expect(() => lockDataDir(dir)).toThrow(
			`another Tern process holds ${dir} (lock ${join(dir, "tern.lock")})`,
		);
		first.release();
		lockDataDir(dir).release();
	});

	it("does not block a different data dir", () => {
		const a = lockDataDir(dataDir());
		const b = lockDataDir(dataDir());
		a.release();
		b.release();
	});

	it("passes through errors other than a held lock", () => {
		expect(() => lockDataDir(join(dataDir(), "missing"))).toThrow(
			/unable to open/,
		);
	});

	it("passes through a lock file that is not a database", () => {
		const dir = dataDir();
		writeFileSync(
			join(dir, "tern.lock"),
			"not a database, just text that is long enough",
		);
		expect(() => lockDataDir(dir)).toThrow(/not a database/);
	});
});
