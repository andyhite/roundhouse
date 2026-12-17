# Visual reference index

These 1280×800 PNGs are final design-study captures, not production evidence. Compare only the block interior. Read the [fidelity contract](../fidelity.md) before matching them. Use [Dashboard](../dashboard.html) and [Project](../project.html) to replay interactions with sample data. Reload between scenarios. Settings and simulation-only dialogs illustrate placement; follow the [decisions](../implementation.md#approved-execution-decisions) and live schema for behavior. Older screenshots under .evidence are not authorities.

## Dashboard · dashboard.html

- [dashboard](dashboard.png) · [dashboard-narrow](dashboard-narrow.png) — Typical day; toggle Narrow. Check the embedded session list and the global lists below the table at reduced width.
- [session](session.png) · [manage](manage.png) · [project-quick](project-quick.png) — Select Preserve split positions; close. Open Ballast → Manage → Project settings. Session detail has no loop actions.
- [all-loops](all-loops.png) · [drain](drain.png) · [draining](draining.png) — All loops → Stop active loops. Separately stop Ballast with Drain; existing workers stay visible.
- [dashboard-boost](dashboard-boost.png) · [dashboard-extra](dashboard-extra.png) · [mixed](mixed.png) — Use Ballast +3 more? → This batch, then dark mode. Separately Start Atlas and Advance sample: regular and manual marks coexist.
- [offline](offline.png) · [empty](empty.png) · [add-project](add-project.png) · [start-failed](start-failed.png) — Use the scenario selector. Open Add project from No projects. Examine the disabled controls and retry affordance.
- [global-settings](global-settings.png) — Use the Dashboard cog. Scope is user defaults, not project administration.

## Project · project.html

- [project](project.png) · [dojo](dojo.png) · [two-lines](two-lines.png) — Open the selected WEB-142 parent. Switch to Dojo for a narrow pane. In View try Bars and Two lines.
- [view](view.png) · [list](list.png) — View → List → Group by Ticket status → Apply. The live preview belongs in View, not in the installed block toolbar.
- [inspector](inspector.png) · [inspector-narrow](inspector-narrow.png) · [comments](comments.png) · [history](history.png) — Select Restore windows after a crash. Try Comments → Reply and History. Back restores the collection at narrow width.
- [queue](queue.png) · [queue-narrow](queue-narrow.png) · [held](held.png) — Queue in both sizes; select the held split-ratios ticket to see why it cannot start.
- [needs](needs.png) · [proposal](proposal.png) · [confirm](confirm.png) · [reject](reject.png) — Needs you → restricted edit. Inspect the diff and open Approve or Reject. Neither action is a comment.
- [question](question.png) · [unblock](unblock.png) · [needs-empty](needs-empty.png) — Choose the shortcut question → Answer. Select the retry-limit ticket → Reply and unblock. Resolve all three sample holds for the empty state.
- [board](board.png) · [board-inspect](board-inspect.png) · [board-narrow](board-narrow.png) — View → Board. Inspect a card and return, then switch to Dojo for the stacked groups.
- [discuss](discuss.png) — Discuss from a ticket. The prototype is a preview, not a target chooser or a real send. R8 must supply safe agent selection and explicit submission.
- [project-settings](project-settings.png) · [settings-narrow](settings-narrow.png) — Project cog in Expanded and Dojo. Search by key, then clear and switch category. Dashboard More settings lands in this view.

## Graph · Project → Issues → View → Graph

- [graph](graph.png) · [graph-inspect](graph-inspect.png) · [graph-epic](graph-epic.png) — Inspect Window restoration with one click. Open it to see its immediate children and external references.
- [graph-nested](graph-nested.png) · [graph-narrow](graph-narrow.png) — Open Session layout, switch to dark, then Dojo. Confirm correct context and direction at each level.
- [graph-link](graph-link.png) — At root, select Window restoration → Link → Refresh the troubleshooting guide. Reverse Blocks / Blocked by and check the sentence before confirmation.
- [graph-direct](graph-direct.png) · [graph-remove](graph-remove.png) — Click Keyboard navigation → Release preparation at root. Separately, inside Window restoration, click the dashed edge from Session layout to the unsaved-documents issue. Confirm one concrete pair only.

## Execution · Project and Dashboard

- [capacity](capacity.png) · [queue-batch](queue-batch.png) — Project → Queue → Add 3 slots → This batch. Confirm four queued, three compatible, one held. Compare Dashboard extras above.
- [run-epic](run-epic.png) · [run-issue](run-issue.png) · [publication](publication.png) — WEB-142 → Run epic → two workers → Edit. For a single issue, reload and choose Build the recovery form → Run issue.
- [running](running.png) · [run-controls](run-controls.png) · [run-paused](run-paused.png) · [run-stop](run-stop.png) — Start the two-worker epic; use its Run menu to pause and stop. Appearance reference only: production stop drains current sessions; the simulation skips real worker settlement.
- [run-wait](run-wait.png) · [run-approval](run-approval.png) · [run-merge](run-merge.png) · [run-history](run-history.png) — With two workers, advance to external template wait. Simulate external completion, then approval and merge. Open History after closure. The production scope follows live membership even though the sample has a fixed dataset.
