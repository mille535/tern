import { describe, expect, it } from "vitest";
import { createRedactor, MIN_SECRET_LENGTH } from "../../../src/core/redact.js";

// Fake credentials, built from parts so no scanner mistakes them for real ones.
const j = (...parts: string[]) => parts.join("");
const A36 = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
const GH = j("gh", "p_", A36);
const GH_PAT = j("github", "_pat_", "11ABCDEFG0123456789_abcdefghijklmnop");
const OPENAI = j("sk", "-proj-", "Abc123def456ghi789jkl012");
const OPENROUTER = j(
	"sk",
	"-or-v1-",
	"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
);
const ANTHROPIC = j("sk", "-ant-api03-", "Zx9_Yw8-Vu7Ts6Rq5Po4Nm3Lk2");
const GOOGLE = j("AI", "za", "SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q");
const XAI = j("xa", "i-", "AbCdEf0123456789GhIjKl");
const DISCORD = j(
	"MTIzNDU2Nzg5MDEyMzQ1Njc4",
	".",
	"GaBcDe",
	".",
	"abcdefghijklmnopqrstuvwxyz0123",
);
const PEM = j(
	"-----BEGIN ",
	"RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc\n-----END ",
	"RSA PRIVATE KEY-----",
);
const OWN = j("my-own-", "server-secret");

const redact = createRedactor([OWN, "short"]);

describe("redact", () => {
	it.each([
		[
			"a GitHub token",
			`token ${GH} here`,
			"token [redacted github-token] here",
		],
		["a GitHub fine-grained token", GH_PAT, "[redacted github-token]"],
		["an OpenAI key", `key=${OPENAI}`, "key=[redacted provider-key]"],
		["an OpenRouter key", OPENROUTER, "[redacted provider-key]"],
		["an Anthropic key", `"${ANTHROPIC}"`, '"[redacted provider-key]"'],
		["a Google key", GOOGLE, "[redacted provider-key]"],
		["an xAI key", XAI, "[redacted provider-key]"],
		["a Discord token", `bot ${DISCORD}`, "bot [redacted discord-token]"],
		[
			"a private key block",
			`before\n${PEM}\nafter`,
			"before\n[redacted private-key]\nafter",
		],
		[
			"a private key block cut off before its end",
			j("x -----BEGIN ", "PRIVATE KEY-----\nMIIEv"),
			"x [redacted private-key]",
		],
		[
			"an Authorization header",
			"Authorization: Bearer abc.def-123",
			"Authorization: Bearer [redacted authorization]",
		],
		[
			"a Basic header",
			"authorization: Basic dXNlcjpwYXNz",
			"authorization: Basic [redacted authorization]",
		],
		[
			"a quoted header",
			`{"Authorization": "tok123456"}`,
			`{"Authorization": "[redacted authorization]"}`,
		],
		[
			"a header holding a known key",
			`Authorization: Bearer ${OPENAI}`,
			"Authorization: Bearer [redacted provider-key]",
		],
		[
			"one of Tern's own secrets",
			`the value is ${OWN}.`,
			"the value is [redacted secret].",
		],
		["a secret twice", `${OWN}${OWN}`, "[redacted secret][redacted secret]"],
	])("masks %s", (_name, input, expected) => {
		expect(redact(input)).toBe(expected);
	});

	it.each([
		[
			"ordinary prose",
			"The task-runner took 20 minutes; ask-me-anything sessions are fun.",
		],
		[
			"a hyphenated word with sk-",
			"Use sk-learn-style-pipelines-for-everything here.",
		],
		[
			"code",
			"const sk = await fetch(url, { headers: { Accept: 'json' } });\nfor (let i = 0; i < 10; i++) {}",
		],
		["a short own secret", "a short note"],
		["a commit hash", "fixed in 4f9a1c2e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a3f"],
		["a UUID", "id 123e4567-e89b-12d3-a456-426614174000"],
		[
			"a public key",
			"-----BEGIN PUBLIC KEY-----\nMIIBIjAN\n-----END PUBLIC KEY-----",
		],
		["the word Authorization alone", "Authorization is checked per profile."],
		["a gh_ prefix that is too short", "ghp_short"],
	])("leaves %s alone", (_name, input) => {
		expect(redact(input)).toBe(input);
	});

	it("masks a secret however the text is later split", () => {
		const text = `${"x".repeat(1_995)}${OWN} and ${GH}`;
		const masked = redact(text);
		for (const at of [1_990, 1_995, 2_000, 2_005]) {
			const parts = [masked.slice(0, at), masked.slice(at)];
			expect(parts.join("")).not.toContain(OWN.slice(0, 8));
			expect(parts.join("")).not.toContain(GH.slice(4, 20));
		}
	});

	it("matches no secret values when there are none, and ignores values under the minimum", () => {
		expect(createRedactor([])("plain")).toBe("plain");
		const tiny = "x".repeat(MIN_SECRET_LENGTH - 1);
		expect(createRedactor([tiny])(`a ${tiny} b`)).toBe(`a ${tiny} b`);
		expect(
			createRedactor(["x".repeat(MIN_SECRET_LENGTH)])(
				`a ${"x".repeat(MIN_SECRET_LENGTH)} b`,
			),
		).toBe("a [redacted secret] b");
	});

	it("masks the longer of two secrets that share a start as one", () => {
		const short = "abcdefgh";
		const long = "abcdefgh-and-more";
		expect(createRedactor([short, long])(`${long} ${short}`)).toBe(
			"[redacted secret] [redacted secret]",
		);
	});

	it("masks secrets holding regex characters literally", () => {
		const odd = "a+b*c?(d)[e]{f}|g$^.";
		expect(createRedactor([odd])(`x ${odd} y`)).toBe("x [redacted secret] y");
		expect(createRedactor([odd])("x a+bbb y")).toBe("x a+bbb y");
	});
});
