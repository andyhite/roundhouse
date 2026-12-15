// Intake (src/loop/loop.js): before each admission pass, every open issue with no work.status gets one (triage for a new
// issue, core statusMigration), and every new open issue is marked intake.done once and admitted (triage → ready) or held (blocked). makeIntake(deps) is
// called once by the loop, which passes the state and effects it uses: config, human (whose kata actor the user is),
// gateway (judgeType systemone's, or null), judge (model.judge, the selector the gateway's judge model is asked as), statusDir, checks (checks.json: the repair issue skips intake), time, the commands
// (kata, kataDo, must, showIssue), the feed (say, clock and its colours), and draining() and gone() as getters. It
// returns intake().
import { intakeKind, intakeOutcome, intakeQuestions, issueStatus, judgeIntake, migrateStatuses, moveStatus, pruneBudgets } from "./core.js";

export function makeIntake({ config, human, gateway, judge, statusDir, checks, time, kata, kataDo, must, showIssue, say, clock, bold, red, yellow, draining, gone }) {
	// ── intake ──────────────────────────────────────────────────────────────────────────────────
	// Before each admission pass, every open issue without intake.done goes through intake once (roundhouse next skips it
	// until then; see intakeKind, intakeQuestions and intakeOutcome in core.js): with judgeType systemone, one SystemOne request
	// per issue through the gateway; without it, only a priority for an issue that has none. A failed request leaves the
	// issue for the next pass and skips this pass's other judged issues; it warns once per run of failures. An issue whose
	// author isn't trusted (you, generator, evaluator, roundhouse or config.authors) is held (blocked, waiting on you), unjudged.
	// Intake never edits a title or body, closes an issue or changes a priority it didn't set. One pass at a time: an
	// admission that finds one running admits without waiting for it. A write that fails for one issue is warned once per
	// issue and leaves it for the next pass; the others still go through.
	let intaking = false, intakeFailing = false;
	const intakeWarned = new Set();
	const trusted = new Set([human, "generator", "evaluator", "roundhouse", ...config.authors]);
	// Returns what it listed (with which schedules have come due, the one change in readiness no edit makes), for
	// refreshQueue; null when another pass is running.
	async function intake() {
		if (intaking) return null;
		intaking = true;
		try {
			const listed = await kata("list", "--status", "open", "--limit", "0");
			pruneBudgets(statusDir, (listed.issues ?? listed).map((i) => i.short_id)); // a closed issue's own budget ends with it
			await migrateStatuses(kataDo, listed.issues ?? listed); // a new issue's first status: triage
			const now = time.now(), seen = JSON.stringify([listed, (listed.issues ?? listed).filter((i) => i.scheduled_on && Date.parse(i.scheduled_on) <= now).map((i) => i.short_id)]);
			let judgeDown = false;
			for (const i of (listed.issues ?? listed).filter((i) => i.metadata?.["intake.done"] == null)) {
				if (draining() || gone()) return seen;
				const id = i.short_id;
				try {
					const kind = intakeKind(i, checks.state.repair?.issue);
					if (kind === "wait") continue;
					if (kind === "exempt") {
						if (issueStatus(i) === "triage") await moveStatus(kataDo, id, i, "triage", "ready", { as: "roundhouse" });
						await kataDo(["meta", "set", id, "intake.done", "exempt"], "roundhouse"); intakeWarned.delete(id); continue;
					}
					const stranger = !trusted.has(i.author);
					if (judgeDown && !stranger) continue;
					let judged = null;
					if (gateway && !stranger) {
						try {
							judged = await judgeIssue(i);
							intakeFailing = false;
						} catch (e) {
							if (!intakeFailing) say(yellow(`${clock()}  The intake judge ${judge} failed on ${id} (${e.message}); new issues wait for intake until it answers.`));
							intakeFailing = judgeDown = true;
							continue;
						}
					}
					const o = intakeOutcome(i, judged, config.intake.defaultPriority, stranger);
					if (o.priority != null) {
						await kataDo(["edit", id, "--priority", String(o.priority)], "roundhouse");
						await kataDo(["meta", "set", id, "priority.source", o.source], "roundhouse");
					}
					if (o.related) await kataDo(["edit", id, "--related", o.related], "roundhouse");
					// A loop that ended between the comment and intake.done (a kill) finds its comment here: never post it twice.
					if (o.notes.length && !(await showIssue(id)).comments.some((c) => c.author === "roundhouse" && String(c.body).startsWith("roundhouse intake:"))) await kataDo(["comment", id, "-m", `roundhouse intake: ${o.notes.join("\n\n")}`], "roundhouse");
					// asked: held, waiting on you, and admitted (ready) once you reply
					if (o.ask) await moveStatus(kataDo, id, i, undefined, "blocked", { as: "roundhouse", before: "ready", attention: "needs-human", reason: o.reason });
					else if (issueStatus(i) === "triage") await moveStatus(kataDo, id, i, "triage", "ready", { as: "roundhouse" });
					await kataDo(["meta", "set", id, "intake.done", o.ask ? "asked" : "done"], "roundhouse");
					intakeWarned.delete(id);
					say(`${clock()}  intake ${bold(id)}: ${o.feed.join(" · ")}`);
				} catch (e) { // this issue's write failed: the rest still go through intake; it's tried again next pass
					if (!intakeWarned.has(id)) say(red(`${clock()}  intake ${id}: ${e.message}; it waits for the next pass.`));
					intakeWarned.add(id);
				}
			}
			return seen;
		} finally { intaking = false; }
	}
	// The judge's one request for an issue: its text and acceptance children, and up to 5 open, non-acceptance issues
	// kata search finds by its title as duplicate candidates. ponytail: body cut at a fixed length, as routeState's; and
	// kata's lexical search (no embeddings configured) matches every word of the title, so it finds few candidates.
	async function judgeIssue(i) {
		const shown = await showIssue(i.short_id);
		const found = JSON.parse(await must(["kata", "search", "--json", "--status", "open", "--no-label", "acceptance", "--limit", "6", "--", i.title]));
		const candidates = (found.results ?? []).map((r) => r.issue).filter((c) => c?.short_id && c.short_id !== i.short_id && c.short_id !== "none").slice(0, 5);
		const state = {
			title: i.title, body: String(shown.issue.body ?? "").slice(0, 8000),
			acceptance: shown.children.filter((c) => (c.labels ?? []).includes("acceptance")).map((c) => ({ title: c.title, body: String(c.body ?? "").slice(0, 1000) })),
		};
		return judgeIntake(gateway, judge, state, intakeQuestions({ needsPriority: i.priority == null, candidates }));
	}
	return { intake };
}
