// The tower's sidebar summary: what the sidebar, the status-line indicator and Tern's overview draw (towerView's
// `sidebar`, which the host sets in kv `summary`), every list and text bounded so that kv value stays small. Pure;
// towerView (src/tower/tower-view.ts) hands it the head, totals, projects, sessions and Needs you rows it composed.

// What the sidebar, indicator and overview draw, from the kv `summary` the host sets on each change: head { updated,
// stale, error } (towerView's head), totals { loops, busy, slots, needs }, projects [{ dir, name (its scope label), detail
// (its rail's busy/slots · state), tone, needs, controls ([{ act, label }]: of its loop's controls, the pause or resume and stop the dashboard
// offers them now; Restart isn't one)], sessions (each running session with a tab: { id (its Sessions row's id),
// dir, project, issue, title, role, state, tone, pane }), needs (the counted Needs you rows in their order: { id (its
// row's id), dir, project, kind, tone, issue, title, why, pane (its session's tab, else null) }) and groups, what the
// sidebar panel draws: one per project, in projects' order, that has a Needs you row or a running session ({ dir, name (its
// scope label), needs, sessions (its rows as the lists above, without dir and project), more (its rows left out) }).
// Rows fill the groups' lists in that order, each group's needs first, until SIDEBAR_ROWS are kept in all; a project whose
// rows are all left out has no group, more.groups counting them. projects, sessions and needs are the status bar popover's
// flat lists (an id is what the dashboard's `item` action selects). Each list keeps its first SIDEBAR_ROWS (more: how many
// each leaves out) and each text its first SIDEBAR_TEXT characters: issue titles and an agent's words have no bound of their own.
export const SIDEBAR_ROWS = 20;
const SIDEBAR_CONTROLS = ["pause", "resume", "stop"];
const SIDEBAR_TEXT = 120;
// What the sidebar summary holds (towerView's `sidebar`): the head and totals towerView composed, a project's entry, a Needs you row and
// a project's group of rows. A flat list's row names its project (withProject); a group's rows leave dir and project out.
export interface SidebarHead { updated: string; stale: boolean; error?: string | null }
export interface Totals { loops: number; busy: number; slots: number; extra: number; needs: number }
export interface SidebarControl { act: string; label: string }
export interface SidebarProject { dir: string; name: string; detail: string; tone: string; needs: number; controls: SidebarControl[] }
export interface SidebarNeed { id: string; dir: string; kind: string; tone: string; issue: string | null; title: string; why: string | undefined; pane: number | null; project?: string }
export interface SidebarSession { id: string; dir: string; issue: string; title: string; role: string | null; state: string; tone: string; pane: number; project?: string }
export type Grouped<R> = Omit<R, "dir" | "project">;
export interface SidebarGroup { dir: string; name: string; needs: Grouped<SidebarNeed>[]; sessions: Grouped<SidebarSession>[]; more: number }
export interface Sidebar {
	head: { updated: string; stale: boolean; error: string | null }; totals: Totals; projects: SidebarProject[]; sessions: SidebarSession[]; needs: SidebarNeed[]; groups: SidebarGroup[];
	more: { projects: number; sessions: number; needs: number; groups: number };
}
const sideText = (s: string) => (s.length > SIDEBAR_TEXT ? `${s.slice(0, SIDEBAR_TEXT - 1)}…` : s);
const sideCap = (s: unknown) => (typeof s === "string" ? sideText(s) : s ?? null);
// capRow keeps a row's own shape (it cuts long strings and turns undefined into null), which a walk over its entries can't say.
const capRow = <T extends object>(r: T): T => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === "id" || k === "dir" ? v : sideCap(v)])) as T;
export function sidebarOf({ head, totals, label, projects: all, sessions, needs }: { head: SidebarHead; totals: Totals; label: (dir: string) => string; projects: SidebarProject[]; sessions: SidebarSession[]; needs: SidebarNeed[] }): Sidebar {
	const list = <R extends object>(rows: R[]) => rows.slice(0, SIDEBAR_ROWS).map(capRow);
	const withProject = <R extends { dir: string }>(r: R) => ({ ...r, project: label(r.dir) });
	const projects = all.map((p) => ({ ...p, controls: p.controls.filter((c) => SIDEBAR_CONTROLS.includes(c.act)).map((c) => ({ act: c.act, label: c.label })) }));
	let room = SIDEBAR_ROWS, hidden = 0;
	const groups: SidebarGroup[] = [];
	for (const { dir, name } of projects) {
		const own = <R extends { dir: string }>(rows: R[]) => rows.filter((r) => r.dir === dir);
		const ownNeeds = own(needs), ownSessions = own(sessions), total = ownNeeds.length + ownSessions.length;
		const take = <R extends { dir: string; project?: string }>(rows: R[]) => { const kept = rows.slice(0, room); room -= kept.length; return kept.map(({ dir: _d, project: _p, ...r }) => capRow(r)); };
		const n = take(ownNeeds), s = take(ownSessions);
		const kept = n.length + s.length;
		if (kept) groups.push({ dir, name, needs: n, sessions: s, more: total - kept });
		else hidden += total;
	}
	return { head: { updated: head.updated, stale: head.stale, error: head.error == null ? null : sideText(head.error) }, totals, projects: list(projects), sessions: list(sessions.map(withProject)), needs: list(needs.map(withProject)), groups,
		more: { projects: Math.max(0, projects.length - SIDEBAR_ROWS), sessions: Math.max(0, sessions.length - SIDEBAR_ROWS), needs: Math.max(0, needs.length - SIDEBAR_ROWS), groups: hidden } };
}
