// Environment overrides for scalar settings (spec: Environment variables and
// secrets). TERN_<SECTION>__<KEY>: `__` between levels, camelCase keys in
// UPPER_SNAKE case, `-` written as `_`. Lists and maps are set in tern.yaml only.
import { compile, type Schema } from "@earendil-works/pi-schema";
import { isPlainObject, type Plain } from "./yaml.js";

type Node = {
	type?: string;
	enum?: unknown[];
	const?: unknown;
	anyOf?: Node[];
	properties?: Record<string, Node>;
	additionalProperties?: unknown;
	items?: unknown;
};

export interface EnvSetting {
	readonly path: readonly string[];
	readonly schema: Node;
}

/** `["web", "fetch", "maxBytes"]` → `TERN_WEB__FETCH__MAX_BYTES`. */
export function envName(path: readonly string[]): string {
	const parts = path.map((key) =>
		key
			.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
			.replace(/-/g, "_")
			.toUpperCase(),
	);
	return `TERN_${parts.join("__")}`;
}

function scalarType(node: Node): "string" | "integer" | "number" | "boolean" {
	if (node.enum !== undefined || node.const !== undefined) {
		return typeof (node.enum?.[0] ?? node.const) === "number"
			? "number"
			: "string";
	}
	if (node.type === "integer" || node.type === "number") return node.type;
	if (node.type === "boolean") return "boolean";
	return "string";
}

/**
 * Walks the main schema: scalars become settings, lists and maps become
 * containers (an error to name), and *File keys are skipped because secrets use
 * their own flat names.
 */
export function envIndex(schema: Schema): {
	settings: Map<string, EnvSetting>;
	containers: Map<string, string>;
} {
	const settings = new Map<string, EnvSetting>();
	const containers = new Map<string, string>();
	const walk = (node: Node, path: string[]): void => {
		const inner = node.anyOf?.find((branch) => branch.type !== "null") ?? node;
		if (inner.properties !== undefined) {
			for (const [key, child] of Object.entries(inner.properties)) {
				if (!key.endsWith("File")) walk(child, [...path, key]);
			}
			return;
		}
		if (inner.type === "array" || inner.type === "object") {
			containers.set(envName(path), inner.type === "array" ? "list" : "map");
			return;
		}
		if (path.length < 2) return; // TERN_<SECTION>__<KEY> needs a section
		settings.set(envName(path), { path, schema: inner });
	};
	walk(schema as Node, []);
	return { settings, containers };
}

function convert(raw: string, node: Node): unknown {
	switch (scalarType(node)) {
		case "integer":
			return /^-?[0-9]+$/.test(raw) ? Number(raw) : raw;
		case "number":
			return /^-?[0-9]+(\.[0-9]+)?$/.test(raw) ? Number(raw) : raw;
		case "boolean":
			return raw === "true" ? true : raw === "false" ? false : raw;
		default:
			return raw;
	}
}

function setPath(target: Plain, path: readonly string[], value: unknown) {
	let node = target;
	for (const key of path.slice(0, -1)) {
		const next = node[key];
		node[key] = isPlainObject(next) ? { ...next } : {};
		node = node[key] as Plain;
	}
	node[path.at(-1) as string] = value;
}

/**
 * Returns `config` with every TERN_ setting in `env` applied. `isSecretName`
 * tells secret variables apart, which are resolved elsewhere. Problems name the
 * variable and never its value.
 */
export function applyEnv(
	config: Plain,
	env: NodeJS.ProcessEnv,
	schema: Schema,
	isSecretName: (name: string) => boolean,
): { config: Plain; problems: string[] } {
	const { settings, containers } = envIndex(schema);
	const out = structuredClone(config);
	const problems: string[] = [];
	for (const name of Object.keys(env).sort()) {
		if (!name.startsWith("TERN_") || isSecretName(name)) continue;
		const raw = env[name] ?? "";
		const setting = settings.get(name);
		if (setting === undefined) {
			const container = [...containers].find(
				([prefix]) => name === prefix || name.startsWith(`${prefix}__`),
			);
			problems.push(
				container
					? `${name}: names a ${container[1]} (${container[0]}), which can only be set in tern.yaml`
					: `${name}: unknown variable; settings use TERN_<SECTION>__<KEY>`,
			);
			continue;
		}
		if (raw === "") {
			problems.push(`${name}: is empty`);
			continue;
		}
		const value = convert(raw, setting.schema);
		const errors = compile(setting.schema as Schema).errors(value);
		if (errors[0] !== undefined) {
			problems.push(`${name}: ${errors[0].message}`);
			continue;
		}
		setPath(out, setting.path, value);
	}
	return { config: out, problems };
}
