// The tower answers the Dojo cases draw (test/tern/window/dojo.cases.luau, and the Project block's Discuss in
// test/tern/ui/project/discuss.cases.luau), each real towerView output with the window's agents (--interactive): kite
// (/r/kite, project.fixtures.js's rich: its loop runs sessions in panes 7, 8 and 9), kite-2 and a second "kite" in another
// checkout (/o/kite). Every answer has these agents, none of them kite's: 22 idle in /o/kite (the other kite's), 23 a
// loop's worker in /r/kite (its command's ROUNDHOUSE_MANAGED=1), 24 in kite's worktrees folder, 26 idle in /r/kite-2.
//   dojo-none: no conversation of kite's
//   dojo-one:  21 idle in /r/kite
//   dojo-two:  21 and 25 (in /r/kite/src), both idle
//   dojo-busy: 21 working
//   dojo-alias: 21 idle in /r/kite, /private/r/kite verified as the same folder (tower.js's aliasesOf, as on macOS's /var)
import { towerView } from "../../../src/tower/tower-view.js";
import { kite2, NOW, rich } from "../ui/project/project.fixtures.js";

const twin = { ...kite2, dir: "/o/kite", dirs: ["/o/kite"], name: "kite", status: { ...kite2.status, running: false, slots: null } };
const base = {
	interactive: { 22: { cwd: "/o/kite", managed: false }, 23: { cwd: "/r/kite", managed: true }, 24: { cwd: "/r/kite/.worktrees/a3", managed: false }, 26: { cwd: "/r/kite-2", managed: false } },
	agents: { 7: "working", 8: "working", 9: "working", 22: "idle", 23: "idle", 24: "idle", 26: "idle" },
};
const answer = (more = {}, states = {}) => JSON.stringify(towerView([rich(), kite2, twin], NOW, { ...base.agents, ...states }, {}, null, null, undefined, { ...base.interactive, ...more }));
const at = (cwd) => ({ cwd, managed: false });

export function fixtures() {
	return {
		"dojo-none": answer(),
		"dojo-one": answer({ 21: at("/r/kite") }, { 21: "idle" }),
		"dojo-two": answer({ 21: at("/r/kite"), 25: at("/r/kite/src") }, { 21: "idle", 25: "idle" }),
		"dojo-busy": answer({ 21: at("/r/kite") }, { 21: "working" }),
		"dojo-alias": answer({ 21: { ...at("/r/kite"), aliases: ["/private/r/kite"] } }, { 21: "idle" }),
	};
}
