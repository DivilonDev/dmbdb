# DUMB frontend project continuity

Last reviewed: 2026-12-21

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

Code is pushed to `divicioso/dmbdb:dev` as `a6a5b60` on 2026-12-21 and deployed
to the DUMB WSL image. It lazy-loads heavy dashboard widgets, switches to
compact service rows with logo/state/control links, hides dashboard/sidebar
extras, stops dashboard update polling, closes Split View, and retains the
30-second status cadence and reduced-effects CSS. The Node 24 production build
passed. The new image is healthy and direct requests to `/` and `/process-map`
return HTTP 200. Service updates can take up to 30 seconds. Rendered toggle,
reload persistence, and browser traffic review remain open; the browser is not
available for interaction in this Work session.

### Remaining UI requests — open, verify individually

- Bring every remaining menu/page into the redesigned DUMB visual system.
- Give service cards distinctive service-related animation/backgrounds and use
  each service's authentic creator-provided logo/icon where available.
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

### Live Map parity across fork branches · in progress

- Port the already merged fork-main map display/freshness, Cosmic Observatory
  visuals and aggregate dependency-graph path (fork PRs #10, #26 and #27) onto
  current dev without replacing its upstream integrations or health/startup
  previews. Only 404/405 selects the older per-service route; retain minimal
  mode, exact service controls, and embedded-route isolation.
- Local Node 24 map/proxy checks (17) and production build with pinned pnpm
  10.11.0, plus built artwork checks (15), passed. The source fixture compiled,
  but the local browser executable is unavailable; hosted source/built browser
  checks and rendered review remain pending. No runtime deployment.

### Setup parity across fork branches · in progress

- Restore fork-main review exclusion for explicitly not-applicable optional
  actions (#15), 24-hour account-scoped setup-tip snooze (#18), and exact
  saved-run inventory comparison with an explicit read-only task recheck (#20)
  on dev. Preserve guided, batch, shared-directory and lifecycle behavior;
  inventory equality never proves completion or starts a service.
- Focused review, tips, inventory, arrangement, batch, checklist, preference,
  guidance and walkthrough units pass (96). Browser fixture syntax and bundle
  compile checks are local evidence only; full hosted browser verification and
  rendered review remain pending. No runtime deployment.

### External Arr dashboard parity across fork branches · in progress

- Port the existing fork-main external connection status and local record
  disconnect controls (#13/#14), not the broader owner feature (#465).
  DUMB's cached, sanitized snapshots stay separate from local service counts;
  the confirmed disconnect removes only DUMB's record. Exact permitted paths
  retain embedded-route isolation. Minimal mode does not mount or poll the panel.
- Revoke displayed snapshots on authorization denial and invalidate responses
  after panel unmount. Focused store and routing tests (21) passed, and the
  browser fixture compiled locally without a browser run. Hosted browser,
  production build, rendered review and dashboard documentation are pending.

### Fork synchronization · in progress

- Reconcile fork dev at d962029 with upstream dev at a5d24e7, preserving the
  setup, map and request-sharing work. Keep the upstream reviewed sign-in
  flow, authenticated status view and revisioned connection management.
- In the full dashboard, prefer `external_arr_status`. Only the explicit
  `external_arr_registry_status` flag permits the alternate read-only snapshot
  when the current protocol is absent or disabled. It uses the same fixed
  backend endpoint with a separate projection. Never retry by changing
  protocols or forward a legacy disconnect. Check both flags, missing flags,
  signed-out sessions and minimal mode before shipping.
- Verify Firefox and Chromium in both browser suites, including backup
  storage support withdrawal and minimal dashboard mode. Separate map
  changes remain on dedicated branches. No deployment is part of this sync.
