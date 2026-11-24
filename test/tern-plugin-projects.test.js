// The Tern plugin's project list at its edges: two projects with the same folder name, and the host half on a kv.json it
// can't use as it wrote it: torn (tern.kv.get raises until the file reads again) or holding entries that aren't its own
// (a project that isn't a map, a path or slots of the wrong type, a toasted list that isn't a map). In a Tern of its own
// (test/tern-harness.js), beside the other plugin test files.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	addTyped, allProjects, board, cardOf, cardText, ctl, ends, groupHeads, modeProject, owner, polls, press, project, projectRow, reopenBlock, repo, running,
	setKv, setProjects, shellIn, shot, shown, showView, start, stop, test, texts, tmp, until,
} from "./tern-harness.js";

beforeAll(start);
afterEach(ends);
afterAll(stop);

const kvFile = () => join(tmp, "config/plugin-data/roundhouse/kv.json");
const kvProjects = () => JSON.parse(readFileSync(kvFile(), "utf8")).projects;
// Every toast shown from now until stop, sampled as the test's own waits let it.
const toasts = () => {
	const seen = [];
	const timer = setInterval(() => {
		try {
			for (const t of texts(/\btoast\b/)) if (!seen.includes(t)) seen.push(t);
		} catch {}
	}, 50);
	return { seen, stop: () => clearInterval(timer) };
};

// Two checkouts named app, in work/ and side/, each running a session: each Overview row and Project mode head names
// its parent folder too, and a project's mode lists only its own session.
test("two projects with the same folder name have distinct Overview rows and Project mode heads", async () => {
	const [w, s] = ["work", "side"].map((p) => repo("app", { parent: join(tmp, "repos", p) }));
	for (const [r, id] of [[w, "w1"], [s, "s1"]]) {
		owner(r, 1);
		board(r, {});
		running(r, { runId: id, id, title: `${id} work` });
	}
	setProjects(w.dir, s.dir);
	ctl("plugins", "fixtures"); // loads the plugin: this file's first test
	await reopenBlock();
	await showView("Projects");
	await until("both apps listed", () => texts().filter((t) => t.trim() === "app").length >= 2, 10_000);
	shot("same-name-rows");
	// the Overview's rows both read app; each Project mode's head tells them apart by path
	for (const [repoOf, mine, other] of [[s, "s1 work", "w1 work"], [w, "w1 work", "s1 work"]]) {
		await allProjects();
		await shellIn(repoOf.dir);
		ctl("plugins", "run", "plugin.roundhouse.open-project");
		await until(`${repoOf.dir}'s Project mode`, () => modeProject() === "app" && shown().includes(repoOf.dir) && groupHeads().length === 0 && shown().includes(mine) && !shown().includes(other), 10_000);
	}
	await showView("Projects");
	ctl("close");
	setProjects();
}, 60_000);

// A Luau error the host half raised: Tern shows it as a toast naming the hook ("timer failed", "process callback
// failed") and the error ("attempt to index", "attempt to iterate"). Add's and Remove's own refusals aren't one.
const raised = (seen) => seen.filter((t) => /failed|attempt to|error/i.test(t));

// alarm runs a loop whose feed raises a notice (notify reads the toasted list); kvs is a set-up project, stopped, for
// Start (slotsOf) and Remove; kvt is added and removed. The kv starts malformed: entries that aren't maps, a path that's
// a number, kvs's slots a string and the toasted list a string. Then torn: every kv.get and kv.set raises (Tern keeps
// its last read, trying again on each call), so the block draws its last answer stale; Start still opens at 8 slots,
// and Add and Remove say they can't, writing nothing over the list they can't read.
test("a torn kv.json or malformed project entries raise nothing in notify, Add project, Remove or Start's slot count", async () => {
	const alarm = repo("alarm"), kvs = project("kvs"), kvt = repo("kvt");
	owner(alarm, 1);
	board(alarm, {});
	setKv({ projects: [5, "junk", { path: 7 }, { path: alarm.dir }, { path: kvs.dir, slots: "x" }], toasted: "junk" });
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t)
	const t = toasts();
	try {
		await reopenBlock();
		await showView("Projects");
		await until("alarm and kvs listed", () => projectRow("alarm") && projectRow("kvs"), 10_000);
		// notify: a feed alert toasts, the toasted list that isn't a map read as none toasted
		await polls(1);
		const alert = JSON.stringify({ time: new Date().toISOString(), level: "alert", issue: null, text: "a1 looks stuck" }) + "\n";
		alarm.put("feed.jsonl", alert);
		await until("the alert's toast", () => t.seen.some((x) => x.includes("alarm: a1 looks stuck")), 10_000);
		// slotsOf: Start's panel at the default 8, kvs's slots not being a number
		const startAt8 = async () => {
			press("Start", "kvs");
			await until("kvs's panel at 8 slots", () => /With 8 slots/.test(cardText("kvs")), 15_000);
			press("Cancel", "kvs");
			await until("the panel closed", () => !/With \d+ slots/.test(cardText("kvs")), 5_000);
		};
		await startAt8();
		// add and remove, past entries that aren't maps, which stay as they were
		await addTyped(kvt.dir);
		await until("kvt listed", () => projectRow("kvt"), 10_000);
		press("Remove", "kvt");
		await until("kvt gone", () => cardOf("kvt") === null && !projectRow("kvt"), 10_000);
		// alarm's slots: what its loop runs (poll)
		expect(kvProjects()).toEqual([5, "junk", { path: 7 }, { path: alarm.dir, slots: 1 }, { path: kvs.dir, slots: "x" }]);
		shot("kv-malformed");

		const torn = '{"projects": [';
		expect(cardOf("kvs")).not.toBe(null); // selected, its Start in view
		writeFileSync(kvFile(), torn);
		press("Start", "kvs"); // before a poll draws the block stale (kvs, stopped, isn't in that drawing): slotsOf reads the torn kv
		await until("the block stale on the torn kv", () => cardText("alarm").includes("EOF while parsing"), 10_000);
		press("Remove", "alarm");
		await until("Remove's refusal", () => t.seen.includes("Can't remove that project"), 10_000);
		await addTyped(kvt.dir);
		await until("Add's refusal", () => t.seen.includes("Can't add that project"), 10_000);
		expect(readFileSync(kvFile(), "utf8")).toBe(torn);
		shot("kv-torn");

		// whole again: fresh, and notify toasts the next alert
		writeFileSync(kvFile(), JSON.stringify({ projects: [{ path: alarm.dir }, { path: kvs.dir }] }));
		await until("the block fresh again", () => !cardText("alarm").includes("EOF while parsing") && projectRow("kvs"), 10_000);
		alarm.put("feed.jsonl", alert + JSON.stringify({ time: new Date().toISOString(), level: "alert", issue: null, text: "a2 looks stuck" }) + "\n");
		await until("the next alert's toast", () => t.seen.some((x) => x.includes("alarm: a2 looks stuck")), 10_000);
		expect(raised(t.seen)).toEqual([]);
	} finally {
		t.stop();
		setProjects();
	}
}, 90_000);
