// The tower's Overview: each project's section (its state, buttons and loop controls, its card's figures, its page's
// badge and tiles, its rail entry), the answer's title, head, stats, all-actions, status bar and today's spend, each
// project's scope label, and the dashboard's model (shellOf). Pure, on the facts src/tower/facts.js decides; towerView
// (src/tower/tower-view.js) composes it.
import { basename, dirname } from "node:path";
import { tally, usd } from "../loop/budget.js";
import { homePath } from "../runtime/platform.js";
import { ago, dur } from "../runtime/time.js";
import { BUDGET_TONE, LOOP_DOT } from "./facts.js";

const count = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
const plural = (n) => `${n} need${n === 1 ? "s" : ""} you`;

// A running loop's controls ({ act, label, args?: the roundhouse flags it runs, confirm?, restart? }): Pause or Resume,
// Restart (a listed project's loop, whose block keeps it running: it detaches it as Stop now does, and the supervisor
// waits for that pid to exit and starts the next loop with the same slots in the project's session; existing tabs are
// adopted in place), then Stop, which runs nothing itself but asks in a modal (confirm: { head, lead: how many sessions
// run, running: that count, choices: [{ act, label, args, what: what the choice does to the running sessions, danger? }]
// }): Stop now (act stop-now, the default: the loop exits and its sessions run on, and the next loop picks them up) and
// Let them finish (act stop: it starts nothing new and exits once they're done); while it drains, no Pause or Resume,
// and Stop offers only Stop now.
function controls(name, s, active, listed) {
	const n = active.length, list = active.map((r) => `${r.id} (${r.role})`);
	const lead = n ? `${n === 1 ? "1 session is" : `${n} sessions are`} running: ${list.join(", ")}.` : "No session is running.";
	const finish = { act: "stop", label: "Let them finish", args: ["--stop"], what: n
		? `It starts nothing new, lets ${n === 1 ? "it" : "them"} finish first, then exits.`
		: "It starts nothing new and exits." };
	const now = { act: "stop-now", label: "Stop now", args: ["--stop", "--now"], danger: true, what: n
		? `It exits at once; ${n === 1 ? "it keeps" : "they keep"} running without a loop, and the next start picks ${n === 1 ? "it" : "them"} up.`
		: "It exits at once." };
	const stop = { act: "stop", label: "Stop", confirm: { head: `Stop ${name}'s loop?`, lead, running: n, choices: s.draining ? [now] : [now, finish] } };
	const restart = listed && Number.isSafeInteger(s.pid) && typeof s.session === "string" && Number.isFinite(s.slots)
		? [{ act: "restart", label: "Restart", args: ["--stop", "--now"], restart: { pid: s.pid, slots: s.slots } }] : [];
	if (s.draining) return [...restart, stop];
	return [s.paused ? { act: "resume", label: "Resume", args: ["--resume"] } : { act: "pause", label: "Pause", args: ["--pause"] }, ...restart, stop];
}

// A project's section (facts f; sess: sessionsOf's, null without a read; ctx { now, home }): { dir, dirs (its repo's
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
// slots, text }), queue (its loop's ready issues while it runs), check ({ text: the full check's median, tone }),
// collapsed (no loop running and no session: its card folds to its head) }; main, meter, queue and check null with no
// read), page ({ badge: its state ({ text, tone }), stats: its tiles: Slots busy/slots with the roles busy, Main, Check
// (the full check's median of its last runs and its wait, marked slower), Run budget only with a run limit configured;
// with no read, Slots "?" and Main unknown }), rail ({ detail: "busy/slots · state" (the state alone with no read),
// tone: error while main fails, else the state's dot }) }. Its state: running, paused, draining, stopped, not set up,
// starting, unknown, error, failed, or update ready while an installed update waits for its loop's Restart; a stale
// or partly read one muted and saying so.
export function sectionOf(f, sess, { now, home }) {
	const { dir, dirs, name, listed, setup, wanted, update, s, failedStart, canStart, stateCell, dim, inputs } = f;
	// the card's action row: primary first, danger (Stop) last
	const lead = failedStart && canStart ? [{ act: "retry-start", label: "Retry", variant: "primary" }]
		: canStart ? [{ act: "start", label: "Start", variant: "primary" }] : listed && setup ? [{ act: "setup", label: "Set up", variant: "primary" }] : [];
	const tail = [...(wanted && !s?.running ? [{ act: "unwant", label: "Cancel start", variant: "default" }] : []), ...(listed ? [] : [{ act: "add", label: "Add", variant: "default" }])];
	const ctlButton = (c) => ({ act: c.act, label: c.label, variant: c.confirm ? "danger" : "default", control: true });
	const buttonsOf = (ctl) => [...lead, ...ctl.filter((c) => !c.confirm).map(ctlButton), ...tail, ...ctl.filter((c) => c.confirm).map(ctlButton)];
	const base = { dir, dirs, path: homePath(dir, home), name, listed, issues: f.repo.issues ?? null, issuesError: f.repo.issuesError ?? null, source: s?.source ?? null, setup, startable: canStart };
	if (!s) {
		// no read: its page says only the state it shows, and the rail the same
		return { ...base, update: false, sync: null, waiting: 0, buttons: buttonsOf([]), controls: [], live: null,
			card: { main: null, meter: null, queue: null, check: null, collapsed: true },
			page: { badge: { text: stateCell.text, tone: stateCell.dot }, stats: [{ label: "Slots", value: "?", sub: "not read" }, { label: "Main", value: "unknown", tone: "muted" }] },
			rail: { detail: stateCell.text, tone: stateCell.dot } };
	}
	const { active, main } = f;
	const ctl = s.running ? controls(name, s, active, listed) : [];
	// an installed update waits for a loop running older code (collect.js's update); it runs the new code only from its
	// next start, which Restart is for a listed project's loop (all.update restarts each one that has it)
	const updateReady = Boolean(update && ctl.some((c) => c.act === "restart"));
	const stateShown = updateReady ? { dot: dim ? "muted" : LOOP_DOT["update ready"], text: f.staleText("update ready") } : stateCell;
	// more sessions than slots: `roundhouse --slots N` lowered the count and the excess drains as they end
	const shrinking = Boolean(s.running) && Number.isFinite(s.slots) && active.length > s.slots;
	const busyText = `${active.length}/${s.slots ?? "?"}`;
	// a running, not draining loop's preview: the host reruns its dry run whenever key changes (slots, Pause or Resume, its sessions)
	const live = s.running && !s.draining && Number.isFinite(s.slots) ? { slots: s.slots, paused: Boolean(s.paused), key: [s.slots, Boolean(s.paused), ...active.map((r) => r.runId).sort()].join(" ") } : null;
	// the loop's picks: a running loop's only (a stopped one's would be a guess)
	const queued = s.running ? (s.queue?.ready ?? []).length : 0;
	// the full check's typical run time (the median of its last 20 runs, status times.full), its average wait in line,
	// and slower while checkTimes marks it
	const fullTimes = s.times?.full, recent = fullTimes?.last20, run = s.budget?.run;
	const roles = Object.entries(Object.groupBy(active, (r) => r.role ?? "session")).map(([r, list]) => `${list.length} ${r}${list.length === 1 ? "" : "s"}`);
	const spent = run ? Math.round(((run.completed?.usd ?? 0) + (run.active?.usd ?? 0)) * 100) / 100 : 0;
	const stats = [
		{ label: "Slots", value: `${active.length} / ${s.slots ?? "?"}`, sub: [roles.length ? roles.join(" · ") : s.running ? "none busy" : s.running === null ? "loop unknown" : "loop not running", ...(shrinking ? ["shrinking"] : [])].join(" · ") },
		{ label: "Main", value: main.word, tone: main.tone, ...(main.word === "failing" ? { sub: main.repair ? `repair ${main.repair}` : "its check fails" } : main.word === "checking" ? { sub: main.line.t.replace(/^main( ·)? /, "") } : {}) },
		recent?.runs ? { label: "Check", value: dur(recent.median), sub: `median of ${recent.runs}${recent.wait === null ? "" : ` · wait ${dur(recent.wait)}`}${fullTimes.slower ? " · slower" : ""}`, ...(fullTimes.slower ? { tone: "warning" } : {}) }
			: { label: "Check", value: "–", sub: "no check recorded" },
		...(run && run.limit != null ? [{ label: "Run budget", value: usd(spent), sub: `of ${usd(run.limit)} · ${Math.round((spent / run.limit) * 100)}%`, ...(BUDGET_TONE[run.state] !== "muted" ? { tone: BUDGET_TONE[run.state] } : {}) }] : []),
	];
	const src = base.source;
	const sync = !src ? null : src.ok === false ? { text: src.error || "the last sync failed", tone: "error" }
		: { text: src.ok ? `Synced ${ago(now, src.at, { secs: true }) || "just now"}` : "Not synced yet", tone: "muted" };
	return { ...base, update: updateReady, sync, waiting: active.filter((r) => inputs.has(r)).length, buttons: buttonsOf(ctl), controls: ctl, live,
		card: { main: { text: main.word, tone: main.tone }, meter: Number.isFinite(s.slots) ? { busy: active.length, slots: s.slots, text: `${busyText} busy` } : null,
			queue: s.running ? queued : null, check: recent?.runs ? { text: dur(recent.median), tone: fullTimes.slower ? "warning" : "success" } : null,
			collapsed: !(active.length + sess.idle.length) && !s.running },
		page: { badge: { text: stateShown.text, tone: stateShown.dot }, stats },
		rail: { detail: `${busyText} · ${stateShown.text}`, tone: dim ? "muted" : main.word === "failing" ? "error" : stateShown.dot } };
}

// Today's spend across the listed projects' sessions: running ones (all of them: they end today) and finished ones that
// ended at or after local midnight, each run once. A session without a known cost makes the total partial, never $0.
// shortcut: finished sessions come from status's recent list (100 newest per project), so a project that finishes more than
// 100 sessions in a day undercounts; make status read back to midnight if that happens.
function spentToday(running, finished, now) {
	const midnight = new Date(now).setHours(0, 0, 0, 0), seen = new Set(running.map((r) => r.runId));
	const today = finished.filter((r) => Date.parse(r.end) >= midnight && !seen.has(r.runId) && seen.add(r.runId));
	const t = tally([...running, ...today]);
	return { usd: t.usd, sessions: t.sessions, unknown: t.unknown, text: t.usd === null ? "unknown" : `${usd(t.usd)}${t.unknown ? "+" : ""}` };
}

// The figures across every project (facts: repoFacts' for each repo, sections: sectionOf's, in order; counted: the
// counted Needs you entries and kinds their breakdown (needKinds); outage: why the whole refresh failed, else null):
// - title: the running loops' busy/slots (fresh reads only: a stale read is what was, not what is) and how many Needs
//   you rows there are.
// - head: { meta, updated, stale, error }: how many projects are listed and loops running; updated: "updated just
//   now", or "stale · <name> updated <age> ago" for the oldest stale section, or "partial · <names> not fully read",
//   or "unavailable · no data read yet" (stale: true for all but the first); error: outage, else null.
// - stats: the Overview's four tiles ({ label, value, sub, tone? }): Busy, Needs you (its breakdown by kind), Main
//   (running loops with a fresh read whose main fails, each named with its repair issue; all ok while at least one such
//   loop runs, else none running) and Spent today (all.spent). null while no project is listed.
// - all: the head's all-actions (Start all, Stop all, Restart all) and the update notice: each acts on every listed
//   project it applies to (dirs), and the block runs that project's own action for each, one at a time per project, so
//   one that fails leaves the others acted on. none: why the button is disabled when it applies to none. update: the
//   loops running older code than this install that Restart can restart, null when there are none. spent: today's
//   spend ("$14.20", "$14.20+" when some cost is unknown) and the sessions it covers, from local midnight.
// - bar: the dashboard's status bar segments ({ key, icon, text, tone, side }; side "right" at its right edge).
// - totals: { loops, busy, slots, needs }; failing ([{ name, why }]) and startFailed (names) for blockStatus.
export function overviewOf({ facts, sections, counted, kinds, outage, now }) {
	let busy = 0, slots = 0, loops = 0, oldest = null;
	const failing = [], startFailed = [], partial = [], unavailable = [], running = [], finished = [];
	for (const f of facts) {
		if (f.partial) partial.push(f.name); else if (!f.s && f.error) unavailable.push(f.name);
		if (f.failedStart) startFailed.push(f.name);
		if (f.staleAt !== null && (oldest === null || f.staleAt < oldest.at)) oldest = { at: f.staleAt, name: f.name };
		if (!f.s) continue;
		if (f.fresh && f.s.running) {
			busy += f.active.length; slots += f.s.slots ?? 0; loops++;
			if (f.main.line.s === "error") failing.push({ name: f.name, why: f.main.repair ? `${f.name} · repair ${f.main.repair}` : f.name });
		}
		if (f.listed) { running.push(...f.s.active); finished.push(...f.s.recent); }
	}
	const title = ["Roundhouse", ...(slots ? [`${busy}/${slots} busy`] : []), ...(counted.length ? [plural(counted.length)] : [])].join(" · ");
	const projects = facts.filter((f) => f.listed).length;
	const bad = [...partial, ...unavailable];
	const head = { meta: `${count(projects, "project")} · ${count(loops, "loop")} running`, error: outage,
		updated: [oldest && `stale · ${oldest.name} updated ${ago(now, oldest.at, { secs: true })}`, bad.length && `${oldest ? "" : "partial · "}${bad.join(", ")} not fully read`,
			outage && !oldest && "unavailable · no data read yet"].filter(Boolean).join(" · ") || "updated just now",
		stale: Boolean(oldest || bad.length || outage) };
	const spent = spentToday(running, finished, now);
	const spentSub = `${count(spent.sessions, "session")}${spent.unknown ? ` · ${spent.unknown} cost${spent.unknown === 1 ? "" : "s"} unknown` : ""}`;
	const stats = projects ? [
		{ label: "Busy", value: `${busy}/${slots}`, sub: `${count(loops, "loop")} running` },
		{ label: "Needs you", value: String(counted.length), sub: kinds.length ? kinds.join(" · ") : "nothing waits", ...(counted.length ? { tone: "pending" } : {}) },
		failing.length ? { label: "Main", value: `${failing.length} failing`, sub: failing.map((f) => f.why).join(", "), tone: "error" } : loops ? { label: "Main", value: "all ok", tone: "success" } : { label: "Main", value: "none running" },
		{ label: "Spent today", value: spent.text, sub: spentSub },
	] : null;
	const dirsWith = (ok) => sections.filter((s) => s.listed && ok(s)).map((s) => s.dir);
	const offers = (act) => dirsWith((s) => s.controls.some((c) => c.act === act || c.confirm?.choices.some((x) => x.act === act)));
	const loopCount = (n) => `${n} loop${n === 1 ? "" : "s"}`;
	const stops = offers("stop-now"), finishing = dirsWith((s) => s.controls.some((c) => c.confirm?.choices.some((x) => x.act === "stop"))), updates = sections.filter((s) => s.listed && s.update);
	const stopping = stops.reduce((n, dir) => n + (sections.find((s) => s.dir === dir).controls.find((c) => c.confirm)?.confirm.running ?? 0), 0);
	const all = {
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
	const bar = [
		{ key: "loops", icon: "repeat", text: `${count(loops, "loop")} running · ${busy}/${slots} busy` },
		{ key: "needs", icon: "inbox", text: `${needN} need${needN === 1 ? "s" : ""} you`, ...(needN ? { tone: "warning" } : {}) },
		...(failing.length ? [{ key: "failing", icon: "x-circle", text: `main failing: ${failing.map((f) => f.name).join(", ")}`, tone: "error" }] : []),
		{ key: "spent", side: "right", text: spent.usd === null ? "spend unknown" : `${spent.text} today` },
		{ key: "updated", side: "right", icon: "clock", text: head.updated, ...(head.stale ? { tone: "warning" } : {}) },
	];
	return { title, head, stats, all, bar, totals: { loops, busy, slots, needs: needN }, failing, startFailed };
}

// Each project's scope label by dir (also a Needs you group's heading): its name, with its parent folder when another
// project has the same name, and its whole path (~ for home) when even that is shared.
export function labelsOf(sections, home) {
	const tallyBy = (key) => sections.reduce((m, s) => m.set(key(s), (m.get(key(s)) ?? 0) + 1), new Map());
	const parented = (s) => `${basename(dirname(s.dir))}/${s.name}`;
	const names = tallyBy((s) => s.name), parents = tallyBy(parented);
	const labels = new Map(sections.map((s) => [s.dir, names.get(s.name) === 1 ? s.name : parents.get(parented(s)) === 1 ? parented(s) : homePath(s.dir, home)]));
	return (dir) => labels.get(dir);
}

// What the `loops` block's dashboard (tern/ui/dashboard/main.luau) draws, handed over by tern/host/dashboard.luau on each answer:
// head (overviewOf's: meta, updated, stale, error), stats (the Overview's tiles, null with no
// project listed), bar (overviewOf's status bar), totals { loops, busy, slots, needs },
// projects [{ dir, dirs (its worktrees beside its checkout dir, whole: what a path an entry point names is matched to), name
// (its scope label), path, detail (its rail's busy/slots · state), tone (its rail's), needs (its count),
// badge ({ text, tone }: its state), main ({ text, tone } or null with no read), meter ({ busy, slots, text } or null), queue
// (its loop's ready issues while it runs, else null), check ({ text, tone } or null), stats (its page's tiles), tabs ([{ id,
// label, count }]: its Project mode's), sessions (its running sessions with a tab: { id, issue, title, role, state, tone,
// pane }), more (sessions left out), waiting (its sessions whose agent waits for input), update (an installed update waits
// for its Restart), collapsed (its card folds to its head: no loop and no session), live (the section's: { slots, paused,
// key } for a running, not draining loop, else null), buttons (its card's, shellButton's: { act, label, variant, confirm? }),
// issues (its Issues, Sessions and Feed views' key: shellIssuesOf, shellSessionsOf, shellFeedOf), listed (the block lists it: else a loop found
// running, which Add lists), setup (null once set up, else Set up's suggestions: { check, project, bound }) and sync (its
// source's last sync, { text, tone }, null with no source) }], all (the head's all-actions, as counts: { start, stop,
// restart: { label, count, none }, stop's confirm { head, lead, choices: [{ act, label, what, danger, count }] }, update:
// { text, sub, label, count } or null }) and needs (the counted Needs you rows, as the sidebar's, with project). Projects and
// needs keep their first SHELL_ROWS, each project's sessions its first SHELL_SESSIONS, each text its first SHELL_TEXT
// characters (ids, dirs and Set up's suggested check whole: they're what an event names or a field holds), more counting what each leaves out; a model still over
// SHELL_BYTES of JSON (long titles in many-byte characters) drops sessions, then needs, then projects from the end until it
// fits, counted the same.
export const SHELL_ROWS = 30, SHELL_SESSIONS = 8, SHELL_BYTES = 64 * 1024;
const SHELL_TEXT = 120;
const shellCap = (v, key) => (typeof v === "string" ? (key === "id" || key === "dir" || key === "check" || v.length <= SHELL_TEXT ? v : `${v.slice(0, SHELL_TEXT - 1)}…`)
	: Array.isArray(v) ? v.map((x) => shellCap(x, key === "dirs" ? "dir" : undefined)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shellCap(x, k)])) : v ?? null);
// A card button as the shell draws it: Stop's carries its confirm (its choices, each what it does), none of the flags a
// control runs (the host's own section has those).
const shellChoice = ({ act, label, what, danger, dirs }) => ({ act, label, what, danger: Boolean(danger), ...(dirs ? { count: dirs.length } : {}) });
export function shellButton({ act, label, variant }, controls) {
	const c = controls.find((x) => x.act === act && x.confirm)?.confirm;
	return { act, label, variant, ...(c ? { confirm: { head: c.head, lead: c.lead, choices: c.choices.map(shellChoice) } } : {}) };
}
export function shellOf({ head, stats, bar, totals, all, projects, needs }) {
	const counted = ({ label, dirs, none }) => ({ label, count: dirs.length, none });
	const allShown = { start: counted(all.start), restart: counted(all.restart),
		stop: { ...counted(all.stop), confirm: { head: all.stop.confirm.head, lead: all.stop.confirm.lead, choices: all.stop.confirm.choices.map(shellChoice) } },
		update: all.update && { text: all.update.text, sub: all.update.sub, label: all.update.label, count: all.update.dirs.length } };
	const shell = shellCap({ head: { meta: head.meta, updated: head.updated, stale: head.stale, error: head.error ?? null }, stats, bar: bar.map(({ key, icon, text, tone, side }) => ({ key, icon, text, tone, side })), totals, all: allShown,
		projects: projects.slice(0, SHELL_ROWS).map((p) => ({ ...p, sessions: p.sessions.slice(0, SHELL_SESSIONS), more: Math.max(0, p.sessions.length - SHELL_SESSIONS) })),
		needs: needs.slice(0, SHELL_ROWS), more: { projects: Math.max(0, projects.length - SHELL_ROWS), needs: Math.max(0, needs.length - SHELL_ROWS) } });
	const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
	let over = bytes(shell) - SHELL_BYTES;
	for (const p of [...shell.projects].reverse()) {
		while (over > 0 && p.sessions.length) { over -= bytes(p.sessions.pop()) + 1; p.more++; }
	}
	while (over > 0 && shell.needs.length) { over -= bytes(shell.needs.pop()) + 1; shell.more.needs++; }
	while (over > 0 && shell.projects.length) { over -= bytes(shell.projects.pop()) + 1; shell.more.projects++; }
	return shell;
}
