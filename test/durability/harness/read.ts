// Small reads that scenarios share.
import { LiveDoc, type LiveState } from "@earendil-works/pi-durable";
import { CONTEXT } from "../../../src/core/durable.js";
import type { Env } from "./scenario.js";

export async function live(env: Env): Promise<LiveState> {
	return ((await env.harness.snapshot(LiveDoc, env.root.id, CONTEXT)) ??
		{}) as LiveState;
}

/** The model context's messages, as plain records. */
export async function messages(
	env: Env,
): Promise<{ role: string; content: unknown; isError?: boolean }[]> {
	return (await env.root.context(CONTEXT)).messages as never;
}

/** The text of the newest assistant message, or "". */
export async function lastAnswer(env: Env): Promise<string> {
	const last = (await messages(env))
		.filter((m) => m.role === "assistant")
		.at(-1);
	return Array.isArray(last?.content)
		? (last.content as { type: string; text?: string }[])
				.flatMap((b) => (b.type === "text" ? [b.text ?? ""] : []))
				.join("")
		: "";
}

/** True once no run is working and the newest answer is `text`. */
export async function answered(env: Env, text: string): Promise<boolean> {
	return (
		(await live(env)).run === undefined && (await lastAnswer(env)) === text
	);
}
