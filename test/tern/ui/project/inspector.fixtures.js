// What `roundhouse issue <id> --json` answers for the inspector's cases (test/tern/ui/project/inspector.cases.luau), each
// the real command's output (src/issues/issue.ts's main) on a fake kata and a temp checkout's loop records, for the
// proj-rich issues of project.fixtures.js:
//   det-n601:      kite's n601: held on a question (needs you), urgent, under win; three acceptance criteria (two
//                  passed, one needs work), blocks `long`, two comments (the second a reply to the first) and six
//                  attempts (implementation, then reviews and revisions; one revision's cost not recorded)
//   det-n601-gone: the same read again after the first comment was removed: the reply's target is gone
//   det-win:       kite's win, a parent: its children (one closed), no comments and no attempts yet
//   det-k1:        kite's k1; det-k1-2: kite-2's own k1 (the same id, another issue)
//   det-md-*:      n601's read with another description: rich (every construct), hostile (unsafe links, an image, raw HTML), plain (long
//                  line, unsupported syntax, unclosed fence), blank and evil (text built to be slow, deeply nested)
//   proj-mix, det-mix: kite's mix, a parent, as the list (real towerView output, its loop running) and the detail read
//                  it from the same kata issues: a revision its session works on, a failed check, a dependency on an
//                  open issue, a question that needs you, an implementation whose session runs the check (Verifying:
//                  only the loop knows), publishing no session holds, a source mirror (nothing says), an acceptance
//                  criterion and closed ones by each reason (Done, Won't fix, Duplicate, Superseded, none given)
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../../../../src/issues/issue.ts";
import { identify } from "../../../support/identity.js";
import { issueTree } from "../../../../src/tower/issues.ts";
import { towerView } from "../../../../src/tower/tower-view.ts";
import { criterionDigest } from "../../../../src/issues/criteria.ts";
import { kite2, NOW } from "./project.fixtures.js";

const T0 = Date.parse("2026-12-10T09:00:00Z"), MIN = 60_000;
const at = (m) => new Date(T0 + m * MIN).toISOString();
const ref = (id, status = "open") => ({ short_id: id, status });
// a finding as an evaluator records it (src/issues/findings.ts); one made against other text is stale
const finding = (id, title, round, result, extra = {}) => ({ op: `f-${id}-${round}`, round, attempt: "e1", commit: "1".repeat(40), result, reason: "Checked on a cold launch",
	subject: { kind: "criterion", uid: `u-${id}`, id, digest: criterionDigest(title, ""), revision: null, contentRevision: null }, requirementsDigest: "x",
	evidence: [{ kind: "command", command: "bun test restore", exit: result === "passed" ? 0 : 1 }], at: "2026-12-10T08:30:00Z", ...extra });
const crit = (id, title, closed, findings) => ({ short_id: id, uid: `u-${id}`, title, status: closed ? "closed" : "open", closed_reason: closed ? "done" : null, created_at: at(-60), labels: ["acceptance"],
	metadata: findings ? { "roundhouse.findings": JSON.stringify({ version: 1, rounds: findings }) } : {} });
const c1 = { uid: "01C1", handle: "c:aaaa01", author: "evaluator", created_at: at(40), body: "The last active window appears twice on a cold launch. The restore path and the default window path both run." };
const c2 = { uid: "01C2", handle: "c:aaaa02", author: "generator", created_at: at(70), body: "I can isolate the two launch paths with a regression test.",
	reply_to_uid: "01C1", reply_kind: "reply", reply: { uid: "01C1", handle: "c:aaaa01", kind: "reply", author: "evaluator", body: c1.body } };
const n601 = (comments) => ({
	issue: { short_id: "n601", title: "Restore windows after a crash without reopening the last active window twice", status: "open", priority: 0, owner: null,
		body: "Reopen each project window exactly once. Restore its document, the selected tab and the position of each split.", created_at: at(-120), updated_at: at(100),
		metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", "work.attention_msg": "Which window wins?", "work.status_reason": "question", "work.branch": "n601" },
		parent: ref("win") },
	labels: [{ label: "enhancement" }],
	children: [crit("ac1", "Restore all windows after a forced quit.", true),
		crit("ac2", "Open the last active window exactly once.", false, [finding("ac2", "Open the last active window exactly once.", 1, "failed", { reason: "Two windows opened after a forced quit" })]),
		crit("ac3", "Preserve the selected document.", true, [finding("ac3", "Preserve the selected document, as it was.", 1, "passed")])],
	links: [{ type: "blocks", from: ref("n601"), to: ref("long") }],
	comments,
});
const SHOWN = {
	kite: {
		n601: n601([c1, c2]),
		win: { issue: { short_id: "win", title: "Window restoration", status: "open", priority: 1, body: "", created_at: at(-200), updated_at: at(0), metadata: { "work.status": "ready" } },
			labels: [], links: [], comments: [],
			children: [{ short_id: "n601", title: "Restore windows after a crash without reopening the last active window twice", status: "open", metadata: { "work.status": "blocked" } },
				{ short_id: "lay", title: "Session layout", status: "open", metadata: { "work.status": "ready" } },
				{ short_id: "d1", title: "Reopen each window exactly once", status: "closed", metadata: { "work.status": "approved" } }] },
		k1: { issue: { short_id: "k1", title: "Reopen each window exactly once", status: "open", body: "kite's own k1.", metadata: { "work.status": "ready" } }, labels: [], links: [], comments: [] },
		long: { issue: { short_id: "long", title: "Retain split ratios across display changes", status: "open" } },
	},
	"kite-2": { k1: { issue: { short_id: "k1", title: "Kite-2's own first issue", status: "open", body: "kite-2's own k1.", metadata: { "work.status": "ready" } }, labels: [], links: [], comments: [] } },
};

// mix and its children as kata lists them (and kata show gives a child), recent enough for the list's closed ones
const mixAt = (m) => new Date(NOW + m * MIN).toISOString();
const mixIssue = (id, title, metadata, extra = {}) => ({ short_id: id, qualified_id: `kite#${id}`, project: "kite", title, status: "open", priority: 2, labels: [],
	created_at: mixAt(-600), updated_at: mixAt(-60), child_counts: { open: 0, total: 0 }, metadata, parent: { short_id: "mix", project: "kite", qualified_id: "kite#mix", status: "open" }, ...extra });
const mixShut = (id, title, closed_reason) => mixIssue(id, title, { "work.status": "approved" }, { status: "closed", closed_at: mixAt(-30), closed_reason });
const MIX = mixIssue("mix", "Release checklist", { "work.status": "ready" }, { parent: undefined, child_counts: { open: 8, total: 13 } });
const MIX_KIDS = [
	mixIssue("rev", "Tighten the restore path", { "work.status": "building", "work.status_before": "rejected", "work.status_reason": "review" }, { owner: "generator" }),
	mixIssue("fix", "Repair the launch test", { "work.status": "rejected", "work.status_reason": "verification" }),
	mixIssue("dep", "Publish the notes", { "work.status": "ready" }, { blocked_by: [{ short_id: "fix", qualified_id: "kite#fix", project: "kite", status: "open" }] }),
	mixIssue("ask", "Choose the default theme", { "work.status": "blocked", "work.status_before": "ready", "work.status_reason": "question", "work.attention": "needs-human", "work.attention_msg": "Light or dark?" }),
	mixIssue("ver", "Sign the build", { "work.status": "building", "work.status_before": "ready" }, { owner: "generator" }),
	mixIssue("pub", "Merge the changelog", { "work.status": "approved" }),
	mixIssue("src", "WEB-7 mirror", {}, { labels: ["source"] }),
	mixIssue("acm", "The build is signed", {}, { labels: ["acceptance"] }),
	mixShut("dn", "Bump the version", "done"), mixShut("wf", "Drop the legacy installer", "wontfix"), mixShut("du", "Bump the version again", "duplicate"),
	mixShut("sp", "Old release script", "superseded"), mixShut("nr", "Tidy the readme", null),
];
SHOWN.kite.mix = { issue: { ...MIX, body: "" }, labels: [], links: [], comments: [], children: MIX_KIDS };
// the loop runs rev's and ver's sessions; ver's holds the check
const run = (runId, id, session) => ({ runId, id, role: "generator", title: id, state: "running", start: NOW - 4 * MIN, tab: runId, session });
const mixRepo = { dir: "/r/kite", dirs: ["/r/kite"], name: "kite", listed: true, last: null, error: null, waiting: [], feed: [],
	status: { running: true, slots: 3, main: { status: "ok" }, pending: [], recent: [], active: [run("7", "rev", "s-rev"), run("8", "ver", "s-ver")],
		verify: { concurrent: 1, holders: [{ pid: 7, for: "ver", issue: "ver", session: "s-ver", slot: 0, since: NOW - MIN }], waiting: [] } },
	issues: issueTree([MIX, ...MIX_KIDS.filter((i) => i.status === "open")], MIX_KIDS.filter((i) => i.status === "closed"), { ready: [], notReady: [] }, NOW, 3) };

// n601's sessions: implementation, then three reviews that sent it back and two revisions; the last review's message
const rec = (runId, role, from, mins, work, extra = {}) => ({ runId, id: "n601", role, start: at(from), end: at(from + mins), exit: 0, status: "open", work, model: role === "evaluator" ? "anthropic/claude-opus:high" : "openai/gpt-6:medium", modelRole: null, wt: "/r/kite/.worktrees/n601", ...extra });
const LOG = [
	rec("r1", "generator", 0, 12, "review", { omp: { cost: 2.14 }, handoff: { message: "Restores each window once", reported: { commit: "a".repeat(40), acceptance: ["ac1", "ac3"], evidence: [".evidence/n601/restore.png"], blocker: null }, acceptance: { changed: [{ id: "ac1", from: "open", to: "closed" }, { id: "ac3", from: "open", to: "closed" }] } } }),
	rec("r2", "evaluator", 15, 3, "rejected", { omp: { cost: 0.55 }, handoff: { message: "A second window opens on a cold launch" } }),
	rec("r3", "generator", 20, 6, "review", { cause: "review", omp: { cost: 1.2 }, handoff: { message: "Guarded the default launch path" } }),
	rec("r4", "evaluator", 30, 4, "rejected", { omp: { cost: 0.81 }, handoff: { message: "Still two windows after a forced quit" } }),
	rec("r5", "generator", 40, 9, "review", { cause: "review", handoff: { message: "Added a regression test for both launch paths" }, notes: ["kept /r/kite/.worktrees/n601: open"] }),
	rec("r6", "evaluator", 55, 3, "rejected", { omp: { cost: 0.62 }, handoff: { message: "The regression test restores one window, but a second one still opens when the default launch handler runs." } }),
];

async function read(project, id, logged) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "rh-inspector-"))), common = join(root, ".git"), env = { HOME: root, XDG_STATE_HOME: join(root, "state") };
	mkdirSync(common);
	const state = identify(root, env); // the project's state dir, as roundhouse init leaves it
	writeFileSync(join(state, "log.jsonl"), logged.map((r) => JSON.stringify(r)).join("\n"));
	const shown = SHOWN[project];
	const run = (cmd) => {
		// main's config sits at the checkout's top; kata lists none of these issues, so no
		// publication is drawn: publication.fixtures.js covers it
		if (cmd.includes("--show-toplevel")) { writeFileSync(join(root, ".roundhouse/config.json"), '{"check":"true"}'); return { code: 0, out: `${common}\n${root}`, err: "" }; }
		if (cmd[0] === "git") return { code: 0, out: common, err: "" };
		if (cmd[1] === "list") return { code: 0, out: JSON.stringify({ issues: [] }), err: "" };
		if (cmd[1] === "docbank") return { code: 0, out: JSON.stringify({ attachments: id === "n601" ? { "01F": { name: "restore.png", size: 48_213 } } : {} }), err: "" };
		const s = cmd[1] === "show" ? shown[cmd[2]] : null;
		return s ? { code: 0, out: JSON.stringify(s), err: "" } : { code: 4, out: "", err: "not found" };
	};
	const out = [];
	const code = await main({ argv: ["issue", id, "--json"], env, run: async (cmd) => run(cmd), stdout: (s) => out.push(s), stderr: (s) => out.push(s) });
	if (code !== 0) throw new Error(`issue ${id}: ${out.join("\n")}`);
	return out.join("");
}

// n601 read again with another description: the issue's own fields, the description as `roundhouse issue --json` hands it over
async function described(body) {
	const saved = SHOWN.kite.n601.issue.body;
	SHOWN.kite.n601.issue.body = body;
	try { return await read("kite", "n601", LOG); } finally { SHOWN.kite.n601.issue.body = saved; }
}

export async function fixtures() {
	const gone = await (async () => {
		const saved = SHOWN.kite.n601;
		SHOWN.kite.n601 = n601([{ ...c2, reply: { ...c2.reply, body: "" } }]); // c1 deleted: c2 still says what it answered
		try { return await read("kite", "n601", LOG); } finally { SHOWN.kite.n601 = saved; }
	})();
	return {
		"det-md-rich": await described("# Plan\n\nReopen **each** window *once*; see `restore()` and [the doc](https://example.com/doc).\nSecond line.\n\n"
			+ "1. First\n2. Second\n   - nested point\n- [x] done step\n- [ ] open step\n\n> quoted **note**\n\n```lua\n  local x = 1\n**not bold** [x](javascript:alert(1))\n\tkept\n```\n\n---\n"),
		"det-md-hostile": await described("[click](javascript:alert(1)) and [rel](docs/a.md) and ![pic](https://evil.example/x.png) <script>alert(1)</script> <https://example.com/a>\n\n"
			+ "[data](data:text/html;base64,AAAA) [file](file:///etc/passwd) [ref][1]\n\n[1]: roundhouse://answer/1"),
		"det-md-plain": await described("Just words,\nover two lines.\n\n" + "verylongwordwithoutbreaks".repeat(40) + "\n\nTitle\n=====\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n**unclosed and [broken](link and `tick\n\n```sh\nnever closed\n  still code"),
		"det-md-blank": await described("  \n\n \t\n"),
		"det-md-evil": await described("*a [b ".repeat(1500) + "\n\n" + "> ".repeat(40) + "deep quote\n\n" + "- ".repeat(40) + "deep list"),
		"det-n601": await read("kite", "n601", LOG),
		"det-n601-gone": gone,
		"det-win": await read("kite", "win", []),
		"det-k1": await read("kite", "k1", []),
		"det-k1-2": await read("kite-2", "k1", []),
		"det-mix": await read("kite", "mix", []),
		"proj-mix": JSON.stringify(towerView([mixRepo, kite2], NOW, { 7: "working", 8: "working" }, {})),
	};
}
