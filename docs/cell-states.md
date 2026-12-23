# Cell states

This document covers how a cell shows what is happening to it, and which state wins when several apply at once. The code that decides the state is `apps/web/src/evaluation/cell-state.ts`, and the styles are in `apps/web/src/styles/app.css` (`.grid__cell--state-*`).

Every state is shown in at least two ways besides color: a border pattern or background and an icon. Screen readers also get the state's name as text. Color is never the only signal (AGENTS.md, Accessibility).

## The states, highest priority first

| Priority | State              | When                                                                                                                           | How it looks                                                             |
| -------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| 1        | `conflict`         | A draft and main both changed the cell, and the change is not resolved yet.                                                    | Double border in the error color, "conflict" icon (two crossing arrows). |
| 2        | `error`            | The cell's last run failed (any error code except `BUDGET_EXCEEDED` alone). The cell keeps its last good value (invariant 11). | Solid 2 px border in the error color, error icon (circle with "!").      |
| 3        | `over-budget`      | The cell's last run stopped at a limit from `limits.ts` (error code `BUDGET_EXCEEDED`). The cell keeps its last good value.    | Dashed 2 px border in the error color, hourglass icon.                   |
| 4        | `stale`            | The cell was computed from the last good value of a cell that has an error or is stale itself (engine warning `StaleInput`).   | Dotted 2 px border in the warning color, clock icon.                     |
| 5        | `changed-in-draft` | The cell differs from main in the open draft.                                                                                  | Accent stripe on the left edge, pencil icon.                             |
| 6        | `live`             | The cell has a schema, so it recomputes when what it reads changes.                                                            | Live background (`--color-cell-live`), lightning icon.                   |

When states overlap, only the state with the highest priority is shown: its border, its icon and its name. For example, a live cell whose run failed shows only `error`. A cell without any of these states looks like a plain cell.

`conflict` and `changed-in-draft` belong to drafts, which do not exist yet. The priority function already ranks them, but no cell gets them until drafts are built.

An effect conflict (two `setStyle` or `sendToCell` effects with the same priority, decided by the lower node ID) is an engine warning. It is not the `conflict` state.

## Marks shown with any state

These are not states. They can appear together with any state.

- **local**: the value was computed in this browser and the server has not confirmed it yet (invariant 18). Until there is a server, a browser-computed value stays local while it differs from the value stored in the workbook. It looks like a dotted underline under the value. The cell's tooltip and screen-reader text say "Computed in this browser".
- **server**: the cell's schema has an `httpGet` block. The browser never makes the request (invariants 13 and 17). Instead, the block uses its recorded `sample`, or, without one, the cell keeps its last known value. It looks like a small "server" badge in the cell. `notify` blocks do nothing in the browser.

## Errors in the terminal panel

When a cell gets an error, or its error codes change, the terminal panel adds one entry per error code. Each entry shows:

- the time;
- the cell's name (`Table.Field, row N`, resolved from stable IDs, so renames show the new names);
- the error code;
- a short message.

An error that stays the same over later recomputes is not logged again. Activating an entry (click or Enter) selects the cell on the canvas, panning its table into view. The panel keeps the newest `maxTerminalEntries` entries (`limits.ts`).

## Recompute animation

When a recompute changes a cell's value or effect style, the cell flashes a highlight that fades out over `--motion-recompute-duration`. The cell the user edited does not flash; the cells that depend on it do. The first evaluation after a workbook opens does not flash either.

Animations turn off:

- automatically when the system asks for reduced motion (`prefers-reduced-motion`);
- automatically when the device has `maxCpuCoresWithoutAnimations` (4) or fewer CPU cores;
- automatically when the frame rate, measured for `frameRateSampleMillis` after the app opens, is below `minAnimationFramesPerSecond`;
- manually, with Settings → Animations → Off.

The settings dialog says why animations are off when they turned off automatically.

## Where values are computed

The engine runs in the browser inside a Web Worker (`apps/web/src/evaluation/engine.worker.ts`), so a long recompute never blocks the page. The worker receives the workbook after each change. It works out which cells changed and runs `recomputeWorkbook` on those cells and the cells that depend on them. It sends back each cell's value, its errors and warnings, and the local and server marks.

Computed values are never written into the workbook: they are a view layer. Changing them creates no operation, no undo step and no new revision.
