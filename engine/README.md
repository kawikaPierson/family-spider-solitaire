# Family Spider Solitaire: strategic search and replay

## Install

Copy the three files in `engine/` over the matching files in your project, together.
The `test/` files are optional. No new runtime imports, packages, URLs or worker
messages. Do not replace your current solvableDealManager.js, solvabilityWorker.js,
cache, service worker, saved game or UI with old copies. Run your usual build /
service-worker manifest regeneration, and update the app on each test device.
Test an actual new background search, not just a cached starter deal.

The worker calling `screenStrategicComplexity(adapterEngine, root, {dealSeed, suitCount})`
gets nine passes by default. If your live worker supplies a custom `plan`, it wins
over the default. Check that `result.plannedAttempts === 9` and
`result.attempts[8].profile === "clear-space-first"` in a completed job.

### Options

- Default or `mode: "extended"`: all eight original passes plus Clear Space First.
- `mode: "classic"`: only the existing eight, in the existing order.
- `mode: "clear-space-first"`: only the new pass, useful for focused experiments.
- `mode: "mixed"`: seven original passes plus the new pass, dropping only the
  second seeded balanced pass. Not the default.
- `defaultPlan(suitCount, mode)` returns a plan you can tune and pass as `plan`.
  Keep `tier:"all"` for the new profile. `classicPlan(n)` and `clearSpacePlan(n)`
  are also exported. Old in-progress analysis jobs keep their saved plan.

Each pass is independent. All wins must replay legally on the original deal.
The cheapest verified path still wins, using the original scoring and tie breaks.
No new difficulty weights or slider thresholds. A timeout or exhausted search
is inconclusive. The existing cache may discount the slider position based on
the **number of successful attempts**, including the new pass, not necessarily
distinct paths. This can change slider placement without changing raw complexity.

## What each file does

- **strategySearch.js** retains the original search, including its automatic
  uncontested suited joins and seeded priority order. The new policy compares
  moves before committing. A net increase in empty columns comes first. Among
  moves with equal space gain, prefer suited joins, then completions, preserving
  useful landings, exposing a movable column, long suited runs and reveals.
  Moving a whole column into an empty space does not create extra space.
  The new policy is deterministic; it does not randomly shuffle legal moves.
- **complexityScreen.js** runs the portfolio, scores the verified paths, and
  sends the winning path, strategy metadata, opening progress and diagnostics.
- **strategicGroups.js** groups a replay using the existing dynamic programming
  approach and the shared strategy vocabulary. A goal is not proof. Check the
  actual board and move sequence before labeling a group. Old certificates
  without metadata still work. No extra solver runs during gameplay.

### Strategic vocabulary

The shared `STRATEGIC_IDEAS` entries have a stable `strategyType`, a short
`caption` and a question in `prompt`. Display the question first and reveal
the moves only when requested. The new pass considers:

- **Free Column**: count newly empty columns minus spaces consumed. Prefer
  a suited relocation if it clears as much space as a mixed one.
- **Save a Spot**: consider a competing whole column with only one occupied
  landing, instead of taking an automatic suited join. Not a proof of necessity.
- **Split a Run**: only try a suited partial pickup when the resulting run is
  longer than the original one. The ordinary score still charges for splitting.
- **Borrow Space**: park a suited segment, join the exposed part and move the
  parked segment onto a matching suit, returning the same empty column. The
  existing exchange and rotation patterns are still available. This does not
  enumerate arbitrary permutations or all possible multi-space rearrangements.
- **Reopen Space**: when filling the last empty before a deal, check whether that
  column can be moved as a unit after the deal. This search uses the known stock
  order, but the prompt does not name hidden cards. Replay uses this label only
  when the column is actually cleared again before the next deal.
- **Finish a Suit**: prioritize a long suited join when all ranks of that suit
  are visible. Actual completions are checked by the engine, not inferred from
  seeing thirteen ranks. A single completion can still read **Complete Run**.

The new policy is a restricted search, not a proof of optimal play. It can miss
a solution or take an unnecessarily complex path. It does not replace the old
passes or report a probability.

## Handoff to the UI and later files

Use `result.openingProgress`, `result.strategyTrace`, `result.strategyIdeas`
and `result.source.profile`. Each attempt also has openingProgress (null on
a miss). The cache already copies the entire certificate, so the selected
deal retains `entry.certificate.openingProgress`, `entry.certificate.strategyTrace`
and `entry.certificate.searchProfile` with no cache migration. The summary list
on the result is a first-appearance list of goals, not the validated replay
list. For player-facing material prefer the replay list below.

The sample UI only keeps the moves. In the current UI, adapt the equivalent
of this assignment when a new game takes a cached deal. Never attach a
solution to a different deal:

```js
const cert = picked?.certificate;
knownSolution = cert ? {
  winningPath: cert.moves,
  openingProgress: cert.openingProgress ?? null,
  strategyTrace: cert.strategyTrace ?? [],
  searchProfile: cert.searchProfile ?? picked.source?.profile ?? null,
} : null;
```

In Show Solution, once the original board is restored, pass the extra trace.
Do not run this on the player's partially played board:

```js
import { groupSolution, listSolutionIdeas } from '../engine/strategicGroups.js';
// Retain the existing sectionIndexForMove import as well.
const replay = {
  initialState: gameState,
  moves: knownSolution.winningPath,
  strategyTrace: knownSolution.strategyTrace,
};
knownSolutionSections = groupSolution(solutionSectionEngineAdapter, replay);
const ideas = listSolutionIdeas(knownSolutionSections);
// Each entry has { strategyType, caption, prompt, examples }.
// examples are inclusive, zero-based {startIndex,endIndex} ranges.
// Section indices are still compatible with existing forward/back controls.
```

For a cached older solution, derive missing progress once, on demand:

```js
import { measureOpeningProgress } from '../engine/strategySearch.js';
const opening = knownSolution.openingProgress ??
  measureOpeningProgress(solutionSectionEngineAdapter, replay);
```

The optional `listStrategicIdeas(adapterEngine, state)` API returns current
candidate plays ranked by the new policy. It requires legalMoves and apply.
It does not find a win, and is not the same as the list of verified examples.
Its first row is not necessarily the best play. Do not display its raw steps
as a hint without a separate player action.

### Opening progress

This describes one winning path, not an intrinsic rating of the shuffle.
Measure just before the first stock deal, including preparation moves. For
a no-stock win, summarize the whole path and set firstDealIndex to null.
For a first-move deal, the prefix is empty. Inconclusive attempts get null.

- `cardsRevealed`, `hiddenAtStart`, `hiddenRemaining`, `revealPercent`:
  primary progress measure. 8 of 44 hidden cards equals 18.2%. Null
  percentage if there were no hidden cards. This is NOT a win probability.
- `columnsFreed` counts nonempty-to-empty events, including repeats and
  automatic completions. `peakEmptyColumns` counts the most simultaneous
  spaces. `emptyColumnsBeforeDeal` is a snapshot, often zero under strict rules.
- `runsCompleted`, `longestSuitedRun`, `peakSuitedRun`, `suitedLinksGained`:
  completed suits, current and peak exposed movable run length, and net visible
  same-suit descending links gained (retains 12 links for each completed suit).
- `movesBeforeFirstDeal` is effort, not progress. `firstDealIndex` is zero-based.

For a compact replay summary, try “8 revealed · 0 spaces · 3-card run”.
For spaces use peakEmptyColumns, not the number of times space was freed.
Do not display these figures before play unless the player explicitly requests
a preview. They can reveal what the winning path achieved.

## Test results and reproduction

Tested with the supplied spiderEngine.js, rng.js, difficultyDealCache.js,
difficultyCache.js and solvabilityWorker.js, using Node 24.24.0. These dependencies
are not included or overwritten. No live deployment or measurement on iOS.
Run from the repository root with ES modules enabled (e.g. a package.json with
"type": "module", or Node 24). Run the worker wrapper only with the worker
protocol shown above (one fill message -> one result message).

```sh
node test/smoke.mjs
node test/worker.mjs
# Optional: use the unmodified supplied strategySearch(1).js as
# test/originalStrategySearch.mjs for the comparison. Do not deploy it.
node test/legacy.mjs
node test/compare.mjs 1 20 2000
node test/compare.mjs 2 40 2000
node test/compare.mjs 4 20 4000
```

12 smoke checks passed, including legal replay, independent cache verification,
the opening boundary, old metadata-free certificates, an inconclusive search,
and positions where a particular strategy can be demonstrated. The worker
message round trip passed in Node with a Web Worker adapter. In 72 paired
comparisons of old passes (3 suit counts × 3 deals × 8 profiles), the original
and replacement matched on counts, status, stopping reason and path. Those
comparisons used a fixed clock to isolate order and state budgets from timing.

### Bounded comparison: results/bounded.jsonl

Each line is one shuffle, created from the string "demo-" + k, with the strict
empty-column rule. The branch seed is 1000 + k plus the usual pass offset.
Each pass has a 15-second safety limit (none hit it), a 2,000-state limit
(4,000 for four suits) and an edge limit eight times the state limit.
These are test settings, not the production time budgets. Each successful
path was replayed and verified. "hits" is a string of nine 0/1 results in plan
order. "spent" is wall time in ms rounded to whole ms, "nodes" is expanded
states, "ct" is the reason for stopping, "scores" is raw path cost, and
"opening" is per-pass opening progress. Missing wins use null.

| Suits | Deals | Original 8 | Clear only | All 9 | Total original ms | Added ms |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 20 | 20 | 16 | 20 | 14,167 | 1,996 |
| 2 | 40 | 32 | 10 | 33 | 61,386 | 10,637 |
| 4 | 20 | 2 | 0 | 2 | 43,400 | 7,116 |
| Total | 80 | 54 | 26 | 55 | 118,953 | 19,749 |

The extra pass added one distinct solved deal, two suits demo-10. It did not
reduce the lowest raw cost on any of the other 54. On demo-39, the last original
balanced pass was the only one that won. Replacing it would have lost that deal.
The ninth pass added about 16.6% to bounded CPU work as measured by elapsed
time on this test host. These are small samples and not estimates of the
proportion of Spider deals that are solvable, of the player's win rate, or
of performance on a phone. The production four-suit budget can now be up
to 9 × 12 s per job rather than 8 × 12 s, plus verification overhead. Keep the
worker's existing cooldown.

### Exploratory comparison with normal budgets: results/exploratory-full.jsonl

Six selected shuffles used the original pass budgets, not the bounded test
settings. These were run during development, before tightening the new pass's
Reopen Space tie break and adding peakSuitedRun. They are not an independent
random sample or the final-code benchmark. In this small check the original
eight and all nine solved the same five of six. The two-suit demo-10 case
that needed the new pass under the small budget was also solved by two original
passes when they had more time. The ninth was faster on that example but gave
a more complex path. This is why time to the first win and simplicity of the
winning path deserve separate measurements.
