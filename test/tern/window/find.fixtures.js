// The tower answers test/tern/window/find.cases.luau draws: real towerView output (src/tower/tower-view.ts), each project's issues read
// as roundhouse tower reads them (issueTree over kata's open list and next --queue's answer, src/loop/next.ts queue).
import { readFileSync } from "node:fs";
import { queue } from "../../../src/loop/next.ts";
import { issueTree } from "../../../src/tower/issues.ts";
import { towerView } from "../../../src/tower/tower-view.ts";

// plugin.toml's [[lenses]], and which one claims each command line (Tern's rule: the first lens in manifest order with a
// glob matching the program and its arguments joined by spaces; `*` any run, `?` one character), "none" for none
const lenses = Bun.TOML.parse(readFileSync(new URL("../../../plugin.toml", import.meta.url), "utf8")).lenses ?? [];
const glob = (g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
const claim = (line) => lenses.find((l) => l.match.some((g) => glob(g).test(line)))?.id ?? null;
const LINES = ["roundhouse next --queue", "roundhouse waiting", "roundhouse next", "roundhouse next --claim", "roundhouse next --queue --claim",
	"roundhouse next --claim --role generator", "roundhouse run --session x", "roundhouse status", "roundhouse status --json", "roundhouse reply ab -m hi",
	"roundhouse --stop", "roundhouse approve ab", "roundhouse merge b --verified s", "roundhouse waiting --json", "kata list"];

const NOW = 1_800_000_000_000, HOUR = 3_600_000;
const iso = (agoMs) => new Date(NOW - agoMs).toISOString();
const status = (o = {}) => ({ running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [], ...o });
const issue = (n, id, title, { priority = null, blockedBy } = {}) => ({
	short_id: id, title, status: "open", priority, owner: null, labels: [], created_at: iso((100 - n) * HOUR), updated_at: iso(HOUR),
	child_counts: { open: 0, total: 0 }, metadata: { "intake.done": "done", "work.status": "ready" },
	...(blockedBy ? { blocked_by: [{ short_id: blockedBy, status: "open" }] } : {}),
});
// kata ready (the unblocked ones) and --queue's answer from them, through issueTree, as roundhouse tower reads a project
const read = (open) => issueTree(open, [], queue(open.filter((i) => !i.blocked_by), open, { today: iso(0).slice(0, 10) }), NOW);
const session = { runId: "r-g1", id: "g1", role: "generator", state: "running", start: NOW - 60_000, tab: "7", title: "Fix the widget", session: "alpha-g1" };
const alphaIssues = [issue(1, "top", "Top task", { priority: 0 }), issue(2, "low", "Low task", { priority: 3 }), issue(3, "blk", "Blocked work", { priority: 1, blockedBy: "top" })];
const alpha = (issues = alphaIssues) => ({ dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], feed: [],
	status: status({ active: [session] }), issues: read(issues), issuesError: null });
// beta has an issue of the same id as alpha's first pick
const beta = { dir: "/r/beta", name: "beta", listed: true, last: null, error: null, waiting: [], feed: [], status: status(), issues: read([issue(1, "top", "Beta's top", { priority: 1 })]), issuesError: null };
// a project with more queued issues than Find… lists
const many = { dir: "/r/many", name: "many", listed: true, last: null, error: null, waiting: [], feed: [], status: status(),
	issues: read(Array.from({ length: 60 }, (_, n) => issue(n, `m${n + 1}`, `Many ${n + 1}`, { priority: 2 }))), issuesError: null };
const view = (repos) => JSON.stringify(towerView(repos, NOW, { 7: "working" }, {}));

export function fixtures() {
	return {
		"find-two": view([alpha(), beta]),
		// the next answer: alpha's Top task gone (closed, deleted), the rest as it was
		"find-notop": view([alpha(alphaIssues.slice(1)), beta]),
		"find-many": view([many]),
		"find-none": view([]),
		// the manifest's lens ids, and the lens each command line gets ("none": no lens)
		"lens-ids": JSON.stringify(lenses.map((l) => l.id)),
		"lens-claims": JSON.stringify(Object.fromEntries(LINES.map((l) => [l, claim(l) ?? "none"]))),
	};
}
