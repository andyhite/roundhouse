// The tower's Runs: what the Project block's inspector offers and shows about the Runs of one project (runsOf), from its
// status read and its issue tree. Pure; towerView (src/tower/tower-view.js) hands it each project's facts and issueTree
// list. The Run itself is the loop's (src/loop/scopes.js); `roundhouse run` and `roundhouse --run` check every start and
// control again, so an offer here is what the block draws, never what lets a Run start.

const PHASE = { stopping: "Stopping", paused: "Paused", running: "Running", approval: "Awaiting approval", merge: "Awaiting merge", waiting: "Waiting" };
const MAX_MODELS = 12;
const labelled = (i, l) => i.labels.includes(l);
const waitsOnYou = (i) => ["needs-human", "stuck"].includes(i.attention?.state);
const plural = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
// A model selector as a person reads it: null is the project's own (its model or route).
const modelText = (m) => m ?? "Project routing";

// What an ended Run's history line says it came to (scopes.js endScope's outcome and publication).
function outcomeOf(r) {
	const st = r.outcome?.status;
	if (st === "stopped") return "Stopped";
	if (st === "gone") return "Ended";
	if (st !== "closed") return "Ended";
	if (r.publication?.state === "published") return "Merged";
	if (r.publication?.state === "per issue") return "Done";
	return "Closed";
}

// The selectors a Run may pick for a role: the ones the project's config names (model, its roles, the route's tiers),
// each once, at most MAX_MODELS. Never a selector nothing configures.
function modelsOf(config) {
	const out = new Set(), add = (v) => { if (typeof v === "string" && v.trim()) out.add(v.trim()); };
	const m = config?.model;
	if (typeof m === "string") add(m);
	else if (m && typeof m === "object") for (const k of ["default", "generator", "evaluator"]) add(m[k]);
	for (const t of Object.values(config?.route?.tiers ?? {})) add(typeof t === "string" ? t : t?.model);
	return [...out].slice(0, MAX_MODELS);
}

// One project's Runs (s: its status read, null with none; list: issueTree's rows, the issue view's in the same order;
// live: the read is fresh and whole, so it may offer a start). Returns null with no read, else:
// - owner: the running loop's run as `--owner` takes it (owner.json run, the loop's start in ms, in decimal: the CLI compares
//   String(owner.run)); "none" with no loop; null when the running loop names no such run (from before Runs, or unreadable),
//   so no control is offered under a token the CLI would refuse;
// - active: each active Run { id, kind, issue, state
//   (stopping, paused, running, approval, merge or waiting), label (its words), revision, workers (an issue Run's 1), busy
//   (its sessions running now), progress ({ closed, total } of an epic Run's members, live: one added counts, one closed
//   long ago counts closed; null for an issue Run), note (what it waits for: the merge request and its target, or that
//   nothing is ready), models ({ generator, evaluator }: selectors, null for the project's) };
// - history: { [issue]: [{ id, text, reason, ended }] }: its ended Runs, newest first, each one line as History shows it;
// - offers: { [issue]: { kind, open, ready, waiting, external: [{ id, title }] } }: the issues a Run may start on now, while
//   live: an issue the loop would pick (in the queue, unowned, a leaf) or a parent with open work under it (unowned, not
//   waiting on you, no acceptance or tracker mirror), neither in a Run nor under or over an issue in one. An epic's open
//   counts its open descendants that are work, ready the ones the loop would pick now, external the open issues outside
//   it that block them (the Run never takes those);
// - models: the selectors the dialog offers beside Project routing (modelsOf).
export function runsOf(s, list, live) {
	if (!s) return null;
	const byId = new Map(list.map((i) => [i.id, i]));
	const runs = Array.isArray(s.runs) ? s.runs.filter((r) => r && typeof r.id === "string" && typeof r.issue === "string") : [];
	const active = s.active ?? [], merging = Array.isArray(s.merging) ? s.merging : [];
	const held = new Set(runs.flatMap((r) => [r.issue, ...(Array.isArray(r.members) ? r.members : [])]));
	const under = (id) => list.filter((i) => i.path?.includes(id) && !labelled(i, "acceptance"));
	const owner = !s.running ? "none" : Number.isSafeInteger(s.run) && s.run >= 0 ? String(s.run) : null;
	const out = { owner, active: [], history: {}, offers: {}, models: modelsOf(s.config?.effective) };
	for (const r of runs) {
		const busy = active.filter((x) => x.scope === r.id).length;
		const pr = merging.find((m) => m.id === r.issue && (m.wait === "approval" || m.wait === "merge"));
		const state = r.stopping ? "stopping" : r.paused ? "paused" : busy ? "running" : pr ? pr.wait : "waiting";
		const members = Array.isArray(r.members) ? r.members : [];
		const open = members.filter((m) => byId.get(m)?.state === "open").length;
		const note = state === "approval" || state === "merge" ? `Merge request${pr.pr?.number ? ` !${pr.pr.number}` : ""} · ${r.plan?.root ? "main" : r.plan?.base ?? "main"}`
			: state === "waiting" ? "Waiting on prerequisites or an existing hold." : "";
		out.active.push({ id: r.id, kind: r.kind === "epic" ? "epic" : "issue", issue: r.issue, state, label: PHASE[state],
			revision: Number.isSafeInteger(r.revision) ? r.revision : 0, workers: r.kind === "epic" ? r.workers ?? 1 : 1, busy,
			progress: r.kind === "epic" ? { closed: members.length - open, total: members.length } : null, note,
			models: { generator: r.models?.generator ?? null, evaluator: r.models?.evaluator ?? null } });
	}
	for (const r of Array.isArray(s.endedRuns) ? s.endedRuns : []) {
		if (!r || typeof r.issue !== "string") continue;
		const p = r.plan ?? {}, n = r.kind === "epic" ? r.workers ?? 1 : 1;
		const usd = typeof r.spend?.usd === "number" ? ` · $${r.spend.usd.toFixed(2)}${r.spend.unknown ? "+" : ""}` : "";
		const text = [`Manual Run · ${outcomeOf(r)}`, plural(n, "worker"), `${modelText(r.models?.generator)} / ${modelText(r.models?.evaluator)}`,
			p.root ? p.branch : p.base ?? "main", p.publish].filter(Boolean).join(" · ") + usd;
		(out.history[r.issue] ??= []).push({ id: r.id, text, reason: typeof r.outcome?.reason === "string" ? r.outcome.reason : "", ended: r.ended ?? null });
	}
	if (!live) return out;
	for (const i of list) {
		if (i.state !== "open" || i.context || labelled(i, "acceptance") || labelled(i, "source") || i.owner || held.has(i.id)) continue;
		if (i.path?.some((p) => held.has(p))) continue; // inside a Run already: that Run's
		const work = under(i.id), openWork = work.filter((x) => x.state === "open");
		if (openWork.length) {
			if (waitsOnYou(i) || openWork.some((x) => held.has(x.id))) continue;
			const ids = new Set(work.map((x) => x.id));
			const isLeaf = (x) => !openWork.some((y) => y.parent === x.id);
			// picked by the loop now: in its queue, a leaf, unowned and with no open blocker
			const ready = openWork.filter((x) => x.queue != null && isLeaf(x) && !x.owner && !x.blockedBy.length).length;
			const external = [...new Set(openWork.flatMap((x) => x.blockedBy).filter((b) => !ids.has(b) && b !== i.id))].map((b) => ({ id: b, title: byId.get(b)?.title ?? b }));
			out.offers[i.id] = { kind: "epic", open: openWork.length, ready, waiting: openWork.length - ready, external };
		} else if (i.queue != null && !i.blockedBy.length) {
			out.offers[i.id] = { kind: "issue", open: 1, ready: 1, waiting: 0, external: [] };
		}
	}
	return out;
}

// The Issues rows say a Run's state on its own issue (rows: issueView's, changed in place): an epic Run's parent, and an
// issue Run's issue while no session shows its own activity. Its key is the browser's: run (it runs), run-wait (paused,
// stopping or waiting for work), awaiting-approval or awaiting-merge (its merge request).
const RUN_KEY = { running: "run", paused: "run-wait", stopping: "run-wait", waiting: "run-wait", approval: "awaiting-approval", merge: "awaiting-merge" };
export function markRuns(rows, runs) {
	for (const r of runs?.active ?? []) {
		const row = rows.find((x) => x.issue === r.issue && !x.closed && !x.context);
		if (row && (r.kind === "epic" || !row.activity)) row.activity = { key: RUN_KEY[r.state], label: r.label, run: true };
	}
}
