# Version bump

Auto Release (`.github/workflows/auto-release.yml`) always does at least a
patch bump on every push to `main` — it doesn't care what changed. So to
force a release with no real code change (e.g. to pick up an updated
KVG_Standards reusable workflow), edit this file instead of pushing an
empty commit. Add a one-line entry below with the date and why, so the
commit shows a real diff instead of nothing.

- 2026-08-07 — created this file
- 2026-12-03 — release to prove the Holocron deploy end to end through the fixed KVG_Standards deploy-holocron.yml (the first deploy installed 1.1.9 but its health check hit a bug, KVG_Standards#50)
