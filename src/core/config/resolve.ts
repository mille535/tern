// Cross-references between the main file and the profiles.
import { compilePolicy, PolicyError } from "./policy.js";
import type { MainConfig, Profile } from "./schema.js";

export interface ModelRef {
	readonly provider: string;
	readonly model: string;
}

const NAME = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Resolves `default`, `default-side` or `<provider>/<model id>` (split on the
 * first slash, so the model id may contain more).
 */
export function resolveModelRef(
	ref: string,
	config: MainConfig,
): { value?: ModelRef; problem?: string } {
	const full =
		ref === "default"
			? config.defaults.model
			: ref === "default-side"
				? config.defaults.sideModel
				: ref;
	const slash = full.indexOf("/");
	if (slash <= 0 || slash === full.length - 1) {
		return { problem: `"${full}" is not <provider>/<model id>` };
	}
	const provider = full.slice(0, slash);
	const model = full.slice(slash + 1);
	const entry = config.providers[provider];
	if (entry === undefined) {
		return { problem: `"${full}" names unknown provider ${provider}` };
	}
	if (entry.models !== undefined && !entry.models.some((m) => m.id === model)) {
		return { problem: `"${full}": ${provider} lists no model ${model}` };
	}
	return { value: { provider, model } };
}

export function checkReferences(
	config: MainConfig,
	profiles: ReadonlyMap<string, Profile>,
): string[] {
	const problems: string[] = [];
	const needProfile = (name: string, where: string) => {
		if (!profiles.has(name)) problems.push(`${where}: no profile ${name}`);
	};

	if (Object.keys(config.providers).length === 0) {
		problems.push("tern.yaml /providers: configure at least one provider");
	}
	for (const [name, provider] of Object.entries(config.providers)) {
		const where = `tern.yaml /providers/${name}`;
		if (!NAME.test(name)) {
			problems.push(`${where}: names use a-z, 0-9 and -`);
		}
		if (provider.type === "openai-compatible") {
			if (provider.baseUrl === undefined) {
				problems.push(`${where}: openai-compatible needs baseUrl`);
			}
			if (provider.models === undefined || provider.models.length === 0) {
				problems.push(`${where}: openai-compatible needs a models list`);
			}
		} else {
			provider.models?.forEach((model, i) => {
				const { cost } = model;
				if (
					cost !== undefined &&
					(cost.input !== 0 ||
						cost.output !== 0 ||
						(cost.cacheRead ?? 0) !== 0 ||
						(cost.cacheWrite ?? 0) !== 0)
				) {
					problems.push(
						`${where}/models/${i}/cost: ${provider.type} prices its own models; only cost: { input: 0, output: 0 } (marking a free model) is allowed`,
					);
				}
			});
		}
	}
	for (const key of ["model", "sideModel"] as const) {
		const ref = config.defaults[key];
		const result =
			ref === "default" || ref === "default-side"
				? { problem: `"${ref}" cannot refer to itself` }
				: resolveModelRef(ref, config);
		if (result.problem !== undefined) {
			problems.push(`tern.yaml /defaults/${key}: ${result.problem}`);
		}
	}

	const runners = new Set<string>();
	config.sandbox.runners.forEach((runner, index) => {
		const where = `tern.yaml /sandbox/runners/${index}/name`;
		if (!NAME.test(runner.name)) {
			problems.push(`${where}: names use a-z, 0-9 and -`);
		}
		if (runners.has(runner.name)) {
			problems.push(`${where}: duplicate runner ${runner.name}`);
		}
		runners.add(runner.name);
	});

	needProfile(config.defaults.profile, "tern.yaml /defaults/profile");
	if (config.discord !== undefined) {
		const { dm, guilds } = config.discord;
		if (dm.profile !== undefined) {
			needProfile(dm.profile, "tern.yaml /discord/dm/profile");
		}
		guilds.forEach((guild, g) => {
			guild.channels.forEach((channel, c) => {
				needProfile(
					channel.profile,
					`tern.yaml /discord/guilds/${g}/channels/${c}/profile`,
				);
			});
		});
	}

	for (const [name, profile] of profiles) {
		const file = `profiles/${name}.yaml`;
		const refs: [string, string][] = [
			["/model/primary", profile.model.primary],
			["/model/side", profile.model.side],
			...profile.model.fallbacks.map((ref, i): [string, string] => [
				`/model/fallbacks/${i}`,
				ref,
			]),
		];
		for (const [path, ref] of refs) {
			const { problem } = resolveModelRef(ref, config);
			if (problem !== undefined) problems.push(`${file} ${path}: ${problem}`);
		}
		profile.delegation.allowedProfiles.forEach((other, i) => {
			needProfile(other, `${file} /delegation/allowedProfiles/${i}`);
		});
		const tier = profile.sandbox.tier;
		if (tier.startsWith("runner:") && !runners.has(tier.slice(7))) {
			problems.push(`${file} /sandbox/tier: no runner ${tier.slice(7)}`);
		}
		try {
			compilePolicy(profile.tools);
		} catch (error) {
			if (!(error instanceof PolicyError)) throw error;
			problems.push(...error.problems.map((p) => `${file} ${p}`));
		}
	}
	return problems;
}
