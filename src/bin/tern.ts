#!/usr/bin/env node
// Node prints warnings (such as node:sqlite's ExperimentalWarning) as plain text on
// stderr; log them as JSON instead, before anything that can emit one is loaded.
import { createLogger } from "../core/log.js";

// `tern chat` uses stdout for the conversation, so its logs go to stderr.
const logs = process.argv[2] === "chat" ? process.stderr : process.stdout;
const warnings = createLogger("warn", (line) => logs.write(line));
process.removeAllListeners("warning");
process.on("warning", (warning) =>
	warnings.warn("node warning", {
		name: warning.name,
		warning: warning.message,
	}),
);

const { runCli } = await import("../cli.js");
process.exitCode = await runCli(process.argv.slice(2), {
	stdin: process.stdin,
	stdout: (text) => process.stdout.write(text),
	stderr: (text) => process.stderr.write(text),
	env: process.env,
	onSignal: (handler) => {
		process.on("SIGTERM", handler);
		process.on("SIGINT", handler);
	},
	exit: (code) => process.exit(code),
});
