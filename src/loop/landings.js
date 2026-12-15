// After a landing (src/loop/loop.js): the open issues tied to each landed issue are checked once against what it delivered.
// makeLandingCheck(deps) is called once by the loop, which passes the state and effects it uses: landings
// (landings.json), running (its run records' map), models, time, the commands (run, kata, kataDo, escalate,
// showIssue), the feed (say, clock, clip, red), round, finishIfDone, and initializing(), draining() and gone() as
// getters. It returns checkLandings and landing() (a pass in flight, which the drain waits for).
import { guardedNamed, issueStatus, LANDING_SCHEMA, landingPrompt, ompPrint, readLanding, tell } from "./core.js";

export function makeLandingCheck({ landings, running, models, time, run, kata, kataDo, escalate, showIssue, say, clock, clip, red, round, finishIfDone, initializing, draining, gone }) {
	// ── after a landing ─────────────────────────────────────────────────────────────────────────
	// Each landing queued in landings.json (finalize's landing step, settlePublished's close) has the open issues tied to
	// it (tiedTo) checked once against what it delivered: one omp -p request on the evaluator's model (omp's default when
	// none is set) answers, per tied issue, holds, update (its new body or acceptance entries) or done (landingPrompt and
	// readLanding in core.js), each with why; the whole answer is checked before anything is written, so an answer out of
	// shape fails the landing with no issue touched. An update is applied with kata edit and explained in one comment; holds changes nothing.
	// An issue a session is generating or evaluating now isn't edited under it: the note goes to that session's inbox
	// (tell) and onto the issue as a comment. A done issue is never closed: it asks you (blocked). An answer that
	// names a guarded path its issue's text didn't (guardedNamed) is neither applied nor passed on. It runs beside
	// admission, never in front of it, one landing at a time, and starts none while draining (a pending one waits for the
	// next loop); only the tied issues themselves aren't admitted while their landing is pending (fill's busy). The feed
	// gets one line per landing: the issues checked and what was done to them, or, when the model or kata failed, the
	// landing and the error; a failed landing isn't tried again.
	let landing = false;
	async function checkLandings() {
		if (landing || initializing() || draining() || gone()) return;
		landing = true;
		round("landings");
		try {
			for (const l of landings.pending()) {
				if (draining() || gone()) break;
				try { await checkLanding(l); } catch (e) {
					l.state = "failed";
					l.error = e.message;
					try { landings.save(); } catch {}
					const handled = Object.keys(l.done);
					say(red(`${clock()}  ${l.id} landed at ${l.sha.slice(0, 8)}, but checking the issues tied to it failed: ${e.message}. It isn't tried again${handled.length ? ` (${handled.join(", ")} handled before it failed)` : ""}: read ${l.tied?.length ? l.tied.join(", ") : "them"} against what landed yourself.`));
				}
			}
		} finally { landing = false; round("landings done"); finishIfDone(); }
	}
	async function checkLanding(l) {
		const shown = await showIssue(l.id);
		if (!l.tied) { l.tied = await tiedTo(shown); landings.save(); }
		const deps = [];
		for (const id of l.tied) deps.push(await showIssue(id));
		const entries = (s) => s.children.filter((c) => (c.labels ?? []).includes("acceptance")).map((c) => ({ id: c.short_id, title: c.title, body: String(c.body ?? "") }));
		const texts = deps.map((s) => ({ id: s.issue.short_id, title: s.issue.title, body: String(s.issue.body ?? ""), acceptance: entries(s) }));
		if (texts.length && !l.plan) {
			l.plan = readLanding(await askLanding(shown, l.sha, texts), texts);
			landings.save();
		}
		const what = `${l.id} (${shown.issue.title}) landed at ${l.sha.slice(0, 12)}`;
		for (const [n, s] of deps.entries()) {
			const id = s.issue.short_id, p = l.plan[id];
			if (l.done[id] || p.verdict === "holds") continue;
			const t = texts[n];
			const named = guardedNamed([t.body, ...t.acceptance.flatMap((e) => [e.title, e.body])].join("\n"), [p.why, p.body ?? "", ...p.entries.flatMap((e) => [e.title ?? "", e.body ?? ""])].join("\n"));
			const proposed = [...(p.body ? [`Its body would become:\n\n${p.body}`] : []), ...p.entries.map((e) => `Acceptance entry ${e.id} would become: ${[e.title, e.body].filter(Boolean).join("\n\n")}`)].join("\n\n");
			const change = p.verdict === "done" ? `it looks to have delivered this issue's work already: ${p.why}` : `what it delivered changes this issue's plan: ${p.why}`;
			const session = [...running.values()].find((r) => r.id === id && r.state === "running");
			if (named.length) l.done[id] = `refused (names ${named.join(", ")})`;
			else if (session || ["building", "reviewing"].includes(issueStatus(s))) {
				const note = `roundhouse: ${what}, and ${change}${proposed ? `\n\n${proposed}` : ""}`;
				const sent = session ? tell(session.inboxFile, note, time.now()) : false;
				await kataDo(["comment", id, "-m", `${note}\n\nA session is working on this issue now, so its text isn't edited under it: ${sent ? "this note went to that session's inbox" : "that session has no inbox this loop can reach, so read this before its handoff"}.`], "roundhouse");
				l.done[id] = "told";
			} else if (p.verdict === "done") {
				await escalate(id, `roundhouse: ${what}, and ${change}\n\nIs this issue done? It stays open: close it if so, or reply with what is left to build.`);
				l.done[id] = "asked";
			} else {
				if (p.body) await kataDo(["edit", id, "--body", p.body], "roundhouse");
				for (const e of p.entries) await kataDo(["edit", e.id, ...(e.title ? ["--title", e.title] : []), ...(e.body ? ["--body", e.body] : [])], "roundhouse");
				const changed = [...(p.body ? ["its body"] : []), ...p.entries.map((e) => `acceptance entry ${e.id}`)].map((c, n) => (n ? c : `${c[0].toUpperCase()}${c.slice(1)}`));
				await kataDo(["comment", id, "-m", `roundhouse: ${what}. ${change[0].toUpperCase()}${change.slice(1)}${/[.!?]$/.test(change) ? "" : "."} ${changed.join(" and ")} ${changed.length === 1 ? "was" : "were"} updated to match.`], "roundhouse");
				l.done[id] = "updated";
			}
			landings.save();
		}
		l.state = "checked";
		landings.save();
		const ids = (pred) => Object.entries(l.done).filter(([, v]) => pred(v)).map(([k, v]) => (v.startsWith("refused") ? `${k} ${v}` : k));
		const [told, asked, refused] = [ids((v) => v === "told"), ids((v) => v === "asked"), ids((v) => v.startsWith("refused"))];
		say(`${clock()}  ${l.id} landed at ${l.sha.slice(0, 8)}: checked ${l.tied.join(", ") || "none (no open issue is tied to it)"} · updated ${ids((v) => v === "updated").join(", ") || "none"}`
			+ (told.length ? ` · told the sessions on ${told.join(", ")}` : "") + (asked.length ? ` · asks you whether ${asked.join(", ")} ${asked.length === 1 ? "is" : "are"} done` : "") + (refused.length ? ` · not applied: ${refused.join(", ")}` : ""));
	}
	// The open issues tied to a landed issue (shown): blocked by it, related to it, under its parent, or naming its id in
	// their own title or body or in an acceptance entry's (the entry stands for the issue it belongs to). Its own entries,
	// acceptance entries, closed issues and other projects' issues are left out. Their ids, sorted.
	async function tiedTo(shown) {
		const id = shown.issue.short_id, me = (end) => end?.short_id === id;
		const project = shown.links.flatMap((l) => [l.from, l.to]).find(me)?.project;
		const ids = new Set();
		for (const l of shown.links) {
			const other = me(l.from) ? l.to : l.from;
			if (other?.project !== project) continue;
			if (l.type === "blocks" && me(l.from)) ids.add(l.to.short_id);
			else if (l.type === "related") ids.add(other.short_id);
			else if (l.type === "parent" && me(l.from)) for (const c of (await showIssue(l.to.short_id)).children) ids.add(c.short_id);
		}
		const names = new RegExp(`(^|[^\\w])${id}($|[^\\w])`);
		const open = await kata("list", "--status", "open", "--limit", "0");
		for (const i of open.issues ?? open) {
			if (!names.test(`${i.title}\n${i.body ?? ""}`)) continue;
			if (!(i.labels ?? []).includes("acceptance")) { ids.add(i.short_id); continue; }
			const parent = (await showIssue(i.short_id)).links.find((l) => l.type === "parent" && l.from.short_id === i.short_id)?.to.short_id;
			if (parent) ids.add(parent);
		}
		for (const c of shown.children) ids.delete(c.short_id);
		ids.delete(id);
		const tied = [];
		for (const t of [...ids].sort()) {
			const s = await showIssue(t);
			if (s.issue.status === "open" && !s.labels.some((x) => x.label === "acceptance")) tied.push(t);
		}
		return tied;
	}
	// The model's answer for a landing (its text, for readLanding): the landed issue with its handoff, its evaluator's
	// last comments and its commits (those whose message names it, the Refs: trailer a session writes included), and the tied issues.
	async function askLanding(shown, sha, dependents) {
		const i = shown.issue, id = i.short_id, handoff = i.metadata?.["work.handoff"] ?? null;
		const log = await run(["git", "log", "-n", "20", "--stat=120", "--format=%h %s%n%b", "-E", `--grep=(^|[^[:alnum:]])${id}($|[^[:alnum:]])`, sha]);
		const landed = {
			id, title: i.title, commit: sha, body: clip(String(i.body ?? ""), 8000),
			acceptance: shown.children.filter((c) => (c.labels ?? []).includes("acceptance")).map((c) => ({ id: c.short_id, title: c.title, body: clip(String(c.body ?? ""), 2000) })),
			handoff: clip(typeof handoff === "string" ? handoff : JSON.stringify(handoff), 4000),
			evaluatorComments: shown.comments.filter((c) => c.author === "evaluator").slice(-3).map((c) => clip(String(c.body ?? ""), 4000)),
			commits: clip(log.code ? "" : log.out, 12000),
		};
		const prompt = landingPrompt(landed, dependents);
		// ponytail: one request per landing, kept to 400,000 characters for the model's context (ompPrint sends it on
		// stdin, so no OS argument limit applies); batch the tied issues if this is ever hit
		if (prompt.length > 400_000) throw new Error(`its ${dependents.length} tied issues are too long for one model request (${prompt.length} characters)`);
		const who = `the model ${models.evaluator ?? "omp's default"}`;
		// Structured (LANDING_SCHEMA); an omp too old for --output-schema is asked plainly, its answer read as strictly.
		const ask = (schema) => ompPrint(prompt, 600_000, models.evaluator, run, schema);
		try { return await ask(LANDING_SCHEMA).catch((e) => (e.noSchema ? ask(null) : Promise.reject(e))); } catch (e) { throw new Error(e.timedOut ? `${who} gave no answer within 10 minutes` : `${who} failed: ${e.message}`); }
	}
	return { checkLandings, landing: () => landing };
}
