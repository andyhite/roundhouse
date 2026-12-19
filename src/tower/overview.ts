// The tower's Overview: each project's section (its state, buttons and loop controls, its card's figures, its page's
// badge, its rail entry), the answer's title, head, all-actions and today's spend, each
// project's scope label, and the dashboard's model (shellOf). Pure, on the facts src/tower/facts.ts decides; towerView
// (src/tower/tower-view.ts) composes it.
import { basename, dirname } from "node:path";
import { tally, usd } from "../loop/budget.ts";
import { homePath } from "../runtime/platform.ts";
import { ago, short } from "../runtime/time.ts";
import { LOOP_DOT } from "./facts.ts";
import type { Cell, Facts, ReadFacts, ReadStatus, Setup, Source, ActiveRun, LogRow } from "./facts.ts";
import { FEED_KIND } from "./feed.ts";
import type { FeedItem } from "./feed.ts";
import type { IssueRow, ViewRow } from "./issues.ts";
import type { BoostOffer } from "./runs.ts";
import type { SessionLive, SideRow } from "./sessions.ts";
import type { SidebarNeed, Totals } from "./sidebar.ts";

// The sections, controls and figures towerView composes (described with sectionOf and overviewOf below).
export interface Tone { text: string; tone: string }
export interface ConfirmChoice { act: string; label: string; args?: string[]; what: string; danger?: true; dirs?: string[] }
export interface Confirm { head: string; lead: string; running: number; choices: ConfirmChoice[] }
export interface Control { act: string; label: string; args?: string[]; confirm?: Confirm; restart?: { pid: number; slots: number } }
export interface Button { act: string; label: string; variant: string; control?: true }
export interface LoopCell { key: string; text: string; tone: string }
export interface Marks { busy: number; slots: number; extra: number; text: string }
export interface Meter { busy: number; slots: number; extra?: number; text: string }
export interface Sync { text: string; tone: string }
export interface LiveKey { slots: number; paused: boolean; key: string }
export interface Section {
	dir: string; dirs: string[]; path: string; name: string; listed: boolean; issues: IssueRow[] | null; issuesError: string | null; source: Source | null; setup: Setup | null; startable: boolean;
	loop: LoopCell; marks: Marks | null; update: boolean; sync: Sync | null; waiting: number; buttons: Button[]; controls: Control[]; live: LiveKey | null;
	card: { main: Tone | null; meter: Meter | null }; page: { badge: Tone }; rail: { detail: string; tone: string }; runsOnly?: number | null;
}
// Today's spend as spentToday counts it, and as the dashboard shows it.
export interface Spent { usd: number | null; sessions: number; unknown: number; text: string }
export interface Spend { text: string; partial: boolean }
export interface AllAction { act: string; label: string; dirs: string[]; none: string }
export interface All {
	start: AllAction; stop: AllAction & { confirm: Confirm }; restart: AllAction; update: { act: string; text: string; sub: string; label: string; dirs: string[] } | null; spent: Spent & { sub: string };
}
export interface OverviewHead { meta: string; error: string | null; updated: string; stale: boolean }
export interface Overview { title: string; head: OverviewHead; all: All; totals: Totals; failing: { name: string; why: string }[]; startFailed: string[] }
export interface ActivityRow { id: string; dir: string; project: string; issue: string | null; icon: string; tone: string; event: string; detail: string; age: string; day: string; at: number | null }
// What the dashboard's shell holds (shellOf): the projects' rows, the Needs you rows, the activity and what each list left out.
export interface ShellChoice { act: string; label: string; what: string; danger: boolean; count?: number }
export interface ShellButton { act: string; label: string; variant: string; confirm?: { head: string; lead: string; choices: ShellChoice[] } }
export interface ShellSession extends Omit<SideRow, "dir"> { activity: { key: string; label: string; waiting?: boolean; run?: boolean }; since: string; path: string[]; latest: string; origin: string }
export interface ShellProject {
	dir: string; dirs: string[]; name: string; path: string; detail: string; tone: string; needs: number; badge: Tone; loop: LoopCell; marks: Marks | null; ready: number | null; today: Spend;
	listed: boolean; setup: Setup | null; sync: Sync | null; main: Tone | null; meter: Meter | null; boost: BoostOffer | null; waiting: number; update: boolean; live: LiveKey | null;
	buttons: ShellButton[]; sessions: ShellSession[]; issues: string;
}
export type ShellNeedRow = SidebarNeed & { project: string; age: string; type: string };
interface ShellCount { label: string; count: number; none: string }
export interface Shell {
	head: { meta: string; updated: string; stale: boolean; error: string | null }; totals: Totals;
	all: { start: ShellCount; restart: ShellCount; stop: ShellCount & { confirm: { head: string; lead: string; choices: ShellChoice[] } }; update: { text: string; sub: string; label: string; count: number } | null };
	summary: { projects: number; running: number; busy: number; slots: number; extra: number; spend: Spend };
	projects: (ShellProject & { more: number })[]; needs: ShellNeedRow[]; activity: ActivityRow[]; more: { projects: number; needs: number; activity: number };
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const plural = (n: number) => `${n} need${n === 1 ? "s" : ""} you`;

// A running loop's controls ({ act, label, args?: the roundhouse flags it runs, confirm?, restart? }): Pause or Resume,
// Restart (a listed project's loop, whose block keeps it running: it detaches it as Stop now does, and the supervisor
// waits for that pid to exit and starts the next loop with the same slots in the project's session; existing tabs are
// adopted in place), then Stop, which runs nothing itself but asks in a modal (confirm: { head, lead: how many sessions
// run, running: that count, choices: [{ act, label, args, what: what the choice does to the running sessions, danger? }]
// }): Stop now (act stop-now, the default: the loop exits and its sessions run on, and the next loop picks them up) and
// Let them finish (act stop: it starts nothing new and exits once they're done); while it drains, no Pause or Resume,
// and Stop offers only Stop now.
function controls(name: string, s: ReadStatus, active: ActiveRun[], listed: boolean): Control[] {
	const n = active.length, list = active.map((r) => `${r.id} (${r.role})`);
	const lead = n ? `${n === 1 ? "1 session is" : `${n} sessions are`} running: ${list.join(", ")}.` : "No session is running.";
	const finish: ConfirmChoice = { act: "stop", label: "Let them finish", args: ["--stop"], what: n
		? `It starts nothing new, lets ${n === 1 ? "it" : "them"} finish first, then exits.`
		: "It starts nothing new and exits." };
	const now: ConfirmChoice = { act: "stop-now", label: "Stop now", args: ["--stop", "--now"], danger: true, what: n
		? `It exits at once; ${n === 1 ? "it keeps" : "they keep"} running without a loop, and the next start picks ${n === 1 ? "it" : "them"} up.`
		: "It exits at once." };
	const stop: Control = { act: "stop", label: "Stop", confirm: { head: `Stop ${name}'s loop?`, lead, running: n, choices: s.draining ? [now] : [now, finish] } };
	const restart: Control[] = listed && typeof s.pid === "number" && Number.isSafeInteger(s.pid) && typeof s.session === "string" && typeof s.slots === "number" && Number.isFinite(s.slots)
		? [{ act: "restart", label: "Restart", args: ["--stop", "--now"], restart: { pid: s.pid, slots: s.slots } }] : [];
	if (s.draining) return [...restart, stop];
	return [s.paused ? { act: "resume", label: "Resume", args: ["--resume"] } : { act: "pause", label: "Pause", args: ["--pause"] }, ...restart, stop];
}

// A section's Loop column: its key, words and tone (sectionOf's loop), from the facts its badge uses.
const LOOP_WORDS: Record<string, [string, string]> = { running: ["Running", "success"], paused: ["Paused", "warning"], draining: ["Draining", "warning"], stopped: ["Stopped", "muted"], starting: ["Starting", "warning"],
	failed: ["Failed", "error"], setup: ["Not set up", "warning"], update: ["Update ready", "warning"], unknown: ["Unknown", "muted"], error: ["Error", "error"], unlisted: ["Not listed", "muted"] };
const loopOf = (f: Facts, updateReady: boolean): LoopCell => {
	const key = !f.listed ? "unlisted" : updateReady ? "update" : f.loopState === "not set up" ? "setup" : f.loopState;
	return { key, text: LOOP_WORDS[key][0], tone: f.dim ? "muted" : LOOP_WORDS[key][1] };
};

// What takes no regular slot (s: a status read, active: its running sessions): held, the sessions of its manual Runs, and
// lanes, the temporary slots a capacity boost's batch holds (its Runs saved batch), each counted once whether its
// issue's session runs now or it is between sessions.
function extrasOf(s: ReadStatus, active: ActiveRun[]) {
	const batch = new Set((s.runs ?? []).filter((r) => r?.batch).map((r) => r.id));
	return { held: active.filter((r) => r.scope && !batch.has(r.scope)).length, lanes: batch.size };
}

// A project's section (facts f; ctx { now, home }): { dir, dirs (its repo's
// dirs, worktrees included), path (dir as shown, ~ for home), name, listed, issues and issuesError (the repo's issueTree
// rows and kata error, as read: docs/cli.md documents them), source (status's last sync pass, { at, ok, error, mirrors,
// since }, null without a configured source or a read), setup (null once set up, else Set up's
// suggestions: { check, project, bound }), startable (Start all takes it), update (an installed update waits for its
// loop's Restart), sync (its source's last sync pass as its page says it: { text: `Synced 2m ago`, `Not synced yet` or
// the failed pass's error, tone: muted or error }, null without a configured source), waiting (its sessions whose agent
// waits for input), buttons (its card head's: { act, label, variant, control? }: Start (primary) for a listed, set-up
// project whose loop is stopped and not wanted (Retry, act "retry-start", in its place while its last start failed),
// else Set up (primary) while a listed one isn't set up; then its loop controls (control: true; Stop danger); then
// Cancel start for a wanted one whose loop isn't up, and Add for a repo the block doesn't list), controls (controls'
// for a running loop, else []), live ({ slots, paused, key } for a running, not draining loop: its Slots stepper and
// the dry-run preview the host reruns whenever key changes; else null), card ({ main ({ text, tone }), meter ({ busy,
// slots, text }); null with no read), page ({ badge: its state ({ text, tone }) }), rail ({ detail: "busy/slots · state" (the state alone with no read),
// tone: error while main fails, else the state's dot }) }. Its state: running, paused, draining, stopped, not set up,
// starting, unknown, error, failed, or update ready while an installed update waits for its loop's Restart; a stale
// or partly read one muted and saying so. loop ({ key, text, tone }: the Loop column, from the same facts as its badge:
// key running, paused, draining, stopped, starting, failed, setup, update, unknown, error or unlisted (a project the
// block doesn't list); text its capitalised words; tone success, warning, muted or error; a stale or partial read keeps its
// key, tone muted) and marks ({ busy (its regular sessions), slots, extra (what takes no regular slot: the sessions of its
// manual Runs and each temporary slot a capacity boost added, busy or between sessions), text } while the loop runs with
// a known slot count; with its scheduling stopped, { busy: 0, slots: 0, extra, text } while a Run's session runs; else
// null). runsOnly: the pid of a loop that runs only saved Runs (scheduling off: the state reads
// stopped and Start detaches it before the project's loop starts), else null. card.meter counts as marks do.
export function sectionOf(f: Facts, { now, home }: { now: number; home: string }): Section {
	const { dir, dirs, name, listed, setup, wanted, update, s, failedStart, canStart, stateCell, dim, inputs } = f;
	// the card's action row: primary first, danger (Stop) last
	const lead: Button[] = failedStart && canStart ? [{ act: "retry-start", label: "Retry", variant: "primary" }]
		: canStart ? [{ act: "start", label: "Start", variant: "primary" }] : listed && setup ? [{ act: "setup", label: "Set up", variant: "primary" }] : [];
	const tail: Button[] = [...(wanted && !s?.running ? [{ act: "unwant", label: "Cancel start", variant: "default" }] : []), ...(listed ? [] : [{ act: "add", label: "Add", variant: "default" }])];
	const ctlButton = (c: Control): Button => ({ act: c.act, label: c.label, variant: c.confirm ? "danger" : "default", control: true });
	const buttonsOf = (ctl: Control[]) => [...lead, ...ctl.filter((c) => !c.confirm).map(ctlButton), ...tail, ...ctl.filter((c) => c.confirm).map(ctlButton)];
	const base = { dir, dirs, path: homePath(dir, home), name, listed, issues: f.repo.issues ?? null, issuesError: f.repo.issuesError ?? null, source: s?.source ?? null, setup, startable: canStart };
	if (!s) {
		// no read: its page says only the state it shows, and the rail the same
		return { ...base, loop: loopOf(f, false), marks: null, update: false, sync: null, waiting: 0, buttons: buttonsOf([]), controls: [], live: null,
			card: { main: null, meter: null }, page: { badge: { text: stateCell.text, tone: stateCell.dot } },
			rail: { detail: stateCell.text, tone: stateCell.dot } };
	}
	const { active, main, runsOnly } = f;
	const { held, lanes } = extrasOf(s, active);
	const regular = active.filter((r) => !r.scope).length, manual = held + lanes;
	const ctl = s.running && !runsOnly ? controls(name, s, active, listed) : [];
	// an installed update waits for a loop running older code (collect.ts's update); it runs the new code only from its
	// next start, which Restart is for a listed project's loop (all.update restarts each one that has it)
	const updateReady = Boolean(update && ctl.some((c) => c.act === "restart"));
	const stateShown = updateReady ? { dot: dim ? "muted" : LOOP_DOT["update ready"], text: f.staleText("update ready") } : stateCell;
	const extraText = manual ? `${manual} ${held ? "manual" : "extra"}` : "";
	const busyText = runsOnly ? extraText : `${regular}/${s.slots ?? "?"}${manual ? ` +${extraText}` : ""}`;
	// a running, not draining loop's preview: the host reruns its dry run whenever key changes (slots, Pause or Resume, its sessions)
	const live = s.running && !runsOnly && !s.draining && typeof s.slots === "number" && Number.isFinite(s.slots) ? { slots: s.slots, paused: Boolean(s.paused), key: [s.slots, Boolean(s.paused), ...active.map((r) => r.runId).sort()].join(" ") } : null;
	const src = base.source;
	const sync: Sync | null = !src ? null : src.ok === false ? { text: src.error || "the last sync failed", tone: "error" }
		: { text: src.ok ? `Synced ${ago(now, src.at ?? NaN, { secs: true }) || "just now"}` : "Not synced yet", tone: "muted" };
	const workers = [held && ` · ${held} manual worker${held === 1 ? "" : "s"}`, lanes && ` · ${lanes} temporary slot${lanes === 1 ? "" : "s"} for a batch`].filter(Boolean).join("");
	const marks: Marks | null = s.running && !runsOnly && typeof s.slots === "number" && Number.isFinite(s.slots) ? { busy: regular, slots: s.slots, extra: manual, text: `${regular} of ${s.slots} regular slots busy${workers}` }
		: manual ? { busy: 0, slots: 0, extra: manual, text: `No regular slots: the loop is stopped${workers}` } : null;
	return { ...base, loop: loopOf(f, updateReady), marks, runsOnly: runsOnly && typeof s.pid === "number" && Number.isSafeInteger(s.pid) ? s.pid : null,
		update: updateReady, sync, waiting: active.filter((r) => inputs.has(r)).length, buttons: buttonsOf(ctl), controls: ctl, live,
		card: { main: { text: main.word, tone: main.tone }, meter: marks && { busy: marks.busy, slots: marks.slots, ...(manual ? { extra: manual } : {}), text: `${busyText} busy` } },
		page: { badge: { text: stateShown.text, tone: stateShown.dot } },
		rail: { detail: busyText ? `${busyText} · ${stateShown.text}` : stateShown.text, tone: dim ? "muted" : main.word === "failing" ? "error" : stateShown.dot } };
}

// Today's spend across the listed projects' sessions: running ones (all of them: they end today) and finished ones that
// ended at or after local midnight, each run once. A session without a known cost makes the total partial, never $0.
// shortcut: finished sessions come from status's recent list (100 newest per project), so a project that finishes more than
// 100 sessions in a day undercounts; make status read back to midnight if that happens.
function spentToday(running: ActiveRun[], finished: LogRow[], now: number): Spent {
	const midnight = new Date(now).setHours(0, 0, 0, 0), seen = new Set(running.map((r) => r.runId));
	const today = finished.filter((r) => Date.parse(r.end ?? "") >= midnight && !seen.has(r.runId) && seen.add(r.runId));
	const t = tally([...running, ...today]);
	return { usd: t.usd, sessions: t.sessions, unknown: t.unknown, text: t.usd === null ? "unknown" : `${usd(t.usd)}${t.unknown ? "+" : ""}` };
}

// A spend as the dashboard shows it: { text: "$66.04", "—" when no cost is known for sessions that ran (never "$0.00"),
// "$0.00" when nothing ran; partial: some session's cost is unknown }, from spentToday's.
const spendOf = (sp: Spent): Spend => ({ text: sp.usd === null ? "—" : usd(sp.usd), partial: sp.unknown > 0 });

// One project's spend today (facts f): its running sessions and the ones finished since local midnight, spendOf's;
// "—", partial, without a read.
export const todayOf = (f: Facts, now: number): Spend => (f.s ? spendOf(spentToday(f.s.active, f.s.recent, now)) : { text: "—", partial: true });

// A running session with a tab as the dashboard's project row lists it (x: sessionsOf's side row, live: its `live`, rows:
// its project's issueView rows): the row less its dir, and activity ({ key, label }: its issue's, else by role
// generator → implementing, evaluator → reviewing, else unknown "Working"), since and latest (live's), path (its issue's
// ancestors' titles, outermost first; [] at the top level) and origin ("Temporary slot" for a session of a capacity boost's
// batch, "Manual Run" for one of another Run, neither taking a regular slot, else "Regular slot").
const ROLE_ACTIVITY: Record<string, { key: string; label: string }> = { generator: { key: "implementing", label: "Implementing" }, evaluator: { key: "reviewing", label: "Reviewing" } };
export function shellSessionOf({ dir, ...x }: SideRow, live: SessionLive | undefined, rows: ViewRow[]): ShellSession {
	const row = rows.find((r) => r.issue === x.issue && !r.context), title = new Map(rows.map((r): [string, string] => [r.issue, r.title]));
	return { ...x, activity: row?.activity ?? ROLE_ACTIVITY[x.role ?? ""] ?? { key: "unknown", label: "Working" }, since: live?.since ?? "",
		path: (row?.path ?? []).map((id) => title.get(id) ?? id), latest: live?.latest ?? "", origin: live?.batch ? "Temporary slot" : live?.manual ? "Manual Run" : "Regular slot" };
}

// The newest-first timeline across the projects' feeds (feed: [{ at, row }] sorted newest first, feedOf's; label: a dir's
// scope label; now) as shell.activity's rows: { id (`${dir}\n${row key}`), dir, project, issue (id or null), icon, tone (the
// kind's), event (the kind's words, else the row's text), detail (the issue's title when the row names one and event used
// the words (else the row's own text then), else the row's detail, else ""), age ("2m", "3h", "2d"; "" undated), day (Today, Yesterday or a date),
// at (its time in ms, null undated: what a client merging several projects' rows orders them by) }.
export const activityOf = (feed: FeedItem[], label: (dir: string) => string, now: number): ActivityRow[] => feed.map(({ at, row: r }) => {
	const k = FEED_KIND[r.kind];
	return { id: `${r.dir}\n${r.key}`, dir: r.dir, project: label(r.dir), issue: r.issue, icon: k.icon, tone: k.tone, event: k.words || r.text,
		detail: k.words ? (r.issue && r.title ? r.title : r.text) : r.detail ?? "", age: short(now, at), day: r.day, at: Number.isFinite(at) ? at : null };
});

// The figures across every project (facts: repoFacts' for each repo, sections: sectionOf's, in order; counted: the
// counted Needs you entries; outage: why the whole refresh failed, else null):
// - title: the running loops' busy/slots (fresh reads only: a stale read is what was, not what is) and how many Needs
//   you rows there are.
// - head: { meta, updated, stale, error }: how many projects are listed and loops running; updated: "updated just
//   now", or "stale · <name> updated <age> ago" for the oldest stale section, or "partial · <names> not fully read",
//   or "unavailable · no data read yet" (stale: true for all but the first); error: outage, else null.
// - all: the head's all-actions (Start all, Stop all, Restart all) and the update notice: each acts on every listed
//   project it applies to (dirs), and the block runs that project's own action for each, one at a time per project, so
//   one that fails leaves the others acted on. none: why the button is disabled when it applies to none. update: the
//   loops running older code than this install that Restart can restart, null when there are none. spent: today's
//   spend ("$14.20", "$14.20+" when some cost is unknown) and the sessions it covers, from local midnight.
// - totals: { loops, busy (regular sessions), slots, extra (what takes no regular slot, loop running or not: extrasOf's),
//   needs }; failing ([{ name, why }]) and startFailed (names) for blockStatus.
export function overviewOf({ facts, sections, counted, outage, now }: { facts: Facts[]; sections: Section[]; counted: unknown[]; outage: string | null; now: number }): Overview {
	let busy = 0, slots = 0, loops = 0, extra = 0, oldest: { at: number; name: string } | null = null;
	const failing: { name: string; why: string }[] = [], startFailed: string[] = [], partial: string[] = [], unavailable: string[] = [], running: ActiveRun[] = [], finished: LogRow[] = [];
	for (const f of facts) {
		if (f.partial) partial.push(f.name); else if (!f.s && f.error) unavailable.push(f.name);
		if (f.failedStart) startFailed.push(f.name);
		if (f.staleAt !== null && (oldest === null || f.staleAt < oldest.at)) oldest = { at: f.staleAt, name: f.name };
		if (!f.s) continue;
		if (f.fresh && f.s.running) {
			const { held, lanes } = extrasOf(f.s, f.active);
			extra += held + lanes;
			if (!f.runsOnly) { busy += f.active.filter((r) => !r.scope).length; slots += f.s.slots ?? 0; loops++; }
			if (f.main.line.s === "error") failing.push({ name: f.name, why: f.main.repair ? `${f.name} · repair ${f.main.repair}` : f.name });
		}
		if (f.listed) { running.push(...f.s.active); finished.push(...f.s.recent); }
	}
	const title = ["Roundhouse", ...(slots ? [`${busy}/${slots} busy`] : []), ...(extra ? [`+${extra} extra`] : []), ...(counted.length ? [plural(counted.length)] : [])].join(" · ");
	const projects = facts.filter((f) => f.listed).length;
	const bad = [...partial, ...unavailable];
	const head = { meta: `${count(projects, "project")} · ${count(loops, "loop")} running`, error: outage,
		updated: [oldest && `stale · ${oldest.name} updated ${ago(now, oldest.at, { secs: true })}`, bad.length && `${oldest ? "" : "partial · "}${bad.join(", ")} not fully read`,
			outage && !oldest && "unavailable · no data read yet"].filter(Boolean).join(" · ") || "updated just now",
		stale: Boolean(oldest || bad.length || outage) };
	const spent = spentToday(running, finished, now);
	const spentSub = `${count(spent.sessions, "session")}${spent.unknown ? ` · ${spent.unknown} cost${spent.unknown === 1 ? "" : "s"} unknown` : ""}`;
	const dirsWith = (ok: (s: Section) => boolean) => sections.filter((s) => s.listed && ok(s)).map((s) => s.dir);
	const offers = (act: string) => dirsWith((s) => s.controls.some((c) => c.act === act || c.confirm?.choices.some((x) => x.act === act)));
	const loopCount = (n: number) => `${n} loop${n === 1 ? "" : "s"}`;
	const stops = offers("stop-now"), finishing = dirsWith((s) => s.controls.some((c) => c.confirm?.choices.some((x) => x.act === "stop"))), updates = sections.filter((s) => s.listed && s.update);
	const stopping = stops.reduce((n, dir) => n + (sections.find((s) => s.dir === dir)?.controls.find((c) => c.confirm)?.confirm?.running ?? 0), 0);
	const all: All = {
		start: { act: "start", label: "Start all", dirs: dirsWith((s) => s.startable), none: "No stopped project to start" },
		stop: { act: "stop", label: "Stop all", dirs: stops, none: "No loop is running", confirm: { head: `Stop ${loopCount(stops.length)}?`,
			lead: stopping ? `${stopping === 1 ? "1 session is" : `${stopping} sessions are`} running across them.` : "No session is running.", running: stopping, choices: [
			{ act: "stop-now", label: "Stop now", dirs: stops, danger: true, what: "Each exits at once; its running sessions keep running without a loop, and its next start picks them up." },
			...(finishing.length ? [{ act: "stop", label: "Let them finish", dirs: finishing, what: "Each starts nothing new, lets its running sessions finish first, then exits." }] : []),
		] } },
		restart: { act: "restart", label: "Restart all", dirs: offers("restart"), none: "No loop is running" },
		update: updates.length ? { act: "restart", text: `Update ready: restart ${loopCount(updates.length)}`, sub: updates.map((s) => s.name).join(", "), label: "Restart", dirs: updates.map((s) => s.dir) } : null,
		spent: { ...spent, sub: spentSub },
	};
	const needN = counted.length;
	return { title, head, all, totals: { loops, busy, slots, extra, needs: needN }, failing, startFailed };
}

// Each project's scope label by dir (also a Needs you group's heading): its name, with its parent folder when another
// project has the same name, and its whole path (~ for home) when even that is shared.
export function labelsOf(sections: { dir: string; name: string }[], home: string): (dir: string) => string {
	const tallyBy = (key: (s: { dir: string; name: string }) => string) => sections.reduce((m, s) => m.set(key(s), (m.get(key(s)) ?? 0) + 1), new Map<string, number>());
	const parented = (s: { dir: string; name: string }) => `${basename(dirname(s.dir))}/${s.name}`;
	const names = tallyBy((s) => s.name), parents = tallyBy(parented);
	const labels = new Map(sections.map((s): [string, string] => [s.dir, names.get(s.name) === 1 ? s.name : parents.get(parented(s)) === 1 ? parented(s) : homePath(s.dir, home)]));
	return (dir) => labels.get(dir) ?? "";
}

// What the `loops` block's dashboard (tern/ui/dashboard/main.luau) draws, handed over by tern/host/dashboard.luau on each answer:
// head (overviewOf's: meta, updated, stale, error), totals { loops, busy, slots, needs },
// projects [{ dir, dirs (its worktrees beside its checkout dir, whole: what a path an entry point names is matched to), name
// (its scope label), path, detail (its rail's busy/slots · state), tone (its rail's), needs (its count),
// badge ({ text, tone }: its state), main ({ text, tone } or null with no read), meter ({ busy, slots, text } or null),
// sessions (its running sessions with a tab: { id, issue, title, role, state, tone,
// pane }), more (sessions left out), waiting (its sessions whose agent waits for input), update (an installed update waits
// for its Restart), live (the section's: { slots, paused,
// key } for a running, not draining loop, else null), buttons (its card's, shellButton's: { act, label, variant, confirm? }),
// issues (its Issues view's key in shellIssues: shellIssuesOf), listed (the block lists it: else a loop found
// running, which Add lists), setup (null once set up, else Set up's suggestions: { check, project, bound }) and sync (its
// source's last sync, { text, tone }, null with no source) }], all (the head's all-actions, as counts: { start, stop,
// restart: { label, count, none }, stop's confirm { head, lead, choices: [{ act, label, what, danger, count }] }, update:
// { text, sub, label, count } or null }) and needs (the counted Needs you rows, as the sidebar's, with project). Projects and
// needs keep their first SHELL_ROWS, each project's sessions its first SHELL_SESSIONS, each text its first SHELL_TEXT
// characters (ids, dirs, Set up's suggested check and a boost's expect whole: they're what an event names or a field holds), more counting what each leaves out; a model still over
// SHELL_BYTES of JSON (long titles in many-byte characters) drops sessions, then activity, then needs, then projects from the end until it
// fits, counted the same. Each project also has loop and marks (sectionOf's), ready (how many open issues in its issue view are
// ready to pick: ticket todo, not context, acceptance or blocked; null when its issues weren't read), today ({ text, partial }:
// its spend today, todayOf's) and, on each session, activity, since, path, latest and origin (shellSessionOf's). summary ({
// projects (listed), running (loops running, totals.loops), busy, slots, extra (totals.extra), spend: { text, partial } (today's, across
// the listed projects) }) and activity (activityOf's rows, newest first, the first SHELL_ROWS; more.activity counts the rest).
export const SHELL_ROWS = 30, SHELL_SESSIONS = 8, SHELL_BYTES = 64 * 1024;
const SHELL_TEXT = 120;
const capped = (v: unknown, key?: string): unknown => (typeof v === "string" ? (key === "id" || key === "dir" || key === "check" || key === "expect" || v.length <= SHELL_TEXT ? v : `${v.slice(0, SHELL_TEXT - 1)}…`)
	: Array.isArray(v) ? v.map((x) => capped(x, key === "dirs" ? "dir" : undefined)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, capped(x, k)])) : v ?? null);
// capped keeps v's own shape (it only cuts long strings and turns undefined into null), which a walk over unknown can't say.
const shellCap = <T>(v: T): T => capped(v) as T;
// A card button as the shell draws it: Stop's carries its confirm (its choices, each what it does), none of the flags a
// control runs (the host's own section has those).
const shellChoice = ({ act, label, what, danger, dirs }: ConfirmChoice): ShellChoice => ({ act, label, what, danger: Boolean(danger), ...(dirs ? { count: dirs.length } : {}) });
export function shellButton({ act, label, variant }: Button, controls: Control[]): ShellButton {
	const c = controls.find((x) => x.act === act && x.confirm)?.confirm;
	return { act, label, variant, ...(c ? { confirm: { head: c.head, lead: c.lead, choices: c.choices.map(shellChoice) } } : {}) };
}
export function shellOf({ head, totals, all, projects, needs, activity }: { head: OverviewHead; totals: Totals; all: All; projects: ShellProject[]; needs: ShellNeedRow[]; activity: ActivityRow[] }): Shell {
	const counted = ({ label, dirs, none }: AllAction): ShellCount => ({ label, count: dirs.length, none });
	const allShown = { start: counted(all.start), restart: counted(all.restart),
		stop: { ...counted(all.stop), confirm: { head: all.stop.confirm.head, lead: all.stop.confirm.lead, choices: all.stop.confirm.choices.map(shellChoice) } },
		update: all.update && { text: all.update.text, sub: all.update.sub, label: all.update.label, count: all.update.dirs.length } };
	const shell: Shell = shellCap({ head: { meta: head.meta, updated: head.updated, stale: head.stale, error: head.error ?? null }, totals, all: allShown,
		summary: { projects: projects.filter((p) => p.listed).length, running: totals.loops, busy: totals.busy, slots: totals.slots, extra: totals.extra, spend: spendOf(all.spent) },
		projects: projects.slice(0, SHELL_ROWS).map((p) => ({ ...p, sessions: p.sessions.slice(0, SHELL_SESSIONS), more: Math.max(0, p.sessions.length - SHELL_SESSIONS) })),
		needs: needs.slice(0, SHELL_ROWS), activity: activity.slice(0, SHELL_ROWS), more: { projects: Math.max(0, projects.length - SHELL_ROWS), needs: Math.max(0, needs.length - SHELL_ROWS), activity: Math.max(0, activity.length - SHELL_ROWS) } });
	const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
	// each pass trims by its rows' own bytes; a count growing a digit can leave a few over, so measure again until it fits
	let over: number;
	while ((over = bytes(shell) - SHELL_BYTES) > 0 && (shell.projects.length || shell.activity.length || shell.needs.length)) {
		for (const p of [...shell.projects].reverse()) {
			while (over > 0 && p.sessions.length) { over -= bytes(p.sessions.pop()) + 1; p.more++; }
		}
		while (over > 0 && shell.activity.length) { over -= bytes(shell.activity.pop()) + 1; shell.more.activity++; }
		while (over > 0 && shell.needs.length) { over -= bytes(shell.needs.pop()) + 1; shell.more.needs++; }
		while (over > 0 && shell.projects.length) { over -= bytes(shell.projects.pop()) + 1; shell.more.projects++; }
	}
	return shell;
}
