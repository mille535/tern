// One process owns one data dir (NFR-3). An exclusive SQLite lock on a separate
// file: the kernel drops it when the process dies, even on SIGKILL, so a crash
// never leaves a stale lock, and it holds across containers sharing the volume.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class DataDirLockedError extends Error {
	override readonly name = "DataDirLockedError";
	constructor(dataDir: string, lockFile: string) {
		super(`another Tern process holds ${dataDir} (lock ${lockFile})`);
	}
}

export interface DataDirLock {
	release(): void;
}

export function lockDataDir(dataDir: string): DataDirLock {
	const file = join(dataDir, "tern.lock");
	const db = new DatabaseSync(file, { timeout: 0 });
	try {
		db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;");
	} catch (error) {
		db.close();
		if ((error as { errcode?: number }).errcode === 5) {
			throw new DataDirLockedError(dataDir, file); // SQLITE_BUSY
		}
		throw error;
	}
	return { release: () => db.close() };
}
