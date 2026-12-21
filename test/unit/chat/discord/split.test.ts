import { describe, expect, it } from "vitest";
import {
	DISCORD_LIMIT,
	splitMessage,
} from "../../../../src/chat/discord/split.js";

const fencesBalanced = (part: string) =>
	part.split("\n").filter((l) => /^\s*```/.test(l)).length % 2 === 0;
const words = (text: string) =>
	text
		.replace(/```\w*/g, "")
		.split(/\s+/)
		.filter(Boolean);
const paragraph = (n: number, length: number) =>
	`P${n} ${"lorem ipsum ".repeat(length / 12)}`.slice(0, length).trim();

describe("splitMessage", () => {
	it("keeps a message within the limit whole", () => {
		expect(splitMessage("short")).toEqual(["short"]);
		const exact = "x".repeat(DISCORD_LIMIT);
		expect(splitMessage(exact)).toEqual([exact]);
	});

	it("splits a 10,000-character answer at paragraph boundaries", () => {
		const paras = Array.from({ length: 20 }, (_, i) => paragraph(i, 530));
		const text = paras.join("\n\n");
		expect(text.length).toBeGreaterThanOrEqual(10_000);
		const parts = splitMessage(text);
		expect(parts.length).toBeGreaterThanOrEqual(5);
		for (const part of parts) {
			expect(part.length).toBeLessThanOrEqual(DISCORD_LIMIT);
			// Every part starts at a paragraph.
			expect(part).toMatch(/^P\d+ /);
		}
		expect(parts.join("\n\n")).toBe(text);
	});

	it("splits a long paragraph at lines, then a long line at a space", () => {
		const lines = Array.from({ length: 60 }, (_, i) =>
			`line ${i} ${"word ".repeat(10)}`.trim(),
		);
		const longLine = "word ".repeat(1_000).trim();
		const parts = splitMessage(`${lines.join("\n")}\n${longLine}`);
		for (const part of parts) {
			expect(part.length).toBeLessThanOrEqual(DISCORD_LIMIT);
			expect(part.startsWith(" ")).toBe(false);
		}
		expect(words(parts.join(" "))).toEqual(
			words(`${lines.join("\n")}\n${longLine}`),
		);
	});

	it("cuts a line without spaces hard", () => {
		const parts = splitMessage("x".repeat(5_000));
		expect(parts.map((p) => p.length).every((n) => n <= DISCORD_LIMIT)).toBe(
			true,
		);
		expect(parts.join("")).toBe("x".repeat(5_000));
	});

	it("closes and reopens a code block, with its language, across parts", () => {
		const code = Array.from(
			{ length: 150 },
			(_, i) => `const value${i} = compute(${i}); // step ${i}`,
		);
		const text = `Here is the file:\n\n\`\`\`ts\n${code.join("\n")}\n\`\`\`\n\nThat is all.`;
		const parts = splitMessage(text);
		expect(parts.length).toBeGreaterThan(2);
		for (const part of parts) {
			expect(part.length).toBeLessThanOrEqual(DISCORD_LIMIT);
			expect(fencesBalanced(part)).toBe(true);
		}
		const inner = parts.filter((p) => p.includes("const value"));
		for (const part of inner) expect(part).toMatch(/^```ts\n|\n```ts\n/);
		expect(parts.join("\n").match(/const value\d+/g)).toHaveLength(150);
		expect(parts.at(-1)).toContain("That is all.");
	});

	it("keeps blank lines inside a code block in the block", () => {
		const code = `\`\`\`py\n${"a = 1\n\n".repeat(400)}\`\`\``;
		const parts = splitMessage(code);
		for (const part of parts) {
			expect(part.length).toBeLessThanOrEqual(DISCORD_LIMIT);
			expect(fencesBalanced(part)).toBe(true);
			expect(part.startsWith("```py")).toBe(true);
		}
	});
});
