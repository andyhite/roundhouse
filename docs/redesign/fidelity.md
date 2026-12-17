# Design fidelity contract

**Both generator and evaluator MUST inspect the actual result.** Passing tests alone does not establish visual acceptance. This contract applies to the [implementation tickets](implementation.md), not to unrelated work.

## Authority and scope

1. Safety, trust and explicit [execution decisions](implementation.md#approved-execution-decisions) govern what an action may do. A screenshot never authorizes a real action.
2. [The design specification](README.md) governs interaction, layout and vocabulary. The ticket scopes the work. The [reference index](references/README.md) pairs states with final prototype captures. Follow those captures for appearance, not the earlier sketches or currently installed UI.
3. [Dashboard](dashboard.html) and [Project](project.html) demonstrate transitions. Their toolbar, sample conversations, simulated controls, colors, hardcoded counts, data and HTML implementation are not product requirements. Do not embed them, ship simulated actions, derive business logic from them or load the sample settings schema in production.
4. Match the view inside the block, not surrounding browser chrome. Screenshots are 1280×800 WebKit frames, not native snapshots. The Dojo conversation stands in for a separate OMP pane. Native font metrics, accessible control sizes, user theme colors and live text may differ. Information order, grouping, alignment, relative density, emphasis and action semantics may not drift. No pixel-perfect PNG equality gate.
5. If Tern cannot support an approved interaction, document the missing API, observed failure and smallest equivalent alternative. Request a decision before changing the design. Do not silently omit behavior, add a second navigation scheme, or substitute a different UI. The explicit R12 visible-tab fallback is already authorized.

## Before editing

- Read the assigned ticket, its [implementation section](implementation.md) and matching sections in [README](README.md). Open the named PNGs with an image reader. Trace the entry, choice, result and return path. Record which states this slice owns; a later slice does not justify a dead or fake control now.
- Map each action to the existing host request, validated data source and real effect. Reuse existing watchers, evidence, trust checks, approvals and scoped revision guards. Use stable IDs, not labels or row indices. Keep branch-heavy logic in Bun, keyed rendering and interactions in Luau. Check the pinned SDK in `test/tern/tern-0.9.55.d.luau` before adding calls.
- Use synthetic fixtures with comparable density, lengths, hierarchy, waiting states and edge cases. Include two projects with similar names/IDs. Never use live accounts, issue text, config, credentials or user screenshots as test data. Never run a real loop for proof or install/reload the plugin in the user's Tern.

## Visual invariants

| Area | Inspect in the native result | Reject if |
| --- | --- | --- |
| Shell | Tern theme and native controls, restrained weights, one clear primary action per decision, subtle separators, visible keyboard focus. Target ~13px body, 12px supporting text, 16px project heading and 20px inspector title at the study's scale. | A branded palette, generic tiles, decorative stripes, tiny text used to force a fit, or state conveyed by color alone. |
| Dashboard | Table directly below header. Name above path, aligned values, one row per project (~50px). A nested session icon starts at the name's left edge, not the chevron. Quiet phase (~11px) before a fine separator; aligned breadcrumb starts, prominent leaf, bounded latest action. Aim for ~27px per single-line session. | Dispatch columns, selected-project panel, extra summary strip, legend, vertical nesting line, manual/batch groups, repeated source tags, exposed raw commands or loop controls in session details. |
| Capacity | Success/free/info marks, counts on hover/focus. Blue applies to extra icons, not the whole row. An amber question is an offer. No marks for a stopped idle loop. | A regular slot editor on the marks, manual workers counted in regular capacity, or an offer that looks accepted. |
| Global lists | Consistent heading and row insets (~20px outer), icon rail, aligned timestamps, decision before context, quieter connected Activity timeline. Remain global after sorting, expanding and inspecting. | Selection filters either list, text crowds the edge or the sidebar duplicates project detail. |
| Project | ~34px compact rows, ~14px tree indent, visible guides, parent counts beside titles, top-aligned two-line rows and centered one-line rows. Accessible full titles, priority, status and ID; intervention text stays visible. | IDs or P0/P1 litter lists, priority collides with counts, long titles displace actions, or a refresh resets drafts. |
| Inspector | Same ticket across all collections. Narrow Back restores the list; wide split preserves the selection. Issue, Comments and History remain distinct. Guarded patch and question decisions are prominent. | A dedicated Runs workspace, a separate blocker-management UI, or comments that silently release holds. |
| Board and Graph | Equal board lanes or narrow groups. Stable graph levels with integrated independent nodes, solid active and warning fills, readable muted completed fill, outlined External nodes. Solid direct and dashed indirect arrows. | Color stripes, externality encoded as a third edge type, graph scope picker, separate orphan rail, global Links manager or a false parent dependency. |
| Menus and settings | Anchored lists for Manage and All loops. Confirmation for consequential operations. Cogs, scoped preferences, grouped native fields, no rules between View fields. | A centered management menu, unimplemented settings, duplicated slot editors, or unsafe writes from stale state. |

## Generator evidence

1. Exercise owned decisions and callers using targeted Bun tests and `bun test/tern/run.js [filter]` for plugin cases. Use real tower projections in fixtures. Inspect keyboard-only navigation, dismissal, focus restoration and refresh during editing. Demonstrate both positive outcomes and refusal paths. Update affected product documentation.
2. For UI changes, capture **native Tern** evidence using the existing isolated smoke harness. Current invocation: `TERN_SHOTS=.evidence/<issue>/native bun test/check.js test/integration/tern-plugin-smoke.test.js` (replace `<issue>`). Keep one smoke file and one isolated daemon/serve pair. Extend the harness where it lacks an owned state. Use current repo checks if paths change. Browser captures or fake SDK trees alone are not native proof.
3. Cover a normal and narrow container in both light and dark across the changed surface; include the critical interaction before and after. For Project include 350–500px beside a conversation and expanded. For Dashboard include desktop and ~830px reflow; check a smaller supported width for clipping. Record actual pane width, theme, fixture, route and actions. Reuse the same fixture across comparisons. Test long titles, missing values, repeated rows and disabled/busy states. Include graph paths/hit targets or popup edges when applicable.
4. Open the generated images, not just their filenames or test output. Compare each ticket-specific reference against the matching native state at readable size. Record observable differences, including layout measurements where alignment matters. Fix unintended differences. A different icon glyph is acceptable only if the native equivalent communicates the same thing.
5. Keep evidence under `.evidence/<issue>/` per repo instructions, not under `docs/redesign/references/`. Make evidence available to the evaluator through the existing handoff/evidence mechanism or supply an exact isolated reproduction. Never assume an ignored worktree path survives handoff. Do not modify a reference to make a check pass.

## Evaluator gate

Independently open the ticket references and native result. Reproduce the key interaction and inspect the resulting state. If evidence is unavailable, regenerate it in isolation. For a nonvisual ticket compare actual state transitions and consumer output to the named scenarios; don't require UI that belongs to a later slice. A UI ticket without native proof is not ready for approval. Missing behavior, drift, clipping, cross-project state leaks, dangerous defaults or an unverifiable critical path require revision or an explicit human decision.

Record these facts in the existing handoff/review, not a new project log:

- **State:** ticket criterion, entry action, fixture, viewport and theme.
- **Comparison:** reference path → actual evidence path or reproduction command, observed result and any justified native difference.
- **Behavior:** checks run and results, especially stale, empty, failed and interrupted states.
- **Verdict:** pass, or the specific mismatch and expected correction. A visual pass cannot overrule a failed behavioral check or unsafe effect.
