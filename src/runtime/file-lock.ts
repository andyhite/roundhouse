// The file lock verify, merge, the loop, tasks and sources take: flock(2) on a file through lockf or flock, and on
// Windows a byte-range lock a powershell process holds. Asked once, without waiting; each caller polls it its own way.
import { spawn as nodeSpawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { constants } from "node:os";
import { onExit } from "./command.ts";
import { lockTool, noLockTool, type Which } from "./platform.ts";

const exitFor = (sig: NodeJS.Signals | null) => 128 + (sig ? constants.signals[sig] ?? 0 : 0);

// The outcome of asking once: held ({ code: 0 }, with what releases it), or why not (75 while another holds it, 127 with no tool, else its failure).
export type FileLockResult =
	| { code: 0; fd: number; release: () => void }
	| { code: 0; pid: number | undefined; guard: (pid: number) => void; release: () => void }
	| { code: number; error?: string };

// flock(2) on file through the lock tool (lockTool: lockf, else flock) on a descriptor of this process (its fd 3), asked
// once without waiting: both lock the descriptor they're given and exit 75 while another holds it (flock's -E). The
// lock is the open file description's: it lasts until every descriptor on it is closed, this one and the guard's.
// Its exit is read through onExit: a lost exit event would leave a waiter asking for good, its ticket holding its place.
// With neither tool on PATH: { code: 127, error } naming both and the next step; nothing is opened.
// On Windows (platform win32), windowsLock below instead.
export function fileLock(file: string, which: Which = Bun.which, platform: NodeJS.Platform = process.platform): Promise<FileLockResult> {
	const tool = lockTool(which, platform);
	if (!tool) return Promise.resolve({ code: 127, error: noLockTool(platform).join(". ") });
	if (platform === "win32") return windowsLock(file, which(tool) ?? tool);
	return new Promise<FileLockResult>((resolve) => {
		const fd = openSync(file, "a");
		let done = false;
		const end = (r: FileLockResult) => {
			if (done) return;
			done = true;
			stop();
			if (r.code !== 0) closeSync(fd);
			resolve(r);
		};
		const p = nodeSpawn(which(tool) ?? tool, tool === "lockf" ? ["-s", "-t", "0", "3"] : ["-n", "-E", "75", "3"], { stdio: ["ignore", "ignore", "inherit", fd] });
		const stop = onExit(p, (code, signal) => end(code === 0 ? { code, fd, release: () => closeSync(fd) } : { code: code ?? exitFor(signal) }));
		p.on("error", (e) => end({ code: 127, error: `can't run ${tool}: ${e.message}.` }));
	});
}

// Windows has no flock(2) and no lockf or flock: the lock is LockFileEx's exclusive byte-range lock (.NET's
// FileStream.Lock) on one byte at 2^62, far past anything written to the file, which is opened sharing read, write and
// delete, so its own bytes stay usable (merge keeps its holder's line there). A powershell process (Windows ships it;
// detached, so no job object of ours takes it down with us) takes it, asked once: 75 on a lock violation, else
// it prints ok and holds it while it reads its stdin. release() tells it "release"; its stdin closing without that (this
// process died, however) ends it too, and Windows drops the lock with it. Held: { code: 0, pid, guard, release }.
// guard(pid) makes it verify's guard: if its stdin then closes without "release", it first stops every process
// descended from pid (by Win32_Process's parent links, created since pid started, so the check's processes are found
// even after its sh is gone, which taskkill /T misses) and waits until none is left; the slot stays held until then.
// ponytail: a powershell start per ask (about 0.3 s): a waiter polls slower than with lockf; an in-process
// LockFileEx (bun:ffi) would remove it, if that ever matters.
// ponytail: a descendant whose own parent exited before the guard looked is missed, and pid's reuse once it exited isn't
// checked; a Job Object would catch both, if bun ever offers one.
const LOCK_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # its stderr is closed once it holds the lock: nothing may write there
try {
	$f = [IO.File]::Open($env:ROUNDHOUSE_LOCK_FILE, 'OpenOrCreate', 'ReadWrite', 'ReadWrite, Delete')
	$f.Lock(4611686018427387904, 1)
} catch {
	$e = $_.Exception
	while ($e.InnerException) { $e = $e.InnerException }
	if (($e.HResult -band 0xFFFF) -in 32, 33) { exit 75 }
	[Console]::Error.WriteLine($e.Message)
	exit 1
}
[Console]::Out.WriteLine('ok')
[Console]::Out.Flush()
$c = 0
while ($true) {
	$l = [Console]::In.ReadLine()
	if ($null -eq $l) { break }
	if ($l -eq 'release') { exit 0 }
	$c = [int]$l
	$born = $null
	try { $born = (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $c)).CreationDate } catch {}
	if (-not $born) { $born = (Get-Date).AddSeconds(-5) }
}
if (-not $c) { exit 0 }
$tree = @{ $c = $true }
while ($true) {
	$all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate -ErrorAction SilentlyContinue)
	do {
		$n = $tree.Count
		foreach ($p in $all) { if ($tree.ContainsKey([int]$p.ParentProcessId) -and $p.CreationDate -ge $born -and [int]$p.ProcessId -ne $PID) { $tree[[int]$p.ProcessId] = $true } }
	} while ($tree.Count -ne $n)
	$live = @($all | Where-Object { $tree.ContainsKey([int]$_.ProcessId) })
	if ($live.Count -eq 0) { exit 0 }
	foreach ($p in $live) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
	Start-Sleep -Milliseconds 200
}`;
function windowsLock(file: string, powershell: string): Promise<FileLockResult> {
	return new Promise<FileLockResult>((resolve) => {
		let done = false, said = "", err = "";
		const end = (r: FileLockResult) => {
			if (done) return;
			done = true;
			stop();
			resolve(r);
		};
		const p = nodeSpawn(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(LOCK_SCRIPT, "utf16le").toString("base64")], {
			stdio: ["pipe", "pipe", "pipe"], detached: true, windowsHide: true, env: { ...process.env, ROUNDHOUSE_LOCK_FILE: file },
		});
		// stdio is all piped (below), so the streams exist
		const { stdin, stdout, stderr } = p;
		stdout!.setEncoding("utf8").on("data", (t) => {
			if (!/^ok\r?$/m.test(said += t)) return;
			stdout!.destroy();
			stderr!.destroy();
			p.unref(); // a lock never keeps its owner running
			end({ code: 0, pid: p.pid, guard: (pid) => { stdin!.write(`${pid}\n`); }, release: () => { try { stdin!.end("release\n"); } catch {} } });
		});
		stderr!.setEncoding("utf8").on("data", (t) => { err += t; });
		const stop = onExit(p, (code) => end(code === 75 ? { code } : { code: code || 1, error: `powershell couldn't lock ${file}${err.trim() ? `: ${err.trim()}` : ""}.` }));
		p.on("error", (e) => end({ code: 127, error: `can't run powershell: ${e.message}.` }));
	});
}
