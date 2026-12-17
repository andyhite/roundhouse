// The tower answers the Graph's link editing cases draw (test/tern/ui/project/links.cases.luau), each real towerView output
// on the Graph study's project (test/support/graph-fixture.js), its loop running three sessions:
//   links:          as kata has it
//   links-added:    after "Refresh the troubleshooting guide blocks Create single-use recovery tokens" (guide > w3, across
//                   epics: a dashed guide > web at the top); w3 leaves the loop's picks, held back for guide, as
//                   `roundhouse next --queue` answers once kata has the link
//   links-one-gone: after "Preserve split positions no longer blocks Recover unsaved documents" (split > recov): Session
//                   layout still blocks it through Restore the selected tab, the dashed edge kept
//   links-all-gone: after tab > recov went too: no edge left from Session layout
//   links-mixed:    guide blocks WEB-142 itself and its child w3: the top's guide > web edge both solid and dashed
//   links-trimmed:  a project too large for the shell (trimmedIssues): links cut with the rows past its limit
import { issueTree } from "../../../../src/tower/issues.ts";
import { towerView } from "../../../../src/tower/tower-view.ts";
import { ballastIssues, ballastRepo, NOW, trimmedIssues } from "../../../support/graph-fixture.js";

const answer = (edit, requeue = (q) => q) => {
	const repo = ballastRepo(issueTree);
	const { open, closed, queue } = ballastIssues();
	edit(new Map(open.map((i) => [i.short_id, i])));
	return JSON.stringify(towerView([{ ...repo, issues: issueTree(open, closed, requeue(queue), NOW, 3) }], NOW, { 7: "working", 8: "working", 9: "working" }, {}));
};
const ref = (id) => ({ short_id: id, project: "ballast", qualified_id: `ballast#${id}`, status: "open" });
const drop = (i, ...ids) => (i.blocked_by = i.blocked_by.filter((b) => !ids.includes(b.short_id)));

export function fixtures() {
	return {
		links: answer(() => {}),
		"links-added": answer((by) => (by.get("w3").blocked_by = [ref("guide")]),
			(q) => ({ ready: q.ready.filter((p) => p.id !== "w3"), notReady: [{ id: "w3", why: "blocked by guide" }, ...q.notReady] })),
		"links-one-gone": answer((by) => drop(by.get("recov"), "split")),
		"links-all-gone": answer((by) => drop(by.get("recov"), "split", "tab")),
		"links-mixed": answer((by) => {
			by.get("w3").blocked_by = [ref("guide")];
			by.get("web").blocked_by = [...(by.get("web").blocked_by ?? []), ref("guide")];
		}),
		"links-trimmed": JSON.stringify(towerView([{ ...ballastRepo(issueTree), issues: issueTree(...Object.values(trimmedIssues()), NOW, 3) }], NOW, {}, {})),
	};
}
