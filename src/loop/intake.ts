// Intake (src/loop/loop.ts): before each admission pass, every open issue with no work.status gets one (triage for a new
// issue, statusMigration in src/issues/status.ts), and every new open issue is marked intake.done once and admitted (triage → ready) or held (blocked). makeIntake(deps) is
// called once by the loop, which passes the state and effects it uses: config, human (whose kata actor the user is),
// gateway (judgeType systemone's, or null), judge (model.judge, the selector the gateway's judge model is asked as), statusDir, checks (checks.json: the repair issue skips intake), time, the commands
// (kata, kataDo, must, showIssue), the feed (say, clock and its colours), and draining() and gone() as getters. It
// returns intake().
import { importCriteria } from "../issues/criteria-import.ts";
import { CHECKLIST_KEY, activeCriteria, checklistDigest, criteriaView } from "../issues/criteria.ts";
import { classify, labelsOf } from "../issues/kind.ts";
import { issueStatus, issuesOf, migrateStatuses, moveStatus, statusUnderHold } from "../issues/status.ts";
import type { KataIssue } from "../issues/status.ts";
import { pruneBudgets } from "./budget.ts";
import { CONFIG, isObject } from "../config/load.ts";
import type { Config } from "../config/load.ts";
import { failure } from "../integrations/gateway.ts";
import type { makeGateway } from "../integrations/gateway.ts";
import type { Checks } from "./main-check.ts";
import { messageOf } from "./types.ts";
import type { KataDo, Must, Paint, Say, ShowIssue } from "./types.ts";

// An open issue as kata lists it, with the id every one has.
type Row = KataIssue & { short_id: string };
const hasId = (i: KataIssue): i is Row => typeof i.short_id === "string";
export type Gateway = ReturnType<typeof makeGateway>;

// One duplicate candidate the judge may choose: kata search's issue (title and body are free text).
export interface IntakeCandidate { short_id: string; title?: unknown; body?: unknown }
interface ScoreQuestion { type: "score"; instructions: string; criteria: string[] }
// The questions of one intake request (see intakeQuestions).
export interface IntakeQuestions {
	priority?: ScoreQuestion;
	buildable: { type: "noul"; instructions: string };
	size: ScoreQuestion;
	duplicate?: { type: "choice"; instructions: string; criteria: Record<string, string> };
}
// The judge's request for one issue: its text and acceptance entries.
export interface IntakeState { title?: string; body: string; acceptance: { title?: string; body: string }[] }
// The answers readIntake reads: priority is null when the issue had one, duplicate when the judge found none.
export interface IntakeJudgement {
	priority: { value: number; p: number | null } | null;
	buildable: number;
	oversized: number;
	duplicate: { id: string; p: number | null } | null;
}
// What intake writes for one issue (see intakeOutcome).
export interface IntakeOutcome { priority: number | null; source: "judge" | "default" | null; related: string | null; ask: boolean; notes: string[]; feed: string[]; reason?: string }

export interface IntakeDeps {
	config: Config;
	human: string;
	gateway: Gateway | null;
	judge: string;
	statusDir: string;
	checks: Checks;
	time: { now(): number };
	kata: (...args: string[]) => Promise<unknown>;
	kataDo: KataDo;
	must: Must;
	showIssue: ShowIssue;
	say: Say;
	clock: () => string;
	bold: Paint;
	red: Paint;
	yellow: Paint;
	draining: () => boolean;
	gone: () => boolean;
}

export function makeIntake({ config, human, gateway, judge, statusDir, checks, time, kata, kataDo, must, showIssue, say, clock, bold, red, yellow, draining, gone }: IntakeDeps) {
	// ── intake ──────────────────────────────────────────────────────────────────────────────────
	// Before each admission pass, every open issue without intake.done goes through intake once (roundhouse next skips it
	// until then; see intakeKind, intakeQuestions and intakeOutcome in src/loop/intake.ts): with judgeType systemone, one SystemOne request
	// per issue through the gateway; without it, only a priority for an issue that has none. A failed request leaves the
	// issue for the next pass and skips this pass's other judged issues; it warns once per run of failures. An issue whose
	// author isn't trusted (you, generator, evaluator, roundhouse or config.authors) is held (blocked, waiting on you), unjudged.
	// Intake never edits a title, closes an issue or changes a priority it didn't set; its one body edit removes an imported
	// ## Acceptance checklist (src/issues/criteria-import.ts). One pass at a time: an
	// admission that finds one running admits without waiting for it. A write that fails for one issue is warned once per
	// issue and leaves it for the next pass; the others still go through.
	let intaking = false, intakeFailing = false;
	const intakeWarned = new Set<string>();
	const trusted = new Set([human, "generator", "evaluator", "roundhouse", ...config.authors]);
	// Returns what it listed (with which schedules have come due, the one change in readiness no edit makes), for
	// refreshQueue; null when another pass is running.
	async function intake(): Promise<string | null> {
		if (intaking) return null;
		intaking = true;
		try {
			const listed = await kata("list", "--status", "open", "--limit", "0");
			const rows = issuesOf(listed).filter(hasId);
			pruneBudgets(statusDir, rows.map((i) => i.short_id)); // a closed issue's own budget ends with it
			await migrateStatuses(kataDo, rows); // a new issue's first status: triage
			// The checklist baseline (CHECKLIST_KEY in src/issues/criteria.ts) of an issue admitted before intake recorded one: its
			// description as it stands is legacy text, which never holds; only a checklist that differs from it later does.
			const baselined = (i: KataIssue) => classify(i).kind === "issue" && !labelsOf(i).includes("source"); // only a deliverable has requirements
			for (const i of rows.filter((i) => i.metadata?.["intake.done"] != null && i.metadata?.[CHECKLIST_KEY] == null && baselined(i))) {
				try { await kataDo(["meta", "set", i.short_id, CHECKLIST_KEY, checklistDigest(i.body ?? "")], "roundhouse"); } catch (e) {
					if (!intakeWarned.has(i.short_id)) say(red(`${clock()}  intake ${i.short_id}: ${messageOf(e)}; its checklist baseline waits for the next pass.`));
					intakeWarned.add(i.short_id);
				}
			}
			const now = time.now(), seen = JSON.stringify([listed, rows.filter((i) => typeof i.scheduled_on === "string" && Date.parse(i.scheduled_on) <= now).map((i) => i.short_id)]);
			let judgeDown = false;
			for (const i of rows.filter((i) => i.metadata?.["intake.done"] == null)) {
				if (draining() || gone()) return seen;
				const id = i.short_id;
				try {
					const kind = intakeKind(i, checks.state.repair?.issue);
					if (kind === "wait") continue;
					if (kind === "exempt") {
						if (issueStatus(i) === "triage") await moveStatus(kataDo, id, i, "triage", "ready", { as: "roundhouse" });
						if (baselined(i)) await kataDo(["meta", "set", id, CHECKLIST_KEY, checklistDigest(i.body ?? "")], "roundhouse"); // work in flight: its text as it stands
						await kataDo(["meta", "set", id, "intake.done", "exempt"], "roundhouse"); intakeWarned.delete(id); continue;
					}
					// The description's acceptance checklist becomes Criterion records before anything judges or admits the
					// issue, judge or not. A held import leaves it blocked for you with no intake.done; a reply returns it to
					// triage, and the next pass imports again.
					const imported = await importCriteria(id, { show: showIssue, write: (args) => kataDo(args, "roundhouse") });
					if (imported.state === "held") {
						await moveStatus(kataDo, id, i, undefined, "blocked", { as: "roundhouse", before: "triage", attention: "needs-human", reason: imported.reason, cause: "question", comment: `roundhouse import: ${imported.note}` });
						intakeWarned.delete(id);
						say(`${clock()}  intake ${bold(id)}: held: ${imported.reason}`);
						continue;
					}
					const stranger = typeof i.author !== "string" || !trusted.has(i.author);
					if (judgeDown && !stranger) continue;
					let judged: IntakeJudgement | null = null;
					if (gateway && !stranger) {
						try {
							judged = await judgeIssue(i);
							intakeFailing = false;
						} catch (e) {
							if (!intakeFailing) say(yellow(`${clock()}  The intake judge ${judge} failed on ${id} (${messageOf(e)}); new issues wait for intake until it answers.`));
							intakeFailing = judgeDown = true;
							continue;
						}
					}
					const o = intakeOutcome(i, judged, config.intake.defaultPriority, stranger);
					if (imported.state === "imported") {
						const n = imported.created.length + imported.reused.length;
						o.notes.unshift(`Imported the description's ## Acceptance checklist as ${n} acceptance ${n === 1 ? "criterion" : "criteria"} (${imported.created.length} created${imported.reused.length ? `, ${imported.reused.length} already there` : ""}) and removed it from the description: the criteria are the requirements now, and a ticked box was imported unverified.`);
						o.feed.unshift(`imported ${n} ${n === 1 ? "criterion" : "criteria"}`);
					}
					if (o.priority != null && o.source != null) {
						await kataDo(["edit", id, "--priority", String(o.priority)], "roundhouse");
						await kataDo(["meta", "set", id, "priority.source", o.source], "roundhouse");
					}
					if (o.related) await kataDo(["edit", id, "--related", o.related], "roundhouse");
					// A loop that ended between the comment and intake.done (a kill) finds its comment here: never post it twice.
					const fresh = await showIssue(id);
					if (o.notes.length && !fresh.comments.some((c) => c.author === "roundhouse" && String(c.body).startsWith("roundhouse intake:"))) await kataDo(["comment", id, "-m", `roundhouse intake: ${o.notes.join("\n\n")}`], "roundhouse");
					// asked: held, waiting on you, and admitted (ready) once you reply
					if (o.ask) await moveStatus(kataDo, id, i, undefined, "blocked", { as: "roundhouse", before: "ready", attention: "needs-human", reason: o.reason, cause: "question" });
					else if (issueStatus(i) === "triage") await moveStatus(kataDo, id, i, "triage", "ready", { as: "roundhouse" });
					// the description as admitted (its checklist, if any, imported and removed) is the baseline a later checklist differs from
					await kataDo(["meta", "set", id, CHECKLIST_KEY, checklistDigest(fresh.issue.body ?? "")], "roundhouse");
					await kataDo(["meta", "set", id, "intake.done", o.ask ? "asked" : "done"], "roundhouse");
					intakeWarned.delete(id);
					say(`${clock()}  intake ${bold(id)}: ${o.feed.join(" · ")}`);
				} catch (e) { // this issue's write failed: the rest still go through intake; it's tried again next pass
					if (!intakeWarned.has(id)) say(red(`${clock()}  intake ${id}: ${messageOf(e)}; it waits for the next pass.`));
					intakeWarned.add(id);
				}
			}
			return seen;
		} finally { intaking = false; }
	}
	// The judge's one request for an issue: its text and acceptance children, and up to 5 open, non-acceptance issues
	// kata search finds by its title as duplicate candidates. ponytail: body cut at a fixed length, as routeState's; and
	// kata's lexical search (no embeddings configured) matches every word of the title, so it finds few candidates.
	async function judgeIssue(i: Row): Promise<IntakeJudgement> {
		if (!gateway) throw new Error("no gateway");
		const shown = await showIssue(i.short_id);
		const found: unknown = JSON.parse(await must(["kata", "search", "--json", "--status", "open", "--no-label", "acceptance", "--limit", "6", "--", i.title ?? ""]));
		const results: unknown[] = isObject(found) && Array.isArray(found.results) ? found.results : [];
		const candidates = results.map((r) => (isObject(r) ? r.issue : undefined)).filter((c): c is IntakeCandidate => isObject(c) && typeof c.short_id === "string" && c.short_id !== "" && c.short_id !== i.short_id && c.short_id !== "none").slice(0, 5);
		const state: IntakeState = {
			title: i.title, body: String(shown.issue.body ?? "").slice(0, 8000),
			acceptance: activeCriteria(criteriaView(shown)).map((c) => ({ title: c.title, body: c.body.slice(0, 1000) })),
		};
		return judgeIntake(gateway, judge, state, intakeQuestions({ needsPriority: i.priority == null, candidates }));
	}
	return { intake };
}

// Every open issue passes intake once before roundhouse next may pick it (its intake.done meta: done, asked or exempt).
// What intake does with an open issue that has no intake.done: "exempt" (marked with no checks: source issues, acceptance
// children, the main-check repair issue, and work already in flight), "wait" (blocked: until the hold comes off; a task
// or a malformed record, never: left unmarked, so one whose markers are repaired into an issue still meets intake), or "check".
export function intakeKind(issue: KataIssue, repairId: string | undefined): "exempt" | "wait" | "check" {
	const kind = classify(issue).kind;
	if (kind === "task" || kind === "malformed") return "wait";
	const under = statusUnderHold(issue);
	if (!under || issue.short_id === repairId || issue.owner || ["building", "reviewing", "review", "rejected", "approved"].includes(under)) return "exempt";
	return issueStatus(issue) === "blocked" ? "wait" : "check";
}

// SystemOne levels are positions from 0: a priority level's position is the kata priority (0 = highest).
const PRIORITY_LEVELS = [
	"Urgent: something is broken for users, or it blocks other work right now",
	"High: important work that should come next",
	"Normal: an ordinary feature, fix or improvement",
	"Low: a nice-to-have, polish or cleanup",
	"Someday: an idea or wish with no need for it yet",
];

const SIZE_LEVELS = ["One coding session can build it", "A few coding sessions' worth", "Several issues' worth of work: it should be split"];

// The questions of one intake request: priority only when the issue has none, duplicate only when kata search found candidates
// ({ short_id, title, body }; "none" is the no-duplicate answer, so an issue with that id can't be offered).
export function intakeQuestions({ needsPriority, candidates }: { needsPriority: boolean; candidates: IntakeCandidate[] }): IntakeQuestions {
	return {
		...(needsPriority && { priority: { type: "score" as const, instructions: "How urgent is this issue for its project?", criteria: PRIORITY_LEVELS } }),
		buildable: { type: "noul", instructions: "Does the issue state criteria a coding agent can build to and a reviewer can check, in its own text or its acceptance entries?" },
		size: { type: "score", instructions: "How much work is this issue?", criteria: SIZE_LEVELS },
		...(candidates.length && { duplicate: { type: "choice" as const, instructions: "Which of these other open issues asks for the same work as this one?", criteria: {
			...Object.fromEntries(candidates.map((c) => [c.short_id, `${c.title}${c.body ? `: ${String(c.body).slice(0, 500)}` : ""}`])),
			none: "None of them: this is different work",
		} } }),
	};
}

// The answers to intakeQuestions as { priority: { value, p } | null, buildable, oversized, duplicate: { id, p } | null },
// or throws when one is out of shape. oversized: the top size level's probability; duplicate: the judge's pick unless "none".
export function readIntake(answers: unknown, questions: IntakeQuestions): IntakeJudgement {
	const prob = (v: unknown): v is number => typeof v === "number" && v >= 0 && v <= 1;
	const bad = (what: string): never => { throw new Error(`answered out of shape: ${what}`); };
	const part = (v: unknown): Record<string, unknown> => (isObject(v) ? v : {});
	const root = part(answers);
	let priority: IntakeJudgement["priority"] = null, duplicate: IntakeJudgement["duplicate"] = null;
	if (questions.priority) {
		const a = part(root.priority), value = Math.round(Number(a.score));
		if (!(value >= 0 && value <= 4)) bad("no answers.priority.score from 0 to 4");
		const p = part(a.probabilities)[String(value)];
		priority = { value, p: prob(p) ? p : null };
	}
	const buildable = part(root.buildable).noul;
	if (!prob(buildable)) return bad("no answers.buildable.noul in 0..1");
	const oversized = part(part(root.size).probabilities)[String(SIZE_LEVELS.length - 1)];
	if (!prob(oversized)) return bad(`no answers.size.probabilities["${SIZE_LEVELS.length - 1}"] in 0..1`);
	if (questions.duplicate) {
		const a = part(root.duplicate), choice = a.choice;
		if (typeof choice !== "string" || !Object.hasOwn(questions.duplicate.criteria, choice)) return bad("no answers.duplicate.choice among the candidates and none");
		const p = part(a.probabilities)[choice];
		if (choice !== "none") duplicate = { id: choice, p: prob(p) ? p : null };
	}
	return { priority, buildable, oversized, duplicate };
}

// One intake request through the gateway: readIntake's result, or throws why.
export async function judgeIntake(gateway: Gateway, judge: string, state: IntakeState, questions: IntakeQuestions, opts?: Parameters<Gateway["request"]>[2]): Promise<IntakeJudgement> {
	const r = await gateway.request("/v1/systemone", { model: judge, state, questions }, opts);
	if (r.status < 200 || r.status > 299) throw new Error(failure(r));
	return readIntake(isObject(r.body) ? r.body.answers : undefined, questions);
}

// What intake does with a judged issue (judged: readIntake's result, null without a judge): the kata writes and the
// one comment and feed line. Thresholds: unbuildable below 0.5, a split at 0.7 or more, a duplicate at 0.8 or more.
// stranger: its author isn't trusted (see authors): held (blocked), and never judged (judged is null).
export function intakeOutcome(issue: KataIssue, judged: IntakeJudgement | null, defaultPriority: number, stranger = false): IntakeOutcome {
	const out: IntakeOutcome = { priority: null, source: null, related: null, ask: false, notes: [], feed: [] };
	const author = typeof issue.author === "string" ? issue.author : "";
	const f2 = (p: unknown) => (typeof p === "number" ? p.toFixed(2) : "?");
	if (issue.priority != null) out.feed.push(`priority ${issue.priority} (kept)`);
	else if (judged?.priority) {
		Object.assign(out, { priority: judged.priority.value, source: "judge" });
		out.notes.push(`Priority ${judged.priority.value}: the issue had none, and the intake judge rates it ${(PRIORITY_LEVELS[judged.priority.value] ?? "").split(":")[0]!.toLowerCase()} (${f2(judged.priority.p)}).`);
		out.feed.push(`priority ${judged.priority.value} (judge ${f2(judged.priority.p)})`);
	} else {
		Object.assign(out, { priority: defaultPriority, source: "default" });
		out.notes.push(`Priority ${defaultPriority}: the issue had none, and with no judge configured intake gives intake.defaultPriority.`);
		out.feed.push(`priority ${defaultPriority} (default)`);
	}
	if (stranger) {
		const who = author || "an unknown author";
		out.ask = true;
		out.notes.push(`Not admitted: filed by ${who}, who isn't you or one of the authors this loop takes work from (generator, evaluator, roundhouse and the authors setting). A session would take this issue's text as its instructions and run unattended with your credentials: read it, then reply (roundhouse reply ${issue.short_id}) to admit it${author ? `, or add ${author} to authors in ${CONFIG}` : ""}.`);
		out.reason = `filed by ${who}, not a trusted author`;
		out.feed.push(`held: ${out.reason}`);
	}
	if (!judged) return out;
	if (judged.buildable < 0.5) {
		out.ask = true;
		out.notes.push(`Not admitted yet: neither the issue's text nor acceptance children state criteria a generator can build to and an evaluator can check (judge ${f2(judged.buildable)}). Add what it should do and how to check it (in the body, or as children labelled acceptance), then reply; intake won't ask again.`);
		out.reason ??= `no checkable criteria (${f2(judged.buildable)})`;
		out.feed.push(`held: no checkable criteria (${f2(judged.buildable)})`);
	}
	if (judged.oversized >= 0.7) {
		out.notes.push(`This looks like several issues' worth of work (judge ${f2(judged.oversized)}): consider splitting it into issues one session can finish each. It is admitted as it is.`);
		out.feed.push(`split suggested (${f2(judged.oversized)})`);
	}
	if (judged.duplicate && (judged.duplicate.p ?? 0) >= 0.8) {
		out.related = judged.duplicate.id;
		out.notes.push(`This looks like the same work as ${judged.duplicate.id} (judge ${f2(judged.duplicate.p)}): linked as related. Neither is closed; close one if they are duplicates.`);
		out.feed.push(`related to ${judged.duplicate.id}`);
	}
	return out;
}
