// integrations/session-guard.js: bashRefusal, shellCommands and sessionIssue.
import { describe, expect } from "bun:test";
import { bashRefusal, sessionIssue, shellCommands } from "../../../src/integrations/session-guard.ts";
import { handoffRefusal } from "../../../src/issues/handoff.ts";
import { concurrent as test } from "../../support/loop-fixture.js";

const sha = "a".repeat(40);
const show = (over = {}) => ({ issue: { status: "closed", ...over.issue, metadata: { "work.branch": "b1", "work.status": "building", ...over.issue?.metadata } }, labels: over.labels ?? [], children: [], comments: [] });

describe("session guard", () => {
	const gen = { role: "generator", check: "bun test/check.js", id: "c4" }, ev = { ...gen, role: "evaluator" };
	test("each role's forbidden roundhouse commands are refused wherever they sit in the line", () => {
		for (const c of ["roundhouse merge feat --verified abc", "cd /x && ./bin/roundhouse merge feat", "FOO=1 env roundhouse merge x | tail"]) expect(bashRefusal(c, gen)).toContain("generator never runs `roundhouse merge`");
		expect(bashRefusal("roundhouse merge feat --verified abc", ev)).toBeNull();
		expect(bashRefusal("roundhouse verify", ev)).toContain("evaluator never runs `roundhouse verify`");
		expect(bashRefusal("roundhouse verify", gen)).toBeNull();
		for (const r of [gen, ev]) expect(bashRefusal("x=$(roundhouse next --claim)", r)).toContain("(c4)");
		expect(bashRefusal("roundhouse next --only c4", gen)).toBeNull();
		for (const c of ["bun bin/roundhouse next --claim", "node ./bin/roundhouse next --claim", "/opt/bin/bun /x/bin/roundhouse next --claim"]) expect([c, bashRefusal(c, gen)]).toEqual([c, expect.stringContaining("(c4)")]);
		expect(bashRefusal("bun test test/src/loop/next.test.js", gen)).toBeNull();
	});
	test("compound keywords, ! , { and sudo don't hide a command", () => {
		for (const c of ["if true; then roundhouse merge x; fi", "sudo roundhouse merge x", "! roundhouse merge x", "{ roundhouse merge x; }", "while true; do roundhouse merge x; done", "if a; then b; elif c; then roundhouse merge x; else d; fi", "if a; then b; else roundhouse merge x; fi", "until x; do roundhouse merge x; done"]) expect(bashRefusal(c, gen)).toContain("generator never runs `roundhouse merge`");
		for (const c of ["if true; then roundhouse verify; fi", "sudo roundhouse verify", "! roundhouse verify", "{ roundhouse verify; }"]) expect(bashRefusal(c, ev)).toContain("evaluator never runs `roundhouse verify`");
		expect(bashRefusal("if true; then echo roundhouse merge; fi", gen)).toBeNull();
	});
	test("roundhouse approve is refused for every role, in every form merge is, and quoted text naming it is not it", () => {
		const forms = ["roundhouse approve h1", "cd /x && ./bin/roundhouse approve h1 --now", "FOO=1 env roundhouse approve h1 --reject -m no | tail", "if true; then roundhouse approve h1; fi", "sudo roundhouse approve h1", "! roundhouse approve h1", "{ roundhouse approve h1; }", "while true; do roundhouse approve h1; done", "until x; do roundhouse approve h1; done"];
		for (const r of [gen, ev, { ...gen, role: undefined }]) for (const c of forms) expect(bashRefusal(c, r)).toContain("never runs `roundhouse approve`");
		for (const c of ['git commit -m "roundhouse approve h1"', "echo roundhouse approve h1", "cat <<EOF\nroundhouse approve h1\nEOF"]) expect(bashRefusal(c, gen)).toBeNull();
	});
	test("quoted text naming a command is not that command", () => {
		for (const c of ['git commit -m "roundhouse merge now refuses"', "kata comment c4 -m 'run roundhouse verify; then bun test/check.js'", "grep -n roundhouse\\ merge README.md", "echo hi # roundhouse merge"]) {
			expect(bashRefusal(c, gen)).toBeNull();
			expect(bashRefusal(c, ev)).toBeNull();
		}
	});
	test("a heredoc body is text; commands after its delimiter are still checked", () => {
		expect(bashRefusal("git commit -F - <<EOF\nroundhouse verify\nEOF", ev)).toBeNull();
		expect(bashRefusal("git commit -F - <<EOF\nroundhouse merge x\nEOF", gen)).toBeNull();
		expect(bashRefusal("kata comment c4 -F - <<'EOF'\nroundhouse next --claim\nEOF", gen)).toBeNull();
		expect(bashRefusal("cat <<-'EOF'\n\troundhouse next --claim\n\tEOF", ev)).toBeNull();
		expect(bashRefusal("cat <<EOF\nbun test/check.js\nEOF", gen)).toBeNull();
		expect(shellCommands("cat <<EOF\nbody\nEOF\nroundhouse next --claim")).toEqual([["cat"], ["roundhouse", "next", "--claim"]]);
		expect(bashRefusal("cat <<EOF\nbody\nEOF\nroundhouse next --claim", gen)).toContain("(c4)");
		expect(shellCommands("cat <<A <<B | wc\nx\nA\ny\nB\nls")).toEqual([["cat"], ["wc"], ["ls"]]);
		expect(shellCommands("cat <<<roundhouse; ls")).toEqual([["cat"], ["ls"]]);
	});
	test("the configured check is refused only as typed; with file arguments it runs", () => {
		for (const c of ["bun test/check.js", "cd x && ROUNDHOUSE_TEST_PARALLEL=1 bun test/check.js 2>&1 | tail -5", "bun 'test/check.js' > out.txt"]) {
			expect(bashRefusal(c, gen)).toContain("run `roundhouse verify` instead");
			expect(bashRefusal(c, ev)).toContain("`roundhouse merge <branch> --verified <full-sha>` runs it");
		}
		for (const c of ["bun test/check.js test/core.test.js", "bun test/check.js2", "bun test"]) expect(bashRefusal(c, gen)).toBeNull();
		// a compound check: all of it, in order
		const both = { ...gen, check: "npm run lint && npm test" };
		expect(bashRefusal("npm run lint; npm test", both)).not.toBeNull();
		expect(bashRefusal("npm test", both)).toBeNull();
		expect(bashRefusal("bun test/check.js", { ...gen, check: null })).toBeNull();
	});
	test("a generator's typed precheck is refused like the check; an evaluator may run it; with files appended it runs", () => {
		const pre = { ...gen, precheck: "bun test test/core.test.js" };
		expect(bashRefusal("bun test test/core.test.js 2>&1 | tail", pre)).toContain("runs through `roundhouse verify --pre`");
		expect(bashRefusal("bun test test/core.test.js", { ...pre, role: "evaluator" })).toBeNull();
		expect(bashRefusal("bun test test/core.test.js test/x.test.js", pre)).toBeNull();
		expect(bashRefusal("bun test/check.js", pre)).toContain("run `roundhouse verify` instead");
	});
	test("a session ends only with a valid work.handoff that changed while it ran", () => {
		const good = { commit: sha, acceptance: ["e1"], evidence: ["bun test"], blocker: null };
		const at = (h) => show({ issue: { metadata: h === undefined ? {} : { "work.handoff": h } } });
		expect(handoffRefusal("c4", null, at(undefined))).toContain("c4 has no work.handoff");
		expect(handoffRefusal("c4", null, at("all tests pass"))).toContain("isn't valid");
		expect(handoffRefusal("c4", good, at(good))).toContain("an earlier session wrote");
		expect(handoffRefusal("c4", null, at(good))).toBeNull();
		expect(handoffRefusal("c4", { ...good, commit: "f".repeat(40) }, at(good))).toBeNull();
		expect(handoffRefusal("c4", undefined, at(good))).toContain("this session didn't record"); // the start couldn't be read: an earlier one won't do
	});
	test("the issue is the session name less its run uuid", () => {
		expect(sessionIssue("c4rr-62349df6-4e6d-462d-99bf-bedd2fba686d")).toBe("c4rr");
		expect(sessionIssue("")).toBeNull();
	});
	test("every role is refused a reserved kind marker write: a reserved label on or off, roundhouse.* metadata, a task created", () => {
		const refused = [
			["kata label add c4 task", "reserved label `task`"], ["kata label rm c4x acceptance", "reserved label `acceptance`"],
			["kata --as generator label add c4 source", "reserved label `source`"], ["cd x && kata label rm --json c4 task | jq .", "reserved label `task`"],
			["kata meta set c4 roundhouse.kind task", "roundhouse.* metadata"], ["kata meta unset c4 work.note roundhouse.role", "roundhouse.* metadata"],
			["kata create 'Step one' --parent c4 --label task", "never creates a task record"], ["kata create x --parent=c4 --label=task", "never creates a task record"],
			["kata create x --parent c4 --meta roundhouse.kind=task", "never creates a task record"],
		];
		for (const r of [gen, ev, { ...gen, role: undefined }]) for (const [c, words] of refused) expect([c, bashRefusal(c, r)]).toEqual([c, expect.stringContaining(words)]);
		for (const c of ["kata label add c4 needs-design", "kata label rm c4 bug", "kata meta set c4 work.branch roundhouse.kind", "kata create 'Valid link signs in' --parent c4 --label acceptance",
			"kata comment c4 -m 'kata label add c4 task'", "kata show c4 --json", "echo kata label rm c4 acceptance"]) expect([c, bashRefusal(c, gen)]).toEqual([c, null]);
	});
});

// Direct tests of the core functions the loop's decisions rest on, each against its header's documented cases.
// bunTest.failing (bun's own: the concurrent wrapper has none) marks a case a bug filed elsewhere breaks today, named by
// that bug's acceptance entry: fixing it fails the test, so the fix flips it to test.
describe("shellCommands", () => {
	test("quotes, escapes, redirections, heredocs, compounds, wrappers and comments", () => {
		const cases = [
			["echo 'a b' \"c d\" 'x\"y'", [["echo", "a b", "c d", 'x"y']]],
			['echo "say \\"hi\\" \\$HOME \\n"', [["echo", 'say "hi" $HOME \\n']]],
			["grep a\\ b f", [["grep", "a b", "f"]]],
			["ls \\\n-l", [["ls", "-l"]]],
			["echo '' x", [["echo", "", "x"]]],
			["make 2>&1 | tail -5", [["make"], ["tail", "-5"]]],
			["cmd > out.txt 2> err.txt arg", [["cmd", "arg"]]],
			["cmd &> all.log; cmd >>log; cmd <in.txt arg", [["cmd"], ["cmd"], ["cmd", "arg"]]],
			["a && b || c; d | e & f", [["a"], ["b"], ["c"], ["d"], ["e"], ["f"]]],
			["(cd x; make)\nls", [["cd", "x"], ["make"], ["ls"]]],
			["echo `whoami`", [["echo"], ["whoami"]]],
			["x=$(roundhouse next --claim)", [["roundhouse", "next", "--claim"]]],
			["FOO=1 BAR=2 env nohup time exec command make", [["make"]]],
			["FOO=1", []],
			["make # roundhouse merge\nls", [["make"], ["ls"]]],
			["echo a#b", [["echo", "a#b"]]],
			["cat <<-'EOF'\n\tbody\n\tEOF\nls", [["cat"], ["ls"]]],
			['cat <<"E F"\nx\nE F\nls', [["cat"], ["ls"]]],
			["cat <<\\EOF\nx\nEOF\nls", [["cat"], ["ls"]]],
			["cat <<EOF | grep x\nroundhouse merge\nEOF", [["cat"], ["grep", "x"]]],
			["cat <<EOF\nroundhouse merge never ends", [["cat"]]],
			["cat <<EOF\n  EOF\nroundhouse merge\nEOF\nls", [["cat"], ["ls"]]], // only the delimiter alone ends <<
		];
		for (const [line, cmds] of cases) expect([line, shellCommands(line)]).toEqual([line, cmds]);
	});
});
