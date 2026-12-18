// Admission: which issues the loop claims next, what holds one back, and what parallel work would collide.
import { isObject } from "../config/load.ts";
import type { Config } from "../config/load.ts";
import { discrepancyOf } from "../issues/criteria.ts";
import { closable, verificationRequired } from "../issues/verification.ts";
import { classify, edgeName, kindWhy } from "../issues/kind.ts";
import { issueStatus, sourceWhy, waitsOnYou } from "../issues/status.ts";
import type { KataIssue } from "../issues/status.ts";
import { budgetReason, readBudgets } from "./budget.ts";
import { applyClears } from "./counters.ts";
import type { Counters } from "./counters.ts";
import { guardedFiles, guardedSpecs } from "../publish/guarded.ts";
import { publishedWork } from "../publish/published.ts";
import { issueChain, rootPlans } from "../publish/plan.ts";
import { lockProbe, lockState } from "../runtime/platform.ts";
import type { platformFeatures } from "../runtime/platform.ts";
import { localTime } from "../runtime/time.ts";
import { readReported, retryLabel, usageLimitOf } from "../status/reported.ts";
import type { Gate, Checks } from "./main-check.ts";
import { isQueueAnswer } from "./next.ts";
import type { Pick as QueuePick, QueueAnswer } from "./next.ts";
import type { RunRecord } from "./records.ts";
import type { Router } from "./routing.ts";
import { messageOf } from "./types.ts";
import type { KataDo, LoopTime, Paint, Role, Run, Must, Say, ShowIssue } from "./types.ts";
import type { makeLandings } from "./landings.ts";
import type { makeJudge } from "../integrations/omp.ts";
import { createHash } from "node:crypto";

// What a launch's record starts with: its model (null: omp's default), and for a routed one its tier.
export interface LaunchPlan { model: string | null | undefined; tier?: string; tierP?: number | null; preset?: string | null; scope?: string }
// An issue that would collide with work in flight.
export interface Clash { with: string; why: string; title?: string; withTitle?: string }
interface ClashEntry { id: string; title?: string | null }
// What admission reads of a Run (src/loop/scopes.ts): its issue, kind and workers, and the models it names.
export interface AdmissionScope { id: string; issue: string; kind: string; members?: string[]; workers?: number | null; models?: Partial<Record<string, string | null>> | null }
type Judge = NonNullable<ReturnType<typeof makeJudge>>;
// The routing judge's view of an issue (routeState).
type ShownIssue = Awaited<ReturnType<ShowIssue>>;
const CLASH_QUESTION = "Two coding agents would build these two pieces of work at the same time on separate branches of one codebase. Would they likely edit the same source files, shared UI components, or database migrations, so their branches conflict?";
// An issue as the collision judge sees it: kata's show and the files its branch changes so far.
export interface Described { shown: ShownIssue; files: string[] }
// Everything a pair's judgment stands on (a: the work in progress, b: the work that would start): both issues' text,
// their children but Tasks (a plan's steps change as the agent works and are no part of what the work is), their kata
// links, the files their branches change, and the judging policy (the question and the judge's model). A change to any
// is a new key, so a kept score never outlives what it was judged on.
const planWork = (shown: ShownIssue) => shown.children.filter((c) => classify(c, { parent: shown.issue.short_id }).kind !== "task");
export function clashKey(a: Described, b: Described, judgeModel: string | null | undefined): string {
	const inputs = ({ shown, files }: Described) => [shown.issue.title ?? "", shown.issue.body ?? "",
		planWork(shown).map((c) => [c.short_id ?? "", c.title ?? "", c.body ?? "", c.status ?? ""]),
		shown.links.map((l) => JSON.stringify([l.type ?? "", l.from.short_id ?? "", l.to.short_id ?? ""])).sort(), files];
	return createHash("sha256").update(JSON.stringify([CLASH_QUESTION, judgeModel ?? null, inputs(a), inputs(b)])).digest("hex");
}

export interface AdmissionDeps {
	config: Config;
	env: NodeJS.ProcessEnv;
	platform: NodeJS.Platform;
	features: ReturnType<typeof platformFeatures>;
	statusDir: string;
	logFile: string;
	counters: Counters;
	checks: Checks;
	landings: ReturnType<typeof makeLandings>;
	running: Map<string, RunRecord>;
	models: Record<string, string | null | undefined>;
	presets: Record<string, string | null | undefined>;
	routeFor: Record<string, string>;
	pinned: string[];
	routed: string[];
	router: Router | null;
	judge: Judge;
	slots(): number;
	occupied(): number;
	ids(): string[];
	runIssues?(): string[];
	time: LoopTime;
	run: Run;
	must: Must;
	kataDo: KataDo;
	escalate(id: string, message: string, opts?: { before?: string | null; cause?: string | null; returned?: string | null }): Promise<unknown>;
	showIssue: ShowIssue;
	next(...args: string[]): Promise<string>;
	worktree(id: string): Promise<string>;
	submittedHead(branch: unknown): Promise<unknown>;
	adoptMerging(id: string, shown: ShownIssue, sub: unknown): Promise<unknown>;
	followPulls(): Promise<unknown>;
	checkLandings(): Promise<unknown>;
	reserve(role: Role, id: string, plan: LaunchPlan): Promise<RunRecord | null>;
	unreserve(rec: RunRecord): Promise<unknown>;
	launch(rec: RunRecord): Promise<boolean | "keep">;
	say: Say;
	clock: () => string;
	red: Paint;
	yellow: Paint;
	green: Paint;
	blue: Paint;
	dim: Paint;
	bold: Paint;
	draining(): boolean;
	checkPause(): boolean;
	windowWait(): boolean;
	stopping(): boolean;
}


// The only way a session starts. d: { slots(), occupied(), busy() -> ids, draining(), stopping()?, gate() -> null | {only} | {block},
//   nextIssue({exclude, only}) -> "role id" | "" (read-only: nothing is claimed),
//   clash(role, id), onClash(id, clash), allowed(role, id) -> false | plan (what the record starts with: its model),
//   reserve(role, id, plan) -> record | null (saves a "claiming" record with its token, then claims; null: someone else got it),
//   unreserve(rec) (releases the claim, then drops the record; keeps a blocked record if the release fails),
//   onSkip(id, error), launch(rec) -> true | false | "keep" }
// clash and allowed decide before anything is claimed, so an issue that waits (a clash, a budget, a limit, a failing
// provider) is never claimed, labelled and released again: the claim settles only who gets the issue.
// clash, allowed or reserve throwing skips just that issue for the rest of the pass (onSkip says why); launch throwing
// still rejects the fill.
// false: nothing started. "keep": a blocked record holds the claim. Drain is rechecked after each await; a claim not
// launched is always released through unreserve. stopping (--stop --now asked) ends the pass before any new pick, as
// drain does, but a claim already made still launches: the loop exits once it is recorded.
export interface FillDeps<Rec, Plan> {
	slots(): number;
	occupied(): number;
	busy(): string[];
	draining(): boolean;
	stopping?(): boolean;
	gate?(): Gate;
	nextIssue(o: { exclude: string[]; only: string }): Promise<string>;
	clash(role: Role, id: string): Promise<Clash | null> | Clash | null;
	onClash(id: string, clash: Clash): void;
	onSkip(id: string, e: unknown): void;
	allowed(role: Role, id: string): Promise<Plan | false> | Plan | false;
	reserve(role: Role, id: string, plan: Plan): Promise<Rec | null> | Rec | null;
	unreserve(rec: Rec): unknown;
	launch(rec: Rec): Promise<boolean | "keep"> | boolean | "keep";
}

export function parseNext(out: string): [Role, string] | null {
	if (!out) return null;
	const m = /^(generator|evaluator) ([a-z0-9]+)$/.exec(out.trim()); // the id names a worktree dir: never "..", "/" or "-"
	if (!m) throw new Error(`roundhouse next printed "${out}"`);
	return [m[1] === "evaluator" ? "evaluator" : "generator", m[2]!];
}

export function makeFill<Rec, Plan>(d: FillDeps<Rec, Plan>): () => Promise<void> {
	let running: Promise<void> | null = null, again = false;
	async function pass() {
		const later = new Set<string>(), halt = () => d.draining() || d.stopping?.();
		while (!halt() && d.occupied() < d.slots()) {
			const gate = d.gate?.() ?? null;
			if (gate?.block) return;
			const next = parseNext(await d.nextIssue({ exclude: [...d.busy(), ...later], only: gate?.only ?? "" }));
			if (!next) return;
			const [role, id] = next;
			if (halt()) return; // nothing is claimed yet
			// A throw from this issue's admission (a failed show, a refused label, an unexpected claim output) skips only it
			// for this pass; reserve settles or blocks its own claim.
			let plan: Plan | false;
			try {
				const clash = role === "generator" ? await d.clash(role, id) : null;
				if (halt()) return;
				if (clash) { later.add(id); d.onClash(id, clash); continue; }
				plan = await d.allowed(role, id);
			} catch (e) { later.add(id); d.onSkip(id, e); continue; }
			if (!plan) { later.add(id); continue; }
			if (halt()) return;
			// The run's token is on disk before the claim; reserve removes it unless the claim holds.
			let rec: Rec | null;
			try { rec = await d.reserve(role, id, plan); } catch (e) { later.add(id); d.onSkip(id, e); continue; }
			if (!rec) { later.add(id); continue; } // someone else got it
			let outcome: boolean | "keep" = false;
			try {
				if (d.draining()) return;
				outcome = await d.launch(rec);
				if (outcome === false) return;
			} finally {
				if (outcome === false) await d.unreserve(rec);
			}
		}
	}
	return function fill() {
		if (running) { again = true; return running; }
		running = (async () => {
			try { do { again = false; await pass(); } while (again); } finally { running = null; }
		})();
		return running;
	};
}

// A capacity boost proposes at most this many extra workers at once (each clash it checks may ask the model).
export const MAX_BOOST = 8;

// What more workers would start now, as a fill with no slot limit would take them, claiming, labelling, recording and
// holding nothing: the one projection a capacity boost previews (the loop's board `boost`, roundhouse --boost, both
// blocks' Add N slots). Its checks are the fill's in read-only form. p: { picks: [{ role, id, title }] in the
// scheduler's order (next --queue's ready), busy: ids no pick takes (claims, Runs, holds, landings), gate (checks.gate),
// limit(role, id) -> why | null (a budget, a retry limit, a failing provider), clash(id, against) -> { with, why } |
// null (against: [{ id, title }], the generators running and those proposed before it, so two proposed picks that
// collide never both start), running: [{ id, title }] (the generators running now), max: at most this many starts }.
// Returns { starts: [{ role, id, title }], waits: [{ id, title, why, with? }] }: what would launch, and the picks that
// would still wait and why.
export interface ProjectedWait { id: string; title: string | null; why: string; with?: string }
export interface Projection { starts: { role: Role; id: string; title: string | null }[]; waits: ProjectedWait[] }
export interface ProjectInput {
	picks: QueuePick[];
	busy?: string[];
	gate?: Gate;
	limit?: (role: Role, id: string) => string | null | Promise<string | null>;
	clash: (id: string, against: ClashEntry[]) => Promise<Clash | null>;
	running?: ClashEntry[];
	max?: number;
}
export async function projectAdmission({ picks, busy = [], gate = null, limit = () => null, clash, running = [], max = Infinity }: ProjectInput): Promise<Projection> {
	const starts: Projection["starts"] = [], waits: ProjectedWait[] = [], taken = new Set(busy);
	if (gate?.block) return { starts, waits };
	for (const p of picks) {
		if (starts.length >= max) break;
		if (taken.has(p.id) || (gate?.only && gate.only !== p.id)) continue;
		let why: string | null | undefined, c: Clash | null = null;
		try {
			why = await limit(p.role, p.id);
			if (!why && p.role === "generator") c = await clash(p.id, [...running, ...starts.filter((s) => s.role === "generator")]);
		} catch (e) { why = `admission failed: ${messageOf(e)}`; } // the fill skips it the same way
		if (why || c) { waits.push({ id: p.id, title: p.title, why: why || c?.why || "", ...(c && { with: c.with }) }); continue; }
		starts.push({ role: p.role, id: p.id, title: p.title });
	}
	return { starts, waits };
}

// roundhouse --dry-run: why an open issue (a kata list entry) wouldn't launch now, first reason wins.
// c: { open: list entries (to name blockers), ready: Set of ids kata ready lists, gate, limit(role, id) -> why | null, paused, slots, inUse,
//   merging?: Map id -> what its pull request is (the loop follows it: no slot, no session), children?: Map of a source issue's id -> its children }
// A not-ready issue with no open blocker and no someday flag says "blocked", the word roundhouse next --queue uses (src/loop/next.ts).
export interface SkipContext {
	open: KataIssue[];
	ready: Set<string | undefined>;
	gate: Gate;
	limit(role: Role, id: string): string | null;
	paused: boolean;
	slots: number;
	inUse: number;
	merging?: Map<string, string>;
	children?: Map<string, { status?: unknown }[]>;
}
export function skipReason(issue: KataIssue, c: SkipContext): string {
	const id = issue.short_id ?? "", has = (l: string) => (issue.labels ?? []).includes(l), s = issueStatus(issue), claim = s === "building" || s === "reviewing";
	const kind = kindWhy(issue);
	if (kind) return kind;
	if (issue.owner) return `owned by ${issue.owner}${claim ? ` (${s})` : ""}`;
	if (claim) return `${s} with no owner`;
	if (s === "blocked") return "blocked: waiting on you";
	if (waitsOnYou(issue) && !has("source")) return "waiting on you";
	if (has("source")) return sourceWhy(c.children?.get(id));
	if (s === "approved") return `approved: ${c.merging?.get(id) ?? "its pull request has no submitted record"}; the loop follows it each round, in no slot`;
	if (s === "triage") return "waiting for intake";
	if (!c.ready.has(id)) {
		const by = c.open.filter((o) => Array.isArray(o.blocks) && o.blocks.some((b: unknown) => isObject(b) && b.short_id === id)).map((o) => edgeName(o.short_id ?? "", o));
		return `not ready: ${by.length ? `blocked by ${by.join(", ")}` : issue.metadata?.someday ? "someday" : "blocked"}`;
	}
	if (c.gate?.block) return "main fails the check and its repair issue isn't filed yet";
	if (c.gate?.only && c.gate.only !== id) return `main fails the check: only its repair issue ${c.gate.only} is admitted`;
	const why = c.limit(s === "review" ? "evaluator" : "generator", id);
	if (why) return why;
	if (c.paused) return "the running loop is paused (roundhouse --resume resumes it)";
	return `no free slot (${c.slots} slot${c.slots === 1 ? "" : "s"}, ${c.inUse} in use)`;
}

// Deterministic: linked or shared files; then the model's score when it answered; without it, no
// file evidence on either side, or the same top-level area, waits.
export function clashReason({ linked, mineFiles, theirFiles, score = null, threshold = 0.4 }: { linked: boolean; mineFiles: string[]; theirFiles: string[]; score?: number | null; threshold?: number }): string | null {
	if (linked) return "linked in kata";
	const both = mineFiles.filter((f) => theirFiles.includes(f));
	if (both.length) return `both change ${both.slice(0, 3).join(", ")}${both.length > 3 ? "…" : ""}`;
	if (score != null) return score >= threshold ? `the model expects overlap (${score.toFixed(2)})` : null;
	if (!mineFiles.length || !theirFiles.length) return "no changed files to compare and the model didn't answer";
	const area = (f: string) => f.split("/").slice(0, -1).slice(0, 2).join("/") || f; // its directory, at most two levels; a root file is its own area
	const mine = new Set(mineFiles.map(area)), shared = [...new Set(theirFiles.map(area))].filter((a) => mine.has(a));
	return shared.length ? `same area ${shared[0]} and the model didn't answer` : null;
}

// Whose claim is this? roundhouse next --claim stamps work.run with a fresh token. A record may touch an
// issue's claim and lane labels only while the token still matches (a record with no token matches
// only an issue with none), so a replayed finalization never disturbs a newer worker, even the same actor.
export function claimState(shown: { issue: KataIssue }, role: string, token: string | null | undefined): "other-run" | "other-owner" | "ours" {
	const run = shown.issue.metadata?.["work.run"] ?? null;
	if (run !== (token ?? null)) return "other-run";
	const owner = shown.issue.owner ?? null;
	return owner && owner !== role ? "other-owner" : "ours";
}

// The loop's admission (src/loop/loop.ts): what each fill (makeFill) may claim and launch. makeAdmission(deps) is called
// once by the loop, which passes the state and effects it uses: config, env, platform, features (platformFeatures: the
// screen-lock probe), statusDir, logFile, counters, checks, landings, running, models, presets, the route (routeFor,
// pinned, routed, router) and judge; slots(), occupied() and ids() (the slots and the runs holding or held for them);
// time; the commands (run, must, kataDo, escalate, showIssue, next) and the parts it calls (worktree, submittedHead,
// adoptMerging, followPulls, checkLandings); the runs' reserve, unreserve and launch; the feed (say, clock and the
// colours); draining(), checkPause(), windowWait() and stopping() (--stop --now asked). The clashes, the queue, the
// launches held for a failing provider and the screen's lock state are its own. It returns fill, refreshQueue(seen),
// releaseHolds, checkLock, lockNow, lockHeld(), queue(), clashes (the latest fill's waits, read-only to the loop but
// cleared by it before each fill), held() (the issues held for a failing provider) and project() (projectAdmission on
// the loop's state now: what more workers would start, the capacity boost's preview).
// The Runs (src/loop/scopes.ts): runIssues() is their issues and members, which the loop's own fill never picks, and
// fillScope(scope, work) admits one Run's work on its own (in none of the loop's slots: an issue Run one session at a time,
// an epic Run up to its workers) through the same checks, claim and launch, on the Run's models (a role with none: the
// loop's, routed as usual). work: an epic Run's issues a session builds, as its round read them (src/loop/scopes.ts
// membership); each is read again just before its claim, and one no longer under the Run's parent is skipped.
export function makeAdmission({ config, env, platform, features, statusDir, logFile, counters, checks, landings, running, models, presets, routeFor, pinned, routed, router, judge,
	slots, occupied, ids, runIssues = () => [], time, run, must, kataDo, escalate, showIssue, next, worktree, submittedHead, adoptMerging, followPulls, checkLandings, reserve, unreserve, launch,
	say, clock, red, yellow, green, blue, dim, bold, draining, checkPause, windowWait, stopping }: AdmissionDeps) {
	let lockHeld = false;
	const toldClash = new Set<string>(), clashScores = new Map<string, number>(), clashes = new Map<string, Clash>(); // clashes: id -> {with, why, title, withTitle} from the latest fill; clashScores: clashKey -> the model's overlap score
	const toldSkip = new Map<string, string>(); // id -> the admission failure the feed last reported for it, so one that repeats each pass is said once
	// What the loop would pick next, in order (next --queue: the order its picks come in), after each fill, for
	// board.json's queue and the block's Queue column. null until read, or when the last read failed (said once per run of failures).
	// queueSeen: the admission's key (see admit) the last good read followed; the same key means kata has shown no change since.
	let queue: QueueAnswer | null = null, queueFailed = false, queueSeen: string | null = null;
	async function refreshQueue(seen: string | null) {
		if (seen && seen === queueSeen && queue) return;
		try {
			const answer: unknown = JSON.parse(await next("--queue")); // roundhouse next --queue's own output (src/loop/next.ts)
			if (!isQueueAnswer(answer)) throw new Error("roundhouse next --queue printed no queue");
			queue = answer;
			queueFailed = false;
			queueSeen = seen;
		} catch (e) {
			if (!queueFailed) say(red(`${clock()}  queue: ${messageOf(e)}`));
			queue = null;
			queueFailed = true;
		}
	}
	async function branchFiles(branch: unknown): Promise<string[]> {
		if (typeof branch !== "string" || !branch || (await run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code) return [];
		return (await must(["git", "diff", "--name-only", `main...${branch}`])).split("\n").filter((f) => f && !f.startsWith("docs/"));
	}
	async function describe(id: string): Promise<Described> {
		const shown = await showIssue(id);
		return { shown, files: await branchFiles(shown.issue.metadata?.["work.branch"]) };
	}
	const clashWork = ({ shown, files }: Described) => ({ title: shown.issue.title, entries: planWork(shown).map((c) => c.title), "files changed so far": files });
	// Whether id would collide with any of others ([{ id, title }]: work running or about to), the first that does. The
	// deterministic evidence (a kata link, shared files) is read every time, so a new link or file counts at once. The
	// model's score is kept by everything it was judged on (clashKey) and reused by the fill, a boost's preview and its
	// confirmation alike: no age ends it, only a change to one of those inputs. preview (a capacity offer, never a claim):
	// work whose safety the model hasn't established waits instead of falling back, and a judge whose provider is failing
	// isn't asked.
	async function clashAgainst(id: string, others: ClashEntry[], { preview = false } = {}): Promise<Clash | null> {
		const them = others.filter((t) => t.id !== id);
		if (!them.length) return null;
		const mine = await describe(id);
		for (const t of them) {
			const theirs = await describe(t.id);
			const linked = mine.shown.links.some((l) => [l.from.short_id, l.to.short_id].includes(t.id));
			let score: number | null = null;
			if (!linked && !mine.files.some((f) => theirs.files.includes(f))) {
				const key = clashKey(theirs, mine, models.judge), hit = clashScores.get(key);
				if (hit !== undefined) score = hit;
				else if (!(preview && failingOn(models.judge))) {
					const a = await judge({ "work A (in progress)": clashWork(theirs), "work B": clashWork(mine) }, { overlap: CLASH_QUESTION });
					score = typeof a?.overlap === "number" ? a.overlap : null;
					if (score !== null) { // a fallback answer isn't kept: the model may answer next time
						clashScores.set(key, score);
						if (clashScores.size > 1000) for (const old of clashScores.keys()) { clashScores.delete(old); break; }
					}
				}
			}
			const why = clashReason({ linked, mineFiles: mine.files, theirFiles: theirs.files, score });
			const unjudged = preview && score === null && !why ? "the model hasn't judged its overlap" : null;
			if (why || unjudged) return { with: t.id, why: why ?? unjudged ?? "", title: mine.shown.issue.title, withTitle: t.title ?? theirs.shown.issue.title };
		}
		return null;
	}
	const clash = (_role: Role, id: string) => clashAgainst(id, [...running.values()].filter((t) => t.role === "generator"));
	// An issue for review whose work.branch main already contains and that roundhouse merge published from that
	// branch (published/<sha>.json) has nothing left for an evaluator to check: another one would only re-verify
	// code on main. It's finalized here instead: closed when every acceptance entry is, else held (blocked) naming
	// the open ones. An issue with verification records whose stored pass still holds for what was published (the
	// commit, or the one the train rebased it from: src/issues/verification.ts) gets the Criteria it vouches for closed
	// first, with the publication as evidence: a session that published and died before closing them is recovered
	// here, never by publishing again, and a closure that fails part way is finished on the next try. One whose branch
	// head roundhouse merge submitted as a pull request goes to merging instead (followPulls). Returns whether it was
	// settled (the claim then goes back through unreserve).
	async function settlePublished(id: string) {
		const shown = await showIssue(id);
		const meta = shown.issue.metadata?.["work.branch"], branch = typeof meta === "string" ? meta : "";
		const pub = await publishedWork(statusDir, branch, run);
		if (!pub) {
			const sub = await submittedHead(branch);
			if (!sub) return false;
			await adoptMerging(id, shown, sub);
			void followPulls();
			return true;
		}
		const { was } = pub;
		let stale = "";
		if (verificationRequired(shown)) {
			const vouched = closable(shown, [pub.verified, pub.sha]);
			if ("problems" in vouched) stale = `; its verification doesn't vouch for it: ${vouched.problems.join("; ")}`;
			else for (const cid of vouched.ids) await kataDo(["close", cid, "--done", "--commit", pub.sha, "-m", `roundhouse: the evaluator's pass verified this at ${pub.verified.slice(0, 12)}, and ${was}.`], "roundhouse");
		}
		// kata closes no issue with an open child, so every open one holds it; a Task (or malformed record) is named as a step
		// of the plan, never as acceptance
		const after = stale || !verificationRequired(shown) ? shown : await showIssue(id);
		const open = after.children.filter((c) => c.status !== "closed"), step = (c: KataIssue) => ["task", "malformed"].includes(classify(c, { parent: id }).kind);
		const crit = open.filter((c) => !step(c)), rest = open.filter(step);
		if (open.length) {
			const held = [crit.length ? `acceptance ${crit.map((c) => c.short_id).join(", ")}` : "", rest.length ? `plan step ${rest.map((c) => c.short_id).join(", ")}` : ""];
			const why = `${was}, but ${held.filter(Boolean).join(" and ")} ${open.length === 1 ? "is" : "are"} still open${stale}`;
			await escalate(id, `roundhouse: ${why}. No evaluator is launched to re-verify a commit main already has. Close what is met and then the issue, or reply with what is missing: it goes back to the generator.`, { before: "rejected", returned: "review" });
			say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${why}: needs you`);
		} else {
			await kataDo(["close", id, "--done", "--commit", pub.sha, "-m", `roundhouse: ${was} and every acceptance entry is closed, so it's closed instead of launching another evaluator.`], "roundhouse");
			if (landings.add(id, pub.sha)) void checkLandings();
			say(`${clock()}  ${green("✓")} ${bold(id)}  ${was}: closed without another evaluator`);
		}
		return true;
	}

	// The generator and the evaluator share a worktree, and what the evaluator loads from it (omp extensions and
	// commands, context files, skills, MCP servers) and what its merge trusts (.roundhouse/config.json) must not be the
	// generator's to write: a branch that changes them (GUARDED, any case), or leaves untracked or ignored files under
	// them, gets no evaluator, only a human who reads them.
	async function guardEvaluator(id: string) {
		const branch = (await showIssue(id)).issue.metadata?.["work.branch"];
		let wt: string;
		try { wt = await worktree(id); } catch { return true; } // launch reports a worktree it can't open
		const has = branch && !(await run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code;
		// worktree() removes an earlier roundhouse's kata link; any other path under .omp (one main tracks, edited here, too) is guarded.
		const files = guardedFiles(
			has ? await must(["git", "diff", "--name-only", `main...${branch}`, "--", ...guardedSpecs()]) : "",
			await must(["git", "status", "--porcelain", "--ignored", "--untracked-files=all", "--", ...guardedSpecs()], { cwd: wt }));
		if (!files.length) return true;
		const list = files.join(", ");
		await escalate(id, `roundhouse: ${branch ?? "the worktree"} changes ${list}. A session that builds the work must not decide what the evaluator loads, follows or trusts, so no evaluator is launched. Read those changes: if they're intended, merge them by hand, or remove them from the branch; then reply and it goes back for review.`, { cause: "approval" });
		say(`${clock()}  ${yellow("⚑")} ${bold(id)}  changes ${list}: no evaluator, needs you`);
		return false;
	}
	// A checklist written into the description after intake (discrepancyOf) is no requirement and never merged into them:
	// no evaluator reviews against requirements a person may have meant to change. Held for you; reply once it's resolved.
	async function guardRequirements(id: string) {
		const why = discrepancyOf((await showIssue(id)).issue);
		if (!why) return true;
		await escalate(id, `roundhouse: ${why}. No evaluator is launched until it's resolved; then reply and it goes back for review.`, { cause: "question" });
		say(`${clock()}  ${yellow("⚑")} ${bold(id)}  its description has a checklist intake never imported: no evaluator, needs you`);
		return false;
	}
	async function allowed(role: Role, id: string, scope: AdmissionScope | null = null): Promise<LaunchPlan | false> {
		if (role === "evaluator" && (await settlePublished(id))) return false;
		if (role === "evaluator" && !(await guardEvaluator(id))) return false;
		if (role === "evaluator" && !(await guardRequirements(id))) return false;
		const over = budgetReason(config.budget, logFile, id, readBudgets(statusDir)[id]);
		if (over) {
			await escalate(id, `roundhouse: ${over}, so it isn't launched again; to let it go on, reply with \`roundhouse reply ${id} --budget <usd>\` (more than it has spent), which raises the limit for this issue alone with no restart.`, { cause: "budget" });
			say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${over}: needs you`);
			return false;
		}
		applyClears(statusDir, counters); // a reply from another terminal clears the counters before they're read
		const why = counters.blockedReason(role, id);
		if (why && !counters.state.escalated[id]) {
			await escalate(id, `roundhouse: ${why}, so it isn't launched again; read their comments, then reply with what to do next and it runs again.`, { cause: "retry_limit" });
			counters.escalated(id);
			say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${why}: needs you`);
			return false;
		}
		if (why) { // the hold came off some other way (kata itself, by hand): that's the answer
			counters.clearIssue(id);
			say(`${clock()}  ${blue("↩")} ${bold(id)}  ${dim("its hold came off: its retry counters start again")}`);
		}
		return plan(role, id, scope);
	}
	// The model a launch runs, known before the claim, so a launch onto a failing provider waits unclaimed (hold) and
	// opens nothing. Returns the record's starting fields ({ model, tier, tierP, scope? }), or false while it's held. A Run's
	// model for the role, when it names one, is the model: no route.
	async function plan(role: Role, id: string, scope: AdmissionScope | null = null): Promise<LaunchPlan | false> {
		let p: LaunchPlan = { model: models[role] }; // unrouted; null: omp's own default
		if (scope?.models?.[role]) p = { model: scope.models[role] };
		else if (pinned.includes(role)) { const tiers: Record<string, string> = config.route?.tiers ?? {}; p = { tier: routeFor[role], model: tiers[routeFor[role] ?? ""] }; } // no judgment, no raise
		else if (router && routed.includes(role)) {
			const shown = await showIssue(id);
			if (draining() || checkPause()) return false; // a judgment for a launch that won't happen is spend for nothing
			// Each evaluation that sent the issue back, and each session of this role in a row that left it unchanged, raises the judged tier one step.
			const raise = (counters.state.rounds[id] ?? 0) + (counters.state.noProgress[`${role} ${id}`] ?? 0);
			const routing = await router(await routeState(role, shown, shown.issue.metadata?.["work.branch"]), raise);
			if (routing) p = { model: routing.model, tier: routing.tier, tierP: routing.tierP };
		}
		const by = failingOn(p.model);
		if (by) { hold({ id, model: p.model }, by); return false; }
		return { ...p, preset: presets[role], ...(scope && { scope: scope.id }) }; // a route picks the model, never the preset
	}
	// A running session omp reports retrying (omp/extensions/roundhouse.ts: its provider rate-limits it or is down) or stopped at its
	// provider's usage limit (waiting for the reset) holds every launch that would run the same selector (null: omp's
	// default), since it would only fail the same way: holds maps selector -> { by: that session's issue, ids: issues held },
	// kept out of the picks while the hold lasts. The feed says so once when it starts and once when that selector has no
	// such session left (releaseHolds, from each admission and the watch); a usage limit's hold lasts until its session
	// works again, which it does on its own once the limit resets (watch).
	const holds = new Map<string | null, { by: string; ids: Set<string> }>();
	const selector = (model: string | null | undefined) => model ?? "omp's default model";
	const failingOn = (model: string | null | undefined) => [...running.values()].find((t) => {
		if (t.state !== "running" || (t.model ?? null) !== (model ?? null)) return false;
		const r = readReported(t.stateFile);
		return r?.state === "retrying" || usageLimitOf(r) !== null;
	}) ?? null;
	function hold(rec: { id: string; model?: string | null }, by: RunRecord) {
		const key = rec.model ?? null;
		if (!holds.has(key)) {
			holds.set(key, { by: by.id, ids: new Set() });
			const r = readReported(by.stateFile), limit = usageLimitOf(r);
			say(yellow(`${clock()}  ⏸ launches on ${selector(key)} wait: ${by.id} ${limit !== null ? `hit its provider's usage limit, which resets at ${localTime(limit)}. They resume once it continues` : `is retrying ${retryLabel(r?.retry)}, so its provider is failing. They resume once it works again`}.`));
		}
		holds.get(key)?.ids.add(rec.id);
	}
	function releaseHolds() {
		let released = false;
		for (const [key, h] of holds) if (!failingOn(key)) {
			holds.delete(key);
			released = true;
			say(green(`${clock()}  ▶ ${h.by} works again (or ended): launches on ${selector(key)} resume${h.ids.size ? ` (${[...h.ids].join(", ")})` : ""}`));
		}
		return released;
	}
	// What the routing judge sees: the issue, the evaluations that sent it back, and for an evaluator the branch's
	// diff summary (from the main checkout: the branch is the same ref there). ponytail: body and diff are cut at fixed lengths; summarize them if long issues route badly.
	async function routeState(role: Role, shown: ShownIssue, branch: unknown) {
		const i = shown.issue;
		const diff = role === "evaluator" && typeof branch === "string" && branch ? (await run(["git", "diff", "--stat", `main...${branch}`])).out.slice(0, 4000) : undefined;
		return { role, title: i.title, body: String(i.body ?? "").slice(0, 8000), status: issueStatus(shown), labels: shown.labels.map((l) => l.label), priority: i.priority ?? null, rounds: counters.state.rounds[i.short_id ?? ""] ?? 0, ...(diff !== undefined ? { diff } : {}) };
	}
	// config.holdWhenLocked: a locked screen admits nothing (fill's draining) until a fill sees it unlocked; running sessions are left alone.
	// A lock probe that can't be read is unknown (null), never unlocked: the feed says so once, and once more when it reads again.
	let lockReadable = true;
	async function lockNow() {
		const r = await run(lockProbe(platform, env)), state = lockState(platform, r);
		if ((state !== null) !== lockReadable) {
			lockReadable = state !== null;
			say(lockReadable ? green(`${clock()}  The screen's lock state can be read again.`)
				: yellow(`${clock()}  Can't read the screen's lock state (${features.screenLock.tool} ${r.code ? `exited ${r.code}` : "said nothing usable"}): ${config.holdWhenLocked ? "launching as if it were unlocked" : "no locked-screen alert"} until it can be read.`));
		}
		return state;
	}
	async function checkLock() {
		if (!config.holdWhenLocked) return;
		const state = await lockNow(), locked = state === "locked";
		if (state === null && lockHeld) lockHeld = false; // the unreadable line said why it launches again
		if (state === null || locked === lockHeld) return;
		lockHeld = locked;
		say(locked ? yellow(`${clock()}  ⏸ Held: screen locked. No new sessions until it's unlocked (holdWhenLocked).`) : green(`${clock()}  ▶ Screen unlocked: launching again`));
	}
	// What every fill shares, the loop's and each Run's: what's held, the drain, the checks before a claim, the claim and the launch.
	const shared = {
		// a tied issue waits for its landing's check, not to build on the old plan; an epic root is never built (its issues are)
		busy: () => [...ids(), ...[...holds.values()].flatMap((h) => [...h.ids]), ...landings.pending().flatMap((l) => (isObject(l) && Array.isArray(l.tied) ? l.tied.filter((t: unknown): t is string => typeof t === "string") : [])), ...rootPlans(statusDir).map((r) => r.id)],
		draining: () => draining() || checkPause() || windowWait() || lockHeld, // paused, waiting for a Tern window or a locked screen (holdWhenLocked) admits nothing either
		stopping, // --stop --now: no new pick; a claim in flight still launches
		reserve,
		unreserve,
		clash,
		onClash(id: string, c: Clash) {
			const key = `${id} ${c.with}`;
			clashes.set(id, c);
			if (!toldClash.has(key)) say(`${clock()}  ${dim("⏸")} ${bold(id)}  ${dim(`waits for ${c.with}: ${c.why}`)}`);
			toldClash.add(key);
		},
		onSkip(id: string, e: unknown) {
			const why = messageOf(e);
			if (toldSkip.get(id) !== why) say(red(`${clock()}  ✗ ${bold(id)}  admission failed, skipped for now: ${why}`));
			toldSkip.set(id, why);
		},
		launch,
	};
	const fill = makeFill({
		...shared,
		slots,
		occupied,
		busy: () => [...shared.busy(), ...runIssues()], // a Run's issue is that Run's alone
		gate: () => checks.gate(),
		nextIssue: ({ exclude, only }) => next(...exclude.flatMap((id) => ["--exclude", id]), ...(only ? ["--only", only] : [])),
		allowed,
	});
	// One fill per Run, made once (each is single-flight), counted apart from the loop's slots. A failing main admits only
	// its repair issue, a Run's too: the Run waits, said once. latest: each Run's scope and work as its last round gave them.
	const scoped = new Map<string, () => Promise<void>>(), latest = new Map<string, { scope: AdmissionScope; work: string[] | null }>(), toldGate = new Set<string>(), toldLeft = new Set<string>();
	function fillScope(scope: AdmissionScope, work: string[] | null = null) {
		latest.set(scope.id, { scope, work });
		if (!scoped.has(scope.id)) scoped.set(scope.id, makeFill({
			...shared,
			slots: () => latest.get(scope.id)?.scope.workers ?? 1,
			occupied: () => [...running.values()].filter((r) => r.scope === scope.id).length,
			gate: () => {
				const g = checks.gate();
				if (!g || g.only === scope.issue) return null;
				if (!toldGate.has(scope.id)) say(`${clock()}  ${dim("⏸")} ${bold(scope.issue)}  ${dim(`its Run waits: main fails the check${g.only ? ` and only its repair issue ${g.only} is admitted` : ""}`)}`);
				toldGate.add(scope.id);
				return { block: true };
			},
			nextIssue: async ({ exclude }) => {
				const only = latest.get(scope.id)?.work ?? [scope.issue];
				return only.length ? next(...exclude.flatMap((id) => ["--exclude", id]), ...only.flatMap((id) => ["--only", id])) : "";
			},
			allowed: async (role, id) => {
				const s = latest.get(scope.id)?.scope ?? scope;
				if (s.kind === "epic" && !(await issueChain(showIssue, id)).some((c) => c.id === s.issue)) {
					if (!toldLeft.has(`${s.id} ${id}`)) say(`${clock()}  ${dim("⏸")} ${bold(id)}  ${dim(`is no longer under ${s.issue}: its Run doesn't take it`)}`);
					toldLeft.add(`${s.id} ${id}`);
					return false;
				}
				return allowed(role, id, s);
			},
		}));
		return scoped.get(scope.id)?.() ?? Promise.resolve();
	}
	// The capacity boost's projection (projectAdmission) on what the loop knows now: its queue as last read, what's busy
	// (its claims, holds, landings and every Run's issues), the main gate, the read-only limits (as --dry-run reads them)
	// and the fill's own clash check, judged and cached the same way (as a preview: unjudged work waits). Every input but
	// the clashes' own kept judgments is in its key (the limits are read each time: a budget, a retry limit or a failing
	// provider changes no id), and a value is reused for a minute at most; fresh (the owner's check before a boost changes
	// anything) never reuses one. Returns { starts, waits, busy (the sorted ids no pick takes) }, null before the queue is read.
	let projected: { key: string; at: number; value: Projection & { busy: string[] } } | null = null;
	async function project({ fresh = false } = {}) {
		if (!queue) return null;
		const gens = [...running.values()].filter((t) => t.role === "generator").map((t) => ({ id: t.id, title: t.title ?? null }));
		const busy = [...new Set([...shared.busy(), ...runIssues()])].sort(), gate = checks.gate();
		const limits = new Map(queue.ready.map((p): [string, string | null] => {
			let why: string | null;
			try {
				why = budgetReason(config.budget, logFile, p.id, readBudgets(statusDir)[p.id])
					?? (counters.state.escalated[p.id] ? null : counters.blockedReason(p.role, p.id))
					?? (failingOn(models[p.role]) ? `launches on ${selector(models[p.role])} wait for its failing provider` : null);
			} catch (e) { why = `admission failed: ${messageOf(e)}`; } // the fill skips it the same way
			return [`${p.role} ${p.id}`, why];
		}));
		const key = JSON.stringify([queue.ready.map((p) => [p.role, p.id, p.title]), busy, gens, gate, [...limits]]);
		if (!fresh && projected?.key === key && time.now() - projected.at < 60_000) return projected.value;
		const value = { ...await projectAdmission({ picks: queue.ready, busy, gate, limit: (role, id) => limits.get(`${role} ${id}`) ?? null, clash: (id, against) => clashAgainst(id, against, { preview: true }), running: gens, max: MAX_BOOST }), busy };
		projected = { key, at: time.now(), value };
		return value;
	}
	return { fill, fillScope, project, refreshQueue, releaseHolds, checkLock, lockNow, lockHeld: () => lockHeld, queue: () => queue, clashes, held: () => [...holds.values()].flatMap((h) => [...h.ids]) };
}
