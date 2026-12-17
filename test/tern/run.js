#!/usr/bin/env bun
// The Luau plugin cases: the real host half (tern/host/main.luau and the modules it requires), window half
// (tern/window/main.luau and its modules) and the manifest's [ui.<name>] entries, unchanged, on a fake Tern SDK
// (test/tern/fake-tern.luau) under a standalone `luau`, with no Tern process. `bun test/check.js` runs it as a group of
// its own; by hand: `bun test/tern/run.js [path…] [filter]`: a path (a case file or a folder under test/tern/) runs
// only its case files, any other argument only the cases whose name contains it.
// - luau is the pinned 0.743 release, in a cache outside the repo ($XDG_CACHE_HOME or ~/.cache, roundhouse-check/);
//   `bun test/tern/run.js --install` fetches it once, checking the download's and the binary's sha256. A missing or
//   different binary fails the run with that command: it never skips.
// - Before any case runs, every tern.* member each half's files, the UI entries and the test packages' files use
//   (comments and strings aside) must exist in the pinned SDK snapshot (SNAPSHOT below, written by
//   `tern plugin types` of that Tern into a temp folder): a renamed SDK call fails here, named, not only in a real Tern.
// - The test packages (testPackages(): each test/tern/<dir>/plugin.toml, as ui-probe/) are bundled beside the plugin,
//   each a world of its own for the cases that name it (fake.case's third argument).
// - The cases are every test/tern/**/<feature>.cases.luau outside the test packages, in path order, each given (fake,
//   FIXTURES); they sit in the folder of what they cover (host/, window/, ui/<entry>/). Any other .luau there but the
//   fake and the snapshot, or a <feature>.fixtures.js with no <feature>.cases.luau beside it, fails the run: a case file
//   misnamed is never silently left out.
// - The tower answers the cases draw are real towerView output (src/tower/tower-view.ts), computed here and handed in as FIXTURES:
//   run.js's own (fixtures() below) and each case file's sibling `<feature>.fixtures.js` export `fixtures()` (sync or
//   async), if it has one; every run loads them all (cases share them), and a fixture name two of them define fails it.
// - luau runs with PATH holding only its own folder, which must have no `tern`; cases move only the fake's clock.
// Its lines are bun test's ((pass) / error: … / (fail) <name>), so check.js reports a failure by name.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { constants, homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { towerView } from "../../src/tower/tower-view.ts";

const here = import.meta.dir;
const root = join(here, "../..");
// The pinned SDK: `tern plugin types <tmp>` of Tern 0.9.55, its tern.d.luau copied here unchanged. Moving to a newer
// Tern's SDK replaces the file and this name.
export const SNAPSHOT_NAME = "test/tern/tern-0.9.55.d.luau";
const SNAPSHOT = join(root, SNAPSHOT_NAME);
const LUAU = {
	version: "0.743",
	// sha256 of the release asset as GitHub serves it, and of the luau binary inside (the Luau CLI has no --version)
	darwin: { asset: "luau-macos.zip", zip: "4334afbfb0c05ee697c9bfea64a85f950249c1e8f6f7d99aaa5a24ee362b09c3", binary: "08c4781cacc4f16c1025fd954028465a7ff3a458279e4b5fef6eceb19acb8e76" },
	linux: { asset: "luau-ubuntu.zip", zip: "99d45afb4afaee00ba631c526c8e8c76c67b60f6f119953ce6409be6d6953663", binary: "416fec2184d0bd238be24721f0369ec1d38b09da21032d6845e5f6648f69f2f8" },
};
const INSTALL = "bun test/tern/run.js --install";
export const luauPath = () => join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "roundhouse-check", `luau-${LUAU.version}`, "luau");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const pin = () => {
	const p = LUAU[process.platform];
	if (!p || (process.platform === "linux" && process.arch !== "x64")) throw new Error(`no pinned luau ${LUAU.version} build for ${process.platform} ${process.arch}`);
	return p;
};

// The pinned luau's path, or why it can't be used.
export function findLuau() {
	const path = luauPath();
	if (!existsSync(path)) return { error: `luau ${LUAU.version} is not installed at ${path}: run \`${INSTALL}\` once` };
	if (sha256(readFileSync(path)) !== pin().binary) return { error: `${path} is not the pinned luau ${LUAU.version} binary: run \`${INSTALL}\` to reinstall it` };
	return { path };
}

export async function install() {
	const p = pin(), dest = luauPath();
	if (existsSync(dest) && sha256(readFileSync(dest)) === p.binary) return `luau ${LUAU.version}: already at ${dest}`;
	const url = `https://github.com/luau-lang/luau/releases/download/${LUAU.version}/${p.asset}`;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
	const zip = Buffer.from(await res.arrayBuffer());
	if (sha256(zip) !== p.zip) throw new Error(`${url}: sha256 ${sha256(zip)} is not the pinned ${p.zip}; nothing was installed`);
	mkdirSync(dirname(dest), { recursive: true });
	const tmp = mkdtempSync(join(tmpdir(), "roundhouse-luau-"));
	try {
		writeFileSync(join(tmp, p.asset), zip);
		const out = Bun.spawnSync(["unzip", "-p", join(tmp, p.asset), "luau"]);
		if (out.exitCode !== 0 || sha256(out.stdout) !== p.binary) throw new Error(`the luau in ${p.asset} is not the pinned binary; nothing was installed`);
		writeFileSync(join(tmp, "luau"), out.stdout);
		chmodSync(join(tmp, "luau"), 0o755);
		renameSync(join(tmp, "luau"), dest);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
	return `luau ${LUAU.version}: installed ${dest} (sha256 verified)`;
}

// ── the SDK check ────────────────────────────────────────────────────────────────────────────────────────────────
// Luau source with its comments and string contents blanked (an interpolated string's {expressions} kept), so a
// tern.* in a comment or a string isn't taken for a call.
export function codeOnly(src) {
	let out = "", i = 0;
	const braces = []; // per open backtick string: the brace depth its current {expression} started at
	let depth = 0;
	const blank = (s) => s.replace(/[^\n]/g, " ");
	const long = (at) => { const m = /^\[(=*)\[/.exec(src.slice(at)); return m ? m : null; };
	while (i < src.length) {
		const c = src[i];
		if (c === "-" && src[i + 1] === "-") {
			const m = long(i + 2);
			const end = m ? src.indexOf(`]${m[1]}]`, i) : src.indexOf("\n", i);
			const stop = end < 0 ? src.length : m ? end + m[0].length : end;
			out += blank(src.slice(i, stop));
			i = stop;
		} else if (c === "[" && long(i)) {
			const m = long(i), end = src.indexOf(`]${m[1]}]`, i), stop = end < 0 ? src.length : end + m[0].length;
			out += blank(src.slice(i, stop));
			i = stop;
		} else if (c === '"' || c === "'" || c === "`" || (c === "}" && braces.length && braces.at(-1) === depth)) {
			// a string; a `}` closing an interpolation resumes its backtick string
			const q = c === "}" ? "`" : c;
			if (c === "}") braces.pop();
			let j = i + 1;
			while (j < src.length && src[j] !== q && !(q === "`" && src[j] === "{") && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
			out += c + blank(src.slice(i + 1, j));
			if (q === "`" && src[j] === "{") braces.push(depth);
			out += src[j] ?? "";
			i = j + 1;
		} else {
			if (c === "{") depth++;
			else if (c === "}") depth--;
			out += c;
			i++;
		}
	}
	return out;
}

// The tern.* member paths a source uses, e.g. "process.run".
export const ternCalls = (src) => [...new Set([...codeOnly(src).matchAll(/\btern((?:\s*\.\s*[A-Za-z_]\w*)+)/g)].map((m) => m[1].replace(/\s/g, "").slice(1)))].sort();

// The snapshot's `declare tern: { … }` as a tree: each member a subtree (an inline table, or a named type's), else true.
export function sdkTree(text = readFileSync(SNAPSHOT, "utf8")) {
	const lines = text.split("\n");
	const types = {};
	lines.forEach((l, i) => { const m = /^export type (\w+)(?:<[^>]*>)? = \{\s*$/.exec(l); if (m) types[m[1]] = i; });
	const block = (start, indent) => {
		const tree = {};
		for (let i = start + 1; i < lines.length; i++) {
			const l = lines[i];
			if (new RegExp(`^\\t{${indent - 1}}\\}`).test(l)) break;
			const m = new RegExp(`^\\t{${indent}}(\\w+)\\??\\s*:\\s*(.*)$`).exec(l);
			if (!m) continue;
			const value = m[2].trim();
			if (value === "{") tree[m[1]] = block(i, indent + 1);
			else {
				// a named type (`Context,`), or one joined with an inline table (`ui: UiMounts & {`): both trees' members
				const named = /^(\w+)\??,?$/.exec(value), joined = /^(\w+) & \{$/.exec(value);
				if (joined && types[joined[1]] !== undefined) tree[m[1]] = { ...block(types[joined[1]], 1), ...block(i, indent + 1) };
				else tree[m[1]] = named && types[named[1]] !== undefined ? () => block(types[named[1]], 1) : true;
			}
		}
		return tree;
	};
	const at = lines.findIndex((l) => /^declare tern: \{/.test(l));
	if (at < 0) throw new Error(`${SNAPSHOT} has no \`declare tern\``);
	return block(at, 1);
}

// The calls in `sources` ({ path: text }) the snapshot doesn't have: ["tern/host/base.luau: tern.foo.bar", …].
export function missingCalls(sources, tree = sdkTree()) {
	const missing = [];
	for (const [name, src] of Object.entries(sources)) {
		for (const path of ternCalls(src)) {
			let node = tree;
			for (const part of path.split(".")) {
				if (typeof node === "function") node = node();
				node = node && typeof node === "object" ? node[part] : undefined;
				if (node === undefined) { missing.push(`${name}: tern.${path}`); break; }
			}
		}
	}
	return missing;
}

// ── fixtures: what `roundhouse tower --watch` answers, from towerView itself ────────────────────────────────────
const NOW = 1_800_000_000_000;
export function fixtures() {
	const at = new Date(NOW - 30_000).toISOString();
	const status = { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [{ runId: "r1", id: "g1", role: "generator", state: "running", start: NOW - 60_000, tab: "7", title: "Fix the widget", session: "alpha-g1", reported: { state: "waiting_input", since: at, ask: { id: "call-1", since: at } } }] };
	const waiting = [{ id: "q1", title: "Which colour?", question: { author: "generator", at: new Date(NOW - 120_000).toISOString(), body: "Red or blue?" } }];
	return {
		// alpha's loop running one session, whose agent (pane 7) waits for input, and an issue waiting on your reply
		running: JSON.stringify(towerView([{ dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting, status }], NOW, { 7: "waiting_input" }, { 7: "Proceed?" })),
	};
}

// ── the bundle and the run ───────────────────────────────────────────────────────────────────────────────────────
// A Luau string literal of any text: every byte a decimal escape.
const luauString = (text) => `"${[...Buffer.from(text, "utf8")].map((b) => `\\${String(b).padStart(3, "0")}`).join("")}"`;

// The case files under test/tern/ in path order, [{ name: path from the repo root, path }], and what doesn't belong
// (errors): a .luau that isn't a case file, the fake or the snapshot, and a fixtures file with no case file beside it.
// The test packages' folders hold their own sources, not cases.
export function caseFiles(dir = here) {
	const packages = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, "plugin.toml"))).map((d) => `${d.name}/`);
	const all = readdirSync(dir, { recursive: true }).map((f) => String(f).split(sep).join("/")).filter((f) => !packages.some((p) => f.startsWith(p))).sort();
	const name = (f) => relative(root, join(dir, f)).split(sep).join("/");
	const files = all.filter((f) => f.endsWith(".cases.luau")).map((f) => ({ name: name(f), path: join(dir, f) }));
	const errors = [
		...all.filter((f) => f.endsWith(".luau") && !f.endsWith(".cases.luau") && !["fake-tern.luau", basename(SNAPSHOT_NAME)].includes(f)).map((f) => `${name(f)} is not a case file: name it <feature>.cases.luau`),
		...all.filter((f) => f.endsWith(".fixtures.js") && !all.includes(f.replace(/\.fixtures\.js$/, ".cases.luau"))).map((f) => `${name(f)} has no ${basename(f, ".fixtures.js")}.cases.luau beside it`),
	];
	return { files, errors };
}

// Every fixture: run.js's own and each case file's sibling <feature>.fixtures.js's, whichever files run (cases share them).
async function allFixtures(files) {
	const all = fixtures();
	for (const f of files) {
		const mod = f.path.replace(/\.cases\.luau$/, ".fixtures.js");
		if (!existsSync(mod)) continue;
		for (const [k, v] of Object.entries(await (await import(mod)).fixtures())) {
			if (k in all) throw new Error(`fixture ${k} is defined twice (again in ${mod})`);
			all[k] = v;
		}
	}
	return all;
}

// A package's [ui.<name>] entries, { name: path from the repo root }, from its plugin.toml in dir (from the repo root), and
// each entry's modules, { name: [path from the repo root] }.
const manifest = (dir) => Bun.TOML.parse(readFileSync(join(root, dir, "plugin.toml"), "utf8"));
const uiEntries = (dir, m = manifest(dir)) => Object.fromEntries(Object.entries(m.ui ?? {}).map(([name, e]) => [name, join(dir, e.entry)]));
const uiModules = (dir, m = manifest(dir)) => Object.fromEntries(Object.entries(m.ui ?? {}).map(([name, e]) => [name, (e.modules ?? []).map((f) => join(dir, f))]));
// A package's [[blocks]], { id: the UI entry it names or false }: what the fake checks a block's definition against.
const blocksOf = (m) => Object.fromEntries((m.blocks ?? []).map((b) => [b.id, b.ui ?? false]));

// The plugin's halves, from the manifest: { host, window } entry paths from the repo root, each with its modules (every
// other .luau in the entry's folder, which it requires by relative path).
const halves = (m = manifest("")) => Object.fromEntries(["host", "window"].map((h) => {
	const entry = m[h], dir = dirname(entry);
	return [h, { entry, dir, modules: readdirSync(join(root, dir)).filter((f) => f.endsWith(".luau") && join(dir, f) !== entry).sort().map((f) => join(dir, f)) }];
}));

// The plugin's Luau files, { path from the repo root: text }: each half's entry and modules (tern/host/, tern/window/)
// and its UI entries' files.
export function pluginSources() {
	const h = halves();
	const files = [h.host.entry, ...h.host.modules, h.window.entry, ...h.window.modules, ...new Set([...Object.values(uiEntries("")), ...Object.values(uiModules("")).flat()])];
	return Object.fromEntries(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
}

// The packages the cases run with no roundhouse in it (fake.case's `package`, its id): each folder under test/tern/
// holding a plugin.toml (ui-probe/, block-probe/): [{ id, name, host: path or null, window: path or null, ui: { name:
// path }, modules: { name: [path] }, blocks: { id: ui or false } }], paths from the repo root. A half is one file, with no
// modules.
export function testPackages() {
	const dirs = readdirSync(here, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(here, d.name, "plugin.toml"))).map((d) => `test/tern/${d.name}`).sort();
	return dirs.map((dir) => {
		const m = manifest(dir);
		if (m.service) throw new Error(`${dir}/plugin.toml: \`service\` is not a key the cases know; a package's host half is \`host\``);
		return { id: m.id, name: m.name, host: m.host ? join(dir, m.host) : null, window: m.window ? join(dir, m.window) : null, ui: uiEntries(dir, m), modules: uiModules(dir, m), blocks: blocksOf(m) };
	});
}

// The test packages' Luau files, { path from the repo root: text }.
export function testPackageSources() {
	const files = testPackages().flatMap((p) => [...(p.host ? [p.host] : []), ...(p.window ? [p.window] : []), ...new Set([...Object.values(p.ui), ...Object.values(p.modules).flat()])]);
	return Object.fromEntries(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
}

// Each half runs in SOURCES.<half>, given the fake tern and os; each of its modules is a function there too, under a
// require stand-in that resolves a ./ or ../ path from the requiring file's folder, as Tern's does, and loads each
// module once per load of the half (a module that returns nothing gives true), so every module sees the fake tern.
const REQUIRE = `local MODULES, LOADED = {}, {}
local function requireFrom(dir: string)
	return function(path: string): any
		local parts = if dir == "" then {} else string.split(dir, "/")
		for _, p in string.split(path, "/") do
			if p == ".." then table.remove(parts) elseif p ~= "." then table.insert(parts, p) end
		end
		local name = table.concat(parts, "/")
		if LOADED[name] == false then error(\`require cycle at {path}\`, 2) end
		if LOADED[name] == nil then
			local load = MODULES[name]
			if not load then error(\`module {path} not found (from {if dir == "" then "." else dir})\`, 2) end
			LOADED[name] = false -- loading
			local value = load(requireFrom(string.match(name, "^(.*)/") or ""))
			LOADED[name] = if value == nil then true else value
		end
		return LOADED[name]
	end
end`;

function bundle(sources, filter, fx, files) {
	const lines = ["-- generated by test/tern/run.js", "local SOURCES = {}"], spans = [];
	const add = (name, open, text, close) => {
		lines.push(open);
		const first = lines.length + 1;
		lines.push(...text.replace(/\n$/, "").split("\n"));
		spans.push({ first, last: lines.length, name });
		lines.push(close);
	};
	// one line each, so the spans' numbers hold
	for (const [half, h] of Object.entries(halves())) {
		lines.push(`SOURCES.${half} = function(tern, os)`, ...REQUIRE.split("\n"));
		for (const m of h.modules) add(m, `MODULES[${luauString(m.replace(/\.luau$/, ""))}] = function(require)`, sources[m], "end");
		add(h.entry, `local require = requireFrom(${luauString(h.dir)})`, sources[h.entry], "end");
	}
	// a UI entry's file returns its program; the fake runs it anew for each instance, with the entry's own `tern` (its kit)
	// and `require`, which loads the entry's modules by file stem, once per instance (target.mods[name][stem])
	const addUi = (target, entries, modules) => {
		lines.push(`${target} = {}`, `${target}_mods = {}`);
		for (const [name, path] of Object.entries(entries)) {
			add(path, `${target}[${luauString(name)}] = function(tern, require)`, sources[path], "end");
			lines.push(`${target}_mods[${luauString(name)}] = {}`);
			for (const m of modules[name] ?? []) {
				const stem = m.replace(/^.*\//, "").replace(/\.luau$/, "");
				add(m, `${target}_mods[${luauString(name)}][${luauString(stem)}] = function(tern, require)`, sources[m], "end");
			}
		}
	};
	addUi("SOURCES.ui", uiEntries(""), uiModules(""));
	lines.push(`SOURCES.blocks = {${Object.entries(blocksOf(manifest(""))).map(([id, ui]) => ` [${luauString(id)}] = ${ui ? luauString(ui) : "false"},`).join("")} }`, "SOURCES.packages = {}");
	for (const p of testPackages()) {
		const target = `SOURCES.packages[${luauString(p.id)}]`;
		lines.push(`${target} = { id = ${luauString(p.id)}, name = ${luauString(p.name)}, blocks = {${Object.entries(p.blocks).map(([id, ui]) => ` [${luauString(id)}] = ${ui ? luauString(ui) : "false"},`).join("")} } }`);
		if (p.host) add(p.host, `${target}.host = function(tern, os)`, sources[p.host], "end");
		if (p.window) add(p.window, `${target}.window = function(tern, os)`, sources[p.window], "end");
		addUi(`${target}.ui`, p.ui, p.modules);
	}
	add("test/tern/fake-tern.luau", "local fake = (function()", readFileSync(join(here, "fake-tern.luau"), "utf8"), "end)()");
	lines.push(`local FIXTURES = { ${Object.entries(fx).map(([k, v]) => `[${luauString(k)}] = ${luauString(v)}`).join(", ")} }`);
	for (const f of files) add(f.name, `fake.file = ${luauString(f.name)} do local function cases(...)`, readFileSync(f.path, "utf8"), "end cases(fake, FIXTURES) end");
	lines.push(`fake.run(SOURCES, ${filter ? luauString(filter) : "nil"})`);
	return { text: lines.join("\n") + "\n", spans };
}

// The child's exit code (128 + n for signal n): on child.exited, or, since under load bun sometimes never reports a
// child's exit, once the child shows a status (exitOf in test/support/loop-fixture.js, which this runner doesn't load).
const exitOf = (p) => new Promise((resolve) => {
	const end = (code) => { clearInterval(watch); resolve(code); };
	const watch = setInterval(() => {
		if (p.exitCode != null) end(p.exitCode);
		else if (p.signalCode != null) end(128 + (constants.signals[p.signalCode] ?? 0));
	}, 250);
	p.exited.then(end);
});

// Runs the cases on the plugin's sources (pluginSources(), any of them replaced by sources' texts by path), printing
// through `say`: every case file's, or only those at or under `paths` (absolute), and of those only the cases whose name
// contains `filter`. Returns the exit code.
export async function runCases({ sources = {}, filter = null, paths = [], say = (l) => process.stderr.write(l + "\n") } = {}) {
	const src = { ...pluginSources(), ...testPackageSources(), ...sources };
	const missing = missingCalls(src);
	if (missing.length) {
		for (const m of missing) say(`error: ${m} is not in the pinned SDK snapshot ${SNAPSHOT_NAME}`);
		say("(fail) the plugin's tern.* calls exist in the pinned SDK");
		return 1;
	}
	const luau = findLuau();
	if (luau.error) {
		say(`error: ${luau.error}`);
		say("(fail) luau is installed");
		return 1;
	}
	const PATH = dirname(luau.path);
	if (Bun.which("tern", { PATH })) {
		say(`error: a tern is on the cases' PATH (${PATH}); they must run with no Tern`);
		say("(fail) no tern on the cases' PATH");
		return 1;
	}
	const found = caseFiles();
	if (found.errors.length) {
		for (const e of found.errors) say(`error: ${e}`);
		say("(fail) every Luau file under test/tern/ is a case file, the fake, the snapshot or a test package's");
		return 1;
	}
	const under = (f) => paths.some((p) => f.path === p || f.path.startsWith(p.endsWith(sep) ? p : p + sep));
	const files = paths.length ? found.files.filter(under) : found.files;
	if (!files.length) { // a mistyped path, or a tree with no case file, must not read as a pass
		say(`(fail) no case file ${paths.length ? `at or under ${paths.join(", ")}` : "under test/tern/"}`);
		return 1;
	}
	const { text, spans } = bundle(src, filter, await allFixtures(found.files), files);
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-luau-"));
	try {
		const file = join(dir, "bundle.luau");
		writeFileSync(file, text);
		const child = Bun.spawn([luau.path, file], { cwd: dir, env: { PATH }, stdout: "pipe", stderr: "pipe" });
		const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
		const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
		const code = await exitOf(child);
		clearTimeout(timer);
		// bundle line numbers in errors and tracebacks back to each file's own
		const remap = (s) => s.replace(/[^\s:"]*bundle\.luau:(\d+)/g, (m, n) => { const sp = spans.find((x) => x.first <= +n && +n <= x.last); return sp ? `${sp.name}:${+n - sp.first + 1}` : m; });
		const lines = remap(out + err).split("\n").filter(Boolean);
		for (const l of lines) say(l);
		const summary = lines.findLast((l) => l.startsWith("luau: "));
		if (code !== 0 || !summary) {
			if (!summary) say(`error: luau exited ${code ?? "on a signal"} before the cases finished`);
			say("(fail) the Luau cases ran to the end");
			return 1;
		}
		if (summary === "luau: 0 passed, 0 failed") { // a mistyped filter must not read as a pass
			say(`(fail) no case matched ${filter ?? "(no filter)"}`);
			return 1;
		}
		return / 0 failed$/.test(summary) ? 0 : 1;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args[0] === "--install") {
		try {
			console.log(await install());
		} catch (e) {
			console.error(`luau: ${e.message}`);
			process.exit(1);
		}
		process.exit(0);
	}
	// an argument naming an existing path picks case files; any other is the case-name filter
	const paths = args.filter((a) => existsSync(a)).map((a) => resolve(a));
	const names = args.filter((a) => !existsSync(a));
	if (names.length > 1) {
		console.error(`luau: one case-name filter at a time (given ${names.map((n) => JSON.stringify(n)).join(", ")})`);
		process.exit(1);
	}
	process.exit(await runCases({ filter: names[0] ?? null, paths }));
}
