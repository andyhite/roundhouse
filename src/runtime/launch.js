// bun src/runtime/launch.js <env file> <program> [args…]: a session tab's program on Windows, which has no `env` (tabProgram in src/loop/sessions.js).
// Sets the variables in <env file> (a JSON object of strings: a run's .env, or roundhouse unblock's) over its own
// environment, runs <program> (found on that PATH) with args as its child on the same terminal, passes on a request to
// stop (SIGINT, SIGTERM, SIGHUP, SIGBREAK where the OS has it) and exits with the child's status (128 + the signal's
// number when a signal ended it). The values come from the file, never a command line, so none is quoted on the way.
import { readFileSync } from "node:fs";
import { constants } from "node:os";

const [file, program, ...args] = process.argv.slice(2);
if (!file || !program) {
	console.error("usage: bun src/runtime/launch.js <env file> <program> [args…]");
	process.exit(2);
}
const vars = JSON.parse(readFileSync(file, "utf8"));
const env = { ...process.env };
// Windows' variable names are case-insensitive (Path is PATH): the file's name replaces every spelling of it.
if (process.platform === "win32") for (const k of Object.keys(env)) if (Object.keys(vars).some((v) => v.toUpperCase() === k.toUpperCase())) delete env[k];
Object.assign(env, vars);
const child = Bun.spawn([Bun.which(program, { PATH: env.PATH ?? "" }) ?? program, ...args], { env, stdio: ["inherit", "inherit", "inherit"] });
for (const s of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) if (s in constants.signals) process.on(s, () => child.kill(s));
const code = await child.exited;
process.exit(child.signalCode ? 128 + (constants.signals[child.signalCode] ?? 0) : code);
