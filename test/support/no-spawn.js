// A bun test preload that makes starting a process throw, for checking that a test file starts none:
// `bun test --preload ./test/support/no-spawn.js test/src/loop/loop-*.test.js`. Every test that would start one fails, naming the command.
import childProcess from "node:child_process";

const refuse = (what) => function (cmd, args) {
	const argv = cmd?.cmd ?? [cmd, ...(Array.isArray(args) ? args : [])]; // Bun.spawn({ cmd }) or (file, args)
	throw new Error(`no-spawn: ${what} ${argv.flat().join(" ")}`);
};
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) childProcess[name] = refuse(`child_process.${name}`);
Bun.spawn = refuse("Bun.spawn");
Bun.spawnSync = refuse("Bun.spawnSync");
