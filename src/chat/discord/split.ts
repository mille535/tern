// Splits a long answer into Discord messages (CHAT-4): at paragraph boundaries
// first, then at lines, then within a line. A split inside a code block closes
// the fence and reopens it, with its language, in the next part.

export const DISCORD_LIMIT = 2_000;

const FENCE = /^\s*```/;
const CLOSE = "\n```";

/** Paragraphs, with a code block kept in its paragraph even across blank lines. */
function blocks(text: string): string[] {
	const out: string[] = [];
	let current: string[] = [];
	let inFence = false;
	for (const line of text.split("\n")) {
		if (FENCE.test(line)) inFence = !inFence;
		if (!inFence && line.trim() === "" && !FENCE.test(line)) {
			if (current.length > 0) out.push(current.join("\n"));
			current = [];
			continue;
		}
		current.push(line);
	}
	if (current.length > 0) out.push(current.join("\n"));
	return out;
}

/** Cuts a line into pieces of at most `max`, at the last space when there is one. */
function cut(line: string, max: number): string[] {
	const pieces: string[] = [];
	let rest = line;
	while (rest.length > max) {
		const space = rest.lastIndexOf(" ", max);
		const at = space > max / 2 ? space : max;
		pieces.push(rest.slice(0, at));
		rest = rest.slice(at).replace(/^ /, "");
	}
	pieces.push(rest);
	return pieces;
}

/** Splits one block that is too long, by lines, keeping code fences balanced. */
function byLines(block: string, limit: number): string[] {
	const out: string[] = [];
	let current = "";
	let open: string | undefined; // the opening fence line while inside a code block
	// Room for a reopened fence line and a closing fence in every part.
	const max = limit - 2 * 40;
	for (const whole of block.split("\n")) {
		for (const line of cut(whole, max)) {
			const fence = FENCE.test(line);
			const nextOpen = fence
				? open === undefined
					? line.trim()
					: undefined
				: open;
			const candidate = current === "" ? line : `${current}\n${line}`;
			const closing = nextOpen === undefined ? 0 : CLOSE.length;
			if (current !== "" && candidate.length + closing > limit) {
				out.push(open === undefined ? current : current + CLOSE);
				current = open === undefined ? line : `${open}\n${line}`;
			} else {
				current = candidate;
			}
			open = nextOpen;
		}
	}
	if (current !== "") out.push(current);
	return out;
}

/** The parts to send, each at most `limit` characters. */
export function splitMessage(text: string, limit = DISCORD_LIMIT): string[] {
	if (text.length <= limit) return [text];
	const parts: string[] = [];
	let current = "";
	for (const block of blocks(text)) {
		for (const piece of block.length <= limit
			? [block]
			: byLines(block, limit)) {
			if (current === "") current = piece;
			else if (current.length + 2 + piece.length <= limit)
				current += `\n\n${piece}`;
			else {
				parts.push(current);
				current = piece;
			}
		}
	}
	if (current !== "") parts.push(current);
	return parts;
}
