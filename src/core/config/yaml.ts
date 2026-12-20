import { LineCounter, parseDocument } from "yaml";

export type Plain = Record<string, unknown>;

export function isPlainObject(value: unknown): value is Plain {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses one YAML document (YAML 1.2 core schema, unique keys, capped aliases).
 * Problems carry the position and the parser's error code only, never source
 * text, since the failing line may hold a secret.
 */
export function parseYaml(
	text: string,
	file: string,
): { value?: Plain; problems: string[] } {
	const lineCounter = new LineCounter();
	const doc = parseDocument(text, {
		lineCounter,
		prettyErrors: false,
		uniqueKeys: true,
		merge: false,
	});
	if (doc.errors.length > 0) {
		return {
			problems: doc.errors.map((error) => {
				const at = lineCounter.linePos(error.pos[0]);
				const where = `:${at.line}:${at.col}`;
				return `${file}${where}: invalid YAML (${error.code})`;
			}),
		};
	}
	let value: unknown;
	try {
		value = doc.toJS({ maxAliasCount: 100 });
	} catch {
		return { problems: [`${file}: invalid YAML (too many aliases)`] };
	}
	if (!isPlainObject(value)) {
		return { problems: [`${file}: must contain a mapping at the top level`] };
	}
	return { value, problems: [] };
}

/** Deep merge of plain objects; arrays and scalars in `over` replace `base`. */
export function merge(base: unknown, over: unknown): unknown {
	if (!isPlainObject(base) || !isPlainObject(over)) {
		return over === undefined ? base : over;
	}
	const out: Plain = { ...base };
	for (const [key, value] of Object.entries(over)) {
		out[key] = merge(base[key], value);
	}
	return out;
}
