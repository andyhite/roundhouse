#!/usr/bin/env bash
# S05 rehearsal only: builds a fake release tarball of this checkout's HEAD under a made-up version, plus probe files the
# rehearsal uses to see which release a running process loads lazily. Usage: build-release.sh <version> <out-dir> [broken]
# "broken" leaves plugin.toml without a version, so the release's own `roundhouse --version` fails its smoke test.
set -euo pipefail
v=$1 out=$2 broken=${3:-}
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
mkdir -p "$work/roundhouse" "$out"
git -C "$repo" archive HEAD | tar -x -C "$work/roundhouse"
if [ "$broken" = broken ]; then sed -i.bak '/^version *=/d' "$work/roundhouse/plugin.toml"
else sed -i.bak "s/^version *=.*/version = \"$v\"/" "$work/roundhouse/plugin.toml"; fi
rm "$work/roundhouse/plugin.toml.bak"
mkdir -p "$work/roundhouse/probe"
printf 'export const V = "%s";\n' "$v" > "$work/roundhouse/probe/late.ts"
# A long-lived Bun process started through a path: it imports late.ts only once the trigger file exists.
cat > "$work/roundhouse/probe/hold.ts" <<'EOF'
import { existsSync } from "node:fs";
const trigger = process.argv[2]!;
console.log(`started ${import.meta.dir}`);
while (!existsSync(trigger)) await Bun.sleep(50);
try { const m = await import("./late.ts"); console.log(`late ${m.V} from ${import.meta.dir}`); }
catch (e) { console.log(`late import failed: ${(e as Error).message.split("\n")[0]}`); process.exit(3); }
EOF
# The same, as an omp extension: omp loads it at start and it imports late.ts once the trigger file exists.
cat > "$work/roundhouse/omp/extensions/probe.ts" <<'EOF'
import { existsSync, writeFileSync, appendFileSync } from "node:fs";
export default function probe(_pi: unknown) {
	const out = process.env.PROBE_OUT!, trigger = process.env.PROBE_TRIGGER!;
	writeFileSync(out, `loaded ${import.meta.dir}\n`);
	const t = setInterval(async () => {
		if (!existsSync(trigger)) return;
		clearInterval(t);
		try { const m = await import("../../probe/late.ts"); appendFileSync(out, `late ${m.V}\n`); }
		catch (e) { appendFileSync(out, `late import failed: ${(e as Error).message.split("\n")[0]}\n`); }
	}, 50);
}
EOF
tar -czf "$out/roundhouse-$v.tar.gz" -C "$work" roundhouse
(cd "$out" && shasum -a 256 "roundhouse-$v.tar.gz" > "roundhouse-$v.tar.gz.sha256")
echo "$out/roundhouse-$v.tar.gz"
