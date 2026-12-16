// Routing: the tier a judge picks for an issue, and the selector a tier runs on.
import { TIERS } from "../config/load.js";
import { systemOne } from "../integrations/gateway.js";

// Each evaluation that sent the issue back raises the judge's tier one step, up to heavy.
export const raiseTier = (tier, rounds) => TIERS[Math.min(TIERS.length - 1, Math.max(0, TIERS.indexOf(tier)) + Math.max(0, rounds | 0))];

const ROUTE_QUESTION = { tier: { type: "choice", instructions: "How capable a coding agent does this issue need?", criteria: {
	light: "Mechanical: the fix is given, one file",
	standard: "An ordinary feature or bug fix",
	heavy: "The cause or design is open, or it spans subsystems",
} } };

// One judgment through the gateway: { tier, p } (p: the judge's probability for it, null if it gave none), or throws why.
export async function judgeTier(gateway, judge, state, opts) {
	const a = (await systemOne(gateway, judge, { state, questions: ROUTE_QUESTION }, opts))?.tier;
	if (!TIERS.includes(a?.choice)) throw new Error(`answered out of shape: no answers.tier.choice in ${TIERS.join(", ")}`);
	const p = a.probabilities?.[a.choice];
	return { tier: a.choice, p: typeof p === "number" ? p : null };
}

// The loop's router: (state, rounds) → { tier, tierP, model } for a launch. A failed judgment launches on the standard
// tier (raised as a judged one would be, tierP null), so with a route the role models never run. Warns once when
// judgments start failing and again only after one has succeeded in between, as makeJudge does.
export function makeRouter(route, judge, gateway, warn, opts) {
	let failing = false;
	return async (state, rounds) => {
		try {
			const { tier, p } = await judgeTier(gateway, judge, state, opts);
			failing = false;
			const raised = raiseTier(tier, rounds);
			return { tier: raised, tierP: p, model: route.tiers[raised] };
		} catch (e) {
			if (!failing) warn(`The routing judge ${judge} failed (${e.message}); sessions launch on the standard tier until it answers.`);
			failing = true;
			const raised = raiseTier("standard", rounds);
			return { tier: raised, tierP: null, model: route.tiers[raised] };
		}
	};
}
