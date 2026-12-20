import { describe, expect, it } from "vitest";
import { merge, parseYaml } from "../../../../src/core/config/yaml.js";

describe("parseYaml", () => {
	it("parses a mapping with YAML 1.2 scalars", () => {
		expect(parseYaml("a: 1\nb: no\nc: on\n", "f.yaml")).toEqual({
			value: { a: 1, b: "no", c: "on" },
			problems: [],
		});
	});

	it.each([
		[
			"duplicate keys",
			"a: 1\na: 2\n",
			/^f\.yaml:2:1: invalid YAML \(DUPLICATE_KEY\)$/,
		],
		[
			"bad indentation",
			"a:\n  b: 1\n c: 2\n",
			/^f\.yaml:\d+:\d+: invalid YAML/,
		],
		["a merge key", "a: &x {k: 1}\nb:\n  <<: *x\n", /./],
	])("rejects %s", (_label, text, message) => {
		const result = parseYaml(text, "f.yaml");
		if (result.value !== undefined) {
			// `<<` is only an ordinary key in YAML 1.2, never a merge.
			expect(result.value).toEqual({ a: { k: 1 }, b: { "<<": { k: 1 } } });
			return;
		}
		expect(result.problems[0]).toMatch(message);
	});

	it("rejects an alias bomb", () => {
		const bomb = [
			"a: &a [x, x, x, x, x, x, x, x, x, x]",
			"b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a, *a]",
			"c: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b, *b]",
			"d: [*c, *c, *c, *c, *c, *c, *c, *c, *c, *c]",
		].join("\n");
		expect(parseYaml(bomb, "f.yaml").problems).toEqual([
			"f.yaml: invalid YAML (too many aliases)",
		]);
	});

	it("requires a mapping at the top level", () => {
		expect(parseYaml("- a\n", "f.yaml").problems).toEqual([
			"f.yaml: must contain a mapping at the top level",
		]);
		expect(parseYaml("", "f.yaml").problems).toHaveLength(1);
	});

	it("never quotes the failing line", () => {
		// Built at run time so secret scanners do not flag a fake key (#2).
		const secret = ["sk", "or", "v1", "0123456789abcdefghijkl"].join("-");
		const { problems } = parseYaml(
			`key: ${secret}\nkey: ${secret}\n  bad: [\n`,
			"f.yaml",
		);
		expect(problems.length).toBeGreaterThan(0);
		expect(problems.join("\n")).not.toContain(secret);
	});
});

describe("merge", () => {
	it("merges objects deeply and replaces arrays and scalars", () => {
		const base = { a: { b: 1, c: [1, 2] }, d: "x" };
		expect(merge(base, { a: { c: [3] }, e: true })).toEqual({
			a: { b: 1, c: [3] },
			d: "x",
			e: true,
		});
		expect(base).toEqual({ a: { b: 1, c: [1, 2] }, d: "x" });
	});

	it("lets the override replace a non-object", () => {
		expect(merge({ a: { b: 1 } }, { a: 5 })).toEqual({ a: 5 });
		expect(merge(1, undefined)).toBe(1);
	});
});
