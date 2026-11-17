// The Tern plugin's dialogs and the window's answers: Add project's and Set up's overlay keys, a typed path that
// isn't a repo, a roundhouse://answer link no block asked for, and notices sharing one toast. In a Tern of its own
// (test/tern-harness.js), beside the other plugin test files.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	addTyped, board, button, cardText, ctl, ends, env, has, holdTime, isButton, overlay, owner, picker, polls, press, pressAdd,
	projectRow, region, reopenBlock, repo, setProjects, shot, showView, start, stop, test, texts, tmp, until,
} from "./tern-harness.js";

beforeAll(start);
afterEach(ends);
afterAll(stop);

const kvProjects = () => JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8")).projects.map((p) => p.path);
const toast = () => texts(/\btoast\b/).join(" | ");

// The overlays' keys (dialogKey). keys1 and keys2 are kata projects with checkouts here, keys3 a listed checkout not
// set up, with scripts/check for Set up to suggest. In Add project's list ↓ and ↑ move the selection and ↵ adds the
// row selected; typing in its filter selects the first row again. In Set up's field ⌫ deletes, and ↵ with no check
// left runs nothing.
test("Add project's ↓/↑ pick the row ↵ adds and typing in its filter picks the first again; in Set up ⌫ edits the check and ↵ with none runs nothing", async () => {
	const [k1, k2, k3] = ["keys1", "keys2", "keys3"].map((n) => repo(n));
	mkdirSync(join(k3.dir, "scripts"));
	writeFileSync(join(k3.dir, "scripts/check"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	writeFileSync(join(env.HOME, "fake-kata-projects.json"), JSON.stringify({ keys1: [k1.dir], keys2: [k2.dir] }));
	setProjects(k3.dir); // a listed project: the tabs, and Projects, show
	ctl("plugins", "fixtures"); // loads the plugin: this file's first test
	await reopenBlock();
	// keys1 first, then keys2, then Other folder…: ↓ ↓ ↑ selects keys2, and ↵ adds it
	await pressAdd();
	expect(picker().filter((t) => /^keys\d$/.test(t))).toEqual(["keys1", "keys2"]);
	for (const k of ["ArrowDown", "ArrowDown", "ArrowUp", "Enter"]) ctl("key", k);
	await until("keys2 added", () => kvProjects().includes(k2.dir), 10_000);
	expect(kvProjects()).not.toContain(k1.dir);
	// keys1, then Other folder…: ↓ selects Other folder…, typing "k" filters and selects keys1 again, and ↵ adds it
	await pressAdd();
	expect(picker().filter((t) => /^keys\d$/.test(t))).toEqual(["keys1"]);
	ctl("key", "ArrowDown");
	ctl("type", '"k"');
	ctl("key", "Enter");
	await until("keys1 added", () => kvProjects().includes(k1.dir), 10_000);
	expect(overlay()).toEqual([]); // not Other folder…'s path field
	// Set up keys3: its suggested check, scripts/check, cut back by ⌫ to scripts/, then to nothing
	await showView("Projects");
	await until("keys3 with Set up", () => button("Set up", "keys3"), 10_000);
	press("Set up", "keys3");
	const field = () => ctl("tree", ".sf-overlay .sf-input").nodes[0]?.text ?? null;
	const setUpOff = () => /\bdisabled\b/.test(region(/\bsf-overlay\b/, true).find((n) => n.tag === "button" && has(n, isButton("Set up")))?.class ?? "");
	const reads = (e) => { throw new Error(`${e.message}; it reads "${field()}"`); };
	await until("the check overlay with its suggestion", () => field() === "scripts/check" && !setUpOff(), 5_000);
	for (let i = 0; i < 5; i++) ctl("key", "Backspace");
	await until("the check cut to scripts/", () => field() === "scripts/", 5_000).catch(reads);
	for (let i = 0; i < 8; i++) ctl("key", "Backspace");
	await until("no check left: Set up off", () => !field()?.includes("scripts") && setUpOff(), 5_000).catch(reads);
	// ↵ with no check runs nothing: typing after it still edits the open overlay's field
	ctl("key", "Enter");
	ctl("type", '"true"');
	await until("the overlay still open, its field typed in", () => field() === "true", 5_000);
	expect(existsSync(join(k3.dir, ".roundhouse.json"))).toBe(false);
	shot("setup-keys");
	ctl("key", "Enter");
	await until("what init wrote", () => cardText("keys3").includes("roundhouse init wrote:"), 30_000);
	expect(JSON.parse(readFileSync(join(k3.dir, ".roundhouse.json"), "utf8")).check).toBe("true");
	ctl("close");
	setProjects();
}, 90_000);

// A typed path that's a folder in no git repository: Add project says why in a toast and lists nothing.
test("Add project with a typed path that isn't a repo's checkout says why and lists nothing", async () => {
	const anchor = repo("anchor"), plain = join(tmp, "not-a-repo");
	mkdirSync(plain, { recursive: true });
	setProjects(anchor.dir); // a listed project: addTyped ends in the Projects view
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t)
	await reopenBlock();
	await addTyped(plain);
	await until("why it can't be added", () => toast().includes("Can't add that project") && toast().includes(`${plain} isn't in a git repository with a checkout.`), 10_000);
	shot("add-not-a-repo");
	expect(kvProjects()).toEqual([anchor.dir]);
	ctl("close");
	setProjects();
}, 60_000);

// claimAnswer: over a remote host a roundhouse://answer link can reach the window before the block's ask (main.ask)
// shows there, so the window looks for it again for 2 s before it says no block asked. App time is held: it passes
// only by the waits here, so a link naming an ask no block has says so only once those 2 s are up.
test("a roundhouse://answer link is looked for again for 2 s before the window says no block asked for it", async () => {
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t)
	const said = () => toast().includes("That request came from no Roundhouse block");
	holdTime();
	ctl("carly", "open");
	ctl("carly", "lua", JSON.stringify(`cx:open("roundhouse://answer/999999")\nreturn "opened"`));
	ctl("carly", "last", JSON.stringify("opened"));
	ctl("carly", "close");
	ctl("wait", "300");
	expect(said()).toBe(false);
	await until("the window to say no block asked", () => (ctl("wait", "200"), said()), 10_000);
}, 60_000);

// Notices new in the same poll share one toast, as a toast replaces the one before: two alerts toasty logs in one write
// show as one toast naming both. (Which level that toast takes is roundhouse#2bhh's.)
test("notices new in the same poll share one toast that names each", async () => {
	const tt = repo("toasty");
	owner(tt, 1);
	board(tt, {});
	setProjects(tt.dir);
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t)
	await reopenBlock();
	await showView("Projects");
	await until("toasty listed", () => projectRow("toasty") !== null, 10_000);
	await polls(1); // a poll that saw toasty: what's new after it toasts
	const alert = (text) => JSON.stringify({ time: new Date().toISOString(), level: "alert", issue: null, text }) + "\n";
	tt.put("feed.jsonl", alert("t1 is blocked: its tab is gone") + alert("t2 looks stuck"));
	const both = () => texts(/\btoast\b/).some((t) => t.includes("toasty: t1 is blocked: its tab is gone") && t.includes("toasty: t2 looks stuck"));
	await until("one toast naming both", both, 10_000).catch((e) => { throw new Error(`${e.message}; the toast reads "${toast()}"`); });
	ctl("close");
	setProjects();
}, 60_000);
