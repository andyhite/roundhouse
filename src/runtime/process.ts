import type { RunCommand } from "./command.ts";
import { errCode } from "./files.ts";

// Processes: is a pid alive, and what command it runs.


export function pidAlive(pid: unknown): boolean {
	if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return false; // kill(0) signals our own group, kill(-n) another's: both "succeed"
	try { return process.kill(pid, 0); } catch (e) { return errCode(e) === "EPERM"; }
}

// A process's command line (ps; on Windows, PowerShell's Win32_Process), or null when it can't be read (gone, or no ps).
export async function commandOf(pid: number, run: RunCommand, platform: NodeJS.Platform = process.platform): Promise<string | null> {
	const r = await run(platform === "win32"
		? ["powershell", "-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`]
		: ["ps", "-o", "command=", "-p", String(pid)]);
	return r.code || !r.out ? null : r.out;
}
