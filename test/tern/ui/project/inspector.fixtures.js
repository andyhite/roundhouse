// What `roundhouse issue <id> --json` answers for the inspector's cases (test/tern/ui/project/inspector.cases.luau), each
// the real command's output (src/issues/issue.js's main) on a fake kata and a temp checkout's loop records, for the
// proj-rich issues of project.fixtures.js:
//   det-n601:      kite's n601: held on a question (needs you), urgent, under win; three acceptance criteria (two
//                  passed, one needs work), blocks `long`, two comments (the second a reply to the first) and six
//                  attempts (implementation, then reviews and revisions; one revision's cost not recorded)
//   det-n601-gone: the same read again after the first comment was removed: the reply's target is gone
//   det-win:       kite's win, a parent: its children (one closed), no comments and no attempts yet
//   det-k1:        kite's k1; det-k1-2: kite-2's own k1 (the same id, another issue)
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../../../../src/issues/issue.js";

const T0 = Date.parse("2026-12-10T09:00:00Z"), MIN = 60_000;
const at = (m) => new Date(T0 + m * MIN).toISOString();
const ref = (id, status = "open") => ({ short_id: id, status });
const crit = (id, title, closed) => ({ short_id: id, title, status: closed ? "closed" : "open", closed_reason: closed ? "done" : null, created_at: at(-60), labels: ["acceptance"] });
const c1 = { uid: "01C1", handle: "c:aaaa01", author: "evaluator", created_at: at(40), body: "The last active window appears twice on a cold launch. The restore path and the default window path both run." };
const c2 = { uid: "01C2", handle: "c:aaaa02", author: "generator", created_at: at(70), body: "I can isolate the two launch paths with a regression test.",
	reply_to_uid: "01C1", reply_kind: "reply", reply: { uid: "01C1", handle: "c:aaaa01", kind: "reply", author: "evaluator", body: c1.body } };
const n601 = (comments) => ({
	issue: { short_id: "n601", title: "Restore windows after a crash without reopening the last active window twice", status: "open", priority: 0, owner: null,
		body: "Reopen each project window exactly once. Restore its document, the selected tab and the position of each split.", created_at: at(-120), updated_at: at(100),
		metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", "work.attention_msg": "Which window wins?", "work.status_reason": "question", "work.branch": "n601" },
		parent: ref("win") },
	labels: [{ label: "enhancement" }],
	children: [crit("ac1", "Restore all windows after a forced quit.", true), crit("ac2", "Open the last active window exactly once.", false), crit("ac3", "Preserve the selected document.", true)],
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
	const common = mkdtempSync(join(tmpdir(), "rh-inspector-"));
	mkdirSync(join(common, "roundhouse"), { recursive: true });
	writeFileSync(join(common, "roundhouse", "log.jsonl"), logged.map((r) => JSON.stringify(r)).join("\n"));
	const shown = SHOWN[project];
	const run = (cmd) => {
		// main's config sits at the checkout's top (here the common dir itself); kata lists none of these issues, so no
		// publication is drawn: publication.fixtures.js covers it
		if (cmd.includes("--show-toplevel")) { writeFileSync(join(common, ".roundhouse.json"), '{"check":"true"}'); return { code: 0, out: `${common}\n${common}`, err: "" }; }
		if (cmd[0] === "git") return { code: 0, out: common, err: "" };
		if (cmd[1] === "list") return { code: 0, out: JSON.stringify({ issues: [] }), err: "" };
		if (cmd[1] === "docbank") return { code: 0, out: JSON.stringify({ attachments: id === "n601" ? { "01F": { name: "restore.png", size: 48_213 } } : {} }), err: "" };
		const s = cmd[1] === "show" ? shown[cmd[2]] : null;
		return s ? { code: 0, out: JSON.stringify(s), err: "" } : { code: 4, out: "", err: "not found" };
	};
	const out = [];
	const code = await main({ argv: ["issue", id, "--json"], env: { HOME: common }, run: async (cmd) => run(cmd), stdout: (s) => out.push(s), stderr: (s) => out.push(s) });
	if (code !== 0) throw new Error(`issue ${id}: ${out.join("\n")}`);
	return out.join("");
}

export async function fixtures() {
	const gone = await (async () => {
		const saved = SHOWN.kite.n601;
		SHOWN.kite.n601 = n601([{ ...c2, reply: { ...c2.reply, body: "" } }]); // c1 deleted: c2 still says what it answered
		try { return await read("kite", "n601", LOG); } finally { SHOWN.kite.n601 = saved; }
	})();
	return {
		"det-n601": await read("kite", "n601", LOG),
		"det-n601-gone": gone,
		"det-win": await read("kite", "win", []),
		"det-k1": await read("kite", "k1", []),
		"det-k1-2": await read("kite-2", "k1", []),
	};
}
