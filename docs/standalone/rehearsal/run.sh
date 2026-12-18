#!/usr/bin/env bash
# S05 rehearsal driver: every scenario in disposable roots under one temp dir, with a temp HOME and (for Tern) a temp
# daemon. Prints PASS/FAIL per check; the transcript is the evidence. Usage: run.sh [section...] (default: all)
# Sections: install interrupt gc pinned shell compile opentui windows tern
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
export HOME=$T/home XDG_DATA_HOME=$T/home/.local/share; mkdir -p "$HOME"
RHI=$HERE/rhinstall
BUN=$(command -v bun)
pass=0 fail=0
check() { local what=$1; shift; if "$@"; then echo "PASS  $what"; pass=$((pass+1)); else echo "FAIL  $what"; fail=$((fail+1)); fi; }
eq() { [ "$1" = "$2" ] || { echo "      expected [$2], got [$1]"; return 1; }; }
section() { echo; echo "## $*"; }
fresh() { export RH_ROOT=$T/$1/root RH_BIN=$T/$1/bin; mkdir -p "$RH_ROOT"; }
# What a non-login shell sees: no mise, no ~/.bun, only the OS's folders.
bare() { env -i HOME="$HOME" PATH=/usr/bin:/bin "$@"; }
want() { [ $# -eq 0 ] || [[ " $* " == *" $1 "* ]] || return 1; }
SECTIONS=("$@")
on() { [ ${#SECTIONS[@]} -eq 0 ] || [[ " ${SECTIONS[*]} " == *" $1 "* ]]; }

section versions
echo "bun $(bun --version); $(omp --version); $(tern --version); $(uname -srm); roundhouse HEAD $(git -C "$HERE" rev-parse --short HEAD)"
R=$T/dist
for v in 9.0.0 9.0.1 9.0.3; do "$HERE/build-release.sh" $v "$R" >/dev/null; done
"$HERE/build-release.sh" 9.0.2 "$R" broken >/dev/null
sha() { cut -d' ' -f1 "$R/roundhouse-$1.tar.gz.sha256"; }

if on install; then
section "staged install, refusals, rollback (versioned Bun distribution)"
fresh install
out=$("$RHI" install "$R/roundhouse-9.0.0.tar.gz" "$(sha 9.0.0)"); echo "$out"
check "first install points current at 9.0.0" eq "$("$RHI" status)" "current=9.0.0 previous=none releases=9.0.0 "
check "launcher runs 9.0.0 from a non-login shell" eq "$(bare "$RH_BIN/roundhouse" --version)" 9.0.0
"$RHI" install "$R/roundhouse-9.0.1.tar.gz" 0000 2>&1 | sed 's/^/      /'
check "a digest mismatch is refused and changes nothing" eq "$("$RHI" status)" "current=9.0.0 previous=none releases=9.0.0 "
"$RHI" install "$R/roundhouse-9.0.2.tar.gz" "$(sha 9.0.2)" 2>&1 | sed 's/^/      /'
check "a release whose own --version fails is refused, current unchanged" eq "$("$RHI" status)" "current=9.0.0 previous=none releases=9.0.0 "
"$RHI" install "$R/roundhouse-9.0.1.tar.gz" "$(sha 9.0.1)"
check "staged update: current 9.0.1, previous 9.0.0 kept" eq "$("$RHI" status)" "current=9.0.1 previous=9.0.0 releases=9.0.0 9.0.1 "
check "launcher follows current" eq "$(bare "$RH_BIN/roundhouse" --version)" 9.0.1
"$RHI" rollback
check "rollback swaps current and previous" eq "$("$RHI" status)" "current=9.0.0 previous=9.0.1 releases=9.0.0 9.0.1 "
check "launcher runs the rolled-back release" eq "$(bare "$RH_BIN/roundhouse" --version)" 9.0.0
"$RHI" install "$R/roundhouse-9.0.1.tar.gz" "$(sha 9.0.1)"
check "reinstalling a staged release reuses it" eq "$("$RHI" status)" "current=9.0.1 previous=9.0.0 releases=9.0.0 9.0.1 "
fi

if on interrupt; then
section "interrupted switch: SIGKILL at each point of installing 9.0.1 over 9.0.0, then recover"
for p in after-extract after-promote previous-link-made after-previous current-link-made after-current; do
	fresh "int-$p"; "$RHI" install "$R/roundhouse-9.0.0.tar.gz" "$(sha 9.0.0)" >/dev/null
	RH_CRASH_AT=$p "$RHI" install "$R/roundhouse-9.0.1.tar.gz" "$(sha 9.0.1)" >/dev/null 2>&1
	v=$(bare "$RH_BIN/roundhouse" --version 2>&1)
	echo "      killed at $p: launcher runs [$v]; $("$RHI" status); leftovers: $(ls -A "$RH_ROOT" "$RH_ROOT/releases" | tr '\n' ' ' | sed 's/  */ /g')"
	check "killed at $p: launcher still runs a complete release" eval '[ "$v" = 9.0.0 ] || [ "$v" = 9.0.1 ]'
	"$RHI" recover | sed 's/^/      /'
	check "killed at $p: recover leaves no staging or half-made link" eq "$(ls -A "$RH_ROOT" "$RH_ROOT/releases" | grep -c '^\.')" 0
	"$RHI" install "$R/roundhouse-9.0.1.tar.gz" "$(sha 9.0.1)" >/dev/null
	check "killed at $p: retrying the install completes it" eq "$("$RHI" status)" "current=9.0.1 previous=9.0.0 releases=9.0.0 9.0.1 "
done
section "recover when current itself is broken (its tree damaged after install)"
fresh int-damaged; "$RHI" install "$R/roundhouse-9.0.0.tar.gz" "$(sha 9.0.0)" >/dev/null; "$RHI" install "$R/roundhouse-9.0.1.tar.gz" "$(sha 9.0.1)" >/dev/null
rm "$RH_ROOT/releases/9.0.1/src/cli/main.ts"
"$RHI" recover | sed 's/^/      /'
check "recover falls back to the healthy previous release" eq "$(bare "$RH_BIN/roundhouse" --version)" 9.0.0
fi

if on gc; then
section "garbage collection never removes the only known-good release"
fresh gc
for v in 9.0.0 9.0.1 9.0.3; do "$RHI" install "$R/roundhouse-$v.tar.gz" "$(sha $v)" >/dev/null; done
"$RHI" gc | sed 's/^/      /'
check "gc keeps current and previous, removes the rest" eq "$("$RHI" status)" "current=9.0.3 previous=9.0.1 releases=9.0.1 9.0.3 "
"$RHI" rollback >/dev/null; "$RHI" gc >/dev/null
check "after a rollback both releases are still kept" eq "$("$RHI" status)" "current=9.0.1 previous=9.0.3 releases=9.0.1 9.0.3 "
"$RHI" install "$R/roundhouse-9.0.2.tar.gz" "$(sha 9.0.2)" 2>&1 | sed 's/^/      /'
"$RHI" gc >/dev/null
check "a refused install leaves the known-good pair" eq "$("$RHI" status)" "current=9.0.1 previous=9.0.3 releases=9.0.1 9.0.3 "
fi

if on pinned; then
section "a running Bun process and a running OMP load lazily from the release they started in"
fresh pin; "$RHI" install "$R/roundhouse-9.0.0.tar.gz" "$(sha 9.0.0)" >/dev/null
run_probes() { # $1: tag. Starts hold.ts and omp through RH_ROOT/current; leaves pids in HOLD/OMP.
	rm -f "$T/trig-$1"; mkdir -p "$T/omp-$1"
	"$BUN" "$RH_ROOT/current/probe/hold.ts" "$T/trig-$1" > "$T/hold-$1.out" 2>&1 & HOLD=$!
	(sleep 30 | env HOME="$T/omp-$1" PROBE_OUT="$T/omp-$1.out" PROBE_TRIGGER="$T/trig-$1" \
		omp --mode rpc --no-session --no-extensions -e "$RH_ROOT/current/omp/extensions/probe.ts" > "$T/omp-$1.log" 2>&1) & OMP=$!
	for _ in $(seq 100); do [ -s "$T/omp-$1.out" ] && grep -q started "$T/hold-$1.out" && break; sleep 0.1; done
	sed 's/^/      hold: /' "$T/hold-$1.out"; sed 's/^/      omp:  /' "$T/omp-$1.out"
	for p in $HOLD $OMP $(pgrep -P $OMP); do mkdir -p "$RH_ROOT/releases/9.0.0/.pins"; touch "$RH_ROOT/releases/9.0.0/.pins/$p"; done; }
finish() { touch "$T/trig-$1"; wait $HOLD; for _ in $(seq 100); do grep -q late "$T/omp-$1.out" && break; sleep 0.1; done; kill $OMP 2>/dev/null; pkill -f "probe.ts" 2>/dev/null; wait $OMP 2>/dev/null
	sed -n '2,$s/^/      hold: /p' "$T/hold-$1.out"; sed -n '2,$s/^/      omp:  /p' "$T/omp-$1.out"; }
run_probes kept
"$RHI" install "$R/roundhouse-9.0.1.tar.gz" "$(sha 9.0.1)" >/dev/null; "$RHI" install "$R/roundhouse-9.0.3.tar.gz" "$(sha 9.0.3)" >/dev/null
"$RHI" gc | sed 's/^/      gc: /'
finish kept
check "Bun loaded its late module from 9.0.0 after current moved to 9.0.3" grep -q "late 9.0.0" "$T/hold-kept.out"
check "OMP loaded its late module from 9.0.0 after current moved to 9.0.3" grep -q "late 9.0.0" "$T/omp-kept.out"
check "OMP resolved the extension to the release's real path, not current" grep -q "loaded .*/releases/9.0.0/omp/extensions" "$T/omp-kept.out"
fresh pin2; "$RHI" install "$R/roundhouse-9.0.0.tar.gz" "$(sha 9.0.0)" >/dev/null
run_probes removed
"$RHI" install "$R/roundhouse-9.0.1.tar.gz" "$(sha 9.0.1)" >/dev/null; "$RHI" install "$R/roundhouse-9.0.3.tar.gz" "$(sha 9.0.3)" >/dev/null
RH_GC_IGNORE_PINS=1 "$RHI" gc | sed 's/^/      gc (pins ignored): /'
finish removed
check "a release removed under a running Bun process breaks its next lazy import" grep -q "late import failed" "$T/hold-removed.out"
check "a release removed under a running OMP breaks its next lazy import" grep -q "late import failed" "$T/omp-removed.out"
fi

if on shell; then
section "resolution from a non-login shell (env -i, PATH=/usr/bin:/bin)"
fresh shell; "$RHI" install "$R/roundhouse-9.0.0.tar.gz" "$(sha 9.0.0)" >/dev/null
mkdir -p "$T/today/bin"; ln -s "$RH_ROOT/current/bin/roundhouse" "$T/today/bin/roundhouse"
out=$(bare "$T/today/bin/roundhouse" --version 2>&1); echo "      today's ~/.local/bin symlink (#!/usr/bin/env bun): $out"
check "today's shebang launcher fails without bun on PATH" eval '[ "$out" != 9.0.0 ]'
check "the pinned-bun sh launcher works" eq "$(bare "$RH_BIN/roundhouse" --version)" 9.0.0
check "the pinned-bun launcher works from sh -c with no HOME" eq "$(env -i PATH=/usr/bin:/bin /bin/sh -c "\"$RH_BIN/roundhouse\" --version")" 9.0.0
fi

if on compile; then
section "compiled launcher (bun build --compile) of the real CLI"
src=$T/compile/src; mkdir -p "$src"; tar -xzf "$R/roundhouse-9.0.0.tar.gz" -C "$src" --strip-components 1
(cd "$src" && "$BUN" build --compile bin/roundhouse --outfile "$T/compile/rh-bin" >/dev/null 2>&1 \
	&& "$BUN" build --compile src/cli/main.ts --outfile "$T/compile/rh-main" >/dev/null 2>&1 \
	&& "$BUN" build --compile src/cli/main.ts $(cd "$src" && find src omp -name '*.ts' ! -path src/cli/main.ts) plugin.toml --outfile "$T/compile/rh-all" >/dev/null 2>&1)
echo "      sizes: $(ls -l "$T"/compile/rh-* | awk '{printf "%s %d MB; ", $NF, $5/1048576}' | sed "s#$T/compile/##g")"
o=$(cd / && bare "$T/compile/rh-bin" --version 2>&1); c=$?; echo "      rh-bin --version: exit $c, output [$o]"
check "compiling bin/roundhouse as is: --version prints nothing yet exits 0 (silent failure)" eval '[ $c = 0 ] && [ -z "$o" ]'
for a in --version status "run --help"; do echo "      rh-main $a: $(cd / && bare "$T/compile/rh-main" $a 2>&1 | head -n1)"; echo "      rh-all  $a: $(cd / && bare "$T/compile/rh-all" $a 2>&1 | head -n1)"; done
has() { local out; out=$(cd / && bare "$@" 2>&1); grep -q -- "$HAS" <<< "$out"; }
HAS='Cannot find module' check "compiled: the lazy command map cannot find its modules even when embedded" has "$T/compile/rh-all" status
HAS='no version in /plugin.toml' check "compiled: the version file is looked for at the bunfs root" has "$T/compile/rh-all" --version
HAS='unknown command "/src/loop/loop.ts"' check "compiled: the loop child (process.execPath src/loop/loop.ts) re-enters the CLI" has "$T/compile/rh-all" run --help
# Would a rewrite keep lazy loading? Literal import() specifiers are bundled as separate lazily evaluated chunks.
p=$T/compile/lazy; mkdir -p "$p"
printf 'console.log("a evaluated");\nexport const a = "A";\n' > "$p/a.ts"
printf 'const map: Record<string, () => Promise<{ a: string }>> = { a: () => import("./a.ts") };\nconsole.log("main");\nconst k = process.argv[2];\nif (k) console.log((await map[k]!()).a);\n' > "$p/main.ts"
(cd "$p" && "$BUN" build --compile main.ts --outfile lazy >/dev/null 2>&1)
check "compiled: literal import() loads only when called" eq "$(cd / && bare "$p/lazy" | tr '\n' ' ')" "main "
check "compiled: literal import() resolves inside the binary when called" eq "$(cd / && bare "$p/lazy" a | tr '\n' ' ')" "main a evaluated A "
check "compiled: BUN_BE_BUN=1 makes the binary a plain bun for a child script" eval '[ "$(cd / && BUN_BE_BUN=1 "$p/lazy" "$p/a.ts" | tail -n1)" = "a evaluated" ]'
fi

if on opentui; then
section "OpenTUI native assets: Bun distribution vs compiled"
o=$T/opentui; mkdir -p "$o"; cd "$o"; echo '{}' > package.json
"$BUN" add @opentui/core >/dev/null 2>&1; echo "      @opentui/core $(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' node_modules/@opentui/core/package.json | head -n1)"
printf '%s\n' 'import { resolveRenderLib } from "@opentui/core";' 'resolveRenderLib();' 'console.log("native ok");' > tui.ts
check "Bun distribution: the release's node_modules native lib loads" eq "$(cd / && bare "$BUN" "$o/tui.ts" 2>&1 | tail -n1)" "native ok"
"$BUN" build --compile tui.ts --outfile out/tui >/dev/null 2>&1; mv node_modules nm.away
check "compiled: the native lib is embedded and loads with no node_modules" eq "$(cd / && bare "$o/out/tui" 2>&1 | tail -n1)" "native ok"
mv nm.away node_modules
x=$("$BUN" build --compile --target=bun-windows-x64 tui.ts --outfile out/tui-win.exe 2>&1 | grep -m1 "Could not resolve")
echo "      cross-compile without other platforms' packages: $x"
check "cross-compiling needs every platform's native package installed" eval '[ -n "$x" ]'
"$BUN" install --os='*' --cpu='*' >/dev/null 2>&1
for t in windows-x64 windows-arm64 linux-x64 linux-arm64 linux-x64-musl darwin-x64; do
	"$BUN" build --compile --target=bun-$t tui.ts --outfile out/tui-$t >/dev/null 2>&1 && echo "      built bun-$t: $(file -b out/tui-$t* | cut -d, -f1)" || echo "      bun-$t: build failed"
done
check "with every platform installed, all targets cross-compile" eval '[ $(ls out | grep -c tui-) -ge 6 ]'
cd "$HERE"
fi

if on windows; then
section "Windows launcher (specified; not runnable on this machine)"
src=$T/win/src; mkdir -p "$src"; tar -xzf "$R/roundhouse-9.0.0.tar.gz" -C "$src" --strip-components 1
(cd "$src" && "$BUN" build --compile --target=bun-windows-x64 src/cli/main.ts --outfile "$T/win/roundhouse.exe" >/dev/null 2>&1)
check "the CLI cross-compiles to a Windows x64 PE (runs nowhere here)" eval 'file -b "$T/win/roundhouse.exe" | grep -q "PE32+"'
command -v wine >/dev/null && echo "      wine present" || echo "      GAP: no Windows host or wine: neither launcher was run on Windows"
fi

if on tern; then
section "Tern plugin: install, switch + reload, linked plugin kept (isolated daemon)"
for var in $(env | sed -n 's/^\(TERN_[A-Z_]*\)=.*/\1/p'); do unset "$var"; done
export TERN_CONFIG_DIR=$T/tern/config TERN_DAEMON_SOCKET=$T/tern/daemon.sock TERN_BLOB_DIR=$T/tern/blobs STENCIL_LOG_DIR=$T/tern/logs
mkdir -p "$T/tern"
tern daemon --socket "$TERN_DAEMON_SOCKET" > "$T/tern/daemon.log" 2>&1 & D=$!
for _ in $(seq 100); do [ -S "$TERN_DAEMON_SOCKET" ] && break; sleep 0.1; done
if [ "$(tern plugin dir)" != "$TERN_CONFIG_DIR/plugins" ] || ! kill -0 $D; then echo "ABORT: tern is not on the temp daemon"; kill $D; exit 1; fi
plugver() { tern plugin list --json | "$BUN" -e 'const j = JSON.parse(await Bun.stdin.text()); const p = (Array.isArray(j) ? j : j.plugins ?? []).find((x) => x.id === "roundhouse"); console.log(p ? `${p.version ?? "?"} ${p.status ?? p.state ?? ""}`.trim() : "absent");'; }
linked() { head -n1 "$TERN_CONFIG_DIR/plugins/roundhouse.path" 2>/dev/null; }
fresh tern; RREAL=$(cd "$RH_ROOT" && pwd -P)/releases
mkdir -p "$T/linkdir/x"; ln -s "$T/linkdir/x" "$T/linkdir/cur"
tar -xzf "$R/roundhouse-9.0.3.tar.gz" -C "$T/linkdir/x" --strip-components 1; tern plugin link "$T/linkdir/cur" >/dev/null
echo "      tern plugin link <symlink>: roundhouse.path = $(linked)"
check "Tern stores a link's real path, so a link to 'current' would not follow a switch" eq "$(linked)" "$(cd "$T/linkdir/x" && pwd -P)"
tern plugin unlink roundhouse >/dev/null
RH_TERN=1 "$RHI" install "$R/roundhouse-9.0.0.tar.gz" "$(sha 9.0.0)" | sed 's/^/      /'; echo "      list: $(plugver)"
check "install links the plugin to the current release" eq "$(linked)" "$RREAL/9.0.0"
check "Tern loads 9.0.0" eval 'plugver | grep -q "^9.0.0"'
RH_TERN=1 "$RHI" install "$R/roundhouse-9.0.1.tar.gz" "$(sha 9.0.1)" | sed 's/^/      /'; echo "      list: $(plugver)"
check "switch relinks: Tern loads 9.0.1" eval 'plugver | grep -q "^9.0.1"'
RH_TERN=1 "$RHI" rollback | sed 's/^/      /'; echo "      list: $(plugver)"
check "rollback relinks: Tern loads 9.0.0 again" eval 'plugver | grep -q "^9.0.0"'
RH_TERN=1 "$RHI" install "$R/roundhouse-9.0.0.tar.gz" "$(sha 9.0.0)" | sed 's/^/      /'
check "an install that changes nothing just reloads" eval 'plugver | grep -q "^9.0.0 ready"'
x=$(tern plugin install "$RH_ROOT/releases/9.0.1" --force 2>&1); echo "      tern plugin install --force over our link: $x"
check "Tern itself refuses to overwrite a linked plugin" eq "$(linked)" "$RREAL/9.0.0"
tern plugin unlink roundhouse >/dev/null
dev=$T/devcheckout; mkdir -p "$dev"; tar -xzf "$R/roundhouse-9.0.3.tar.gz" -C "$dev" --strip-components 1; tern plugin link "$dev" >/dev/null
RH_TERN=1 "$RHI" install "$R/roundhouse-9.0.1.tar.gz" "$(sha 9.0.1)" | sed 's/^/      /'; echo "      list: $(plugver)"
check "the installer keeps a developer's linked plugin" eq "$(linked)" "$(cd "$dev" && pwd -P)"
check "and Tern still runs the linked checkout (9.0.3)" eval 'plugver | grep -q "^9.0.3"'
tern plugin unlink roundhouse >/dev/null; tern plugin install "$dev" >/dev/null
RH_TERN=1 "$RHI" install "$R/roundhouse-9.0.0.tar.gz" "$(sha 9.0.0)" | sed 's/^/      /'; echo "      list: $(plugver)"
check "the installer keeps an installed copy it did not make" eval 'plugver | grep -q "^9.0.3"'
kill $D; wait $D 2>/dev/null
fi

echo; echo "rehearsal: $pass passed, $fail failed"
[ $fail = 0 ]
