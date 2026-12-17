// The tower answers the Graph's link editing cases draw (test/tern/ui/project/links.cases.luau), each real towerView output
// on the Graph study's project (test/support/graph-fixture.js), its loop running three sessions:
//   links:          as kata has it
//   links-added:    after "Refresh the troubleshooting guide blocks Create single-use recovery tokens" (guide > w3, across
//                   epics: a dashed guide > web at the top)
//   links-one-gone: after "Preserve split positions no longer blocks Recover unsaved documents" (split > recov): Session
//                   layout still blocks it through Restore the selected tab, the dashed edge kept
//   links-all-gone: after tab > recov went too: no edge left from Session layout
import { issueTree } from "../../../../src/tower/issues.js";
import { towerView } from "../../../../src/tower/tower-view.js";
import { ballastIssues, ballastRepo, NOW } from "../../../support/graph-fixture.js";

const answer = (edit) => {
	const repo = ballastRepo(issueTree);
	const { open, closed, queue } = ballastIssues();
	edit(new Map(open.map((i) => [i.short_id, i])));
	return JSON.stringify(towerView([{ ...repo, issues: issueTree(open, closed, queue, NOW, 3) }], NOW, { 7: "working", 8: "working", 9: "working" }, {}));
};
const ref = (id) => ({ short_id: id, project: "ballast", qualified_id: `ballast#${id}`, status: "open" });
const drop = (i, ...ids) => (i.blocked_by = i.blocked_by.filter((b) => !ids.includes(b.short_id)));

export function fixtures() {
	return {
		links: answer(() => {}),
		"links-added": answer((by) => (by.get("w3").blocked_by = [ref("guide")])),
		"links-one-gone": answer((by) => drop(by.get("recov"), "split")),
		"links-all-gone": answer((by) => drop(by.get("recov"), "split", "tab")),
	};
}
