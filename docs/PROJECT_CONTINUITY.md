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

### Resource protection status in Settings · in progress

- DUMB fork PR #50 merged to `dev` as `21ba0515bafbe0d64c590943a41cf26c5388aeaa`;
  post-merge Python 3.11/3.12 and security CI passed. It adds the read-only
  `GET /metrics/resource-protection` snapshot.
- dmbdb branch `codex/resource-protection-status-ui-20261224` adds a lazy,
  read-only status panel under Settings. It distinguishes resource pressure,
  sample provenance, safeguards eligible for new work, and configured
  thresholds; it does not claim that a job is currently deferred or expose
  controls that change backend policy. The Settings workspace index and search
  register the section. Older backends receive a 404-specific explanation;
  other failures remain retryable errors.
- `/api/metrics/resource-protection` must remain an explicit DUMB API proxy
  route so embedded service routing cannot capture it. A focused routing
  regression test is part of this branch.
- Verification is still open. The required `dmbdb_dev` container is not
  available because the Docker Desktop engine pipe is absent, and the host has
  Node 26 while this repository requires Node 24. Do not run frontend tests or
  builds on the unsupported host runtime. Review focused Node 24 and browser
  CI, update user-facing DUMB_docs with the responsible docs owner, and do a
  rendered review before claiming visual completion. No deployment was done.
