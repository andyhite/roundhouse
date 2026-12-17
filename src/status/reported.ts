// A session's reported state (its state file): what it is doing, its lifecycle step, retries and usage limits.
import { readJson } from "../runtime/files.ts";
import { localTime } from "../runtime/time.ts";

// What omp/extensions/one-shot.ts writes to a run's stateFile ({state, since, activity, tool, retry?, fallback?}); null when it's
// missing or unreadable (a session an older loop started), which the watch and the block treat as unknown, never a guess.
// A tool's command (an older extension wrote a bash command's first line) is dropped here: what's read goes to status
// --json, the block and alerts, and a command line can carry a token.
export const readReported = (file) => {
	let r;
	try { r = file ? readJson(file, null) : null; } catch { return null; }
	if (r?.tool && typeof r.tool === "object") r.tool = { name: r.tool.name, since: r.tool.since };
	return r;
};

const toolLabel = (tool) => tool.name;

const ranFor = (since, now) => `${Math.floor(Math.max(0, now - Date.parse(since)) / 60_000)} min`;

// A session's lifecycle, the session sheet's checklist (the tower view's detail.lifecycle), and the step each stage is at:
// merging is the evaluator's own step (its merge runs the check); on main is past the last.
export const LIFECYCLE = [["claimed", "Claimed from kata"], ["generator", "Generator: implement and hand off"], ["precheck", "Precheck (roundhouse verify --pre)"], ["evaluator", "Evaluator: review and merge"], ["main", "On main"]];

export const LIFE_AT = { claimed: 0, "generator working": 1, precheck: 2, "evaluator reviewing": 3, merging: 3, "on main": LIFECYCLE.length };

// A tool step's words and icon in the session sheet's trace: done, in progress; any other tool by what its name says.
const STEP_LOOK = { bash: ["Ran", "Running", "terminal"], edit: ["Edited", "Editing", "pen"], write: ["Wrote", "Writing", "pen"], read: ["Read", "Reading", "doc"],
	grep: ["Searched", "Searching", "search"], find: ["Searched", "Searching", "search"], glob: ["Searched", "Searching", "search"], verify: ["Checked", "Checking", "check"],
	ask: ["Asked", "Asking", "wand"], task: ["Delegated", "Delegating", "wand"], todo: ["Planned", "Planning", "wand"] };

// A tool name no table knows, said as an action: the first verb in it (past, in progress) and the plain words after it
// (mcp__server_list_endpoint_workers: Listed / Listing endpoint workers); the words before it (a server's) are dropped.
// Only short lowercase words are kept, so nothing odd in a name reaches the screen. A name with no verb is a neutral
// "a tool", never the identifier itself.
const VERBS = { list: ["Listed", "Listing"], get: ["Got", "Getting"], create: ["Created", "Creating"], update: ["Updated", "Updating"], delete: ["Deleted", "Deleting"],
	search: ["Searched", "Searching"], read: ["Read", "Reading"], run: ["Ran", "Running"], stream: ["Streamed", "Streaming"], cancel: ["Cancelled", "Cancelling"],
	retry: ["Retried", "Retrying"], fetch: ["Fetched", "Fetching"], find: ["Found", "Finding"], show: ["Showed", "Showing"], add: ["Added", "Adding"], set: ["Set", "Setting"],
	purge: ["Purged", "Purging"], remove: ["Removed", "Removing"], attach: ["Attached", "Attaching"], detach: ["Detached", "Detaching"], deploy: ["Deployed", "Deploying"],
	submit: ["Submitted", "Submitting"], wait: ["Waited", "Waiting"], write: ["Wrote", "Writing"], edit: ["Edited", "Editing"], query: ["Queried", "Querying"] };
const lookOf = (name) => {
	const words = String(name).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean), at = words.findIndex((w) => VERBS[w]);
	if (at < 0) return ["Used a tool", "Using a tool"];
	const rest = [];
	for (const w of words.slice(at + 1, at + 5)) { if (!/^[a-z]{1,20}$/.test(w)) break; rest.push(w); }
	return VERBS[words[at]].map((v) => [v, ...rest].join(" "));
};

export const stepLook = (name) => { const [done, now, icon] = STEP_LOOK[name] ?? [...lookOf(name), "wand"]; return { done, now, icon }; };

// The model a retrying session's failing requests go to and why they fail: "stub/m1 (429 rate limited)".
export const retryLabel = (retry) => `${retry?.model ?? "its model"}${retry?.error ? ` (${retry.error.split("\n")[0].slice(0, 120)})` : ""}`;

// A session omp stopped on its provider's usage limit, which omp/extensions/one-shot.ts holds open until the limit resets, reports
// state "usage_limit" and usageLimit.resetsAt (ISO); this is that reset in epoch ms, null for any other report (a stop whose
// reset the extension couldn't learn isn't held, so it never reports the state: it ends as today).
export function usageLimitOf(r) {
	if (r?.state !== "usage_limit") return null;
	const t = Date.parse(r.usageLimit?.resetsAt);
	return Number.isFinite(t) ? t : null;
}

export const usageLimitText = (ms) => `usage limit, resumes at ${localTime(ms)}`;

// When the provider's usage limit lifts, from `omp usage --json`'s reports: how a session that stopped on an error learns
// the limit is why. An account of the provider with no exhausted limit can still serve (omp would have rotated to it), so
// the error wasn't the limit; otherwise the soonest an account comes back, the latest reset among its exhausted limits.
// null: no report for the provider, an account with room left, or an exhausted limit with no reset still to come.
// ponytail: every exhausted limit of the account counts, scope (a model tier's own window) ignored; a window that frees
// the failing model earlier only makes the session wait longer than it had to.
export function usageResetAt(reports, provider, now) {
	const mine = (Array.isArray(reports) ? reports : []).filter((r) => r?.provider === provider);
	if (!mine.length) return null;
	let soonest = Infinity;
	for (const r of mine) {
		const out = (Array.isArray(r.limits) ? r.limits : []).filter((l) => l?.status === "exhausted" || l?.amount?.remainingFraction <= 0);
		const times = out.map((l) => l.window?.resetsAt);
		if (!out.length || !times.every((t) => Number.isFinite(t) && t > now)) return null;
		soonest = Math.min(soonest, Math.max(...times));
	}
	return soonest;
}

// What the loop's watch alerts about a reported state: approval while a tool waits on a person; stuck after 15
// min with no activity, unless the main agent's tool runs (it reports nothing until it ends; a subagent's events
// are activity), which gets 45 min. A question (ask) waits on you and the block says so: no alert. A session omp
// is retrying (its provider rate-limits it or is down) is never stuck: after 15 min of retrying it's a provider
// alert naming the model and error, since nothing done in its tab helps. why finishes "<id> (<title>) …". null:
// nothing to alert. An alert names the tool, never a bash command's text: alerts go to feed.jsonl (kept) and the
// notify hook (off the machine), and a command line can carry a token.
export function sessionAlert(r, now) {
	if (usageLimitOf(r) !== null) return null; // waiting for the provider's limit to reset, which the block says: nothing to do in its tab
	if (r?.state === "waiting_approval") return { kind: "approval", why: `is waiting for you to approve ${r.tool?.name ?? "something"} in its tab` };
	if (r?.state === "retrying") return now - Date.parse(r.since) >= 15 * 60_000 ? { kind: "provider", why: `has been retrying ${retryLabel(r.retry)} for ${ranFor(r.since, now)}: its model provider is failing, not the agent` } : null;
	if (!r || r.state === "waiting_input" || !(now - Date.parse(r.activity) >= 15 * 60_000)) return null;
	if (!r.tool) return { kind: "stuck", why: `has shown no activity for ${ranFor(r.activity, now)}: it looks stuck` };
	return now - Date.parse(r.tool.since) >= 45 * 60_000 ? { kind: "stuck", why: `has run ${r.tool.name} for ${ranFor(r.tool.since, now)}: it looks stuck` } : null;
}

// The block's activity for a reported state: "running bun test · 4 min", "waiting for approval", "idle",
// "retrying stub/m1 (429 rate limited) · 3 min".
export function reportedText(r, now) {
	if (r.state === "waiting_approval") return "waiting for approval";
	if (r.state === "waiting_input") return "waiting for an answer";
	if (usageLimitOf(r) !== null) return usageLimitText(usageLimitOf(r));
	if (r.state === "retrying") return `retrying ${retryLabel(r.retry)} · ${ranFor(r.since, now)}`;
	return r.tool ? `running ${toolLabel(r.tool)} · ${ranFor(r.tool.since, now)}` : r.state;
}
