// Times and durations as the CLI, the block and the feed show them.


// A check's duration to the second ("45s", "4m05s"), whole minutes from an hour (mins); "" for none.
export const dur = (ms: unknown): string => {
	if (typeof ms !== "number" || !(ms >= 0) || !Number.isFinite(ms)) return "";
	const s = Math.round(ms / 1000);
	return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : mins(ms);
};

// Whole minutes first, then split into hours, so nothing renders as 60m or 1h60m; no duration (NaN, negative) is "".
export const mins = (ms: number): string => {
	if (!(ms >= 0)) return ""; // NaN and every negative: Math.round would turn -1 into -0, which passes m < 0 as "0m"
	const m = Math.round(ms / 60_000);
	if (!Number.isFinite(m)) return "";
	return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`;
};

// Every "N ago" in the tower view: how long before `now` the time `t` was, as mins writes it ("3m ago"), to the
// second under a minute with secs ("4s ago"), without the word with bare. "" for a time that isn't a finite
// number or lies after now, so a caller never shows NaN, a negative or a dangling "ago".
export const ago = (now: number, t: number, { secs = false, bare = false }: { secs?: boolean; bare?: boolean } = {}): string => {
	const ms = now - t;
	const d = secs && ms >= 0 && ms < 60_000 ? `${Math.floor(ms / 1000)}s` : mins(ms);
	return d && !bare ? `${d} ago` : d;
};

// A time's age in one unit as the dashboard's rows show it: "4m" under an hour, "3h" under two days, else "2d"; "" for a
// time that isn't a finite number or lies after now (never guessed).
export const short = (now: number, t: number): string => {
	const m = Math.floor((now - t) / 60_000);
	return !(m >= 0) ? "" : m < 60 ? `${m}m` : m < 2880 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};

// "2026-11-30 18:05", local: the reset can be days away (a weekly window), so the date is always there.
export function localTime(ms: number): string {
	const d = new Date(ms), p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
