// Sample data for the five reference states (docs/redesign/references). Names mix CJK, emoji, ZWJ and combining marks
// on purpose: those are the cells most likely to misalign.
export const projects = [
	{ name: "Roundhouse", path: "~/Code/roundhouse", loop: "Running", slots: [1, 1, 1, 0], ready: 6, main: "Failing", today: "$18.42", open: true,
		sessions: [["✎ Fixing for 8m", "Repair failing main check", "Running the recovery tests"], ["◉ Reviewing for 4m", "Project block › Keep the issue inspector open on refresh", "Reading the selection diff"], ["✓ Verifying for 2m", "Worker recovery › Restore detached workers", "Running the Tern smoke test"]] },
	{ name: "Ballast 漢字", path: "~/Code/ballast", loop: "Running", slots: [1, 1, 1], extra: "+3 more?", ready: 4, main: "Passing", today: "$31.05", open: true,
		sessions: [["◉ Reviewing for 4m", "Window restoration › Session layout › Preserve split positions", "Checking saved window layouts"], ["✎ Fixing for 9m", "Window restoration › Session layout › Restore the selected tab", "Editing SessionStore.swift"], ["◇ Implementing for 6m", "Release preparation › Publish Homebrew formula", "Updating the release script"]] },
	{ name: "🚀 Vig ☁️", path: "~/Code/vig", loop: "Running", slots: [1, 1], ready: 0, main: "Passing", today: "$9.60", open: false, sessions: [] },
	{ name: "Brainforge 👩‍💻", path: "~/Code/brainforge", loop: "Running", slots: [1, 0], ready: 0, main: "Passing", today: "$4.81", open: false, sessions: [] },
	{ name: "Audit Toolkit", path: "~/Code/audit-toolkit", loop: "Paused", slots: [0, 0], ready: 7, main: "Passing", today: "$2.16", open: false, sessions: [] },
	{ name: "Atlas", path: "~/Code/atlas", loop: "Stopped", slots: [2, 2], ready: 8, main: "Passing", today: "—", open: true,
		sessions: [["◉ Reviewing for 6m", "Account recovery › Create single-use recovery tokens", "Reviewing token expiry tests"], ["◇ Implementing for 3m", "Account recovery › Build the recovery form", "Editing RecoveryForm.tsx"]] },
	{ name: "Café\u0301 Culora", path: "~/Code/culora", loop: "Stopped", slots: [0, 0], ready: 0, main: "Passing", today: "$0.00", open: false, sessions: [] },
];

export const needs = [
	["⚠", "Decide how to retry window recovery", "Ballast · Blocked run", "42m"],
	["▤", "Review the new verification instructions", "Roundhouse · Proposal", "27m"],
	["?", "Which shortcut should open project search?", "Ballast · Question", "7m"],
];

export const activity = [
	["⑂", "Brainforge · Merge started", "Index local documents", "2m"],
	["✓", "Vig · Verification started", "Refresh the project index", "3m"],
	["▷", "Atlas · Manual Run started", "WEB-142 · Account recovery · 2 workers", "6m"],
	["⚠", "Roundhouse · Main check failed", "Repair in progress", "8m"],
	["‖", "Audit Toolkit · Loop paused", "Paused by you", "12m"],
	["⑂", "Ballast · Merged", "Fix window restoration on a second display", "17m"],
];

export const issues = [
	{ group: "WEB-142 · Account recovery 0/5", items: [["○", "Create single-use recovery tokens", "Ready"], ["○", "Build the recovery form", "Ready"], ["⊘", "Connect the form to the recovery API", "Blocked by 2"], ["⊘", "Send recovery email", "Blocked by 2"], ["⊘", "Test the complete recovery flow", "Blocked by 2"]] },
	{ group: "Window restoration 2/7", items: [["⚠", "Restore windows after a crash without reopening the last active window twice", "Needs you"], ["◉", "Preserve split positions", "Reviewing"], ["✎", "Restore the selected tab", "Fixing"], ["⊘", "Recover unsaved documents when a display disconnects during save", "Blocked by 3"], ["⊘", "Retain split ratios across display changes", "Held back"]] },
	{ group: "Release preparation 0/8", items: [["◇", "Publish Homebrew formula", "Implementing"], ["○", "Verify release signatures 署名", "Ready"]] },
];

export const description = `Reopen each project window **exactly once** after an unexpected quit. Restore its document, the selected tab and the position of each split.

## Reproduction

1. Open two windows on different displays (one 🖥️ external).
2. Force-quit with \`kill -9\`.
3. Relaunch: the last active window opens **twice**.

## Expected

- Each window restores once, in its saved frame.
- The selected tab and split ratios survive — including CJK titles like 設定ファイル and emoji tabs 🚀.
- Unsaved documents are offered for recovery, never silently dropped.

> Three reviews flagged the duplicate window. The restore path runs twice when the second display reconnects before the session store finishes loading.

\`\`\`swift
func restore(_ windows: [SavedWindow]) {
    for w in windows where !opened.contains(w.id) { open(w) }
}
\`\`\`

| Display | Windows | Restored |
| --- | --- | --- |
| Built-in | 2 | 2 |
| External | 1 | 2 ✗ |

See [the session store notes](https://example.com/notes) for the loading order. Long words like supercalifragilisticexpialidocious-session-restoration-identifier must not overflow the pane.`;

export const criteria = [
	{ mark: "✓", title: "Restore all windows after a forced quit.", label: "Passed", rounds: [] as string[][] },
	{ mark: "◷", title: "Open the last active window exactly once.", label: "Round 2 result is stale: the criterion changed since", rounds: [
		["Round 2 · Failed · stale", "Finding: the second display reconnects before SessionStore.load() resolves, so restore() runs twice.", "Commit: 3f9c2a71be04", "Evaluator: ev-2 (wh5p-2)", "Evidence: bun test test/restore.test.js (exit 1)\n          .evidence/n601/dup-window.png", "Recorded: 2026-12-17 14:02"],
		["Round 1 · Failed", "Finding: duplicate window after crash on a single display.", "Commit: 0b1d77e2c9aa", "Evaluator: ev-1", "Evidence: swift test --filter Restore (exit 1)", "Recorded: 2026-12-16 09:41"]] },
	{ mark: "✓", title: "Preserve the selected document.", label: "Passed", rounds: [] },
];

export const graph = {
	nodes: [
		{ id: "A", layer: 0, title: "Window restoration", meta: "2/7 · Reviewing", epic: true },
		{ id: "B", layer: 0, title: "Approve the recovery email template", meta: "○ Design team" },
		{ id: "C", layer: 0, title: "Keyboard navigation", meta: "1/4 · 1 needs you", epic: true },
		{ id: "D", layer: 1, title: "Release preparation", meta: "0/8 · Implementing", epic: true },
		{ id: "E", layer: 1, title: "WEB-142 · Account recovery", meta: "0/5 · 5 open", epic: true },
		{ id: "F", layer: 2, title: "Add a release checklist", meta: "Not scheduled" },
		{ id: "G", layer: 2, title: "Refresh the troubleshooting guide", meta: "Not scheduled" },
		{ id: "H", layer: 3, title: "Check launch performance", meta: "Not scheduled" },
	],
	edges: [["A", "D", "indirect"], ["C", "D", "direct"], ["B", "E", "indirect"], ["D", "F", "direct"], ["E", "G", "direct"], ["F", "H", "indirect"]],
};

export const board = [
	{ name: "Backlog", cards: [["Approve the recovery email template", "No epic", "○ Design team"], ["Move focus between splits", "Keyboard navigation", "Not scheduled"], ["Refresh the troubleshooting guide", "No epic", "Not scheduled"], ["Check launch performance", "No epic", "Not scheduled"], ["Add a release checklist", "No epic", "Not scheduled"]] },
	{ name: "To do", cards: [["Create single-use recovery tokens", "WEB-142 · Account recovery", "○ Ready"], ["Build the recovery form", "WEB-142 · Account recovery", "○ Ready"], ["Retain split ratios across display changes", "Window restoration", "⊘ Held back"], ["Verify release signatures", "Release preparation ⚑", "○ Ready"]] },
	{ name: "In progress", cards: [["Preserve split positions", "Window restoration", "◉ Reviewing"], ["Restore the selected tab", "Window restoration", "✎ Fixing"], ["Publish Homebrew formula", "Release preparation", "◇ Implementing"]] },
	{ name: "Done", cards: [["Fix the outdated help link", "No epic", "✓ Done"], ["Restore the dock position 漢字", "Window restoration", "✓ Done"]] },
];

export const requests = [
	["Blocked run", "Decide how to retry window recovery", "Three reviews flagged the same duplicate window."],
	["Proposal", "Review changes to two restricted files", "AGENTS.md and .roundhouse.json"],
	["Question", "Which shortcut should open project search?", "The agent timed out waiting for an answer."],
];

export const question = {
	title: "Which shortcut should open project search?",
	options: [["Use ⇧⌘F", "Recommended. Keeps the system search shortcut free."], ["Use ⌘K", "Moves the command menu to a different shortcut."], ["Something else", "Describe a different binding."]],
};
