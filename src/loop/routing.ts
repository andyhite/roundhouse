// Routing: the tier a judge picks for an issue, and the selector a tier runs on.
import { isObject, TIERS } from "../config/load.ts";
import { systemOne } from "../integrations/gateway.ts";
import { messageOf } from "./types.ts";
import type { Say } from "./types.ts";

// config's route: the model each tier runs on (null: omp's default).
export interface Route { tiers: Record<string, string | null> }
// What a launch is routed to: model is the selector its tier maps to.
export interface Routed { tier: string; tierP: number | null; model: string | null }
export type Router = (state: Record<string, unknown>, rounds: number) => Promise<Routed>;
type Gateway = Parameters<typeof systemOne>[0];
type Opts = Parameters<typeof systemOne>[3];

// Each evaluation that sent the issue back raises the judge's tier one step, up to heavy.
export const raiseTier = (tier: string, rounds: number): string => TIERS[Math.min(TIERS.length - 1, Math.max(0, TIERS.indexOf(tier)) + Math.max(0, rounds | 0))] ?? "standard";

const ROUTE_QUESTION = { tier: { type: "choice", instructions: "How capable a coding agent does this issue need?", criteria: {
	light: "Mechanical: the fix is given, one file",
	standard: "An ordinary feature or bug fix",
	heavy: "The cause or design is open, or it spans subsystems",
} } };

// One judgment through the gateway: { tier, p } (p: the judge's probability for it, null if it gave none), or throws why.
export async function judgeTier(gateway: Gateway, judge: string, state: Record<string, unknown>, opts: Opts): Promise<{ tier: string; p: number | null }> {
	const answers: unknown = await systemOne(gateway, judge, { state, questions: ROUTE_QUESTION }, opts);
	const a = isObject(answers) ? answers.tier : undefined;
	if (!isObject(a) || typeof a.choice !== "string" || !TIERS.includes(a.choice)) throw new Error(`answered out of shape: no answers.tier.choice in ${TIERS.join(", ")}`);
	const p = isObject(a.probabilities) ? a.probabilities[a.choice] : undefined;
	return { tier: a.choice, p: typeof p === "number" ? p : null };
}

// The loop's router: (state, rounds) → { tier, tierP, model } for a launch. A failed judgment launches on the standard
// tier (raised as a judged one would be, tierP null), so with a route the role models never run. Warns once when
// judgments start failing and again only after one has succeeded in between, as makeJudge does.
export function makeRouter(route: Route, judge: string, gateway: Gateway, warn: Say, opts: Opts): Router {
	let failing = false;
	return async (state, rounds) => {
		try {
			const { tier, p } = await judgeTier(gateway, judge, state, opts);
			failing = false;
			const raised = raiseTier(tier, rounds);
			return { tier: raised, tierP: p, model: route.tiers[raised] ?? null };
		} catch (e) {
			if (!failing) warn(`The routing judge ${judge} failed (${messageOf(e)}); sessions launch on the standard tier until it answers.`);
			failing = true;
			const raised = raiseTier("standard", rounds);
			return { tier: raised, tierP: null, model: route.tiers[raised] ?? null };
		}
	};
}
