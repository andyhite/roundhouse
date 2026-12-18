#!/usr/bin/env bun
// `bun test/linux.js [bun test arguments]`: the tests the configured precheck runs (.roundhouse/config.json: every test file but the
// Tern smoke test) in a Linux container, on this checkout's files as they are now, uncommitted changes included. The
// checkout is mounted read-only and copied inside the container, so a run changes nothing in it. The image is Bun at
// MIN_BUN plus git and procps (util-linux is already in it): no Tern, kata or omp, the tests bring their own fakes. The
// image is built once from a Dockerfile on stdin (no build context, so nothing is read from or written to the checkout).
// Arguments follow the precheck's own, so a file or `-t <name>` reaches the inner bun test. The first line says what it runs
// on; the rest is the inner output, and the exit status is the inner one. Without Docker (not installed, or its daemon
// unreachable) it prints one line saying which, runs nothing and exits 2. Neither check.js nor the precheck runs it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_BUN } from "../src/runtime/platform.ts";

const root = join(import.meta.dir, "..");
const precheck = JSON.parse(readFileSync(join(root, ".roundhouse/config.json"), "utf8")).precheck;
const dockerfile = `FROM oven/bun:${MIN_BUN}
RUN apt-get update && apt-get install -y --no-install-recommends git procps && rm -rf /var/lib/apt/lists/* \\
 && mkdir /work && chown bun /work
USER bun
WORKDIR /work
`;
const image = `roundhouse-linux:${MIN_BUN}-${Bun.hash(dockerfile).toString(36)}`;
const sq = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
const fail = (line) => { console.error(`linux: ${line}`); process.exit(2); };

const docker = (args, opts = {}) => {
	try { return Bun.spawnSync(["docker", ...args], { stdin: "ignore", ...opts }); } catch { return null; }
};
const info = docker(["info", "--format", "{{.ServerVersion}}"], { stdout: "ignore", stderr: "ignore" });
if (!info) fail("Docker isn't installed; install it (https://docs.docker.com/get-docker/) and run again");
if (info.exitCode !== 0) fail("the Docker daemon can't be reached; start Docker (Docker Desktop, OrbStack or dockerd) or fix DOCKER_HOST, and run again");

if (docker(["image", "inspect", image], { stdout: "ignore", stderr: "ignore" }).exitCode !== 0) {
	const build = docker(["build", "-q", "-t", image, "-"], { stdin: new Blob([dockerfile]), stdout: "ignore", stderr: "pipe" });
	if (build.exitCode !== 0) fail(`building the ${image} image failed:\n${build.stderr}`);
}

// The checkout is copied without .git (a worktree's is a pointer outside it), the loop's worktrees and the evidence folder.
const script = `
tar -C /src --exclude=./.git --exclude=./.worktrees --exclude=./.evidence -cf - . | tar -C /work -xf -
printf '%s, Bun %s\\n' "$(uname -s)" "$(bun --version)"
exec sh -c ${sq(`${precheck} "$@"`)} sh "$@"
`;
const run = Bun.spawn(["docker", "run", "--rm", "--init", "--mount", `type=bind,src=${root},dst=/src,readonly`,
	image, "sh", "-c", script, "sh", ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"] });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => run.kill(signal));
process.exit(await run.exited);
