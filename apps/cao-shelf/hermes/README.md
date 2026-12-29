# CAO Shelf for Hermes

CLI Agent Orchestrator (CAO) runs coding-agent CLIs in terminals and lets them hand work to
each other. The CAO Shelf is a plugin for the Hermes desktop app. It shows every CAO
session as a card, sorted into tiers (**Needs you**, **Live**, **Parked**, **Stale**). It has
controls to ask a conductor, answer a waiting terminal, start a session and stop a session.

The page shows and drives CAO as the Kiro Crew CAO Shelf page does, with the same words and
layout: the tier tags, the conductor line and helper chips, the terminals table under the
session name, the Ask form, the answer box, the error and orphan notes, the CAO and backend
banners and empty states, the Start dialog (Profile, Provider, Working directory, First
message, Session name, Model) and the Stop and Clean up stale dialogs. It reuses the shared
logic and stylesheet in `../shelf-core/ui/`. The stylesheet's colour tokens are renamed to
`--cs-*` and read from the Hermes theme (`ui/src/styles.ts`), so the Hermes kit's own tokens
inside the page are left as they are.

Kept from the Hermes page: the **NEEDS YOU: *N*** count in the title (the Hermes sidebar has
no badge for a plugin item), the CAO address and version line, a new read of a waiting prompt
every 10 seconds, the **Sends at once:** label on suggested answers and the typed answer
next to them.

Right before each Start the page asks `/profiles/{name}/start-timeout` with the dialog's
`idempotency_key`; the backend answers CAO's own allowance for that profile plus 15 s (445 s at
CAO's default `provider_init_timeout`) and its Start with that key waits exactly that. The page
waits 15 s longer, through the host's per-request `timeoutMs`, so it never gives up first. When
the lookup fails, the Start is not sent and the error shows in the Start dialog. Every other
request keeps the Hermes default of 30 s.

The backend turns on the shared backend's host options (`HostOptions` in
`../shelf-core/cao_shelf/actions.py`, set in `dashboard/plugin_api.py`): that long Start wait
with `still_starting`, a reason for each refused Start, prompts read from the rendered screen
(`mode=screen`) with Claude Code numbered menus as quick answers, a connect timeout counted as
nothing sent, and shelf revisions numbered from the clock so a restart never reuses one. The
Kiro Crew CAO Shelf leaves them off and keeps its own behaviour.

This version does not have remote control (no chat, no relay routes). It does not read CAO
output into a chat.

For install, configuration, a guided tour, troubleshooting and removal, see the
[comprehensive documentation](../../../examples/ui/apps/cao-shelf/hermes/README.md) in
the example folder.

## Version

`plugin.yaml` carries the version (0.1.0).

## Files

| Path | Contents |
|------|----------|
| `plugin.yaml` | Plugin manifest (name, version, description) |
| `dashboard/manifest.json` | Dashboard plugin metadata (tab path, entry point, API file) |
| `dashboard/plugin_api.py` | FastAPI routes. Imports `cao_shelf` from `../shelf-core/`. |
| `desktop/plugin.js` | The page. **Build output** from `ui/src/`. Do not edit by hand. |
| `ui/` | TSX sources, Vite build config, vitest unit tests, build scripts |
| `tests/` | Route tests, plugin-loader isolation test and page tests (jsdom) |

## Build the page

Prerequisites: Node 20.19+ or 22.12+ (Vite requires it), and `python3` (the build
writes the inputs hash).

```bash
cd apps/cao-shelf/hermes/ui
npm ci
npm run build          # writes ../desktop/plugin.js and ../desktop/.inputs-sha256
npm run check:bundle   # size limit, import allowlist, no injection sinks
```

The build imports shared modules from `shelf-core/ui/` through the `shelf-core-ui`
alias. `desktop/plugin.js` is committed. Rebuild it after every source change and
commit the result.

## Develop and test

Type check, lint and run the vitest unit tests:

```bash
cd apps/cao-shelf/hermes/ui
npm run typecheck
npm run lint
npm run test:coverage   # coverage floors in vitest.config.ts
```

From the repository root, run the Hermes route tests:

```bash
uv run pytest -c pyproject.toml apps/cao-shelf/hermes/tests --ignore=apps/cao-shelf/hermes/tests/page -o addopts= -p no:cacheprovider -q
```

The tests do not use your `cao-server`. You can leave it running. They point the plugin at
a closed port on `127.0.0.1`. The shelf test checks that the response says CAO is
unreachable and that the session list is empty.

Run the shared backend tests:

```bash
uv run pytest -c pyproject.toml apps/cao-shelf/shelf-core/tests -o addopts= -p no:cacheprovider -q
```

Run the page tests (Node 20.6+):

```bash
cd apps/cao-shelf/hermes/tests/page
npm ci
npm test
```

Check that the committed bundle matches the sources (drift check). The check runs the Kiro Crew
hasher with this page's stamp file: the committed inputs hash must be current, and a rebuild must
leave `desktop/` unchanged:

```bash
make -C apps/cao-shelf/hermes bundle-drift
```

The page tests render `desktop/plugin.js` in jsdom, with the React version of the Hermes
desktop app, against a scripted plugin API. They need Node.js 20.6 or later.

CI runs the route tests in the **CAO Shelf apps** job on Python 3.12. The coverage floor is
94% (line and branch coverage combined). CI runs the tests again without the floor on
Python 3.11.
The **Hermes CAO Shelf page** job runs the full build pipeline (type check, lint, unit
tests, build, bundle guard, drift check) and then the page tests when the page, its
sources or its tests change.
