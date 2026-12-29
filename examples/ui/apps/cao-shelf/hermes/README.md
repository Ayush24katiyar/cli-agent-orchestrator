# CAO Shelf for Hermes

CLI Agent Orchestrator (CAO) runs coding-agent CLIs in terminals and lets them hand work to
each other. The CAO Shelf is a plugin for the Hermes desktop app. It adds a sidebar page that shows every CAO session as a card, sorted into tiers (**Needs
you**, **Live**, **Parked**, **Stale**). It has controls to ask a conductor, answer a
waiting terminal, start a session and stop a session.

This plugin uses the same backend as the
[Kiro Crew CAO Shelf](../../../../../apps/cao-shelf/kiro-crew/README.md). It does not keep
a second copy of that backend. The file `dashboard/plugin_api.py` imports the package
`cao_shelf` from [`apps/cao-shelf/shelf-core`](../../../../../apps/cao-shelf/shelf-core/README.md).
This document is the full reference: install, configure, use, troubleshoot and remove.

## Requirements

1. Install CAO and Hermes on the same computer.
2. Start `cao-server` on `http://127.0.0.1:9889`. Leave CAO authentication off. Off is the CAO default.
3. Keep this repository checkout. Do not copy only the plugin folder. The plugin loads the
   shared backend package from the sibling folder `shelf-core/`.
4. Use macOS or Linux. CAO needs tmux or herdr.

## Architecture

The plugin has two halves: a Python backend (`dashboard/plugin_api.py`) and a page
(`desktop/plugin.js`). The Hermes server mounts the Python routes at
`/api/plugins/cao-shelf/`.

```
 Hermes desktop app
   │
   └── plugin.js (page, built from apps/cao-shelf/hermes/ui)
          │
          └── pluginCtx.rest(/api/plugins/cao-shelf/*) ──► Hermes server
                                                    │
                                                    │  auth_middleware checks session token
                                                    │
                                                    └──► plugin_api.py (FastAPI routes)
                                                              │
                                                              └── cao_shelf package ──► cao-server
                                                                  (shelf-core)          (127.0.0.1:9889)
```

**One action end to end (Answer):**

1. The user types a response on a card and clicks **Send answer**.
2. The page sends `POST /api/plugins/cao-shelf/terminals/{id}/answer` through the Hermes
   plugin API (`pluginCtx.rest`).
3. The Hermes server's `auth_middleware` checks the session token. Without a valid token,
   it answers 401.
4. The plugin route checks that the body is JSON, is `application/json`, and is at most
   64 KiB.
5. The `cao_shelf.actions` module re-reads the terminal and its output from CAO to confirm
   the prompt has not changed: the rendered screen (`mode=screen`) when CAO has it, the full
   output (`mode=full`) from a CAO that refuses `mode=screen` (`Actions._fresh_tail`).
6. If the prompt matches, it sends `POST /terminals/{id}/input` to `cao-server`.
7. The response flows back through Hermes to the page.

**Polling cadence.** The page requests the shelf again after the `interval_seconds` of the
last response (the `poll_seconds` setting, 5 by default). Each request after the first sends
the last revision it saw (`GET /shelf?since=N`); when nothing changed, the backend answers
`unchanged` and the page keeps its cards. The plugin numbers revisions from the clock
(hundredths of a second), so after Hermes restarts the plugin, a revision the open page kept
from before is never a current one, and the page gets the whole shelf. After an action, the
page reads the whole shelf again. While the browser reports the page hidden (`document.visibilityState`), it sends no
requests; it reads again at once when the page shows.
After an error, it waits two times
longer each time, up to 60 seconds. If no request arrives
for 30 seconds, the plugin stops its requests to CAO.

This version does not have remote control (no chat forwarding to a conductor).

## Security model

**Authentication.** The plugin routes do not check a password or signature themselves.
The Hermes server checks every path under `/api/` with its `auth_middleware`. A request
without the Hermes session token, or without a Hermes sign-in, gets 401.

**Body checks.** The plugin routes refuse a body not sent as `application/json` (415),
not valid JSON (400), or larger than 64 KiB (413).

**Loopback only.** The backend talks only to CAO on `127.0.0.1`, `localhost` or `::1`.

**The steering module is the only writer.** `cao_shelf.actions` is the only module that
writes to CAO. Ask, Answer and Stop re-read CAO first. Start relies on its idempotency key.

**One runtime per data directory.** Hermes runs another profile's plugins in that profile's
host. The runtime is keyed by the data directory, so each profile keeps its own
configuration, history and CAO address.

## Install

Do these steps from the root of this repository.

Before the move to `apps/cao-shelf/hermes` the plugin was in `examples/ui/apps/cao-shelf/hermes`. A
link to that path breaks when you pull. Re-point both links and reload:

```bash
ln -sfn "$PWD/apps/cao-shelf/hermes" ~/.hermes/plugins/cao-shelf
ln -sfn "$PWD/apps/cao-shelf/hermes/desktop/plugin.js" ~/.hermes/desktop-plugins/cao-shelf/plugin.js
```

Then open the command palette (⌘K on macOS, Ctrl+K on Linux) and run **Reload desktop
plugins**.

1. Link the plugin folder:

   ```bash
   ln -sfn "$PWD/apps/cao-shelf/hermes" ~/.hermes/plugins/cao-shelf
   ```

2. Make the desktop plugin folder:

   ```bash
   mkdir -p ~/.hermes/desktop-plugins/cao-shelf
   ```

3. Link the page file. The file name must stay `plugin.js`. The folder name must stay
   `cao-shelf`.

   ```bash
   ln -sfn "$PWD/apps/cao-shelf/hermes/desktop/plugin.js" ~/.hermes/desktop-plugins/cao-shelf/plugin.js
   ```

4. Enable the Python half:

   ```bash
   hermes plugins enable cao-shelf
   ```

5. Open the Hermes desktop app.
6. Run **Reload desktop plugins**. Open the command palette (⌘K on macOS, Ctrl+K on
   Linux), then choose that command.
7. Open **CAO Shelf** in the sidebar.

Hermes loads the Python routes at the first request. You do not restart the messaging
gateway for this plugin.

The plugin has two halves, and each has its own switch:

- The page (`plugin.js`). Hermes turns it on when it finds the file in step 6. Its switch
  is in **Settings → Capabilities → Plugins**.
- The routes (`dashboard/plugin_api.py`). The command in step 4 turns them on. It adds
  `cao-shelf` to `plugins.enabled`.

If only the page is on, Hermes does not import the Python, and the page cannot read CAO.

## Configuration

Change the settings in the page: click **Settings** under the cards, edit the fields and
click **Save**. **Settings** stays on when CAO is not reachable, so you can fix a wrong
address. A value out of range is refused, and the page shows why.

Settings are stored in `plugin-data/cao-shelf/config.json` under the Hermes home (default
`~/.hermes/plugin-data/cao-shelf/config.json`). The page reads and writes them through the
plugin's HTTP routes, which you can also call yourself:

| Route | What it does |
|---|---|
| `GET /api/plugins/cao-shelf/config` | Returns the current settings as JSON. |
| `PUT /api/plugins/cao-shelf/config` | Writes one or more settings. Send a JSON object with only the fields to change. |

Both routes require the Hermes session token (the same `auth_middleware` that guards
every `/api/` path). `PUT` requires `Content-Type: application/json` and a body under
64 KiB.

The Hermes web server checks every `/api/` request with its `auth_middleware`. It accepts
the session token in an `X-Hermes-Session-Token` header (or as `Authorization: Bearer
<token>`). By default the token is generated per server start and stored in the browser through a
one-use launch link. Outside the browser, set the environment variable
`HERMES_DASHBOARD_SESSION_TOKEN` before you start the server. You can also point it at a
file with `file:/path`. The default port is 9119.

Example — set `persist_history` to false (replace the token and port):

```bash
curl -X PUT http://127.0.0.1:9119/api/plugins/cao-shelf/config \
  -H "Content-Type: application/json" \
  -H "X-Hermes-Session-Token: $HERMES_DASHBOARD_SESSION_TOKEN" \
  -d '{"persist_history": false}'
```

There is no way to read the auto-generated token from the command line. If you need
`curl` access, set `HERMES_DASHBOARD_SESSION_TOKEN` before you start the Hermes server.
Use the `PUT /api/plugins/cao-shelf/config` route above.

| Setting | Default | Range | Meaning |
|---|---|---|---|
| `cao_url` | `http://127.0.0.1:9889` | `http://` and loopback host | Where CAO is. |
| `poll_seconds` | 5 | 3 to 60 | How often the backend reads CAO. The backend sends `interval_seconds` in each shelf response. The page waits `interval_seconds` between reads and backs off after an error. |
| `warm_hours` | 1 | 0.25 to 24 | Idle under this is "warm". |
| `stale_hours` | 48 | 2 to 720 | Idle at or above this is Stale. |
| `persist_history` | true | on or off | Keep the closed-helper ledger. |

## Guided tour of the page

The page has the layout and the words of the Kiro Crew CAO Shelf page, without remote
control. The Hermes page adds the **NEEDS YOU: *N*** count in the title, the CAO address and
version line, the **Sends at once:** label on suggested answers, a typed answer next to them,
and a new read of a waiting prompt every 10 seconds.

### Read the page

1. Read the lines under the title. The first counts the sessions. When CAO answers, the
   second shows the CAO address and version. When a session needs you, the title shows
   **NEEDS YOU: *N***. The Hermes sidebar has no count for a plugin item, so the count is in
   the page header.
2. When something is wrong, the page says what:
   - CAO down and no earlier read: **Cannot reach CAO.** with the address, and an **Open
     Settings** button. A CAO with authentication on shows **This CAO needs a sign-in.** The
     page does not say there are no sessions.
   - CAO down after an earlier read: a banner names the problem and says **Showing the last
     snapshot, *N* old. Actions are off until CAO answers.** The cards stay, dimmed.
   - The plugin backend stops answering after an earlier read: **Lost contact with the CAO
     Shelf backend.**, with the same snapshot line. Before any read: **Cannot reach the CAO
     Shelf backend.** and a **Try again** button.
   - CAO up and no sessions: **No CAO sessions yet.** with the one **Start session** button.
   - While CAO or the backend is down, **Start session**, **Ask**, the answer buttons,
     **Stop...** and **Clean up stale** are off. Each says why and points at the banner.
     **History**, **All history** and **Settings** stay on.
3. Read the tier buttons. Each gives the number of sessions in one tier: Needs you, Live,
   Parked and Stale, over *N* h (where *N* is the `stale_hours` threshold). Click a button
   to show or hide that tier. Stale is hidden at first. The page keeps your choice.
4. Read the line under the buttons. It counts the terminals by status. Idle is not running.
   If CAO has sessions whose names the shelf cannot address, a note says how many are hidden.
5. Read the sections: **Needs you**, **Live now**, **Parked, idle under *N* h** and **Stale,
   over *N* h, dimmed**, each with its count. An empty Needs you says **Nothing needs you.**;
   an empty Live now says **Nothing is working.**
6. Read the cards. Each card is one session:
   - The name, and a tag for its tier: **NEEDS YOU** (or **NEEDS YOU, error**), **LIVE**,
     **WARM, idle *N***, **PARKED, idle *N*** or **STALE, idle *N***.
   - The conductor line, for example **conductor (developer)**, with its status and age.
   - One chip per helper, with its status and age, **ORPHAN** when the terminal that created
     it is gone, and **(peer)** for a peer. A card shows five chips. If there are more, the
     last is **+*N***. Click it to open the details.
   - Click the session name to open the details: a table of every terminal (terminal,
     status, last_active, caller_id) and the poll class. Status is read off the screen, so
     treat it as a hint; last_active is the better clock.
   - A card with **no conductor** has a chip for its first terminal. **Ask** is off there,
     and a note says why. You can still answer a waiting helper or stop the session.
   - **conductor working, waiting on helper *name*** when the conductor waits on a helper.
   - A terminal in error says **reported an error**. The shelf cannot answer an error; look
     at that terminal in CAO.

When a session comes to need you, the page says so once (screen readers read it too).

### Read the history

CAO deletes a helper's terminal when the helper ends. The backend rebuilds the closed
helpers from the conductor's inbox rows.

1. Click **History** on a card. The number is the count of closed helpers. The drawer lists
   each closed helper, its row count, its last message time and its last status.
2. Click **inbox rows** to read the 3 newest rows of one helper. Each row is cut at 2,000
   characters.
3. Click **All history** under the cards to see the closed helpers of every session, newest
   first.

If only part of the inbox was read, the page says that older helpers may be missing.

### Ask the conductor

1. On the card, click **Ask**. A field opens with the cursor in it. Press Escape to close it.
2. Type the message (at most 8,000 characters).
3. Click **Send**.

The card says what CAO reported:

| CAO result | The card shows |
|---|---|
| `delivered` | Message delivered to the conductor of *name*. The button says **Sent**. |
| `pending` | Message queued: the conductor of *name* is busy and CAO will deliver it when it is idle. |
| `failed` | CAO could not deliver the message to the conductor of *name*. |
| `unknown` | CAO accepted the message for *name*; its delivery could not be confirmed. |

If the conductor changed after the page was drawn, nothing is sent. The card says **This
session changed, reload. Nothing was sent.** and offers **Reload**.

### Answer a waiting terminal

Do this only when a terminal status is `waiting_user_answer`.

1. Read the question on the card (the last non-empty line) and how long it has waited
   (**about *N* min**). Click **Show prompt** to see the lines before it.
2. Answer:
   - Click a suggested answer after **Sends at once:** (**Approve** / **Deny** for
     `mock_cli`; on this plugin, numbered menu options for `claude_code` when CAO supports
     `mode=screen` (older CAO servers show no suggestions for Claude Code)). The page sends it
     at once.
     There is no second click.
   - Or type an answer (at most 2,000 characters) next to them, then click **Send answer**.

The page reads the question again every 10 seconds and each time the terminal changes. If
the question changes after you typed, the page clears your answer and tells you. If the
prompt cannot be read, or has no readable text yet, the card says so and offers **Read
again**.

The plugin reads the terminal again before it sends, and sends only to the question the
page showed. The card says what happened:
- Not waiting: **is no longer waiting. Nothing was sent.** in place of the answer box,
  until a read shows a new question from that terminal; then the answer box is back.
- Different question: **asks something new. Nothing was sent.** The page reads the new
  question and clears your typed answer.
- Answered in the last 30 seconds: **was answered moments ago. Nothing was sent.**
- No readable text: no way to answer until one is available.

### Start a session

1. Click **Start session**. The dialog **Start a session** opens.
2. Select a **Profile**. Its description shows under the list. While the profiles load, the
   list says **Loading profiles...**; with none, it says **No profiles found** and **Start**
   stays off.
3. Type a **Provider (optional)**, for example `claude_code`. The field shows the profile's
   provider as its placeholder, or "profile default" when the profile names none. Leave
   it empty to use the profile's provider; CAO falls back to `kiro_cli` when the profile
   names none.
4. Type the full path of the **Working directory (required)**.
5. Type a **First message (optional)**.
6. Type a **Session name (optional)**; CAO chooses one if it is empty. A name must start
   with a letter or digit and hold only letters, digits, dash and underscore, up to 59
   characters. The dialog says so at once, and **Start** stays off.
7. Type a **Model (optional)**. Leave it empty to use the profile's model, or the
   provider's default. CAO can refuse to apply the model. When it does, the dialog stays
   open and tells you. The session runs with a different model.
8. Click **Start**.

Nothing is sent before you click **Start**. A field left empty is not sent. Once you have
typed in the dialog, Escape and a click outside it do not close it; **Cancel** does. While
**Starting...** shows, nothing closes the dialog and **Cancel** is off: closing would not stop
the start, and a new dialog would start a second session. When
the start succeeds, the dialog closes and the page reads the shelf again. If the start
fails, the dialog shows why; click **Start** again in the same dialog (same request, not a
second session).

CAO answers a Start only once the CLI is ready, which can take minutes. **Start** reads
**Starting...** until then. The page waits as long as the backend does plus 15 s, in place of
the Hermes default of 30 s: right before each Start the page asks
`GET /api/plugins/cao-shelf/profiles/{name}/start-timeout?idempotency_key=...`, which answers CAO's
own allowance for that profile plus 15 s (445 s at CAO's default `provider_init_timeout` of 60 s;
CAO releases after 2.7.0 report it, an older CAO gets a fixed 445 s), and the backend's Start with
that key waits exactly that, while the page waits 15 s more. If the lookup fails, the Start is not
sent and the dialog shows the error. Only the Start waits longer; every other request keeps the
Hermes default.

The long Start wait, the reasons below, the `mode=screen` prompt read and the Claude Code menu
answers are options of the shared backend that this plugin turns on (`HostOptions` in
`cao_shelf/actions.py`, set in `dashboard/plugin_api.py`). The Kiro Crew CAO Shelf leaves them
off and keeps its own behaviour: a 30 s Start wait, one message for a refused Start, and quick
answers for `mock_cli` only.

- **CAO is still starting the session. It appears on the shelf if it starts; check the shelf
  before you start it again.** The backend's wait ran out while CAO was still at work. Watch
  the shelf for the session before you click **Start** again.
- **The kiro_cli CLI started but did not become ready within CAO's start limit. Raise CAO's
  provider_init_timeout (now 60 s), or choose another provider.** CAO gave up on the CLI. The
  provider is named (here `kiro_cli`, which CAO uses when neither you nor the profile chose
  one). Set `CAO_PROVIDER_INIT_TIMEOUT` for `cao-server`, or type another **Provider**.

### Stop a session, or clean up stale ones

A stop removes the session in CAO. You cannot undo it.

1. On the card, click **Stop...**. Or, under the cards, click **Clean up stale (*N*)...**
   to stop stale sessions. It is off while nothing is stale.
2. The dialog makes the list (**Making the list...**). It names each session, how long it
   has been idle, and each terminal that will stop. Nothing is ticked at first.
3. Tick the sessions to stop. In **Clean up stale sessions**, **Select all** ticks them all.
4. If a listed session is working or waiting for you, a **Heads up:** warning says so. To
   stop such a session from its card, first tick **I understand this throws away work in
   progress**.
5. Click **Cancel** to send nothing, or the red **Stop *N* sessions (*M* terminals)** button.

The plugin reads each session again before the stop. If one changed, it is not stopped.
The dialog lists the result for each session, for example `skipped, it changed since the
list was made`, and closes with **Done**. If the list is too old, it says **This list
expired. Close the dialog and open it again.**

## Where the plugin keeps its data

The plugin writes to `plugin-data/cao-shelf` under the Hermes home. For the default
profile, that is `~/.hermes/plugin-data/cao-shelf`:

- `config.json`: settings (CAO address, thresholds, persist_history).
- `ledger.json`: closed-helper history. It holds session names, terminal ids, counts and
  times. It holds no message text. It is on by default.

## Troubleshooting

| You see | Cause and fix |
|---|---|
| "Cannot reach CAO." and no sessions | Start `cao-server`, or fix the CAO address in **Settings** (or with `PUT /api/plugins/cao-shelf/config`). |
| CAO down with an earlier read | The banner says "Showing the last snapshot". The page recovers when CAO returns. |
| "Lost contact with the CAO Shelf backend." | The plugin routes stopped answering. Check that Hermes is running and the plugin is enabled. |
| Start, Ask, answers, Stop are off | CAO or the backend is not answering. The banner says which. Start it or wait for it to return. |
| "forbidden_host" after changing the address | `cao_url` must be `http://` and loopback only. Fix it in **Settings** (or with `PUT /api/plugins/cao-shelf/config`). |
| "<name> is no longer waiting" | The terminal left `waiting_user_answer`. Nothing sent. |
| "<name> asks something new" | The prompt changed. Read the new question and answer again. |
| "answered moments ago" | Same prompt answered in last 30 s. Wait and try again. |
| Start says "CAO is still starting the session" | The backend stopped waiting before CAO answered. Watch the shelf for the session; start again only if it does not appear. |
| Start says the CLI "did not become ready within CAO's start limit" | Raise `provider_init_timeout` (`CAO_PROVIDER_INIT_TIMEOUT`) for `cao-server`, or choose another provider. |
| "This session changed, reload" | The conductor or terminals changed. Reload. |
| Session name refused | Names must match `[A-Za-z0-9][A-Za-z0-9_-]{0,58}`. |
| 401 on every request | Sign in to Hermes. The plugin routes require a session token. |
| Page shows but cannot read CAO | Run `hermes plugins enable cao-shelf` (step 4 of install). |

## Remove the plugin

1. Disable the plugin:

   ```bash
   hermes plugins disable cao-shelf
   ```

2. Remove the two links. Do not remove the files in this repository.

   ```bash
   rm ~/.hermes/plugins/cao-shelf
   rm ~/.hermes/desktop-plugins/cao-shelf/plugin.js
   ```

3. If you also want to remove settings and history, remove the data folder:

   ```bash
   rm -r ~/.hermes/plugin-data/cao-shelf
   ```
