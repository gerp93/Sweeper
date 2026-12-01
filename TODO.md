# TODO

This app's own backlog of future features and fixes — not a KVG_Standards
compliance checklist (see [KVG_Standards](https://github.com/gerp93/KVG_Standards)
and this repo's `REPO_SCOPE.md` entry for that). Just what's not built yet.

## Features

- Automated import: offer the recurring-bill match prompt for transactions SimpleFIN imported (the CSV import asks; the automatic one skips it).
- Automated import: check a real SimpleFIN sync against a CSV export of the same days (descriptions may differ from the portal export, which would create new accounts instead of matching aliases).

- Server: passkey sign-in (Face ID, Windows Hello) as well as the password. FileShuttle's passkeys approve a worker's access and are not a web sign-in, so there is nothing to reuse; this needs a registration and sign-in flow of its own.
- Server: opt in to the Holocron's automatic install of new releases (`release-holocron-manifest.yml`, health URL `http://127.0.0.1:8770/healthz`, field `server_version`, snapshot path `/var/lib/sweeper-server`) once the owner has installed it by hand and added it to the box's updater config.
- Server: an arm64 package (a Raspberry Pi); the shared node-deb workflow is amd64 only.

## Fixes

-
