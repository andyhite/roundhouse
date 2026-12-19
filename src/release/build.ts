// roundhouse release keygen | build: make a signed release of this checkout for the platform it runs on. A maintainer's
// rehearsal step: it writes files under --out and publishes nothing.
//   keygen --out <dir>                      a new Ed25519 key pair: <dir>/release.key (mode 0600) and <dir>/release.pub
//   build --out <dir> --key <file> [--bun <path>]
//     the release tree (SHIPPED below, production node_modules with this platform's OpenTUI native package, the Bun at
//     --bun (default: the one running this) as runtime/bun, RELEASE.json), packed as <dir>/roundhouse-<v>-<os>-<arch>.tar.gz,
//     and <dir>/release.json listing it (artifacts other platforms' builds added stay), signed into release.json.sig.
//     Each platform's artifact is built on that platform: its Bun and native package are that platform's.
// main(deps) returns the exit code, printing through stdout/stderr.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { runCommand, type RunCommand } from "../runtime/command.ts";
import { atomicWrite } from "../runtime/files.ts";
import { MIN_BUN } from "../runtime/platform.ts";
import { RELEASE_FILE, TOOL, toolVersion } from "../runtime/tool-root.ts";
import { messageOf, type CliDeps } from "../projects/setup.ts";
import { INDEX, SIGNATURE, FORMAT, VERSION, artifactName, parseIndex, platformId, runtimeBun, sha256, sha256File, verifiedIndex, type Artifact } from "./release.ts";

const USAGE = "usage: roundhouse release keygen --out <dir> | build --out <dir> --key <private key> [--bun <path>]";
// What a release carries of the checkout: what runs (launchers, core, omp's files, the workspaces), the Tern package
// and what installs the dependencies. Tests, docs and dotfiles stay behind.
export const SHIPPED = ["bin", "src", "omp", "apps", "tern", "plugin.toml", "package.json", "bun.lock"];
const skipped = (name: string) => name === "node_modules" || name.startsWith(".") || /(\.sw[a-p]|~)$/.test(name);

const flag = (argv: string[], name: string) => { const i = argv.indexOf(name); return i === -1 ? undefined : argv[i + 1]; };

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, platform = process.platform, tool = TOOL, arch = process.arch }: CliDeps & { tool?: string; arch?: string }): Promise<number> {
	const sub = argv[1], out = flag(argv, "--out");
	if (sub === "--help" || sub === "-h") { stdout(USAGE); return 0; }
	if ((sub !== "keygen" && sub !== "build") || !out) { stderr(USAGE); return 2; }
	const dir = resolve(cwd, out);
	try {
		if (sub === "keygen") {
			const key = join(dir, "release.key"), pub = join(dir, "release.pub");
			if (existsSync(key)) { stderr(`roundhouse release: ${key} exists; refusing to replace a key`); return 1; }
			mkdirSync(dir, { recursive: true });
			const { publicKey, privateKey } = generateKeyPairSync("ed25519");
			writeFileSync(key, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
			writeFileSync(pub, publicKey.export({ type: "spki", format: "pem" }));
			stdout(`wrote ${key} (keep it private) and ${pub}`);
			return 0;
		}
		const keyFile = flag(argv, "--key");
		if (!keyFile) { stderr(USAGE); return 2; }
		return await build({ tool, dir, key: readFileSync(resolve(cwd, keyFile), "utf8"), bun: resolve(cwd, flag(argv, "--bun") ?? process.execPath), platform, arch, env, run, stdout, stderr });
	} catch (e) { stderr(`roundhouse release: ${messageOf(e)}`); return 1; }
}

interface BuildArgs { tool: string; dir: string; key: string; bun: string; platform: NodeJS.Platform; arch: string; env: NodeJS.ProcessEnv; run: RunCommand; stdout: (s: string) => void; stderr: (s: string) => void }

async function build({ tool, dir, key, bun, platform, arch, env, run, stdout, stderr }: BuildArgs): Promise<number> {
	const version = toolVersion(tool);
	if (!version || !VERSION.test(version)) { stderr(`roundhouse release: ${join(tool, "package.json")} has no usable version`); return 1; }
	const privateKey = createPrivateKey(key);
	if (privateKey.asymmetricKeyType !== "ed25519") { stderr("roundhouse release: --key isn't an Ed25519 private key"); return 1; }
	const bunVersion = (await run([bun, "--version"], { env, timeout: 30_000 })).out.trim();
	if (!/^\d+\.\d+\.\d+/.test(bunVersion) || Bun.semver.order(bunVersion, MIN_BUN) < 0) { stderr(`roundhouse release: ${bun} is Bun ${bunVersion || "(no version)"}; a release ships ${MIN_BUN} or newer`); return 1; }
	const target = platformId(platform, arch), name = basename(artifactName(version, target), ".tar.gz");
	const work = mkdtempSync(join(tmpdir(), "roundhouse-release-"));
	try {
		const tree = join(work, name);
		for (const p of SHIPPED) cpSync(join(tool, p), join(tree, p), { recursive: true, filter: (src) => !skipped(basename(src)) });
		// The workspaces' production dependencies (OpenTUI and this platform's native package), from the pinned lockfile.
		const install = await run([bun, "install", "--production", "--frozen-lockfile"], { cwd: tree, env, timeout: 300_000 });
		if (install.code !== 0) { stderr(`roundhouse release: bun install failed\n${install.err || install.out}`); return 1; }
		mkdirSync(join(tree, "runtime"));
		copyFileSync(bun, join(tree, runtimeBun(platform)));
		chmodSync(join(tree, runtimeBun(platform)), 0o755);
		writeFileSync(join(tree, RELEASE_FILE), `${JSON.stringify({ version, platform: target, bun: bunVersion })}\n`);
		mkdirSync(dir, { recursive: true });
		const file = join(dir, artifactName(version, target));
		const tar = await run(["tar", "-czf", file, "-C", work, name], { env, timeout: 300_000 });
		if (tar.code !== 0) { stderr(`roundhouse release: tar failed\n${tar.err}`); return 1; }
		// Other platforms' artifacts of this version stay listed, once the index they are in verifies under this key.
		let artifacts: Artifact[] = [];
		if (existsSync(join(dir, INDEX))) {
			const old = verifiedIndex(readFileSync(join(dir, INDEX)), readFileSync(join(dir, SIGNATURE), "utf8"), [createPublicKey(privateKey)]);
			if ("error" in old) { stderr(`roundhouse release: refusing to extend ${join(dir, INDEX)}: ${old.error}`); return 1; }
			if (old.version === version) artifacts = old.artifacts.filter((a) => a.platform !== target);
		}
		artifacts.push({ platform: target, file: basename(file), sha256: sha256File(file), bun: bunVersion });
		const bytes = Buffer.from(`${JSON.stringify({ format: FORMAT, version, artifacts }, null, "\t")}\n`);
		if (!parseIndex(JSON.parse(bytes.toString()))) throw new Error("the index built doesn't parse back");
		atomicWrite(join(dir, INDEX), bytes);
		atomicWrite(join(dir, SIGNATURE), `${sign(null, bytes, privateKey).toString("base64")}\n`);
		stdout(`built roundhouse ${version} for ${target} (Bun ${bunVersion}): ${file}, sha256 ${artifacts.at(-1)?.sha256}; signed ${join(dir, INDEX)} (${sha256(bytes).slice(0, 12)})`);
		return 0;
	} finally { rmSync(work, { recursive: true, force: true }); }
}
