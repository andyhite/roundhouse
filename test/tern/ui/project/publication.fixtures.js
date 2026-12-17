// What `roundhouse issue <id> --json` answers for the Publication cases (test/tern/ui/project/publication.cases.luau), each
// the real command's output (src/issues/issue.ts's main, publicationOf in src/publish/publication.ts) on a fake kata and a
// temp checkout with main's .roundhouse/config.json (publish merge, the defaults) and the plans the loop kept, for proj-rich's
// kite issues (project.fixtures.js):
//   pub-win:        win, an epic root: epic integration, one merge request, team review, branch feature/WEB-142-account-recovery
//   pub-win-auto:   the same after auto-merge was turned on (what a read after Save shows)
//   pub-n601:       n601 under win: inherited from Window restoration, Edit changes win's choices
//   pub-k10:        k10, no parent and no choice: the project's defaults
//   pub-k9:         k9, whose plan the loop already kept: fixed at start, no Edit
//   pub-w142:       w142, an epic a Run works on: its plan frozen when the Run started (fixed at start, no Edit)
//   pub-win-frozen: win once a Run started on it elsewhere: its plan frozen (fixed at start, no Edit)
//   pub-long:       long under win, choosing publish merge: can't be planned, Edit opens its own choices
//   pub-win-unfinished: win after a save turning auto-merge on stopped before its per-key writes: the saved decision applies
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../../../../src/issues/issue.ts";
import { identify } from "../../../support/identity.js";

const EPIC = { "publication.integration": "epic", "publication.publish": "merge-request", "publication.autoMerge": "false", "publication.branch": "feature/WEB-142-account-recovery" };
const item = (id, title, parent = null, metadata = {}, status = "open") => ({ short_id: id, title, status, labels: [], parent: parent ? { short_id: parent } : null, metadata });
const ISSUES = (win = EPIC, long = {}) => [
	item("win", "Window restoration", null, win),
	item("n601", "Restore windows after a crash without reopening the last active window twice", "win", { "work.status": "blocked" }),
	item("lay", "Session layout", "win"),
	item("y7hp", "Preserve split positions", "lay"),
	item("qjvn", "Restore the selected tab", "lay"),
	item("long", "Retain split ratios across display changes", "win", long),
	item("d1", "Reopen each window exactly once", "win", {}, "closed"),
	item("k9", "Document the restore flags"),
	item("k10", "Check launch performance"),
	item("w142", "WEB-142 · Account recovery", null, EPIC),
	item("a1", "Create single-use recovery tokens", "w142"),
];

async function read(id, { win = EPIC, long = {}, plans = {} } = {}) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "rh-publication-"))), env = { HOME: root, XDG_STATE_HOME: join(root, "state") };
	mkdirSync(join(root, ".git"));
	mkdirSync(join(root, ".roundhouse"), { recursive: true });
	writeFileSync(join(root, ".roundhouse/config.json"), JSON.stringify({ check: "true" }));
	const state = identify(root, env); // the project's state dir, as roundhouse init leaves it
	mkdirSync(join(state, "plans"), { recursive: true });
	for (const [k, p] of Object.entries(plans)) writeFileSync(join(state, "plans", `${k}.json`), JSON.stringify(p));
	const issues = ISSUES(win, long);
	const run = (cmd) => {
		if (cmd.includes("--show-toplevel")) return { code: 0, out: `${join(root, ".git")}\n${root}`, err: "" };
		if (cmd.includes("--git-common-dir")) return { code: 0, out: join(root, ".git"), err: "" };
		if (cmd[0] === "git") return { code: 1, out: "", err: "no worktrees" };
		if (cmd[1] === "list") return { code: 0, out: JSON.stringify({ issues }), err: "" };
		if (cmd[1] === "docbank") return { code: 0, out: JSON.stringify({ attachments: {} }), err: "" };
		const i = cmd[1] === "show" ? issues.find((x) => x.short_id === cmd[2]) : null;
		if (!i) return { code: 4, out: "", err: "not found" };
		const children = issues.filter((x) => x.parent?.short_id === i.short_id).map((x) => ({ ...x, metadata: { "work.status": x.status === "closed" ? "approved" : "ready" } }));
		return { code: 0, out: JSON.stringify({ issue: { ...i, body: "", created_at: "2026-12-10T09:00:00Z", updated_at: "2026-12-10T09:00:00Z" }, labels: [], children, links: [], comments: [] }), err: "" };
	};
	const out = [];
	const code = await main({ argv: ["issue", id, "--json"], env, run: async (cmd) => run(cmd), stdout: (s) => out.push(s), stderr: (s) => out.push(s) });
	if (code !== 0) throw new Error(`issue ${id}: ${out.join("\n")}`);
	return out.join("");
}

export async function fixtures() {
	return {
		"pub-win": await read("win"),
		"pub-win-auto": await read("win", { win: { ...EPIC, "publication.autoMerge": "true" } }),
		"pub-n601": await read("n601"),
		"pub-k10": await read("k10"),
		"pub-k9": await read("k9", { plans: { k9: { integration: "issue", publish: "merge", autoMerge: false, base: "main", at: "2026-12-12T08:00:00Z", from: { integration: "project", publish: "project", autoMerge: "project" } } } }),
		"pub-long": await read("long", { long: { "publication.publish": "merge" } }),
		"pub-win-unfinished": await read("win", { win: { ...EPIC, "publication.save": JSON.stringify({ integration: "epic", publish: "merge-request", autoMerge: true, branch: "feature/WEB-142-account-recovery" }) } }),
		"pub-w142": await read("w142", { plans: { w142: { integration: "epic", publish: "merge-request", autoMerge: false, base: "main", epic: "w142", root: true,
			branch: "feature/WEB-142-account-recovery", at: "2026-12-12T08:00:00Z", from: { integration: "w142", publish: "w142", autoMerge: "w142" } } } }),
		"pub-win-frozen": await read("win", { plans: { win: { integration: "epic", publish: "merge-request", autoMerge: false, base: "main", epic: "win", root: true,
			branch: "feature/WEB-142-account-recovery", at: "2026-12-12T08:00:00Z", from: { integration: "win", publish: "win", autoMerge: "win" } } } }),
	};
}
