// The loop's test fixture: a scratch git repo and fake kata, tern, omp and macOS commands on PATH, for
// child-process tests that run the real bin/roundhouse (test/integration/cli.test.js, test/integration/tern-plugin-smoke.test.js).
// cleanup() kills what tests left running and removes their fixtures. concurrent() runs a test alongside
// others (each fixture is its own temp repo) and cleans up only the fixtures that test made.
import { test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { chmodSync, copyFileSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { makeGateway } from "../../src/integrations/gateway.ts";
import { signalLoop } from "../../src/loop/signals.ts";
import { findShell } from "../../src/runtime/platform.ts";
import { withKata } from "./fake-loop-kata.js";
import { backstop, patient, slack } from "./patience.js";
export { backstop, patient, slack };
import { gitIn, noFsmonitor } from "./git.js";
import { identify, ignoreFile } from "./identity.js";
import { runCommand, zombieWatch } from "../../src/runtime/command.ts";
import { TOOL_DIRS } from "../../src/runtime/tool-root.ts";

const bun = process.execPath;
const windows = process.platform === "win32";
const fixtures = [];
// Fixtures live under /tmp, not tmpdir(): bun lists every folder above its script and its working directory as it
// starts, and macOS's per-user tmpdir() gathers other tools' leftovers (190,000 entries here, roundhouse#jsrc). Each
// fake kata, loop and cli call in a fixture there took 0.1 s to start alone and 2 s under this file's load. Windows has
// no /tmp and no uid: there it is tmpdir(), the volume the fakes' hard links (fakeExe) need to share.
const base = windows ? join(tmpdir(), "roundhouse-cli") : `/tmp/roundhouse-cli-${process.getuid()}`;
mkdirSync(base, { recursive: true });
// Windows runs a command found on PATH only as an .exe, and a #! line not at all: there each fake is test/support/fake-exe.js,
// compiled once per source and bun version (atomically: other test processes may be compiling it too), hard-linked as
// <bin>/<name>.exe, and runs <bin>/fakes/<name> with the interpreter that script's #! line names.
const fakeExe = windows ? compileFakeExe() : null;
function compileFakeExe() {
	const src = join(import.meta.dir, "fake-exe.js");
	const out = join(base, `fake-${Bun.hash(readFileSync(src, "utf8") + Bun.version).toString(36)}.exe`);
	if (existsSync(out)) return out;
	const tmp = join(base, `fake-${process.pid}.tmp.exe`);
	const r = Bun.spawnSync([bun, "build", "--compile", src, "--outfile", tmp], { stdout: "pipe", stderr: "pipe" });
	if (r.exitCode !== 0) throw new Error(`fixture: bun build --compile ${src} exited ${r.exitCode}: ${r.stderr}`);
	try { renameSync(tmp, out); } catch (e) { rmSync(tmp, { force: true }); if (!existsSync(out)) throw e; } // another process's copy, in use
	return out;
}
const linkExe = (path) => { try { linkSync(fakeExe, path); } catch (e) { if (e.code !== "EEXIST") copyFileSync(fakeExe, path); } };
// The fakes' names, failing, behind each fixture's bin on PATH: a process that outlives cleanup() (which
// removes that bin) must not fall through to the real kata, which starts a daemon in the dead fixture's
// repo (roundhouse#z9x8), or the real tern or omp. Shared and never removed, so no orphan outlives it.
// On Windows each is fakeExe with no script beside it, which fails the same way.
const guard = join(tmpdir(), "roundhouse-test-guard");
mkdirSync(guard, { recursive: true });
for (const name of ["kata", "tern", "omp", "caffeinate", "ioreg"]) {
	if (windows) { linkExe(join(guard, `${name}.exe`)); continue; }
	const tmp = join(guard, `${name}.${process.pid}`); // atomic: other test processes may be running it
	writeFileSync(tmp, `#!/bin/sh\necho "$0: this test fixture's fake ${name} is gone" >&2\nexit 127\n`);
	chmodSync(tmp, 0o755);
	renameSync(tmp, join(guard, name));
}
// The sh the fakes' #!/bin/sh names: on Windows Git for Windows' (findShell), by its path.
const sh = windows ? findShell("win32").path : "/bin/sh";
const mine = new AsyncLocalStorage(); // the fixtures the running concurrent test made
export const concurrent = (name, fn, timeout = 30_000) =>
	test.concurrent(name, () => mine.run([], async () => {
		let passed = false;
		try { const r = await fn(); passed = true; return r; } finally {
			try { await cleanup(mine.getStore()); } catch (e) { if (passed) throw e; } // a failed test keeps its own error
		}
	}), backstop(timeout));
// A test bun reports as skipped where skip holds, never left undefined: its name says why (docs/cross-platform.md).
concurrent.skipIf = (skip) => (name, fn, timeout) => (skip ? test.skip(name, fn) : concurrent(name, fn, timeout));
// Register any fixture's synchronous or asynchronous teardown with the active concurrent test.
export const onCleanup = (fn) => mine.getStore().push(fn);

// ── fake commands ───────────────────────────────────────────────────────────────────────────
// kata: test/support/fake-loop-kata.js, which the in-process harness (test/support/loop-harness.js) runs too.
const fakeKata = `#!${bun}
const { kataCall } = await import(${JSON.stringify(join(import.meta.dir, "fake-loop-kata.js"))});
const r = await kataCall(process.argv.slice(2), process.env);
process.stdout.write(r.out);
process.stderr.write(r.err);
process.exit(r.code);
`;
// Sessions: 7 is named "pane" (the session fixture loops open their tabs in) and holds block $TERN_PANE (1
// when unset) beside its tabs; `new session NAME` makes one more (named/NAME), and where/<block> says which
// session a tab is in. inspect lists a window among its clients unless no-window exists; refuse-new makes
// tern new fail before it makes anything. `new … --cwd DIR … -- COMMAND…` runs COMMAND in DIR as the tab's
// program (cmd-<block> keeps its words, pid-<block> its pid; inspect lists its ROUNDHOUSE_LAUNCH word as its args) and leaves its exit status in exited-<block>, which
// inspect shows and `wait <block> --until exit` prints as {"block","status"} and exits with; a wait on a closed or
// unknown block, or one relaunched while it waited, prints no JSON and exits 1, as tern's does. close ends the
// program. `relaunch <block>` is the fixture's own (tern has none): a Tern restart as it meets a running block, which
// runs its omp again in the same block as tern 0.9.40 does: omp's own arguments, without the `env …`
// before them or the prompt after, then `--restore` and a session file (named after the omp's --session-id, which it drops
// as the plugin's reopen filter, tern/host/reopen.luau, does for that session); it ends the events stream. events writes, from the same files, a
// pane_closed line for each closed-<block> and a window's client_connected or client_left as no-window goes or
// comes, until restart-tern exists (it removes it and exits, as a Tern restart ends the stream).
const fakeTern = `#!/bin/sh
[ "$1" = wait ] && g=$(cat "$FAKE_DIR/gen-$2" 2>/dev/null) # before the log line: a logged wait is on the program it found
echo "tern $*" >> "$FAKE_DIR/tern.log"
# start BLOCK DIR COMMAND…: COMMAND in DIR as BLOCK's program; its status goes to exited-BLOCK unless the block was
# relaunched meanwhile (gen-BLOCK moved on). No stdio of this process's: the loop waits for those to close.
start() {
	b=$1 dir=$2; shift 2
	g=$(cat "$FAKE_DIR/gen-$b" 2>/dev/null)
	( cd "$dir" || exit
	  "$@" & echo $! > "$FAKE_DIR/pid-$b"; wait $!; s=$?
	  [ "$(cat "$FAKE_DIR/gen-$b" 2>/dev/null)" = "$g" ] && echo $s > "$FAKE_DIR/exited-$b.tmp" && mv "$FAKE_DIR/exited-$b.tmp" "$FAKE_DIR/exited-$b"
	) </dev/null >/dev/null 2>&1 &
}
case $1 in
inspect)
	out=
	for s in 7 $(ls "$FAKE_DIR/named" 2>/dev/null); do
		blocks=; [ "$s" = 7 ] && blocks="{\\"id\\":\${TERN_PANE:-1},\\"exited\\":null}"
		for f in "$FAKE_DIR"/tabs/*; do
			[ -e "$f" ] || continue
			b=\${f##*/}; w=7; [ -e "$FAKE_DIR/where/$b" ] && w=$(cat "$FAKE_DIR/where/$b"); [ "$w" = pane ] && w=7
			[ "$w" = "$s" ] && [ ! -e "$FAKE_DIR/closed-$b" ] || continue
			exited=null; [ -e "$FAKE_DIR/exited-$b" ] && exited=$(cat "$FAKE_DIR/exited-$b")
			a=$(grep -m1 '^ROUNDHOUSE_LAUNCH=' "$FAKE_DIR/cmd-$b" 2>/dev/null)
			blocks="$blocks\${blocks:+,}{\\"id\\":$b,\\"exited\\":$exited,\\"cwd\\":\\"$(cat "$f")\\",\\"program\\":\\"/bin/zsh\\",\\"args\\":[\\"$a\\"]}"
		done
		name=pane; [ "$s" = 7 ] || name=$s
		out="$out\${out:+,}{\\"id\\":\\"$s\\",\\"name\\":\\"$name\\",\\"tabs\\":[{\\"blocks\\":[$blocks]}]}"
	done
	clients='{"kind":"cli","conn":1}'; [ -e "$FAKE_DIR/no-window" ] || clients="$clients,{\\"kind\\":\\"window\\",\\"conn\\":2}"
	printf '{"sessions":[%s],"clients":[%s]}\\n' "$out" "$clients" ;;
events)
	seen=; win=1; [ -e "$FAKE_DIR/no-window" ] && win=0
	while [ -d "$FAKE_DIR" ]; do
		[ -e "$FAKE_DIR/restart-tern" ] && { rm -f "$FAKE_DIR/restart-tern"; exit 1; }
		for f in "$FAKE_DIR"/closed-*; do
			[ -e "$f" ] || continue
			b=\${f##*/closed-}
			case " $seen " in *" $b "*) continue ;; esac
			seen="$seen $b"; echo "{\\"event\\":\\"pane_closed\\",\\"pane\\":$b,\\"by\\":3}"
		done
		w=1; [ -e "$FAKE_DIR/no-window" ] && w=0
		if [ $w != $win ]; then
			win=$w; ev=client_left; [ $w = 1 ] && ev=client_connected
			echo "{\\"event\\":\\"$ev\\",\\"conn\\":2,\\"kind\\":\\"window\\"}"
		fi
		sleep 0.2
	done ;;
new)
	[ -e "$FAKE_DIR/refuse-new" ] && { echo "no window to open a tab in" >&2; exit 1; }
	what=$2 name=$3; shift 3
	if [ "$what" = session ]; then
		[ -e "$FAKE_DIR/named/$name" ] && { echo "a session is already called $name" >&2; exit 1; }
		mkdir -p "$FAKE_DIR/named" && : > "$FAKE_DIR/named/$name"
	fi
	dir=; while [ $# -gt 0 ]; do case $1 in --cwd) dir=$2; shift 2 ;; --) shift; break ;; *) shift ;; esac; done
	n=$(( $(ls "$FAKE_DIR/tabs" | wc -l) + 101 )); printf '%s' "$dir" > "$FAKE_DIR/tabs/$n"
	mkdir -p "$FAKE_DIR/where" && printf '%s' "$name" > "$FAKE_DIR/where/$n"
	printf '%s\\n' "$@" > "$FAKE_DIR/cmd-$n"
	# fail-new: tern makes the tab, then fails before answering (as a timeout would), starting no program
	[ -e "$FAKE_DIR/fail-new" ] && { echo "timed out" >&2; exit 1; }
	[ $# -gt 0 ] && start $n "$dir" "$@"
	echo "{\\"block\\":$n}" ;;
wait)
	b=$2
	while [ -d "$FAKE_DIR" ]; do
		[ -e "$FAKE_DIR/tabs/$b" ] || { echo "tern wait: no block is called \\\`$b\\\`" >&2; exit 1; }
		[ -e "$FAKE_DIR/closed-$b" ] && { echo "tern wait: the pane was closed" >&2; exit 1; }
		[ "$(cat "$FAKE_DIR/gen-$b" 2>/dev/null)" = "$g" ] || { echo "tern wait: the session daemon went away" >&2; exit 1; }
		[ -e "$FAKE_DIR/exited-$b" ] && { s=$(cat "$FAKE_DIR/exited-$b"); echo "{\\"block\\":$b,\\"status\\":$s}"; exit $s; }
		sleep 0.1
	done
	exit 1 ;;
rename)
	[ $# -eq 5 ] && [ "$4" = --window ] && set -- "$1" "$2" "$3" # the window the loop's host targets
	[ $# -ne 3 ] && { echo "tern rename: rename takes other arguments" >&2; exit 1; }
	case $3 in -*) echo "tern rename: rename takes other arguments" >&2; exit 1 ;; esac
	[ -e "$FAKE_DIR/fail-rename" ] && { echo "tern rename: no such block" >&2; exit 1; } ;;
close)
	[ -e "$FAKE_DIR/fail-close" ] && { echo "no such block" >&2; exit 1; }
	: > "$FAKE_DIR/closed-$2"; [ -e "$FAKE_DIR/pid-$2" ] && kill "$(cat "$FAKE_DIR/pid-$2")" 2>/dev/null ;;
relaunch)
	b=$2; echo $(( $(cat "$FAKE_DIR/gen-$b" 2>/dev/null || echo 0) + 1 )) > "$FAKE_DIR/gen-$b"
	kill "$(cat "$FAKE_DIR/pid-$b")" 2>/dev/null; rm -f "$FAKE_DIR/exited-$b"
	# from omp on, each word but the last (the prompt): prev holds a word until the next one comes; --session-id and its
	# value are dropped, the value naming the session file (the plugin's reopen filter)
	set --; seen= prev= sid= skip=; while IFS= read -r a; do [ -n "$prev" ] && set -- "$@" "$prev"; prev=; [ -n "$skip" ] && { sid=$a; skip=; continue; }; [ -n "$seen" ] && [ "$a" = --session-id ] && { skip=1; continue; }; { [ -n "$seen" ] || [ "$a" = omp ]; } && { seen=1; prev=$a; }; done < "$FAKE_DIR/cmd-$b"
	start "$b" "$(cat "$FAKE_DIR/tabs/$b")" "$@" --restore "$FAKE_DIR/session-$b\${sid:+_$sid}.jsonl"
	: > "$FAKE_DIR/restart-tern" ;;
esac
exit 0
`;
// omp: `omp auth-gateway stdio` runs test/support/fake-gateway.js. `omp --version` prints FAKE_DIR/omp-version, else omp/19.6.1
// (omp-version-fails: it exits 1). `omp config list --json` prints FAKE_DIR/omp-config.json as it
// is when there is one (omp's whole answer: modelRoles, modelPresets, modelPreset; omp before 19.6.1 has no modelPreset),
// else the roles in FAKE_DIR/model-roles.json (an object) with no presets, as omp does, and fails when there is neither.
// A model probe (omp -p ..., "Reply with OK." on stdin) logs its --model in probe.log and fails bad/*
// selectors the way omp does. A judge call (any other omp -p) records its --model in judge.models, then
// prints judge.answer if it exists; otherwise it fails with a stderr line, so askModel answers null and the loop warns once.
// `omp worktree --help` lists add (omp-no-worktree: an omp without it); `omp worktree add … -C <source> <path> <commit>`
// is git worktree add -f --detach, then the source's ignored files copied in (never a nested checkout's), as omp's clone
// carries them; clone-fallback: a plain checkout, with omp's warning on stderr.
// Otherwise: records itself, waits (at most 60 s) for release-<id>, hands the issue to review, exits 0.
// With cost-<id>, its transcript costs that many USD. With exit-<id>, there as it starts or written while it waits,
// it exits with that file's code at once and leaves the issue as it was. With land-<id>, once released, it goes the way
// real sessions do: a generator commits landed-<id>.txt on branch roundhouse/<id>, sets work.branch and hands to review;
// an evaluator publishes that commit with the loop's own `roundhouse merge` (its output in merge-<id>.log) and closes the issue.
const fakeOmp = `#!/bin/sh
[ "$1 $2" = "auth-gateway stdio" ] && exec ${JSON.stringify(bun)} ${JSON.stringify(join(import.meta.dir, "fake-gateway.js"))}
# --mode rpc-ui (the headless host): test/support/fake-rpc-omp.js speaks the protocol and, on the owner's prompt frame, runs this same script as a terminal session, so release/land/exit/started act as below.
case " $* " in *" --mode rpc-ui "*) FAKE_SESSION_OMP=$0 exec ${JSON.stringify(bun)} ${JSON.stringify(join(import.meta.dir, "fake-rpc-omp.js"))} "$@" ;; esac
if [ "$1" = --version ]; then
	[ -e "$FAKE_DIR/omp-version-fails" ] && { echo "omp crashed" >&2; exit 1; }
	[ -e "$FAKE_DIR/omp-version" ] && { cat "$FAKE_DIR/omp-version"; exit 0; }
	echo omp/19.6.1; exit 0
fi
if [ "$1" = worktree ]; then
	[ -e "$FAKE_DIR/omp-no-worktree" ] && { echo "List or clear managed worktrees"; exit 0; }
	[ "$2" = add ] || { printf 'List or clear managed Git and ovnfs worktrees, or add a linked Git worktree at a path\\n\\n  omp worktree add ../feature\\n'; exit 0; }
	src=; path=; commit=; next=
	for a; do [ "$next" = C ] && src=$a; next=; [ "$a" = -C ] && next=C; path=$commit; commit=$a; done
	git -C "$src" worktree add -q -f --detach "$path" "$commit" || exit
	[ -e "$FAKE_DIR/break-omp" ] && [ "\${path##*/}" != .main-check ] && chmod a-x "$0" # a session's worktree made: the next launch of omp finds no executable (its PATH has no other omp)
	[ -e "$FAKE_DIR/clone-fallback" ] && { echo "warning: worktree clone fell back to plain checkout: not supported" >&2; exit 0; }
	git -C "$src" ls-files --others --ignored --exclude-standard | while IFS= read -r f; do
		case $f in */) continue ;; esac
		mkdir -p "$path/$(dirname "$f")" && cp -R "$src/$f" "$path/$f"
	done
	exit 0
fi
if [ "$1 $2 $3" = "config list --json" ]; then
	[ -e "$FAKE_DIR/omp-config.json" ] && { while IFS= read -r l || [ -n "$l" ]; do printf '%s\\n' "$l"; done < "$FAKE_DIR/omp-config.json"; exit 0; }
	[ -e "$FAKE_DIR/model-roles.json" ] || { echo "omp config is down" >&2; exit 1; }
	roles=$(while IFS= read -r l || [ -n "$l" ]; do printf %s "$l"; done < "$FAKE_DIR/model-roles.json") # sh builtins only: no host tool but sh
	printf '{"modelRoles":{"value":%s,"type":"record"},"modelPresets":{"type":"record"},"modelPreset":{"type":"string"}}\\n' "$roles"; exit 0
fi
if [ "$1" = -p ]; then
	prev=; for a; do [ "$prev" = --model ] && model=$a; prev=$a; done
	IFS= read -r prompt # its first line: enough to tell a probe
	if [ "$prompt" = "Reply with OK." ]; then
		echo "$model" >> "$FAKE_DIR/probe.log"
		case $model in bad/*) printf 'Model "%s" not found\\n\\nRun \`omp models find <pattern>\` to search.\\n' "$model" >&2; exit 1;; esac
		echo OK; exit 0
	fi
	echo "$model" >> "$FAKE_DIR/judge.models"
	[ -e "$FAKE_DIR/judge.answer" ] && { cat "$FAKE_DIR/judge.answer"; exit 0; }
	echo "fake judge is down" >&2
	exit 1
fi
# --session-id: its session's id, written to the sidecar as omp does (else s-<id>); beside --restore omp refuses it (omp 19.x).
# As Tern restarted it (--restore, no env): the env omp/extensions/roundhouse.ts reads back as it loads (restoredEnv), here through
# test/support/fake-omp-env.js, since this omp loads no extension; its issue is then the env's, the last argument being its
# session, whose file name ends in _<its id>.jsonl.
sid=; prev=; for a; do [ "$prev" = --session-id ] && sid=$a; prev=$a; done
case " $* " in *" --restore "*) [ -n "$sid" ] && { echo "--session-id cannot be combined with --continue, --resume, or --restore" >&2; exit 1; }; eval "$(${JSON.stringify(bun)} ${JSON.stringify(join(import.meta.dir, "fake-omp-env.js"))} "$@")"; last=$ROUNDHOUSE_ISSUE; for a; do sid=$a; done; sid=\${sid##*_}; sid=\${sid%.jsonl} ;; *) for a; do last=$a; done ;; esac
# /roundhouse-next <role> <id> [project [rejected]]; restored, last is the issue itself
id=$(printf '%s\\n' "$last" | awk '{ print (NF > 1 ? $3 : $1) }')
role=$KATA_AUTHOR
echo "$$ $last" > "$FAKE_DIR/omp-$id.started.tmp" && mv "$FAKE_DIR/omp-$id.started.tmp" "$FAKE_DIR/omp-$id.started" # whole at once: a test that sees the file reads a pid, never the empty file between open and write
echo "$(pwd) $ROUNDHOUSE_MANAGED $ROUNDHOUSE_SESSION $(command -v roundhouse)" > "$FAKE_DIR/omp-$id.env"
printf '%s' "$PATH" > "$FAKE_DIR/omp-$id.path"
printf '%s\n' "$@" > "$FAKE_DIR/omp-$id.argv.tmp"
mv "$FAKE_DIR/omp-$id.argv.tmp" "$FAKE_DIR/omp-$id.argv"
echo "$$" >> "$FAKE_DIR/omp-$id.starts"
[ -e "$FAKE_DIR/script-$id" ] && . "$FAKE_DIR/script-$id" # extra steps a process test scripts (background children, a crash: exit N)
t="$FAKE_DIR/no-transcript.jsonl"
if [ -e "$FAKE_DIR/cost-$id" ]; then
	t="$FAKE_DIR/t-$id-$$.jsonl"
	printf '{"type":"message","message":{"role":"assistant","usage":{"cost":{"total":%s}}}}\\n' "$(cat "$FAKE_DIR/cost-$id")" > "$t"
fi
printf '{"id":"%s","file":"%s"}' "\${sid:-s-$id}" "$t" > "$ROUNDHOUSE_OMP"
[ -e "$FAKE_DIR/exit-$id" ] && exit "$(cat "$FAKE_DIR/exit-$id")"
i=0
while [ ! -e "$FAKE_DIR/release-$id" ] && [ -d "$FAKE_DIR" ] && [ $i -lt 600 ]; do [ -e "$FAKE_DIR/exit-$id" ] && exit "$(cat "$FAKE_DIR/exit-$id")"; sleep 0.1; i=$((i + 1)); done
[ -e "$FAKE_DIR/release-$id" ] || exit 99
if [ -e "$FAKE_DIR/land-$id" ]; then
	case $role in
	generator) git switch -q -c "roundhouse/$id" && echo "$id" > "landed-$id.txt" && git add "landed-$id.txt" && git commit -q -m "roundhouse#$id: land it" \\
		&& kata meta set "$id" work.branch "roundhouse/$id" >/dev/null && kata meta set "$id" work.status review --if-value building >/dev/null || exit 1 ;;
	evaluator) kata meta set "$id" work.status approved --if-value reviewing >/dev/null \\
		&& roundhouse merge "roundhouse/$id" --verified "$(git rev-parse HEAD)" > "$FAKE_DIR/merge-$id.log" 2>&1 && kata close "$id" --done -m "The evaluator verified $id and roundhouse merge published it." >/dev/null || exit 1 ;;
	esac
	exit 0
fi
[ "$role" = generator ] && kata meta set "$id" work.status review --if-value building >/dev/null
exit 0
`;
// A folder holding only the fake omp above and a kata that owns no branch (list prints [], so merge publishes by the
// project's defaults), to put first on PATH for a spawned roundhouse merge whose train makes its worktree with omp
// worktree add (test/src/publish/merge.test.js); its FAKE_DIR switches are off unless env sets FAKE_DIR.
const emptyKata = "#!/bin/sh\n[ \"$1\" = list ] && { echo '[]'; exit 0; }\necho \"fake kata: no answer for $*\" >&2\nexit 2\n";
export function fakeOmpBin() {
	const bin = scratchDir("omp-");
	if (windows) {
		mkdirSync(join(bin, "fakes"));
		writeFileSync(join(bin, "fakes", "omp"), fakeOmp.replace(/^#!\/bin\/sh\n/, `#!${sh}\n`));
		writeFileSync(join(bin, "fakes", "kata"), emptyKata.replace(/^#!\/bin\/sh\n/, `#!${sh}\n`));
		linkExe(join(bin, "omp.exe"));
		linkExe(join(bin, "kata.exe"));
	} else {
		for (const [name, text] of [["omp", fakeOmp], ["kata", emptyKata]]) {
			writeFileSync(join(bin, name), text);
			chmodSync(join(bin, name), 0o755);
		}
	}
	return bin;
}

// A test's scratch directory, under base for the reason at the top of this file: the concurrent test running when it is made removes
// it as it finishes; one made outside a test (a file's shared fake bin) goes when the process exits. root: only for
// what must not be under /tmp (test/src/projects/project.test.js: `projects candidates` hides /tmp checkouts as temp folders).
export function scratchDir(prefix, root = base) {
	const dir = realpathSync(mkdtempSync(join(root, prefix)));
	const remove = () => rmSync(dir, { recursive: true, force: true });
	if (mine.getStore()) onCleanup(remove); else process.on("exit", remove);
	return dir;
}

// The env a test gives a spawned bin/roundhouse (and its own git): the parent's, minus every ROUNDHOUSE_, KATA_ and XDG_
// variable (a managed session's identity, the developer's overrides), with HOME and the XDG dirs in an empty temp dir so
// the user's ~/.config/roundhouse/config.json (push, notify, ...) and machine-scope verify state are never read or
// written, and git's own config shut out and fsmonitor off (noFsmonitor). `extra` wins. Without
// BUN_FEATURE_FLAG_NO_ORPHANS, which test/check.js's `bun test --no-orphans` exports: nothing roundhouse launches sets it, and
// on Linux it gives every child of a Bun process PR_SET_PDEATHSIG, so a SIGKILLed verify would take its guard and check
// down with it.
let isolatedHome;
export function isolatedEnv(extra = {}) {
	if (!isolatedHome) {
		isolatedHome = mkdtempSync(join(base, "home-"));
		process.on("exit", () => rmSync(isolatedHome, { recursive: true, force: true }));
	}
	const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ROUNDHOUSE_|KATA_|XDG_)/.test(k) && k !== "BUN_FEATURE_FLAG_NO_ORPHANS"));
	return {
		...noFsmonitor(env), HOME: isolatedHome, XDG_CONFIG_HOME: join(isolatedHome, ".config"), XDG_STATE_HOME: join(isolatedHome, ".state"),
		GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", ...extra,
	};
}
// fs.symlinkSync as Windows without symlink rights (no Developer Mode, not admin) answers: a link to a file is refused
// with EPERM; a junction is made (here a symlink: this OS ignores the type). calls: each [target, path, type] asked.
export function refuseFileLinks() {
	const calls = [];
	const symlink = (target, path, type) => {
		calls.push([target, path, type]);
		if (type !== "junction") throw Object.assign(new Error(`EPERM: operation not permitted, symlink '${target}' -> '${path}'`), { code: "EPERM" });
		symlinkSync(target, path);
	};
	return Object.assign(symlink, { calls });
}
// ownTool: run a private copy of the tool, so a test can change its source under a running loop.
// name: the repo's folder name (the Tern block shows sections by it).
// model: a git model (test/support/git-model.js) the repo is made in, for an in-process loop that runs no git (test/support/loop-harness.js).
export async function fixture(config = {}, { ownTool = false, name = "repo", model = null, tern = true } = {}) {
	const dir = realpathSync(mkdtempSync(join(base, "fx-")));
	const repo = join(dir, name), bin = join(dir, "bin"), fake = join(dir, "fake");
	for (const d of [repo, bin, join(fake, "tabs"), join(dir, "home")]) mkdirSync(d, { recursive: true });
	if (windows) mkdirSync(join(bin, "fakes"));
	const put = (path, text) => {
		if (!windows) { writeFileSync(path, text); chmodSync(path, 0o755); return; }
		writeFileSync(join(bin, "fakes", path.slice(bin.length + 1)), text.replace(/^#!\/bin\/sh\n/, `#!${sh}\n`));
		linkExe(`${path}.exe`);
	};
	const tool = ownTool ? join(dir, "tool") : join(import.meta.dir, "../..");
	if (ownTool) { for (const d of [...TOOL_DIRS, "package.json", "plugin.toml"]) cpSync(join(import.meta.dir, "../..", d), join(tool, d), { recursive: true }); }
	put(join(bin, "kata"), fakeKata);
	if (tern) put(join(bin, "tern"), fakeTern);
	put(join(bin, "omp"), fakeOmp);
	for (const name of ["caffeinate", "loginctl"]) put(join(bin, name), "#!/bin/sh\nexit 0\n");
	put(join(bin, "ioreg"), `#!/bin/sh\necho '  "IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes})'\n`); // unlocked, as macOS reads it
	mkdirSync(join(repo, ".roundhouse"));
	writeFileSync(join(repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0", ...config }));
	ignoreFile(repo);
	// g1 has passed intake (intake.done, work.status ready): the tests that predate intake admit it at once, as before; intake's own tests clear it.
	const issue = { short_id: "g1", title: "Issue one", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "done", "work.status": "ready" } };
	writeFileSync(join(fake, "kata.json"), JSON.stringify({ issues: { g1: issue } }));

	// Windows: the variables Windows programs (bun, git, powershell) can't start without, and its user folders in the
	// fixture's home, so roundhouse's %APPDATA% and %LOCALAPPDATA% defaults (src/runtime/platform.ts) are the fixture's.
	const winEnv = windows ? {
		...Object.fromEntries(["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "TEMP", "TMP"].map((k) => [k, process.env[k]]).filter(([, v]) => v)),
		USERPROFILE: join(dir, "home"), APPDATA: join(dir, "home", "AppData", "Roaming"), LOCALAPPDATA: join(dir, "home", "AppData", "Local"),
	} : {};
	const env = noFsmonitor({
		...winEnv, PATH: (tern ? [bin, guard, process.env.PATH] : [bin, dirname(bun), "/usr/bin", "/bin", "/usr/sbin", "/sbin"]).join(delimiter), HOME: join(dir, "home"), FAKE_DIR: fake,
		PI_CODING_AGENT_SESSION_DIR: fake, // omp's session directory: the fake omp writes its transcripts there, the only place ompUsage reads
		ROUNDHOUSE_TIME_SCALE: "0.05", // the loop's 1-5 s polls take 50-250 ms
		ROUNDHOUSE_ROUNDS: join(fake, "rounds.log"), // fx.rounds() waits on these
		GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
	});
	const at = { repo, env }; // gitIn's fixture-shaped argument, before the fixture exists
	const exclude = () => { mkdirSync(join(repo, ".git/info"), { recursive: true }); writeFileSync(join(repo, ".git/info/exclude"), ".check/\n"); };
	try {
		if (model) { exclude(); model.repo(repo); }
		else {
			await gitIn(at, "init", "-q", "-b", "main");
			exclude();
			await gitIn(at, "add", "-A");
			await gitIn(at, "commit", "-q", "-m", "init");
			if (!(await gitIn(at, "rev-parse", "HEAD"))) throw new Error("fixture: initial commit left the repo without a HEAD (git rev-parse HEAD printed nothing)");
		}
	} catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; }
	const state = identify(repo, env); // the repo's private state dir, as roundhouse init leaves it: what .git/roundhouse was

	const fx = {
		dir, repo, env, tool, state, procs: [], loops: [],
		f: (name) => join(fake, name),
		lines: (name) => (existsSync(join(fake, name)) ? readFileSync(join(fake, name), "utf8").split("\n").filter(Boolean) : []),
		issue: () => JSON.parse(readFileSync(join(fake, "kata.json"), "utf8")).issues.g1,
		count: (name, re) => fx.lines(name).filter((l) => re.test(l)).length,
		records: () => { const d = join(state, "runs"); return existsSync(d) ? readdirSync(d).filter((n) => n.endsWith(".json") && !n.endsWith(".omp.json") && !n.endsWith(".state.json")) : []; },
		lockDir: join(state, "loop.lock"),
		loopPid: () => { try { return JSON.parse(readFileSync(join(state, "loop.lock/owner.json"), "utf8")).pid; } catch { return null; } },
		// bin/roundhouse is a wrapper: a hard kill has to reach the loop it runs, which holds the lock.
		kill9(loop) { try { process.kill(fx.loopPid(), "SIGKILL"); } catch {} loop.p.kill("SIGKILL"); },
		jsonl: () => { const f = join(state, "log.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; },
		// What shows something didn't happen, without a fixed sleep: n of the loop's rounds of `name` (src/loop/loop.ts
		// round(): admit, status, pause, window, main) that started after `from` (a fx.mark()) have finished.
		mark: () => fx.lines("rounds.log").length,
		rounds: (name, n = 1, from = fx.mark()) => waitFor(fx, `${n} ${name} round(s) of the loop`, () => {
			let started = 0, done = 0;
			for (const l of fx.lines("rounds.log").slice(from)) if (l === name) started++; else if (l === `${name} done` && done < started) done++;
			return done >= n;
		}),
		release: (id = "g1") => writeFileSync(join(fake, `release-${id}`), ""),
		// detached: its own process group, which cleanup() kills whole, so a loop the wrapper started is gone
		// even if it was killed before writing loop.lock/owner.json (kill9 finds the loop only through that).
		// noOrphans false: a loop whose owner and omp must outlive it (headless workers, test/integration/headless.test.js): the flag
		// would end an owner whose loop was killed, as the production owner never is.
		spawn(args, stdin = "ignore", extraEnv = {}, cwd = repo, noOrphans = true) {
			// --no-orphans: a loop whose test run was killed exits (and kills its children) rather than run on, and
			// once its fixture is removed find the real kata, tern and omp on PATH
			const p = Bun.spawn([bun, ...(noOrphans ? ["--no-orphans"] : []), join(tool, "bin/roundhouse"), ...args], { cwd, env: { ...env, ...extraEnv }, stdin, stdout: "pipe", stderr: "pipe", detached: !windows });
			const run = { p, out: "", err: "", send: (text) => { p.stdin.write(text); p.stdin.flush(); } };
			const pump = async (stream, key) => { const dec = new TextDecoder(); for await (const c of stream) run[key] += dec.decode(c, { stream: true }); };
			run.pumped = Promise.all([pump(p.stdout, "out"), pump(p.stderr, "err")]);
			fx.procs.push(p);
			return run;
		},
		// A loop as the plugin runs it, its tabs in session "pane". Its `out` is what it printed and then what it
		// fed to feed.jsonl from its start on, one entry's text per line; stop() drains it, as --stop does.
		loop(args = ["--slots", "1"]) {
			const file = join(state, "feed.jsonl"), from = existsSync(file) ? statSync(file).size : 0;
			const run = fx.spawn(["run", "--session", "pane", ...args]);
			let printed = run.out;
			const fed = () => (existsSync(file) ? readFileSync(file).subarray(from).toString().split("\n").filter(Boolean).map((l) => `${JSON.parse(l).text}\n`).join("") : "");
			Object.defineProperty(run, "out", { get: () => printed + fed(), set: (v) => { printed = v; } });
			// Windows' SIGTERM ends a process without its handlers: there a drain is the file --stop leaves (signalLoop).
			run.stop = () => (windows
				? signalLoop(state, JSON.parse(readFileSync(join(fx.lockDir, "owner.json"), "utf8")), "SIGTERM")
				: run.p.kill("SIGTERM"));
			return run;
		},
		dump: () => `\n--- loop stdout/stderr ---\n${fx.loops.map((l) => `${l.out}${l.err}`).join("\n=====\n")}\n--- kata.log ---\n${fx.lines("kata.log").join("\n")}\n--- tern.log ---\n${fx.lines("tern.log").join("\n")}`,
	};
	fixtures.push(fx);
	mine.getStore()?.push(fx);
	return fx;
}
export const startLoop = (fx, args) => { const l = fx.loop(args); fx.loops.push(l); return l; };

export async function within(promise, ms, what) {
	ms = patient(ms);
	let timer;
	const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${Math.round(ms)}ms: ${what}`)), ms); });
	try { return await Promise.race([promise, late]); } finally { clearTimeout(timer); }
}
// A Bun.spawn child's exit code (128 + n for signal n, as p.exited gives it): on p.exited, or, since that can go missing
// under load as node's exit event can (src/runtime/command.ts), once p shows a status, or once zombieWatch (src/runtime/command.ts) reaps
// a child bun lost outright.
export function exitOf(p) {
	return new Promise((resolve) => {
		const lost = zombieWatch(p.pid);
		const end = (code) => { clearInterval(watch); resolve(code); };
		const watch = setInterval(() => {
			if (p.exitCode != null) return end(p.exitCode);
			if (p.signalCode != null) return end(128 + (constants.signals[p.signalCode] ?? 0));
			const reaped = lost();
			if (reaped) end(reaped.code ?? 128 + (constants.signals[reaped.signal] ?? 0));
		}, 250);
		p.exited.then(end, () => {}); // bun's own reap of a child reaped here fails: the exit is already in
	});
}
// A finite command to completion: its exit code and raw output (trim where the text is compared). Live loops use fx.spawn and exited().
export async function cli(fx, args, ms = 15_000, cwd) {
	const r = fx.spawn(args, "ignore", {}, cwd);
	const code = await within(exitOf(r.p), ms, args.join(" "));
	await r.pumped;
	return { code, out: r.out, err: r.err };
}
// A tool a process test needs on this host's PATH, or one of several (roundhouse verify and merge take their locks with
// lockf, which macOS ships, or flock, which Linux does; README: Requirements): without one the test stops here, naming
// them, rather than fail somewhere inside.
export const needs = (...names) => { if (!names.some((n) => Bun.which(n))) throw new Error(`this test needs ${names.join(" or ")} on PATH (see the README's requirements), and there is none`); };
// The tests' one poll: ok() (may be async) looked at until it holds; past a deadline it throws naming `what` and,
// through why(), what the test waited on. The deadline is ms scaled by the harness's patience (patient) unless the
// test gives its own scale (a contract's own time: (ms) => ms * slack()). Between looks step() runs: `every` ms of
// real time unless given (a fake clock's move). A throw from ok() fails at once (fx.assertQuiet relies on it); with
// retry, an ok() that throws (a read that came back empty under load) is looked at again, its last error in the
// timeout's message.
export async function until(what, ok, ms = 10_000, { every = 25, step = () => Bun.sleep(every), retry = false, why = () => "", scale = patient } = {}) {
	const end = Date.now() + scale(ms);
	let last;
	for (;;) {
		try { if (await ok()) return; } catch (e) { if (!retry) throw e; last = e; }
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ""}${why()}`);
		await step();
	}
}
// until, for a fixture: a timeout dumps the fixture (fx.dump). Between looks fx.check(what) throws on what no wait
// will fix and fx.step() moves the fake clock (test/support/loop-harness.js: a fake's failure, a loop that exited unasked);
// a fixture with neither waits 50 ms of real time.
export const waitFor = (fx, what, pred, ms = 20_000) =>
	until(what, pred, ms, { step: async () => { fx.check?.(what); await (fx.step ? fx.step() : Bun.sleep(50)); }, why: () => fx.dump() });
// A loop's exit code, once it ends. asked: the test awaited its exit (loop-harness.js's fx.check lets it end).
export async function exited(fx, loop, what, ms = 25_000) {
	let code;
	loop.asked = true;
	exitOf(loop.p).then((c) => { code = c; });
	try {
		await waitFor(fx, what, () => code !== undefined, ms);
		return code;
	} finally {
		if (loop.pumped) await Promise.race([loop.pumped, Bun.sleep(500)]); // a spawned loop's last output
	}
}

// ── an issue landing the whole way (the fake omp's land-<id>): which phase it is in, and why it stopped there ──────
// A lifecycle test that only waits for the end (g1 closed) times out naming nothing, and a lone rerun passes: was the
// machine slow, or did a session, the merge or the loop fail? landed() says which. Each look derives the phase from what
// the fakes and the loop left (kata.json, omp-<id>.starts, merge-<id>.log, log.jsonl) and keeps when each phase began.
// Closure and finalization are separate facts: "evaluator finalizing" needs the issue closed in kata, and "finalized"
// needs that and the evaluator's finalized run, so neither stands in for the other.
// A genuine failure fails at once, naming it: a session's program exited nonzero (the fake tern's exited-<block>), a
// run was finalized with a nonzero exit, the evaluator's run was finalized with the issue still open, or the loop exited
// unasked. A timeout names the phase that stalled, how long it sat there, the timeline and the load then and now
// (slack()), so slow-but-moving reads apart from stuck, then what the loop was doing (stallDetail).
const PHASES = ["intake", "generator claim", "generator launching", "generator running", "generator finalizing", "evaluator claim",
	"evaluator launching", "evaluator running", "evaluator merging", "evaluator finalizing", "finalized"];
const evaluatorFinalized = (fx, id) => fx.jsonl().some((r) => r.id === id && r.role === "evaluator");
function landingPhase(fx, id) {
	const i = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues[id];
	const work = i.metadata?.["work.status"], starts = fx.lines(`omp-${id}.starts`).length;
	if (i.status === "closed") return evaluatorFinalized(fx, id) ? "finalized" : "evaluator finalizing";
	if (existsSync(fx.f(`merge-${id}.log`))) return "evaluator merging";
	if (i.owner === "evaluator") return starts < 2 ? "evaluator launching" : "evaluator running";
	if (i.owner === "generator") return starts < 1 ? "generator launching" : work === "building" ? "generator running" : "generator finalizing";
	if (work === "review") return "evaluator claim";
	if (work === "ready") return "generator claim";
	if (work == null || work === "triage") return "intake";
	return `unexpected (status ${i.status}, owner ${i.owner}, work.status ${work})`;
}
function landingFailure(fx, loop, id) {
	const exits = readdirSync(fx.f("")).filter((n) => /^exited-\d+$/.test(n)).map((n) => [n.slice(7), readFileSync(fx.f(n), "utf8").trim()]);
	const bad = exits.find(([, s]) => s !== "0");
	if (bad) return `the session program in tab ${bad[0]} exited ${bad[1]}`;
	const run = fx.jsonl().find((r) => r.id === id && r.exit !== 0);
	if (run) return `the loop finalized the ${run.role}'s run with exit ${run.exit}`;
	if (evaluatorFinalized(fx, id) && JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues[id].status !== "closed") return `the loop finalized the evaluator's run but ${id} is still open in kata`;
	if (loop.p.exitCode != null || loop.p.signalCode != null) return `the loop exited unasked (${loop.p.exitCode ?? loop.p.signalCode})`;
	return null;
}
// What the loop was doing when a landing stalled: whether its timers still ran (its pause round, every 50 ms at the
// fixture's time scale, appends to rounds.log: a loop awaiting a command keeps writing it, one whose thread is blocked
// stops) and the processes under it, each with its state and age (the command it awaits, or one it blocks on).
async function stallDetail(fx, loop) {
	const rounds = fx.f("rounds.log");
	const pulse = existsSync(rounds) ? `its last round ${((Date.now() - statSync(rounds).mtimeMs) / 1000).toFixed(1)} s ago (${fx.lines("rounds.log").length} logged)` : "no round logged";
	if (windows) return `\nloop: ${pulse}`;
	const rows = (await runCommand(["/bin/ps", "-axo", "pid=,ppid=,stat=,etime=,command="], { timeout: 10_000 })).out.split("\n")
		.map((l) => l.trim().split(/\s+/)).map(([pid, ppid, stat, etime, ...cmd]) => ({ pid: Number(pid), ppid: Number(ppid), line: `${pid} ${stat} ${etime} ${cmd.join(" ").slice(0, 160)}` }));
	const under = new Set([loop.p.pid]);
	for (let grew = true; grew; ) { grew = false; for (const r of rows) if (under.has(r.ppid) && !under.has(r.pid)) { under.add(r.pid); grew = true; } }
	return `\nloop: ${pulse}\nprocesses under it (pid stat elapsed command):\n${rows.filter((r) => under.has(r.pid)).map((r) => `  ${r.line}`).join("\n")}`;
}
export async function landed(fx, loop, what, target, ms = 20_000, id = "g1") {
	const l = fx.landing ??= { t0: Date.now(), slack0: slack(), seen: [] };
	const secs = (t) => `${((t - l.t0) / 1000).toFixed(1)} s`;
	const report = (failed) => {
		const [phase, since] = l.seen.at(-1);
		const merge = existsSync(fx.f(`merge-${id}.log`)) ? `\n--- merge-${id}.log ---\n${readFileSync(fx.f(`merge-${id}.log`), "utf8")}` : "";
		return `\n${failed ? `lifecycle failed in phase "${phase}": ${failed}` : `stalled in phase "${phase}" for ${((Date.now() - since) / 1000).toFixed(1)} s, with no session or loop failed`}`
			+ `\nload (slack) ${l.slack0.toFixed(1)} at start, ${slack().toFixed(1)} now; ${secs(Date.now())} since the first look`
			+ `\ntimeline: ${l.seen.map(([p, t]) => `${p} @${secs(t)}`).join(", ")}`
			+ `\nomp starts: ${fx.lines(`omp-${id}.starts`).length}; runs: ${JSON.stringify(fx.jsonl().map((r) => [r.id, r.role, r.exit]))}${merge}${fx.dump()}`;
	};
	let stalled = false;
	await until(what, () => {
		const phase = landingPhase(fx, id);
		if (l.seen.at(-1)?.[0] !== phase) l.seen.push([phase, Date.now()]);
		const failed = landingFailure(fx, loop, id);
		if (failed) throw new Error(`${what}: ${report(failed)}`);
		return PHASES.indexOf(phase) >= PHASES.indexOf(target);
	}, ms, { every: 50, why: () => { stalled = true; return report(null); } }).catch(async (e) => {
		if (stalled) e.message += await stallDetail(fx, loop).catch((d) => `\n(what the loop was doing couldn't be read: ${d.message})`);
		throw e;
	});
}

// ── what the loop tests read and set (test/integration/cli.test.js, test/src/loop/loop-*.test.js) ──────────────────
export const status = async (fx) => { const r = await cli(fx, ["status", "--json"]); if (r.code) throw new Error(`status --json exit ${r.code}: ${r.err}`); return JSON.parse(r.out); };
export const runsDir = (fx) => join(fx.state, "runs");
export const setKata = (fx, change) => withKata(fx.f(""), change);
export const readRecord = (fx, name) => JSON.parse(readFileSync(join(runsDir(fx), name), "utf8"));
export const checksFile = (fx) => { try { return JSON.parse(readFileSync(join(fx.state, "checks.json"), "utf8")); } catch { return null; } };
// a generator's claim held under token, the issue in status (building; null: none, as read before a claim's status moved)
export const owned = (token, status = "building") => ({ owner: "generator", labels: [], metadata: { "work.run": token, ...(status ? { "work.status": status } : {}) } });
export const claimRecord = (fx, over) => ({ runId: "t1", id: "g1", title: "Issue one", role: "generator", token: "t1", session: "g1-t1", state: "claiming", start: Date.now(), wt: join(fx.repo, ".worktrees/g1"), tab: null, done: {}, notes: [], launch: {}, ...over });

// SIGKILLs roots and everything under them, from one ps snapshot taken before any dies (an orphan is reparented
// and lost to the tree): a killed loop's kata, tern or check children would otherwise run on, and once the
// fixture is removed find the real kata, tern and omp on PATH. Roots are only this fixture's live spawns, never a
// pid read from a file, which may since belong to another test's process. runCommand, not Bun.spawnSync, which
// misbehaves under load (roundhouse#3rn5); its deadline keeps a stuck ps from holding up the run.
// On Windows, taskkill /T /F on each root, which walks the same parent links.
async function killTrees(roots) {
	if (windows) { await Promise.all(roots.map((pid) => runCommand(["taskkill", "/pid", String(pid), "/T", "/F"], { timeout: 10_000 }))); return; }
	const kids = new Map();
	for (const line of (await runCommand(["/bin/ps", "-axo", "pid=,ppid="], { timeout: 10_000 })).out.split("\n")) {
		const [pid, ppid] = line.trim().split(/\s+/).map(Number);
		kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
	}
	for (const q = [...roots]; q.length; ) { const pid = q.shift(); try { process.kill(pid, "SIGKILL"); } catch {} q.push(...(kids.get(pid) ?? [])); }
}
// What the fixture's live spawns' trees no longer reach (a session's sh that the fake tern's start detached, a check's
// `sleep 600 &`, a loop whose wrapper is gone): the pids its files record (omp-*.started, check.pid, loop.lock's owner)
// and the processes whose argv names the fixture. Each is only a candidate, SIGKILLed while its working directory is
// inside the fixture, as the kernel reports it (/proc/<pid>/cwd on Linux, lsof on macOS): a recorded pid may since
// belong to another process, and an argv can name the fixture's path without the process being the fixture's.
// On Windows a pid the fakes' sh records is that sh's own, not Windows', and no process's working directory can be read:
// there the candidates are the processes whose command line names the fixture, each ended with its tree.
async function killLeft(fx) {
	if (windows) {
		const ps = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${fx.dir.replaceAll("'", "''")}') -and $_.ProcessId -ne ${process.pid} } | ForEach-Object { $_.ProcessId }`;
		const pids = (await runCommand(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 30_000 })).out.split(/\s+/).filter((p) => /^\d+$/.test(p));
		await killTrees(pids.map(Number));
		return;
	}
	const recorded = existsSync(fx.f(".")) ? readdirSync(fx.f(".")).filter((n) => /^(omp-.*\.started|check\.pid)$/.test(n)).map((n) => { try { return readFileSync(fx.f(n), "utf8").split(" ")[0]; } catch { return ""; } }) : [];
	const named = (await runCommand(["/bin/ps", "-axo", "pid=,command="], { timeout: 10_000 })).out.split("\n").filter((l) => l.includes(`${fx.dir}/`)).map((l) => l.trim().split(/\s+/)[0]);
	const pids = [...new Set([...recorded, String(fx.loopPid()), ...named].map((p) => p.trim()))].filter((p) => /^\d+$/.test(p) && Number(p) !== process.pid).map(Number);
	if (!pids.length) return;
	const inside = (cwd) => cwd === fx.dir || cwd?.startsWith(`${fx.dir}/`);
	if (process.platform === "linux") {
		for (const pid of pids) { let cwd = null; try { cwd = readlinkSync(`/proc/${pid}/cwd`); } catch {} if (inside(cwd)) { try { process.kill(pid, "SIGKILL"); } catch {} } }
		return;
	}
	let pid = null;
	for (const line of (await runCommand(["/usr/sbin/lsof", "-w", "-a", "-d", "cwd", "-Fn", "-p", pids.join(",")], { timeout: 10_000 })).out.split("\n")) {
		if (line[0] === "p") pid = Number(line.slice(1));
		else if (line[0] === "n" && inside(line.slice(1))) { try { process.kill(pid, "SIGKILL"); } catch {} }
	}
}
// An in-process fixture (made in a git model) that spawned nothing has no process to sweep: nothing is run to look.
// fx.errors (test/support/loop-harness.js: a fake agent's or command's failure no wait saw) fail the test that made the fixture, once everything is cleaned up.
export async function cleanup(list = fixtures) {
	const failed = [];
	for (const fx of list.splice(0)) {
		if (typeof fx === "function") { await fx(); continue; }
		if (fx.errors?.length) failed.push(fx.errors[0]);
		if (fixtures.includes(fx)) fixtures.splice(fixtures.indexOf(fx), 1);
		const spawned = !fx.model || fx.procs.length > 0;
		if (spawned) await killTrees(fx.procs.filter((p) => p.exitCode === null && p.signalCode === null).map((p) => p.pid));
		for (const p of fx.procs) { try { process.kill(-p.pid, "SIGKILL"); } catch {} } // what left the tree but kept the spawn's group
		if (spawned) await killLeft(fx);
		rmSync(fx.dir, { recursive: true, force: true });
	}
	if (failed.length) throw failed[0];
}

// A local SystemOne server behind test/support/fake-gateway.js: each request is kept; answer(req body) gives the response.
// One at a time (each waits for the last one's stop()): several servers and gateway children at once in this process
// left a judgment unanswered for 30 s, now and then, under load.
let serving = Promise.resolve();
export const serve = async (answer) => {
	const turn = serving;
	let done;
	serving = new Promise((resolve) => { done = resolve; });
	await turn;
	const seen = [], dir = scratchDir("roundhouse-gateway-");
	// on 127.0.0.1, which the gateway fetches: bound on 0.0.0.0, another process's 127.0.0.1 socket on the same port answers instead
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
		const body = await req.json();
		seen.push({ path: new URL(req.url).pathname, body });
		return answer(body);
	} });
	const spawned = [];
	const spawn = (cmd, opts) => {
		spawned.push(cmd);
		return Bun.spawn([process.execPath, join(import.meta.dir, "fake-gateway.js")], { ...opts, env: { ...process.env, FAKE_DIR: dir, FAKE_SYSTEMONE: `http://127.0.0.1:${server.port}` } });
	};
	const gateway = makeGateway({ spawn, after: (fn) => setTimeout(fn, 10) });
	return { gateway, seen, spawned, dir, url: `http://127.0.0.1:${server.port}`, stop: () => { gateway.close(); server.stop(true); done(); } };
};
