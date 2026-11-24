// The Roundhouse block's Unblock with agent and Walk me through all N on a question's Needs you card (71rw): each runs
// `roundhouse unblock` (the real one, in the package) in the question's project, and the block shows the tab it opened.
// `tern new` is a stand-in here (tern serve's session has no daemon to open a tab in): it records its arguments and
// answers with a real pane, the shell's, which the block must then show. In a Tern of its own (test/tern-harness.js).
import { afterAll, beforeAll, expect } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { board, button, cellOf, click, ctl, env, owner, plugin, repo, reopenBlock, setProjects, shellIn, shot, shown, showView, start, stop, test, until } from "./tern-harness.js";

beforeAll(start);
afterAll(stop);

test("a question's card opens an agent tab for it, or for every question of its project oldest first, and shows that tab", async () => {
	const r = repo("upsilon");
	owner(r, 1);
	board(r, {});
	const asked = (id, body, created) => ({ short_id: id, title: `Decide ${id}`, status: "open", labels: ["needs-human"], created_at: created, metadata: {}, comments: [{ author: "evaluator", body, created_at: new Date(Date.now() - 5 * 60_000).toISOString() }] });
	writeFileSync(join(r.dir, "fake-kata.json"), JSON.stringify({ issues: { h2: asked("h2", "Keep the old flag?", "2026-01-02T00:00:00Z"), h1: asked("h1", "Which name should the parser use?", "2026-01-01T00:00:00Z") } }));
	// tern on the host's PATH (HOME/.bun/bin first): `new` logs its argv as a JSON line and answers with the shell's pane;
	// everything else is the real tern's
	const log = join(env.HOME, "tern-new.log"), pane = join(env.HOME, "tern-pane");
	writeFileSync(join(env.HOME, ".bun/bin/tern"), `#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs";
const argv = process.argv.slice(2);
if (argv[0] !== "new") process.exit(Bun.spawnSync([${JSON.stringify(Bun.which("tern"))}, ...argv], { stdio: ["inherit", "inherit", "inherit"] }).exitCode);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + "\\n");
console.log(JSON.stringify({ block: Number(readFileSync(${JSON.stringify(pane)}, "utf8")) }));
`);
	chmodSync(join(env.HOME, ".bun/bin/tern"), 0o755);
	const calls = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
	const message = (argv) => readFileSync(argv.at(-1).slice(1), "utf8");
	setProjects(r.dir);
	ctl("plugins", "fixtures");
	const shell = await shellIn(r.dir);
	writeFileSync(pane, String(shell));
	const open = async (id) => {
		await reopenBlock();
		await showView("Needs you");
		await until(`${id}'s row`, () => cellOf(id), 15_000);
		click(cellOf(id));
		await until(`${id}'s card`, () => shown().includes(`Decide ${id}`) && button("Unblock with agent"), 10_000);
	};

	// Unblock with agent: one issue, in its project's checkout, and the block shows the new tab
	await open("h1");
	expect(button("Walk me through all 2")).toBeTruthy(); // two questions in upsilon
	shot("unblock-card");
	click(button("Unblock with agent"));
	await until("roundhouse unblock h1 to open a tab", () => calls().length === 1, 15_000);
	await until("the block to show that tab", () => ctl("state").focused.id === shell, 10_000);
	const [one] = calls();
	expect(one.slice(0, 5)).toEqual(["new", "tab", "--cwd", r.dir, "--json"]);
	expect(one).toContain(join(plugin, "prompts/roundhouse-unblock.md"));
	expect(one.find((a) => a.startsWith("PATH="))).toStartWith(`PATH=${join(plugin, "bin")}:`); // its `roundhouse reply` is the block's
	expect(message(one)).toContain("## h1: Decide h1");
	expect(message(one)).toContain("> Which name should the parser use?");
	expect(message(one)).not.toContain("h2");

	// Walk me through all 2: one tab for both, oldest first
	await open("h2");
	click(button("Walk me through all 2"));
	await until("roundhouse unblock --all to open a tab", () => calls().length === 2, 15_000);
	await until("the block to show that tab", () => ctl("state").focused.id === shell, 10_000);
	const all = message(calls()[1]);
	expect(all).toStartWith("Walk me through these 2 issues waiting on my reply, one at a time, in this order: h1, h2.");
	expect(all.indexOf("> Which name should the parser use?")).toBeLessThan(all.indexOf("> Keep the old flag?"));
	expect(JSON.parse(readFileSync(join(r.dir, "fake-kata.json"), "utf8")).issues.h1.labels).toEqual(["needs-human"]); // opening a tab posts nothing
}, 120_000);
