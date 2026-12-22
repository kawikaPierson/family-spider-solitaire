# Spider Solitaire: product and technical design specification

Version 0.1 | December 21, 2026 | Implementation handoff

## 1. Purpose and priorities

Build an original, attractive, cross-platform Spider Solitaire game for a small group of friends and family. The base experience should be familiar, fast, peaceful, and fully playable offline. Its distinctive feature is an optional analytical layer that evaluates solvability and allows games to be selected by measured difficulty. It should also be possible to play entirely without assistance.

This document captures decisions made with the project owner and proposes implementation defaults where details have not yet been settled. Treat it as a living specification. The thresholds, solver heuristics, cache targets, exact control placement and technical module names are starting points, not validated facts. Do not claim that an unimplemented or incomplete solver provides exact difficulty or guarantees a solution.

**Priority order:** correct game rules and responsive controls; readable cards on every screen; reliable undo and saving; a working solver with measured performance; precomputed difficulty-based deals; optional training displays; customization and statistics. Do not block the first playable build on the solver.

**Non-goals:** multiplayer, online accounts, cloud synchronization, advertisements, purchases, analytics tracking, notifications, engagement mechanics, daily rewards, music, and public app-store distribution. The project is not commercial. Do not reproduce a proprietary solitaire implementation, its artwork or its audio. Reference games and images are aesthetic and interaction inspirations, not assets to copy.

## 2. Architecture and distribution

- Build a Progressive Web App (PWA) using ordinary modern JavaScript (ES modules), HTML and CSS. The owner already understands JavaScript; TypeScript is unnecessary. JSDoc types are welcome. Prefer a lean dependency set; plain DOM and CSS are a reasonable starting point. If justified, a lightweight build tool such as Vite can be used, but keep setup simple and explain it.
- Support iPhone/iPad, Android phones/tablets and desktop PC browsers, both portrait and landscape. Users should be able to visit a URL or install the PWA onto their home screen/desktop. Test iOS Safari, Android Chrome, Windows Edge and Chrome. No native builds initially.
- Use GitHub for source control; GitHub Pages is the preferred hosting option, provided public source/site access is acceptable. There is no private access requirement at present beyond sharing with a small group. Ordinary GitHub Pages access is public, not an authentication boundary; if genuine access restriction or private code is required, revisit hosting. No server or online database is required.
- Include web app manifest, icons, standalone display configuration, HTTPS deployment and a versioned service worker caching the app shell, game assets and starter deal catalog. Use relative/base-path-safe asset and worker URLs so deployment under a GitHub Pages repository path works. Verify offline installation, cold startup and updates; avoid stale mixed-version assets and preserve saves across updates. Do not rely on CDN assets after installation.
- Use IndexedDB for saves, move histories, deal inventories, analysis caches, statistics and custom images. Local storage may hold small preferences. No personal data or images should be uploaded. Browser storage can be cleared/evicted; provide export/import (including seeds, rule settings, histories, preferences and optionally custom assets) as an explicit backup mechanism. All devices are independent.
- Keep the game engine free of browser UI dependencies. Write it so the same functions can run in the UI, a Web Worker and offline precomputation/testing scripts (e.g., Node.js). Use Web Workers to keep solver work off the UI thread. Start in JavaScript; consider WebAssembly only after measured bottlenecks warrant it.

### Logical modules (illustrative)

| Module | Responsibility |
|---|---|
| `engine/` | Card representation, rules, legal move enumeration, pure state transitions, stock, completion, history and win detection |
| `deals/` | Seeded dealing, reproducible shuffle, catalog lookup, inventory and difficulty classification |
| `solver/` | Move classification, canonical state hashing, search, proof of solvability and score/bounds |
| `workers/` | Cancellable background search, live-state prioritization and inventory refill |
| `ui/` | Responsive tableau, card rendering, controls, menus, animation, gestures and training display |
| `storage/` | Versioned schema, persistence, import/export, game/history/statistics and caches |
| `audio/` | User-gesture audio initialization, sound playback, volume and mute |
| `assets/` | Original/licensed card sets, backgrounds, audio, icons and fonts |
| `tests/` | Deterministic engine, solver fixtures, integration and platform tests |

Architecture references: [GitHub Pages overview](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages), [PWA guidance](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps), [Web Workers](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API).

## 3. Game rules and game lifecycle

Support standard Spider Solitaire with one, two or four suits. Initial defaults for standard rules:

- 104 cards, ten tableau columns, 54 cards initially dealt (six cards in each of the first four columns, five in the remaining six; only the exposed card of each column face up). Stock contains 50 cards, delivered in five rounds of ten.
- One-suit variant: eight copies of each spade rank; two-suit variant: four copies of each rank in spades and hearts; four-suit variant: two copies of each rank in each suit. Confirm these suit conventions during implementation.
- A face-up card can be placed onto a card exactly one rank higher regardless of suit, or onto an empty column. A multi-card move must be an exposed contiguous descending sequence of the same suit. The player may choose a suffix of a longer movable run. Face-down cards cannot be moved.
- When the last exposed card is removed from a column, automatically reveal its next face-down card. Automatically remove a fully exposed same-suit K-through-A sequence and repeat any resulting reveal/completion process until stable. Win after eight completed sequences are removed.
- Setting: allow stock deals when one or more tableau columns are empty (suggested default OFF, traditional rule). With it enabled, stock deals place one card on each column, including empty ones. The rule is part of the immutable configuration of a started hand; changing it applies to a new game, not silently to the current hand. Ensure solver, generator and game UI agree.
- Unlimited undo, including stock deals, card reveals, and completion/removal of a suit. A user move and its automatic consequences form one transaction; the undo restores the exact prior state. Undo is an assistance mechanism, not a legal forward move in solver analysis. Track it separately in statistics. A restart returns to the original seeded arrangement, with its original rules.
- One unfinished active game at a time. Autosave after each move or deal and whenever preferences or lifecycle change. Confirm when abandoning/replacing an unfinished game. Preserve initial seed, rule configuration, elapsed active time, move log and current state. Keep completed/abandoned game history and allow reopening a previously saved deal as a new attempt. No manual seed-entry UI required. A historical replay must not overwrite old attempt statistics.
- A position is stuck if no forward moves/deal remain; a proven unsolvable position may still have legal moves. Do not confuse those concepts or force a player to quit; allow undo/restart. No mandatory hints in the first release; seek feedback from players later.

### Deal identity and example state contract

Use a specified seeded PRNG and deterministic shuffle; do not use browser Math.random() for replay of seeded games. Version the generator algorithm. A deal identity includes seed, generator version, suit count, and rule configuration. Difficulty is metadata assigned by the solver, not a deck identity field. Include the exact stock order and identities/ranks/suits of hidden cards. Unique physical card IDs simplify tracking and animation, but interchangeable copies can be equivalent for search.

Suggested engine API: `createGame(seed, rules)`, `legalMoves(state)`, `applyMove(state, move)`, `dealStock(state)`, `isWon(state)`, `serialize(state)`, `deserialize(record)`, `stateKey(state)`. Keep moves as data, not gestures. State schema: version, columns (ordered cards with rank, suit, ID and face-up status), ordered remaining stock, completed runs, rules. Store initial state or reproducible deal identity and event history. Do not include elapsed time or scoring counters in the solver state identity. Separate persistent game state from animation and temporary selection state.

## 4. Difficulty, solvable-only mode and training

### Difficulty is independent of suit count

Use provisional fixed cutoffs; keep them in one editable configuration module and version the classification. Let S be the solver's model-based winning-path probability on a 0–100 scale. These initial numbers were not specified by the owner and are deliberately experimental:

| Difficulty | Initial classification |
|---|---|
| Easy | 75% ≤ S ≤ 100% |
| Medium | 25% ≤ S < 75% |
| Hard | 0% ≤ S < 25% |
| Random | Choose from any eligible precomputed difficulty category; display its actual measured score when requested |

Inspect empirical distributions by suit count and rules and revise thresholds if bins are sparse. Do not artificially assign difficulty based on suits or promise that every bin will be easy to populate. A valid winning path is a separate boolean/proof from the numerical score. A low-scoring game can still be solvable. A score of zero under a heuristic policy does not alone prove that the game is impossible under all legal play.

- Solvable-deals-only is a separate toggle (proposed default ON). When ON, accept only games for which a complete valid winning path has been found and verified. When OFF, the restriction is relaxed; the owner has not yet specified whether to deliberately populate provably impossible deals, so do not require them. Unknown or impossible games may be admitted only under clearly labeled policy; never mislabel them as verified solvable. Random difficulty uses the same rules and solvable-only eligibility as the other options, and samples from the combined precomputed inventory instead of generating an arbitrary unseen shuffle.
- An incomplete search can still certify a winning path. Keep uncertainty separate from difficulty; if bounds fall entirely inside one bin, it can be categorized at that version of the model. If they cross a threshold, continue analysis or leave the deal unclassified, not falsely exact.
- Training display is independent of solvable-only mode and difficulty: Off (classic experience; no solver feedback), Color only, Percentage only, Both. Default Off. Use a purple-to-yellow gradient (purple high solvability, yellow low/zero). Choose accessible contrast and distinguish uncomputed/unknown with a neutral state rather than yellow. Display a range or approximate percentage for partial estimates and avoid representing unknown as 0%. Do not reveal hidden card identities. Position indicator should update unobtrusively after each committed move and never block play.
- Optional future features: player-requested hints, before-move analysis, post-game decision review, historical solvability charts. Do not build these before the first user test unless needed to validate the solver. The owner will ask users about hints.

## 5. Solvability engine (central research component)

### 5.1 Goal and interpretation

The owner proposes exploring meaningful strategic choices instead of enumerating every move. At each position, automatically perform clearly optimal moves, and branch only where choices remain genuinely ambiguous (competing destinations, mixed-suit stacking, breaking sequences, decisions to deal or use an empty column, etc.). Search recursively through each branch, applying the same automatic-move policy at every node. This collapses many routine permutations and reduces the effective branching factor. It does not guarantee tractability or eliminate exponential growth.

Distinguish:

1. Absolute existence of a winning sequence under the actual deck and rules. A replayable winning sequence proves yes. No solution found within a budget is unknown, not no.
2. A model-based degree of solvability: the probability of reaching a win under a policy that deterministically executes clearly optimal moves and distributes choice probability across remaining meaningful alternatives. Start with equal weights across distinct alternatives, subject to defined cycle handling. This is a measure of forgiveness under the chosen policy, not a calibrated human win rate, nor a simple ratio of raw move sequences.
3. Information available to the player: actual hidden cards and stock can be known to the engine for full-information solving and deal selection. This may reward choices based on hidden knowledge. Player-information analysis (sampling unknown arrangements consistent with observed cards) is a distinct future research direction. In v1 distinguish full-information estimates from player skill and avoid claiming causal move-quality judgments based solely on unrevealed cards. Normal tap-to-move must not use hidden information.

### 5.2 Conservative initial move policy

Start with the smallest defensible automatic-move set; don't prematurely classify all same-suit stacks as forced. Examples and proposed boundaries:

- Required rules effects: reveal newly exposed face-down cards and remove completed suited K-to-A runs. Execute exactly as the actual engine does. These are not strategic choices.
- Canonicalize provably equivalent moves/results, such as indistinguishable copies of a card and genuinely equivalent empty destinations, when future stock assignment is preserved. Independent moves that commute can share analysis when they reach the same exact state. Do not automatically force a move merely because the current legal move list is short if dealing is another legal option.
- A possible initial optional heuristic: join an unbroken suited run onto a unique matching destination as an automatic move only when a conservative predicate passes (e.g., moving the full run, not breaking another run, no competing alternative from/to the involved columns). Treat this as a proposed heuristic, NOT a proof of dominance; start with it disabled if safety cannot be established. Test against an unrestricted reference solver on small positions. Document the reason for every pruning rule. Include a switch to expand or disable heuristic forced moves and compare performance/solutions.
- All remaining strategically ambiguous moves are branches, including partial-run moves, same-rank competing destinations, mixed-suit moves, empty-column use and dealing before other moves when permitted.
- Do not use unsafe heuristic pruning to declare true absolute unsolvability. If heuristics are used, label failure as model-limited/unknown unless exhaustive sound search proves impossibility.

Benchmark the conservative version before broadening. The eventual goal is a compact, configurable classification system that the owner can refine using examples from real play.

### 5.3 Graph, search and probability model

Represent states as a graph, not only a tree. Equivalent positions from different orders of moves should share computations. Hash all relevant exact rule state: tableau column ordering, ranks, suits, face-up statuses, and ordered remaining stock. Avoid unsafe blanket sorting of tableau columns: ordered future stock cards may make superficially symmetric columns non-equivalent. A hash collision must not silently conflate different states; use exact key comparison or verify identity. Solver may use compact rank/suit encoding and ignore indistinguishable physical IDs.

Proposed initial search:

1. Normalize mandatory effects and optionally enabled conservative deterministic moves; detect forced-move loops.
2. Check terminal win/dead end. Enumerate legal strategic moves and collapse equivalent successor states only when sound. Maintain visited/active state sets and a transposition table.
3. Search promising branches first to find a verified winning path, then progressively broaden/deepen to estimate probability. Use heuristic ordering (not proof) based on completed runs, exposed hidden cards, suited runs, usable spaces and other tested features. Prefer bounded iterative search over blocking exhaustive calculation.
4. Track winning, losing and unresolved probability mass under the defined model. When a tree is well defined, at a decision with n equally weighted distinct options, S(state) = sum(S(child))/n, with terminal win = 1 and terminal loss = 0. Forced moves have one successor. Example: four equally weighted terminal paths, three wins and one loss, gives 75%; with unequal-depth branching, multiply conditional branch weights, do not count each terminal equally.
5. Explicitly address reversible moves and cycles before reporting probability. Raw path counts may be infinite. For an initial practical prototype, define a finite decision budget and a documented repetition policy, e.g. treat repeat-on-current-path as an unresolved or model-defined stalled outcome, not proof of absolute loss. Any path-dependent policy requires history/budget in a probability cache key; do not reuse path-dependent values as if unconditional. Alternatively, investigate graph/SCC-based absorbing probabilities after profiling. Distinguish policy loss from proven impossibility. State-existence proofs and probability estimates can have separate caches.
6. For a partial probability calculation, if known winning mass is W and unresolved mass is U, report bounds [W, W+U] for the specified model (provided all weights are correctly accounted for); do not double count convergent states or ignore unresolved loops. Track model version, budget, proof status and bounds. Verify any stored winning move sequence by replaying it through the engine. Compare against exact small fixtures.

Solving a deal for existence and computing a high-precision probability are different computational budgets. Collect performance data by suit count and rule variant (nodes visited, elapsed time, unique states, cache hit rate, proof status and bounds width). No assumption yet that four-suit full-game estimates are practical at interactive speeds. Be prepared to ship with a verified starter library and coarse/partial estimates while the algorithm evolves.

### 5.4 Live, incremental analysis

Use an asynchronous Web Worker with a persistent search frontier/transposition cache. Analyze nearby decisions first, expand while the player thinks, prioritize reachable branches as the player commits moves, and reuse results when the player follows an already analyzed path or undoes. If a player makes a novel move, resume search from that state and reuse applicable exact state results. Attach request/game/state IDs and algorithm/rule versions to messages so stale results are ignored. Reprioritize rather than throwing away all previous work. Yield in bounded time slices, make searches cancellable, cap memory and CPU usage, pause on hidden/inactive pages, and let gameplay remain responsive. Browsers may suspend background processes; resume on return rather than promising generation while the app is closed.

Live updates have higher priority than inventory generation when analysis is displayed. When training is off, focus background resources on preparing future deals. Store only compact valuable results to IndexedDB under a size budget; working graphs can be memory-bound. A precomputed initial score is not a guarantee that all future branches have already been analyzed.

## 6. Precomputed deal library and adaptive local cache

The intended experience is instant access to a deal in the selected difficulty, with background computation replenishing the inventory rather than making players wait at New Game.

- Supply a versioned, bundled starter catalog, produced offline on a PC using the same JavaScript engine/solver. Aim for 2–3 certified deals in each suit-count × difficulty × empty-column-rule category where feasible. This is 18 possible classified categories for 3 suits × 3 difficulty bands × 2 rules. Random draws across the eligible categories and needs no separate cache. Solvable-only is an eligibility filter, not a different generation rule. Quantities are targets, not a promise that all categories can be populated with current thresholds.
- Store each deal's identity and complete configuration, algorithm/model version, probability or bounds, confidence/proof status, classification, verified solution path if available, and optional compact analysis of useful reachable states. Save used deals in game history, separate from unplayed inventory. Store seeds instead of full decks when deterministic regeneration is verified. Avoid accidentally serving duplicate identities on ordinary New Game; explicit restart/replay is allowed.
- Make a single local cache for each suit/rule/difficulty combination. Favor recently used selections. Start with a soft target of 3 ready games per category; provisional maximum 10 (owner suggested 5–10). When a game is selected, consume one unplayed deal and queue enough work to replace it plus one additional game if below the maximum. E.g., from 3 ready, playing one leaves 2; queue two eligible replacements, increasing inventory to 4. Avoid overfilling by accounting for jobs in progress. After the first game, prioritize the latest requested type, then other recently played types, then empty or low inventories. Do not continually fill all unused categories on a phone simply because there is idle time.
- Generate fresh candidate deals asynchronously, evaluate under the applicable rules, classify and add any qualifying candidate to its corresponding inventory. If a candidate falls outside the requested band, it may still replenish another eligible category if under its cap. Do not repeatedly discard useful solutions. Reject duplicates; retain unknown candidates only in a bounded pending-analysis queue. Limit attempts and time budgets on rare bins.
- Catalog games should be reproducible and independently validate any solution certificate. Invalidate or reclassify old scores when the model or cutoffs change; keep prior attempts and their historical model metadata. Rule changes must not accidentally mix inventories with different legality assumptions.
- If a requested inventory is empty, offer a clear status, allow waiting/canceling or explicitly choosing another difficulty. Never silently give an unsuitable or unverified deal when the respective selection requires it. In the MVP before difficulty analysis exists, provide clearly labeled unclassified random deals; do not fabricate percentages or difficulty. Enable difficulty/solvable-only controls only when supported by actual analysis.

## 7. Interaction and interface

### Core board

The tableau is the visual priority. Responsive layout should allocate as much screen width/height as possible to the ten columns. Design mobile first as well as desktop. Portrait and landscape are both required; rotating the device preserves state, selection where practical, and scroll position. Keep card face-down overlap smaller than necessary face-up overlap, adjust spacing dynamically for long columns, and reserve a minimum legible/hittable rank-and-suit region. If space becomes insufficient, provide a sensible scroll/overflow strategy rather than render illegible cards. Respect iOS/Android safe areas. Avoid accidental browser scrolling/zoom while dragging; keep menus independently scrollable. Landscape should maximize card surface and minimize toolbars.

Basic in-game controls: New Game, Restart (can be in menu), Undo, stock/deal and menu/settings; future hints only after user feedback. Compact progress (completed runs, moves) and optional solvability indicator. Avoid unnecessary labels, banners or decorative widgets. Confirm destructive restart/new decisions if current progress exists. Do not prompt for ratings or show advertising.

### Card input

- Unified pointer handling for mouse and touch; support touch tap, mouse click and drag-and-drop. Use pointer capture and a small movement threshold to distinguish drag from tap. Allow dropping onto column surfaces appropriate to the desired card. Dragging should give immediate, clear physical feedback without highlighting legal destinations. Invalid moves return smoothly to origin, without error sound. Do not require double clicks or double taps.
- A tap on a selected card moves that card plus the exposed same-suit descending suffix attached to it to the best available destination. When the intent is the full sequence, default to the longest movable suited sequence. Explicitly tapping/dragging a rank/suit region of an interior card selects exactly that suffix. Differentiate the generic exposed bottom-card tap (proposed full-run default) from deliberate selection of the interior edge; test hit targets with actual users. Do not silently move a larger run when the player explicitly identifies a smaller one. If no valid destination exists, leave it unchanged.
- Rank destinations with a transparent visible-state-only policy. Proposed ordering: same-suit compatible destination first, then mixed-suit descending destination, then an empty column, with secondary preferences (e.g. expose a hidden card or preserve a movable suited run). Final priority ordering is provisional and must be tested; strategy is not the same as the solver's forced-move classification. Normal tap-to-move must not exploit hidden cards or future stock.
- Repeated taps on the just-moved sequence cycle through equally preferred legal alternatives from the original position. Treat cycling as replacing a single committed move, not accumulating moves/undos. Preserve original snapshot and candidate ordering; restore it before choosing the next candidate and recompute automatic consequences. If a later action intervenes, the cycle ends. Avoid revealing unintended hidden information while cycling: the first release may restrict cycling to alternatives that share the same reveal/completion effects, or otherwise define and test a consistent explicit policy. Inform the owner if this creates a usability limitation.
- Animation: fast, visible movement across the screen rather than teleportation; initial suggestion about 120–180 ms for ordinary moves, briefly stagger ten-card stock deals, and keep physical-looking turns and suit removal. Timing is adjustable after user tests. Allow reduced-motion mode; model state and persistence remain independent from animation completion. Guard against rapid input causing inconsistent moves, but never make analysis delay animation.

### Undo as a primary interaction

- A large, isolated Undo button within thumb reach on touch devices. Portrait may use a prominent bottom control; landscape may use a side control without reducing card width unnecessarily. Keep it away from New/Restart/Deal to prevent accidental taps. Prefer a minimum hit target of about 44–48 CSS px and considerably more if space permits.
- Desktop default shortcut Ctrl+Z (and Cmd+Z on macOS if supported); configurable keyboard binding and configurable spare mouse button when browser/OS allows it. Do not interfere with text input/browser shortcuts unnecessarily; report platform limitations on extra mouse buttons. Consider left/right-handed layouts later. Undo works through all legal transaction types. It should interrupt/settle active animations safely and immediately reprioritize solver analysis for the restored state.

## 8. Visual design and customization

Default look: green felt, original classic playing cards, subtle shadows and realistic card movement. The aim is clean, traditional and readable, not a gamified dashboard. Supply at least three appearance options:

1. Classic card faces with traditional rank, suit and pip arrangement and original court-card art; use supplied screenshot only to understand readable proportions, not to clone specific artwork.
2. Large-suit minimalist cards with a prominent central suit symbol, high-contrast large rank and small suit in the exposed corner. Optimize for small screens and distinguish all four suits by shape, not color alone.
3. Dark mode with dark background/interface and an optional dark card-face variant that retains rank/suit legibility.

Separate selectors for card-face design, card-back design and table background (green felt default, dark charcoal, optional muted blue). Let settings persist. Exposed upper card edge must show rank and suit icon reliably even when most of the face is hidden. All card art and backs must be original or appropriately licensed. Respect accessibility contrast, text scaling and reduced motion. Prefer vector-like sharp rendering or appropriately sized local image assets; test different display pixel densities. No exact copies of reference game artwork.

**Nice-to-have customization after the core release:** Users can select local photos for J/Q/K face cards, e.g., children or pets. Support a per-card image or one image per rank across all suits. Keep rank/suit/contrast overlays, crop/reposition preview, restore defaults. Resize/compress locally and store entirely on-device. Consider personal card backs and backgrounds later. No face recognition or cloud upload is necessary.

## 9. Sound design

The owner likes the card movement sound from https://www.free-spider-solitaire.com/ and has saved examples for later reference. The owner does not like its applause after winning. Reference material is for evaluating general character, timing, texture and duration only; do not copy or redistribute another game's sound assets without appropriate rights. Use original recordings of physical cards or licensed audio. The app should be quiet and tactile.

| Event | Sound direction |
|---|---|
| Successful move | Short paper slide and light landing/tap, primary sound |
| Moving suited run | Slightly fuller variation, optional |
| Card flip | Light flick, optional |
| Stock deal | Brief staggered card movement sounds synchronized with dealing |
| Completed run | Gentle sweep, optional |
| Undo | Quiet card movement sound |
| Invalid move, loss, menus | Silence by default |
| Win | No applause; optional subtle original chime, default OFF |

Use a few variations of the card sounds if available; modest variation in gain/pitch is acceptable. No music. Sound settings: master toggle, volume, separate optional victory sound toggle. Unlock audio on real user interaction to accommodate mobile policies. Cache/decode local audio and use Web Audio or suitable simple playback; sounds trigger from actual UI actions only, never hypothetical solver moves. Do not make sound playback a gameplay dependency. Saved user audio settings persist.

## 10. Statistics and privacy

Statistics are separate from conventional points scoring. Do not invent a single aggregate points system just to reward speed or engagement. Track games played/won, win rate, completion status, moves, undos, active play time (pause while inactive), restart count, suit count, initial difficulty/solvability and model version, hints/assistance if implemented and training options used. Preserve original deal seed and compact move history to support replay and future research. Define completed attempt vs. abandoned attempt and avoid misleading denominator choices (e.g. display completed-game win rate and abandoned count separately or clearly label all-attempt win rate). Future training research could evaluate estimated change in solvability at decision points; do not present such data as validated player skill. Do not retroactively alter historical score data without retaining prior model version.

Performance menu filters: all or one/two/four suits, random/all or a specific difficulty, assistance mode when relevant. Show totals and win rate, average moves/time on wins, undo use and optional historical charts. Include date range later if requested. No intrusive feedback or dashboards occupying board space. Keep game history local; allow a clear/reset option with confirmation and export/import backups. No data sharing or remote telemetry by default.

## 11. Implementation sequence and acceptance tests

### Phase A — Playable local MVP (start here)

Create a source repository with documented local launch/test commands and deployable static output. Implement seeded game engine and tests; original functional card set, responsive board, all three suit variants, empty-column toggle, tap/drag moves, stock, automatic reveals/completion, transactions/undo, restart, one active saved game. Implement new-game flow with honest unclassified/random deals, controls and local persistence. No fabricated solver results. Test using deterministic small constructed fixtures and normal full deals. Deliver a runnable build before attempting a sophisticated solver. Prototype solver performance early against the engine if it affects state representation, but don't make it a gate for Phase A.

### Phase B — PWA and interaction polish

Complete install/offline mechanisms, cross-platform verification, card overlap and touch targeting, cycle alternatives, keyboard/mouse shortcuts, undo placement and animation. Add appearance choices and simple original/authorized sounds. Ensure imported or generated assets are retained offline and new deployments do not destroy saves. Validate with users on iOS, Android and PC. Can be iterated in parallel with the solver later.

### Phase C — Solver prototype and precomputation

Implement unrestricted reference search for tiny fixtures, conservative compressed search and worker interfaces, proof replay, state graph/transposition cache, numerical uncertainty, budgeted progressive exploration and instrumentation. Test conservative vs. expanded heuristics and profile representative one-, two-, and four-suit deals. Document probability/cycle model before publishing scores. Add starter-catalog generation CLI and verify all certified winning paths. Start with fixed difficulty cutoffs; report distribution and adjust only with owner approval.

### Phase D — Integrated analytical experience

Enable solvable-only, difficulty and Random selection against actual catalogs; initialize inventory, refill adaptively and cap resource use. Add persistent background live analysis and training display modes using actual scores/ranges/unknowns. Ensure game is never blocked by solver. Implement performance menu and filters, full history persistence and backup/export/import. Complete testing and distribute link/install instructions to the group. Seek user feedback before adding hints, advanced review, personal face-card photos or new training modes.

### Acceptance checks (minimum)

- Every deal has correct 104 cards/rank/suit multiplicities, tableau/stock sizes; same seed/version/rules reproduce board and stock exactly. Validate all legal and illegal move cases (mixed suits, partial suffix, empty pile, hidden cards, deal rules). Eight runs wins; automatic reveals, completion chains, stock and scoring counters are correct. Moving whole/partial sequences and undo restore exact state byte-for-byte or equivalent serialized content including hidden cards, stock and completed runs.
- Mouse/keyboard/touch play works on the target devices; orientation changes do not reload or corrupt game; card ranks and suits remain legible and touch selection is accurate. Isolated Undo usable with a thumb. Cycle alternatives with correct history. Animations never create extra moves. Test rapid taps, drag cancellation, input during animation, undo around deals and runs, keyboard rebind, mute and volume, reduced motion. Test real device installation and offline launch after initial load, reload and app updates. Verify save resume, one active game, exact restart, and historical replay/export/import. Test local storage quota failure graceful handling.
- Solver uses same engine; never returns an invalid winning path. Small positions with known solvable, impossible, convergent/reversible/cyclic cases must distinguish proof from budget failure. Test branch weight arithmetic, incomplete bounds, repeated states, hidden/stock distinctions, rule-version segregation, cancellation and stale results. A policy limitation must not certify absolute loss. Compare against small unrestricted search for false pruning. Measure performance; prioritize responsive UI over search speed and avoid battery-heavy background loop.
- Cache eligibility and thresholds consistent; Random uses any eligible precomputed deal; never mislabels unknown as solved. Refill consumed categories, grow to cap, deprioritize idle categories, prevent duplicates and handle empty/rare bins honestly. Initial catalog proof validation succeeds. Colors/percentages/off work independently of deal filter; unknown distinct from zero; no hidden-card cheating in normal tap control. No network required for local play or background solver after install.
- Statistics count all game outcomes consistently; filters use saved settings rather than currently selected settings. No accounts, telemetry, ads, or personal images transmitted. All assets original or licensed; source and deployment instructions clear.

## 12. Explicitly open decisions

- Empirical solver feasibility, safe automatic move predicates, branch weighting/repetition convention, exact search budgets and initial thresholds after real data. The owner specifically requests a minimum forced-move definition initially and expanding only if performance justifies it.
- Exact initial default suit mode and difficulty, optional inclusion of unverified/unsolvable deals when filter off, and interface when a rare difficulty inventory is empty.
- Fine-grained touch sequence selection, cycling across different reveal outcomes, visible-state auto-tap ranking and preferred control positioning on actual devices.
- Hints deferred until users try the initial version; optional post-game analysis, player-information estimates, and photo customization are later features. Determine sound asset licensing/sourcing separately.
- Whether public GitHub source is acceptable; default to Pages only if so. No need for a backend or account integration now.

## 13. Suggested instruction for the next coding assistant

Read this document as the product brief. Begin with Phase A: build and test the independent deterministic JavaScript engine and original responsive Spider Solitaire UI, with all three suit configurations, empty-column dealing toggle, unlimited undo, restart, one active saved game, and clear module boundaries for the worker, local cache and solver. Provide a runnable project with clear instructions to run, test and eventually deploy to GitHub Pages. Implement unclassified deals first, no fake difficulty or solvability metrics. Make conservative design defaults explicit and ask about consequential unresolved choices only when they block progress. Then develop the analytical subsystem against the same engine, measure and report performance, and proceed to the later phases. Preserve our local-only, calm, noncommercial philosophy throughout.
