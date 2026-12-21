// Outbound redaction (spec: Security model, Secret exfiltration). Everything
// Tern sends to a chat goes through one redactor: it masks the exact values of
// Tern's own secrets and common credential patterns, leaving a marker such as
// `[redacted github-token]` so a reader knows something was removed.

/** Secret values shorter than this are not matched by value: they would mask ordinary words. */
export const MIN_SECRET_LENGTH = 8;

const PATTERNS: readonly { readonly kind: string; readonly pattern: RegExp }[] =
	[
		{
			kind: "private-key",
			// A block cut off before its END line is masked to the end of the text.
			pattern:
				/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
		},
		{
			kind: "github-token",
			pattern:
				/\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g,
		},
		{
			kind: "discord-token",
			pattern: /\b[A-Za-z0-9_-]{24,30}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}/g,
		},
		{
			// OpenAI, OpenRouter (sk-or-v1-), Anthropic (sk-ant-) and others; a digit
			// is required so hyphenated words are left alone.
			kind: "provider-key",
			pattern: /\bsk-(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{20,}/g,
		},
		{ kind: "provider-key", pattern: /\bAIza[0-9A-Za-z_-]{35}/g },
		{ kind: "provider-key", pattern: /\bxai-[A-Za-z0-9]{20,}/g },
	];

/** `Authorization: Bearer <value>` and similar: the value is masked, the header kept. */
const AUTHORIZATION =
	/\b((?:Proxy-)?Authorization["']?\s*[:=]\s*["']?)(?!(?:(?:Bearer|Basic|Token|Bot)\s+)?\[redacted )((?:(?:Bearer|Basic|Token|Bot)\s+)?)[^\s"',;]+/gi;

const escapeRegExp = (text: string) =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A redactor that masks `secrets` (Tern's loaded secret values) and credential patterns. */
export function createRedactor(
	secrets: readonly string[],
): (text: string) => string {
	const values = [...new Set(secrets)]
		.filter((s) => s.length >= MIN_SECRET_LENGTH)
		.sort((a, b) => b.length - a.length);
	const exact =
		values.length === 0
			? undefined
			: new RegExp(values.map(escapeRegExp).join("|"), "g");
	return (text) => {
		let out =
			exact === undefined ? text : text.replace(exact, "[redacted secret]");
		for (const { kind, pattern } of PATTERNS) {
			out = out.replace(pattern, `[redacted ${kind}]`);
		}
		return out.replace(AUTHORIZATION, "$1$2[redacted authorization]");
	};
}
