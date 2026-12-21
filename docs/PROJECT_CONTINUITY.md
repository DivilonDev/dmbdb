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
only from reported edges. Visual review is still pending; the actual local
browser is unavailable in this Work session. WSL deployment has not been
verified: a read-only `wsl -d Ubuntu` Docker query timed out without returning
container state, and no WSL container was changed.

### Minimal mode for low-resource machines — open

- The sidebar toggle must visibly activate a genuinely lighter UI for Raspberry
  Pi and modest computers, not merely change its switch.
- Make the status stream use the lower polling rate and omit expensive health
  probes immediately when toggled; apply options even when a WebSocket already
  exists. Reduce decorative animation, blur, shadows, and unnecessary refreshes.
- Keep service states, controls, errors, focus visibility, and readable labels.
  The map should use a low-cost presentation and avoid bulk relationship calls
  unless requested or manually refreshed.
- Verify both directions of the toggle, persistence across navigation/reload,
  and the visible/traffic effect before marking this complete.

Implementation pushed to `divicioso/dmbdb:dev` as `d14e5b7` on 2026-12-21:
the existing 30-second/no-health status configuration now replaces an
already-open WebSocket; REST fallback follows the slower cadence; the shell
reduces motion and card artwork; the map defaults to a compact service list and
does not request the dependency graph until explicitly asked. Build succeeded
using the project's Node 24 runtime and Mermaid 13. Runtime and rendered
verification remain open; service-state updates can take up to 30 seconds in
this mode. WSL deployment is unverified because the read-only WSL query timed
out before returning container state.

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
- Frontend fork `divicioso/dmbdb:dev` and the DUMB WSL image were aligned to
  frontend commit `606353a98ffe6fb4779af10208743ed526019b8b`.
- After deployment, DUMB container health was `healthy`, the dashboard and
  checklist route returned HTTP 200 on port 3005, and port 3305 had no listener.
- The saved frontend selector in `/config/dumb_config.json` matched the image
  commit. These checks do not replace a visual review of the open browser tab.

## Resume protocol

1. Read the newest user message and this record before selecting the next task.
2. Keep parallel work bounded to non-overlapping files and review agent changes.
3. Before delivery, reconcile this list against the work completed and update
   only items supported by direct evidence.
4. For visual work, inspect the actual rendered result when browser policy and
   tools allow it; if blocked, report the exact limitation and do not claim a
   visual pass.
