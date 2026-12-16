// A test fixture's fake command on Windows (test/support/loop-fixture.js compiles it with `bun build --compile`): Windows runs a
// command found on PATH only as an .exe, so each fake there is a copy of this as <bin>/<name>.exe, which runs the script
// <bin>/fakes/<name> with the interpreter its #! line names and exits with its status. A copy with no script beside it
// (the fixture's guard) fails as a removed fake does.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const name = basename(process.execPath).replace(/\.exe$/i, "");
const script = join(dirname(process.execPath), "fakes", name);
if (!existsSync(script)) {
	process.stderr.write(`${name}: this test fixture's fake ${name} is gone\n`);
	process.exit(127);
}
const interpreter = readFileSync(script, "utf8").split("\n", 1)[0].slice(2).trim();
const r = spawnSync(interpreter, [script, ...process.argv.slice(2)], { stdio: "inherit", windowsHide: true });
process.exit(r.status ?? 1);
