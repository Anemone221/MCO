# Architecture

MCO is an Electron app with the standard three-process split, built by
[electron-vite](https://electron-vite.org/) (config: `electron.vite.config.ts`).

```
┌────────────────────────── main process ──────────────────────────┐
│  index.ts        window/tray lifecycle, single-instance lock     │
│  ipc/           channels/ per domain → service/repository call   │
│  services/       view-model assembly (roster, boards, analysis)  │
│  esi/            HTTP client, rate limiter, endpoint wrappers    │
│  auth/           SSO PKCE login, token store, scope status       │
│  sde/            SDE download + streaming YAML import            │
│  fits/ plans/    pure parsers + analysis math (no I/O)           │
│  notifications/  pure notification rules (queue drain, timers)   │
│  skills/ clones/ pure queue trimming, clone cooldown, pod rules  │
│  blueprints/ mercenary/ mining/ map/ structures/                 │
│                  pure ownership, den, ledger, routing, refresh   │
│  sync/           pure character sync-state classification        │
│  update/         pure semver compare + release parsing/mapping   │
│  wallet/         pure current-month income windowing             │
│  db/             better-sqlite3 handle, migrations, repositories │
│  log.ts logFile.ts  console capture + the rotating log file      │
│  fatal.ts webSecurity.ts  crash report, navigation/URL policy    │
│  rendererRecovery.ts rendererHealth.ts  dead/hung window reload  │
└───────────────▲──────────────────────────────────────────────────┘
                │ ipcMain.handle / webContents.send
┌───────────────┴───────────┐
│  preload/index.ts         │  contextBridge → window.mco (typed McoApi)
└───────────────▲───────────┘
                │ window.mco.*
┌───────────────┴──────────────────────────────────────────────────┐
│  renderer (React 19 + react-router, sandboxed, no Node)          │
│  App.tsx      sidebar nav + routes                               │
│  pages/       Dashboard, Roster, CharacterDetail, Accounts,      │
│               Groups(+Detail), Tags, Location, Fits(+Detail),    │
│               Plans(+Detail), PlanCreator, Clones, Blueprints,   │
│               Wallet, Mining, MercenaryDens, Settings            │
│  components/  SdeBanner, UpdateBanner, NotificationBell,         │
│               ActivityIndicator, charts/, …                      │
│  lib/         pure view logic (filter/sort/format) — unit-tested │
│  theme.ts     applies/persists the theme (DOM side of lib/theme) │
└──────────────────────────────────────────────────────────────────┘
```

## IPC pattern

The renderer runs with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`
(`src/main/index.ts`). Its **only** door to the outside world is `window.mco`, exposed by
`src/preload/index.ts` via `contextBridge`.

The contract lives in `src/shared/ipc.ts`:

- `IpcChannel` — a const map of every channel name (`'characters:roster'`, `'tags:create'`, …).
- `McoApi` — the typed shape of `window.mco`, grouped by domain
  (`characters`, `accounts`, `groups`, `tags`, `sde`, `fits`, `plans`, `location`,
  `structures`, `systems`, `clones`, `blueprints`, `dashboard`, `wallet`, `mining`,
  `mercenary`, `notifications`, `system`, `settings`).

**Adding a new IPC capability touches exactly four files:**

1. `src/shared/ipc.ts` — add the channel name and the `McoApi` method signature
   (+ any new types in `src/shared/types.ts`).
2. `src/preload/index.ts` — bridge the method through the local `invoke` helper.
3. `src/main/ipc/channels/<domain>.ts` — `handle(...)` wiring to a service/repository, in
   the module for that domain (a new domain is a new module plus one line in
   `register.ts`).
4. The renderer page/component that calls `mco.<domain>.<method>()`.

Miss step 3 and `registerIpc` says so at startup: it compares the channels `handle()`
actually wired against every declared channel bar the push-only ones
(`ipc/coverage.ts` + `IPC_EVENT_CHANNELS`), and throws unpackaged (dev, E2E) rather than
letting one page fail later with "No handler registered". A packaged build logs it
instead — one broken page beats refusing to start.

Request/response uses `invoke`/`handle`. Main→renderer push uses `webContents.send` on
the six event channels listed in `IPC_EVENT_CHANNELS`, each with an `onChanged`- or
`onProgress`-style subscription in the API: `characters:changed` (stored character data
changed — see below), `characters:syncProgress` (a fleet sync
finished a wave), `notifications:changed` (the bell's list changed), `sde:progress`,
`structures:importProgress` and `update:progress`.

### Loading data in a page

Step 4 above is one hook, not a hand-rolled state machine. **`useMcoData`**
(`src/renderer/src/lib/useMcoData.ts`) runs a loader on mount, again when its `deps`
change (a route param), and — with `onCharactersChanged` — whenever character data it
shows changes in the background, returning `{ data, error, loading, reload, setData, setError }`:

```ts
const { data, error, loading, reload } = useMcoData(
  () => mco.dashboard.summary(),
  { onCharactersChanged: ['sync', 'presence'] },
);
```

`data` is `null` until the first load resolves; a page fetching several sources returns an
object and destructures with defaults (`const { roster = [], tags = [] } = data ?? {};`).
The hook owns `errorMessage()`, clears the error at the start of every run, keeps the last
good data on failure, and discards a run that a newer one has superseded — so a sweep
firing mid-load, StrictMode's double mount, and a fast route change cannot land stale
data. `load` is read from a ref, so it needs no `useCallback`.

### Change events (`characters:changed`)

The event says **what** changed and **for whom**: `{ domains, characterIds }`
(`CharactersChangedEvent` in `shared/ipc.ts`). The domains are:

- `sync`: a full sync (the sweep, or a sign-in's first sync). Anything may have changed.
- `location`: live tracking saw a new system, dock or ship.
- `implants`: live tracking saw the active clone's implants change.
- `presence`: live tracking saw a login or logout.

`characterIds` is `null` when the set is unknown or is everyone.

Every sender goes through `notifyCharactersChanged(domain, ids)`
(`services/characterChanges.ts`), never `webContents.send` directly. A `ChangeBatcher`
merges everything that arrives within 750 ms into one event, because live tracking's
presence and active loops land on the same tick every couple of minutes, and each page
reload costs several IPC calls.

A page passes the domains it actually shows as `onCharactersChanged` (`true` still
means "any"). This way a ship moving reloads the Roster and Location, not the Wallet or
Mining. The character sheet passes a predicate (`changeConcerns(event, domains, id)`), so
it reloads only for its own character. The filter is read on every event, so an inline
array is fine.

### Countdowns (`useNow`)

Countdowns (time left, queue end, fatigue, clone jump, remap, Merc Den timers) are
computed at render time. **`useNow()`** (`lib/useNow.ts`) re-renders its caller once a
minute from one shared `Clock`, plus immediately when a hidden window becomes visible.
Call it in the smallest component that draws a countdown. On the Roster those are the
countdown cells, so 90 rows don't re-render around them. Pass its return value wherever
a helper takes `now`.

The two components that stream rather than fetch — `NotificationBell` (its own
`notifications:changed` subscription) and `SdeBanner` (`sde:progress`) — stay outside it.

Its sibling **`useDebouncedSearch`** (`src/renderer/src/lib/useDebouncedSearch.ts`) is the
type-ahead equivalent: it debounces a query, runs a `search` channel, and drops answers the
query has moved past. `HomeStationPicker` and `PodSystemPicker` are each just markup over
it.

### Error boundary

A rejected `invoke` is rendered by whichever page made the call, so an unguarded throw
puts a developer-facing message on screen. Every request/response call passes through a
wrapper on each side of the bridge — use them; neither `ipcMain.handle` nor
`ipcRenderer.invoke` should be called directly outside those two helpers.

- **`handle()` in `src/main/ipc/handle.ts`** logs the real error with its channel
  (`[ipc] tags:create failed: …`, captured for Settings → Export logs) and rethrows what
  `toUserMessage` decides the renderer may see.
- **`toUserMessage` in `src/main/errors.ts`** passes a **`UserFacingError`** through
  verbatim, maps a `SQLITE_CONSTRAINT_UNIQUE` failure to "That name is already in use.",
  and replaces everything else with a generic line. Plain `Error` stays the default, so a
  message reaches the UI only when someone chose to write it for a user — throw
  `UserFacingError` for the failures a user can act on (bad EFT paste, missing ESI scope).
- **`invoke()` in `src/preload/index.ts`** strips the `Error invoking remote method
  '<channel>': Error:` plumbing Electron wraps a rejection in, via
  `cleanIpcErrorMessage` (`src/shared/ipcError.ts`).
- **`errorMessage()` in `src/renderer/src/lib/ipc.ts`** is what a page's `catch` calls —
  never `String(e)`, which re-prepends `Error: ` to a finished sentence.

Net effect: `Unknown character 123` and `SqliteError: UNIQUE constraint failed: tags.name`
stay in the log, while the UI shows a sentence. Covered by `tests/unit/ipcErrors.test.ts`
and two E2E cases in `tests/e2e/app.spec.ts`.

### Crash handling (`src/main/fatal.ts`)

The error boundary above covers a throw *inside an IPC handler*. A throw outside one — in
a timer, an event handler, the scheduler — is an uncaught exception, which ends the main
process and takes the window with it. The catch is that Settings → Export logs, the only
way to reach this session's log, dies with it: a crash would otherwise be a silent
disappearance with nothing left to look at.

`initFatalErrorHandler()` (installed in `index.ts` immediately after `initLogCapture()`,
so there is a buffer to write) logs the error, writes
`mco-crash-<stamp>.txt` **in the profile folder** (`userData`), then shows a dialog naming that
file and exits. Order matters: logging first puts the crash's own stack inside the report,
and the write is synchronous because an async write queued behind a dying event loop may
never reach the disk. A re-entrancy flag keeps a failure *while reporting* from looping.

The report body is `buildDiagnosticsText()` from `settingsService.ts` — the same content
Export logs writes. Every field in its header that touches the database or filesystem is
read through `safely()`, since the crash being reported may well be the thing the header
wants to read, and a header that throws would replace the diagnostic with a second crash.

Unhandled promise *rejections* are deliberately not fatal: `log.ts` logs them (through the
patched console, so they are visible live in a dev terminal, not just in an export) and
the process carries on. Registering that listener is also what keeps them non-fatal —
Node's default since v15 is to rethrow, which this handler would then treat as a crash.
With ~90 characters syncing, one rejected background promise must not close the app.

### Renderer failures (`rendererRecovery.ts`, `components/ErrorBoundary.tsx`)

A failing renderer leaves the main process (database, scheduler, tray) running, so it is
recovered rather than reported as a crash. There are three layers:

- **Render errors.** `App.tsx` wraps `<Routes>` in a page-scoped `ErrorBoundary`, so a page
  that throws while rendering shows "This page failed to load" with **Try again** and
  **Reload window**, and the sidebar stays usable. The boundary is keyed by route, so
  navigating away clears it. A second, app-scoped boundary in `main.tsx` catches a failure
  in the shell itself.
- **Everything a boundary can't see.** Errors in event handlers, timers and async work, and
  unhandled rejections, are caught by `installGlobalErrorReporting()` (`lib/reportError.ts`).
  Boundary and global reports both go over `system:reportError` to the main log, tagged
  `[renderer]` with the route and component stack, so Export logs carries them. Each window
  load sends at most 25 reports (`ReportBudget`), and main truncates every field
  (`formatRendererErrorReport`), so an error loop can't flood the log file.
- **A dead or hung renderer process.** `watchRendererHealth(win)` handles three events:
  - `render-process-gone`: anything but a clean exit logs the reason, flushes the log file,
    and offers **Reload** / **Close window**. Close takes the normal path, so the app quits
    or stays in the tray as configured. Three crashes within two minutes count as a crash
    loop (`CrashLoopGuard`): the dialog then defaults to Close and points at Export logs.
  - `unresponsive`: offers **Keep waiting** / **Reload**. Reload kills the renderer
    (`forcefullyCrashRenderer`) and reloads it in a new process, and that kill does not
    raise the crash dialog. If the window recovers (`responsive`), the prompt closes
    itself (`AbortSignal`).
  - `preload-error`: logged.

## Layering rules

- **Repositories** (`src/main/db/repositories/*`) are the only modules that write SQL.
  One file per aggregate: `characters`, `accounts`, `groups`, `tags`, `tokens`, `skills`,
  `esiCache`, `fits`, `plans`, `notifications`, `clones`, `criticalImplants`,
  `characterLocation`, `characterFatigue`, `characterAttributes`, `characterOnline`,
  `characterWallet`, `characterWalletJournal`, `characterMining`, `blueprints`,
  `mercenaryDens`, `planets`, `structures`, `appSettings`, `sde`.
- **Services** (`src/main/services/*`) compose repositories + ESI + SDE lookups into the
  view models the renderer consumes (`buildRoster`, `buildLocationBoard`,
  `buildCloneBoard`, `buildCharacterDetail`, `analyzeFitById`, `analyzePlanById`,
  `runSdeImport`, sync + scheduler + notifications).
- **Pure logic modules** have no Electron/DB/network imports so vitest can hit them
  directly: `fits/eft.ts` (EFT parser), `fits/analyze.ts` (SP math + prerequisite
  closure), `plans/parse.ts`, `notifications/queueDrain.ts`, `auth/pkce.ts`,
  `auth/scopeStatus.ts`, `sync/characterSyncState.ts`, `update/version.ts`,
  `update/github.ts`, `launchMode.ts`, and the
  view-model half of `renderer/src/lib/` (`rosterView`, `groupView`, `blueprintView`,
  `costView`, `format`, `groups`, `tags`, `theme`, `motion`, `demo`, and the rest of the
  `*View.ts` / `planDraft` / `autoRemap` family). The bridge modules there — `ipc.ts` and
  the `useMcoData` hook it backs — need `window.mco` and a React renderer, so they are
  covered by E2E instead; the one exception is `ipc.ts`'s demo wrapper, unit-tested in
  `tests/unit/renderer/`.
- **The database-backed layer** (repositories, services, migrations, sync, login, the
  scheduler) is covered by `tests/db/` against real SQLite — see
  [development.md](development.md#testing-strategy).

Path aliases: `@main`, `@shared`, `@renderer` (see `electron.vite.config.ts`).

## Launch modes & lifecycle (`src/main/index.ts`)

Two ways to launch, distinguished by the `--background` flag (`launchMode.ts`):

- **Normal**: opens the main window (1400×900, dark `#0d1117`).
- **Background** (`npm run start:background`, or the "MCO Background Sync" Start-menu
  shortcut created by `build/installer.nsh`): no window — just a tray icon (`tray.ts`)
  with *Open MCO / Run sync now / Quit MCO*, while the scheduler keeps syncing.

The scheduler runs in **both** modes — the flag only decides whether a window and a tray
icon exist at startup. Which is why tray residency is a *runtime* choice too, owned by
`services/backgroundMode.ts`:

- **Settings → Background sync → "Keep syncing in the tray when I close the window"**
  persists `close_to_tray` in `app_settings` and raises the tray immediately.
- **"Run in background now"** raises the tray and closes the window in one step.

`window-all-closed` then asks `shouldQuitOnWindowClose({ platform, residentInTray })`
(pure, unit-tested) instead of reading the launch flag. Resident = launched with
`--background`, or the preference is on, or "Run in background now" was used this session.
The first close into the tray raises a one-time "MCO is still running" toast, because a
process that leaves the taskbar but keeps running otherwise reads as a crash.

Runtime residency additionally requires the tray icon to have actually come up
(`ensureTray` catches — some Linux desktops have no notification area): with no tray and
no window there would be no way back into the app and no way to quit it. For the same
reason a `--background` launch that cannot raise a tray falls back to opening a window.

A **single-instance lock** guards both modes. This is not cosmetic: EVE SSO rotates the
refresh token on every refresh, so two MCO processes racing to refresh the same character
would invalidate the token family and de-auth the character. A second normal launch
*promotes* the running instance (shows/creates the window); a second background launch is
a no-op. Closing a promoted window in background mode drops back to tray-only sync.

Startup order: open DB (runs migrations) → `initBackgroundMode` (reads the preference, so
it must follow the DB open) → `registerIpc` → `startScheduler` → `initUpdates` → window or
tray. On quit: destroy tray, stop scheduler, close DB, flush the log file.

Which database `getDb()` opens is a launch argument (`--db=dev|prod`, `db/dbMode.ts`)
— see [development.md](development.md#dev-and-prod-databases-dbdbmodets-dbdevtokensts).

`initUpdates` (`services/updateService.ts`) configures `electron-updater` and subscribes
to it; it does not check. Detection stays renderer-driven — the banner mounting, Settings
→ "Check for updates" — so a tray-only launch with no window never prompts. Whether the
automatic check runs at all is a per-profile preference (`update.autoCheck`) that a new
profile has not answered yet; the banner asks once, before any release traffic. See
`docs/development.md` § Updating.

`app.setAppUserModelId('com.anemone221.mco')` is required for Windows toast notifications
under the NSIS build target (which, unlike Squirrel, does not auto-register the AUMID).

## Background sync (`services/scheduler.ts`)

- First sweep 15 s after startup (so it doesn't compete with app launch), then hourly.
- A sweep calls `syncDueCharacters()`: a character is **due** when its cached ESI
  `/skills/` response has expired — ESI's own `Expires` header drives the cadence, not a
  fixed clock (see [esi.md](esi.md)).
- Each character syncs independently (`Promise.allSettled`); one failure never aborts the
  sweep.
- Before the sync, the sweep does its housekeeping: the weekly backup when one is due
  and pruning of old dismissed notifications.
- After the sync, four notification checks run over the stored data —
  `checkQueueDrainWarnings`, `checkIdleOmegaAccounts`, `checkFatigueCleared`,
  `checkCloneJumpReady` (see [features.md](features.md#notifications)).
- The sweep ends by pushing `characters:changed` so an open window refreshes.
- **No network, no sweep.** Before the sync step, the sweep asks the connectivity gate
  (`esi/connectivity.ts`, see [esi.md](esi.md#connectivity-esiconnectivityts)); when the
  OS reports no network, or a run of requests got no response, the sync is skipped and
  the characters stay due. The housekeeping (weekly backup, notification pruning) and
  the timer checks still run, since they need no network. A fleet sync — the hourly
  sweep or "Sync all" — also stops between waves once the gate closes, reporting the
  rest as `skipped: network …` rather than sending 80 more characters into the same hole.
- **Sleep and wake.** `powerMonitor`'s `resume` event restarts the hourly cadence from
  the wake (so the "next sweep" in Settings is right again) and schedules a catch-up
  sweep 10 s later. While the network is still down it looks again every minute for up
  to half an hour, then leaves it to the hourly tick. The catch-up polls presence first,
  so characters that logged off during the sleep leave the live-tracking loop before it
  polls them.

## Live tracking (`services/liveTracking.ts`)

A fast lane beside the hourly sweep, started and stopped with the scheduler. Both
loops lean on `esiGet`'s cache — a call inside ESI's `Expires` window is answered
from `esi_cache` without a request — so polling faster than ESI's cache is harmless
but pointless.

- **Presence**, every 2 min (first after 30 s): `/online` for every character whose
  token has `esi-location.read_online.v1` (ESI caches it 60 s). A 90+ roster is ~45
  requests a minute.
- **Active**, every 20 s, only for characters last seen online: active implants
  (ESI cache ~2 min, so mostly cache hits), then location + ship (cache 5 s). Changes
  are written to `character_implants` / `character_location`, and the critical-clone
  check runs (see [features.md](features.md#critical-clones)).
- Each loop is single-flight, skips characters with an invalid token, and pushes
  `characters:changed` **only when stored data actually changed**. It is labelled
  `presence`, `location` or `implants` with the characters concerned, so only pages
  showing that data reload.
- Both loops consult the connectivity gate first and run no tick while it is closed, so
  an offline laptop in tray mode is quiet rather than failing every 20 s.
- Each active tick reads the shared tables (implants, locations, critical sets, granted
  scopes, names) **once**, before fanning out over the online characters — this loop
  multiplies roster size by the highest event rate in the app, so its per-tick query
  count is fixed rather than per character.
- **On demand:** `checkOnlineNow(ids)` (the group page's "Check online") runs the presence
  poll for chosen characters. It waits for a background poll already in flight, works with
  live tracking off, and ignores the connectivity gate like any user-clicked sync.
- Both loops have their own timers, independent of the hourly sweep — a login is
  noticed within one presence interval, not at the next sweep.
- **Off switch:** Settings → Background sync → "Live-track online characters"
  (`app_settings` key `live_tracking`, absent = on). Toggling applies immediately
  (`setLiveTrackingEnabled` arms/disarms the loops); off, online status and location
  update with the hourly sweep only, and no critical-clone warnings are raised.
- Requests share the one rate limiter with the sweep, so while an hourly sweep is
  draining, live requests queue behind it and a warning can lag by the sweep's length.

## What syncs where

| Data | Written by | Read from |
| --- | --- | --- |
| Public info, skills, skill queue | every sync (required) | DB |
| Location + current ship | every sync (best-effort); every ~20 s while online (live tracker) | DB (Roster/Location); live ESI on CharacterDetail |
| Online status | every sync; every 2 min (live tracker) or on "Check online", if scope granted | DB (Dashboard/Roster/Groups/Location) |
| Active implants | sync, if scope granted; every ~20 s while online (live tracker) | DB |
| Jump clones | sync, only if scope granted (best-effort) | DB |
| Jump fatigue | sync, only if scope granted (best-effort) | DB |
| Neural attributes, wallet balance, wallet journal, mining ledger, blueprints | sync, only if scope granted (best-effort) | DB |
| Mercenary dens + operations | sync, only if scope granted (best-effort; listing plus per-den detail) | DB |
| Alt-corp blueprints | once per scheduler sweep, through the corp's reader character | DB |
| Structure names | sync (ids the character references) and "Import structures" | `structures` |
| Planet names | on demand when a den names a new planet (public ESI) | `planets` |
| NPC station names | on demand (public ESI, cached) | esi_cache |

"Best-effort" = wrapped in try/catch; a failure logs a warning and the sync still counts
as successful. Scope-gated calls are skipped entirely when the token lacks the scope
(`hasGrantedScope`) instead of burning ESI error budget on guaranteed 403s.

## Storage locations (Electron `userData` dir)

- `mco.sqlite` — everything (characters, tokens, skills, SDE, caches, notifications).
- `backups/` — weekly, pre-migration and pre-restore snapshots, plus
  `restore-pending.json` while a restore waits for the restart (see
  [features.md](features.md#settings-settings-pagessettingstsx)).
- `dev/` — the dev database and its own `backups/`, when launched with `--db=dev`.
- `logs/mco.log` (+ `mco.log.1`) — the rotating session log; shared by dev and prod.
- `mco-crash-<stamp>.txt` — written by `fatal.ts` when the main process crashes.
- `sde-cache/sde.zip` — the downloaded SDE archive; shared by dev and prod.
