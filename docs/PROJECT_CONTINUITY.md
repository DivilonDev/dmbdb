# DUMB frontend project continuity

Last reviewed: 2026-12-24

Read this file when resuming work. Preserve every open item, append new explicit
requests before changing scope, and change an item to `verified` only when its
acceptance evidence exists. Keep code, fork, WSL deployment, and visual review
states separate.

## Open user requests

### Live service map — in progress

- Inspect and use the video reference at
  `C:\Users\jhon_\CrossDevice\Galaxy Z Fold7 (2)\storage\DCIM\Screen recordings\Screen_Recording_20261216_160026_Instagram.mp4`.
- Make the map visually striking and animated while showing the real services,
  workflows, and directional connections clearly. Group real relationships by
  workflow, expose the source/reason for each connection, keep readable labels,
  and preserve service selection/details, state colors, search, responsive
  behavior, reduced-motion support, metrics, and the event timeline.
- The reference's memorable elements are a luminous flowing central bridge,
  curved directed links, node labels/status, compact health/traffic metrics,
  selected-node detail, and a lower event timeline. Adapt its energy to DUMB;
  do not imply a workflow where the API has not reported a relationship.

Implementation pushed to `divicioso/dmbdb:dev` as `d14e5b7` on 2026-12-21:
the page now uses the animated DUMB bridge in its header, keeps provider →
consumer direction, retains DUMB's dependency signals per edge, highlights
links around the selected service, and shows connected service groups computed
only from reported edges. The updated frontend is deployed in WSL at commit
`a6a5b60`; direct HTTP checks for the dashboard and map return 200. Visual
review is still pending because local browser interaction is unavailable in
this Work session.

Current `main` contains the full system map from PR #9 and the accessible
map/list and freshness work from PR #10. Chromium browser fixtures cover
hover/focus previews for nodes and directed connections, connection reasons,
and click-through to service controls (`tests/browser/processMap.test.mjs`).
The code gives runtime, configured, and optional links distinct animated
color traces and disables directional motion under reduced-motion settings.
These are code and fixture results; a live visual review of the deployed map
remains open.

### Family-map visual direction — 2026-12-24 follow-up

- The user confirmed the original family-map structure from
  `I-am-PUID-0/dmbdb:dev` at `9f7458425e4c6e64856032e05688ade4840e0787`, then
  selected concept 10, Cosmic Observatory (cobalt/cyan), from the ten-design
  preview. Preserve the service-family groups around the DUMB core.
- Local implementation is in worktree
  `C:\Users\jhon_\Documents\Codex\dmbdb-map-family-restore-20261224`, branch
  `codex/restore-live-map-families-20261224`, based on fork `main` at
  `45a7d0d46b4d17aef6cd55ce445fa8835906aa8c`. It adds the cobalt/cyan cosmic
  treatment, restrained live route/orbit motion, reduced-motion handling, and
  accessible connection previews showing DUMB-reported signals, endpoint
  states, and graph snapshot time. The tooltip explicitly says endpoint state
  is not a traffic probe. No extra polling was added.
- Local Chromium map suite: 17/17 passed after the change, including the
  connection tooltip and `aria-describedby` coverage. `git diff --check`
  passed. `pnpm test:log-parsers` passed 963 tests, with 1 skipped. The
  production build passed on Node 24.15.0 and pnpm 10.11.0. The embedded
  browser suite ran 728 tests: 592 passed, 130 were skipped, and 6 could not
  start because Windows PATH did not include `openssl`. With Git's OpenSSL
  directory temporarily added to PATH, the affected InfiniDysk proxy file
  passed 6/6 runnable tests (6 opt-in tests skipped); the complete suite was
  not rerun with that environment adjustment. Rendered fixture screenshots
  were inspected locally. No deployment or publication has happened yet.
- Fork issue #25 tracks the map follow-up. Next: check the latest target head
  and overlapping fork changes, commit the focused implementation, and open a
  PR to the user's chosen dmbdb target branch. Keep visual implementation,
  GitHub checks, and deployment sign-off separate.

### Minimal mode for low-resource machines — in progress

- The sidebar toggle must visibly activate a genuinely lighter UI for Raspberry
  Pi and modest computers, not merely change its switch. The user repeated this
  request on 2026-12-21 after the toggle appeared to do nothing.
- Make the status stream use the lower polling rate and omit expensive health
  probes immediately when toggled; apply options even when a WebSocket already
  exists. Reduce decorative animation, blur, shadows, and unnecessary refreshes.
- On the dashboard, replace full service cards with compact rows showing each
  enabled service's logo, state, and a link to its controls. Hide the bridge
  artwork, telemetry, setup panel, expanded health overview, update toolbar,
  sidebar tools, filters, and command palette while preserving service access.
  Unmount Split View so a second frontend runtime cannot keep running.
- Keep service states, controls, errors, focus visibility, and readable labels.
  The map should use a low-cost presentation and avoid bulk relationship calls
  unless requested or manually refreshed.
- Verify both directions of the toggle, persistence across navigation/reload,
  and the visible/traffic effect before marking this complete.
- After the stack and browser are free, record a short live GIF from the
  currently deployed UI showing the mode being enabled and remaining active.
  Link it to the user; a static screenshot does not satisfy this request.

Code is pushed to `divicioso/dmbdb:dev` as `a6a5b60` on 2026-12-21 and deployed
to the DUMB WSL image. It lazy-loads heavy dashboard widgets, switches to
compact service rows with logo/state/control links, hides dashboard/sidebar
extras, stops dashboard update polling, closes Split View, and retains the
30-second status cadence and reduced-effects CSS. The Node 24 production build
passed. The new image is healthy and direct requests to `/` and `/process-map`
return HTTP 200. Service updates can take up to 30 seconds. Rendered toggle,
reload persistence, and browser traffic review remain open; the browser is not
available for interaction in this Work session.

PR #19 (`8fa44c5`, merged to `main`) adds regression coverage for switching the
status stream between 2-second health-check polling and 30-second polling
without health checks, and for closing the previous socket on each change.
Node 24 CI passed. This verifies the stream contract; the visible toggle,
reload persistence, live traffic effect, and requested GIF still need a live
UI review.

### Remaining UI requests — open, verify individually

- Bring every remaining menu/page into the redesigned DUMB visual system.
- Per-service card motifs and local brand icons were delivered in dev PRs #5
  and #6 and included in main through PR #13. Verify their appearance in the
  live UI; fixture/code delivery is not visual sign-off.
- Place the bridge mark at the bottom right of the login screen and ensure
  floating UI does not cover the bridge logo elsewhere.
- Produce a short demo GIF of the finished interface and link it to the user.

### Checklist and whole-stack setup — open

- Make checklist status derive from observable current setup, so completed work
  does not remain pending; do not mark tasks complete without evidence.
- Continue the authorized DUMB/services audit and complete required plus
  applicable optional setup tasks, refreshing current counts before acting.
  Inspect service configuration and workflow gaps, including import lists,
  sources/scrapers, dependencies, and end-to-end integrations.

Saved checklist synchronization is now delivered in PR #20 (squash
`b7dbb1683db5e00332706a30a7f0453ddfafdcb9`, merged to `main` on 2026-12-24).
It compares selected managed service identities with `/api/process/processes`,
shows changed/unknown historical state, and uses the backend's read-only
`/recheck` response as the only source for task status changes. It never
infers task completion from service health or counts. Node 24 and the built
Chromium/Firefox browser gate passed. No deployment was performed. The wider
service audit and safe-step automation remain open. This sync is read-only and
does not start services or apply settings; approved setup actions remain
separate from status detection.

### Anti-blocking pressure visibility — open; backend contract pending

- Add a read-only UI panel that shows the reported pressure state, the
  provenance of each signal, and work the backend has deferred.
- Keep production running: the panel must not pause, stop, cancel or restart
  services or deferred work.
- The backend has not published the contract for these signals and tasks.
  Do not invent endpoint or payload fields or implement against inferred data.
  Resume UI work after the backend contract is available and reviewed.
- This entry records the request only; it has no implementation or deployment
  evidence.

## Verified recent delivery

- Update popup removed; the sidebar Updates action opens an in-page dashboard
  panel instead of a fixed overlay.
- Frontend fork `divicioso/dmbdb:dev` and the current DUMB WSL image use frontend
  commit `a6a5b60a01ecd188f1766ed3321e87b8c437731b`.
- Current WSL Ubuntu container `DUMB` is running with health `healthy`, restart
  count 0, and a Node frontend listening on `0.0.0.0:3005`. Windows
  `Invoke-WebRequest` returned HTTP 200 for `http://127.0.0.1:3005/` and
  `/process-map`; the saved frontend selector matches `a6a5b60`.
- With `network_mode: host`, an empty `docker inspect .NetworkSettings.Ports`
  is expected. The container health check can become healthy before frontend
  startup completes, so readiness should also check the frontend listener and
  API's running-process state after startup.
- The actual local browser still has no visual/interaction review evidence;
  HTTP status and build output are not a rendered review.

## Live map inspection and navigation

- Verified in a local Chromium fixture — Preview services and their connections on hover or focus.
  Open configured services directly on click, preserve inspection on touch
  and keyboard, and distinguish link types and direction visually.
  Reviewed rendered node and link previews and ran the map, list and dependency
  interaction tests. No production deployment.

## Guided setup

- Verified with fixture data — Surface actionable, dismissible tips based on actual setup
  progress. Help users complete the wizard and automate eligible steps while
  respecting saved settings, approvals and service-specific requirements.
  Chromium and Firefox covered the batch, stopping after failure, changed
  revisions, queue cancellation, instance guidance and preflight recovery.
  Chromium covered hiding and restoring tips across accounts. No customer
  configuration was changed. Batch execution requires a reviewed list,
  excludes actions requiring individual approval and checks results in order.

Tip snooze is also delivered: PR #18 (`2f759079df3a6b192d2dbe3a0ee80bdea0762ee3`,
merged to `main`) adds the account-scoped 24-hour snooze, expiry/reappearance,
and preserves hide, turn-off and restore behavior. Node 24, JavaScript/TypeScript,
and browser CI passed. Live account verification and deployment remain separate.

## Resume protocol

1. Read the newest user message and this record before selecting the next task.
2. Keep parallel work bounded to non-overlapping files and review agent changes.
3. Before delivery, reconcile this list against the work completed and update
   only items supported by direct evidence.
4. For visual work, inspect the actual rendered result when browser policy and
   tools allow it; if blocked, report the exact limitation and do not claim a
   visual pass.

### Guided setup follow-up · 2026-12-23

- Offer per-service recommendations for manual actions and additional checks, using catalog keys only. Keep failures, restarts, prerequisite issues and permission gates ahead of general advice.
- Let operators prepare repeated path checks from one local directory. Keep an individual empty draft per selected app and require separate preview and approval. Never transfer an authorization, sample file or private value.
- Keep runtime verification and deployment separate from unit and browser fixture results.
- Backend `execution: not_applicable` is resolved in the initial setup review;
  later re-enabled `planned` or `waiting_input` actions remain pending. PR #15
  (`fc3475b2931c9b1f539b81d372911a0ebf6bf923`) merged this behavior, with its
  focused Node 24 setup review, checklist and walkthrough tests passing 20/20.
- PR #20 reconciles saved checklist status against current selected services,
  but does not apply or start services. Per-service recommendations and
  repeated path checks still need implementation and review.

### Setup tip snooze · merged and CI verified

- Add a per-tip 24-hour snooze stored in the account-scoped browser preference
  using the existing opaque per-run token. Expired tips should reappear while
  the page is open or when the user returns; hide, turn-off and restore remain
  available.
- PR #18 is merged to `main`; Node 24 and browser CI passed. The focused Node
  test had passed 4/4 before merge. No deployment was performed.

### External Arr health summary · code verified; deployment open

- Display the bounded, read-only Arr health summary returned by current DUMB
  backends while retaining a clear fallback for older backends without it.
- Keep Arr health distinct from connection status and keep the API's capped
  issue summary and last health check readable in each external service card.
- Store normalization, old-backend fallback, issue counts, healthy state, and
  capped summaries are covered by the existing Chromium/Firefox browser fixture
  (14/14 passed). Node 24 production build and the built asset branding test
  passed.
- The full `pnpm verify` was attempted but exited before its build because the
  repository-wide browser suite hit unrelated Firefox timeouts on this host.
  DUMB WSL deployment and live Arr verification remain open.

## Fork synchronization · 2026-12-30

- The latest checked refs were DivilonDev/dmbdb `dev` `48dc19e` and
  `main` `9c4d45f`; owner `I-am-PUID-0/dmbdb:dev` was `3702c20`. The fork's
  `dev` already contained the owner `dev` history (0 commits behind) but did
  not contain 36 fork-main commits. A dedicated local merge combines fork
  `main` into fork `dev` while retaining `dev`-only work. Conflicts are being
  reviewed individually; this is not a deployment or an upstream push.
- The latest checked refs were DivilonDev/DUMB `dev` `72454f3` and owner
  `I-am-PUID-0/DUMB:dev` `cae0c42` (fork 172 ahead and 36 behind). A separate
  DUMB synchronization worktree is reserved by another lane. Preserve it and
  its staged merge; do not reset, rebase or publish it without its owner.
- DUMB full hooks and verification, and dmbdb `pnpm hooks:check` plus
  `pnpm verify`, remain required before any fork PR. Runtime deployment and
  live service checks are separate. WSL is stopped; backup consistency is
  unknown, so do not start the stack until the runtime owner verifies the
  recovery point and coordinates the operation.

## Fork integration request — 2027-01-01 (in progress)

- David requested advancing work in the own forks while upstream review is pending. This isolated branch integrates the already approved dashboard inventory polling contribution from upstream PR #364 and its focused local session-loading correction, preserving the fork-specific external Arr contracts.
- Scope: recurring inventory reads pause when hidden, resume without overlap, and clear current-session controls independently of obsolete requests. Existing explicit actions, setup and deployment remain unchanged.
- Base: own dev 2b976509f69442e97974fcd23c66b305252da5ca. Source commits 7fb9c20228929ee6d3b7aa2206f3c7ea95680920 and 8abbd2da9c7f8eab4cecfe1d2824e8844e75d9a7. Local integration only pending exact-tree verification; no upstream update or deployment.
