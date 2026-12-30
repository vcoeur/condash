---
title: Contributing · condash explanation
description: How to clone, build, run, test, and submit a change to condash. The on-ramp for first-time contributors.
---

# Contributing

> **Audience.** Developer — first-time contributor or returning developer who needs a refresher on the workflow.

condash is a single-developer project, but the codebase is designed to welcome outside contributions. This page is the on-ramp: clone, build, run, test, ship a change.

If you want the design rationale rather than the workflow, read [Values](values.md) and [Non-goals](non-goals.md) first.

## Prerequisites

- **Node.js 22.12+** — the Electron installer and `@electron/rebuild` need it; CI runs on 22.x.
- **`git`** on `PATH`. condash shells out for status / worktree info; the build also uses it.
- **A C/C++ toolchain** for native modules (currently `node-pty`):
  - Linux — `build-essential python3 libxkbfile-dev libsecret-1-dev`.
  - macOS — Xcode Command Line Tools (`xcode-select --install`).
  - Windows — Visual Studio Build Tools 2019+ with the C++ workload.
- **An editor or IDE** of your choice. The repo is plain TypeScript + CSS; any modern editor works. The codebase has no `.vscode/` settings to import.

That's it. No framework boilerplate, no per-developer config.

## Clone, install, run

```bash
git clone https://github.com/vcoeur/condash.git
cd condash
make install      # one-off — npm install; its postinstall downloads Electron and runs electron-rebuild
make dev          # watch mode: esbuild + vite + electron with --no-sandbox
```

`make dev` does a one-shot dev build, then runs three processes concurrently:

- **esbuild in watch mode** (`scripts/build-electron.mjs --watch`) rebuilds main + preload on change.
- **`vite`** serves the renderer at `localhost:5600` with hot module reload.
- **`electron`** waits for both, then opens a single `BrowserWindow` against the dev URL. Main / preload changes need a window reload (`Ctrl+Shift+R`) to take effect.

**No typechecker runs in that loop.** esbuild strips types without checking them, so a type error will not stop `make dev` — run `make typecheck` yourself, and note that CI will. See [Dev launch from a clone](../guides/dev-launch.md) for the fuller loop.

If port 5600 is in use, `make kill` frees it. Add or change ports? See the dev-port checklist in [`AGENTS.md`](https://github.com/vcoeur/condash/blob/main/AGENTS.md).

## Project layout

```
src/
├── main/         # Electron main process. fs, IPC handlers, watchers, mutations.
├── preload/      # contextBridge — exposes window.condash typed as CondashApi.
├── renderer/     # Solid SPA. Components, signals, Markdown rendering, modals.
├── shared/       # Types + IPC contract. Imported by all three layers.
└── cli/          # The condash CLI (since v2.4.0). Same binary, different argv.

scripts/          # Build glue. esbuild entry point, electron-builder helpers.
docs/             # This documentation site.
tests/            # Playwright E2E + Vitest unit tests.
conception-template/  # Skills + sample tree shipped via `condash skills install`.
```

Three TS configs:

- `tsconfig.main.json` — main + preload + cli.
- `tsconfig.renderer.json` — renderer.
- `tsconfig.json` — shared + tooling.

Each config is checked independently. `make typecheck` runs both. esbuild does the actual emission for main + preload + cli; vite handles the renderer.

## How a feature lands

A typical feature touches three layers in sequence:

1. **`src/shared/api.ts`** — add the IPC verb signature to the `CondashApi` interface. Plain serialisable inputs and outputs (no functions, no Date objects, ISO strings).
2. **`src/main/`** — implement the handler. Register it in `src/main/index.ts:registerIpc` as a single-line `ipcMain.handle('verb', impl)`.
3. **`src/preload/index.ts`** — add a one-liner: `verb: (...args) => ipcRenderer.invoke('verb', ...args)`.
4. **`src/renderer/`** — call it through `window.condash.verb(...)`.

Because `CondashApi` is a single typed interface, the compiler will refuse to build until all four layers agree. There is no string-mux'd action layer where a typo silently no-ops.

The `invoke`/`handle` channel name equals the `CondashApi` method name, so the typed interface anchors it on both sides. The **main → renderer push-event** channels (`tree-events`, `termData`, `menu-command`, …) have no such anchor — they are bare strings repeated between `webContents.send(...)` in main and `ipcRenderer.on(...)` in preload — so they live as named constants in `src/shared/ipc-channels.ts` (`EVENT_CHANNELS`). Reference that map from both ends rather than re-typing the literal.

For renderer-only features (UI states, animations, derived signals), only the renderer changes.

## Testing

```bash
make typecheck     # tsc --noEmit on both projects
make test          # build, then the Playwright E2E suite
make test-unit     # vitest unit tests
make deadcode      # knip — dead files / deps / duplicate exports
make gate          # the full fast lane under CI's umask 022
make test-changed  # the Playwright spec files changed since origin/main (after a build)
```

- **Pre-push gate** (wired by `make hooks`) — before every push, `make gate` runs the same five steps as the CI fast lane, locally; for a branch other than `main`, `make test-changed` then runs the Playwright spec files the branch changes. Both run under `umask 022` for CI parity: a gate under the dev host's ambient umask re-creates the masking it exists to catch. `CONDASH_SKIP_GATE=1` skips it once; the hook itself exits 0 for pushes that send no new commits. Full semantics: [Dev launch — Pre-push gate](../guides/dev-launch.md#pre-push-gate).
- **Vitest** (`make test-unit`) — `src/**/*.test.ts`. Fast. Pure-function tests (parsers, path helpers, regexes). `environment: 'node'`.

  Spawn-deadline heartbeat fixtures publish complete timestamps by synchronous same-directory staging and rename. Their forced-interleaving test checks the published value during truncation and partial staging writes without weakening the deadline liveness assertions.
- **knip** (`make deadcode`) — the dead-code / over-export guard, configured in `knip.json`. It fails the build on dead source files, dead / unlisted / unresolved dependencies, and duplicate exports (the grade that keeps re-added back-compat aliases and orphaned modules out). The pre-existing unused-export / unused-type backlog is graded `warn`: reported for a future sweep, but non-failing. The intentionally-tracked-but-unimported `electron-updater` devDependency is allowlisted in `knip.json`. This check is part of the CI fast lane, so it runs on every PR.
- **Playwright** (`make test`) — `tests/*.spec.ts`. Drives the real Electron app. Slower, more authoritative. While working, run only the related files (`npm run test -- <spec>`, after a build); the pre-push gate runs the ones the branch changes, and the full suite runs on the pull request. The Playwright fixture launches Electron with `CONDASH_FORCE_PROD=1` so the renderer loads the real `dist/` build, not the Vite dev server.

  Media flags belong in `bootApp({ electronArgs: [...] })` at process launch, including restarts; `beforeFirstWindow` gates app readiness, not Chromium startup.

For a feature that touches the dashboard's behaviour, prefer Playwright. The e2e suite seeds a temporary conception tree, exercises the feature, and asserts on real DOM + real file writes.

Driving the real Electron app means the suite opens an on-screen window unless it runs against a virtual display. On Linux, `make test` wraps the suite in `xvfb-run` when it's installed, so the window never appears or steals focus — the same thing CI does. `make test-headless` forces that wrap (and errors if `xvfb-run` is missing); `make test-visible` runs with the window visible when you want to watch a run. On macOS/Windows (no `xvfb`), `make test` runs visibly.

On a Wayland session there's a catch: Electron picks Wayland when `XDG_SESSION_TYPE` is `wayland`, over the virtual X `DISPLAY` that `xvfb-run` provides — so the window would still open on the real compositor and steal focus despite the wrap. The wrapped targets therefore set `XDG_SESSION_TYPE=x11` and drop `WAYLAND_DISPLAY` for the run, forcing Electron to render into Xvfb. (Electron 38 and later ignore `ELECTRON_OZONE_PLATFORM_HINT`.) `make test-visible` keeps Wayland on purpose.

## Style and conventions

- **`make format`** runs Prettier across `src/`. Run it before every commit. CI fails on unformatted code.
- **No comments unless the *why* is non-obvious.** Names already say *what*. See [`AGENTS.md`](https://github.com/vcoeur/condash/blob/main/AGENTS.md) for the longer version.
- **Don't add features beyond what the task requires.** Bug fixes don't need surrounding cleanup. Three similar lines beats a premature abstraction.
- **Small commits, descriptive subjects.** Imperative mood, ≤72 characters.
- **One PR per logical change.** A 30-line PR with one review cycle ships faster than a 300-line PR that needs three.
- **Config key casing is frozen.** The settings surface (`settings.json` / `condash.json`) mixes two casings for historical reasons and existing keys are never renamed (a rename is a breaking settings migration). A *new* key takes **snake_case** in the repo-entry / terminal-shell vocabulary (anything under `repositories[]`, the `terminal.xterm` block, the open-with slots) and **camelCase** for app/UI preference keys (everything else). A new key in an existing group follows that group's casing; when genuinely unsure for a new group, prefer camelCase. Never introduce kebab-case, PascalCase, or SCREAMING_SNAKE. A unit guard in `config-schema.test.ts` enforces snake-or-camel on every top-level key; the rule itself is documented in `config-schema.ts`'s header.
- **A new setting takes three places.** Its schema in `src/main/config-schema.ts`, its type in `src/shared/types/`, and its entry in `src/shared/settings-catalog.ts` (type, default, section, texts, choices, limits), from which the Settings window draws its line, its search and its default. A unit test names a missing schema or entry. A new top-level key goes in a few more places, listed in `AGENTS.md`.

## What the build pipeline produces

On Linux, `_build.yml` first checks that the AppImage it built really starts: `node scripts/check-appimage-launch.mjs release/condash-*.AppImage` fails the build unless `--version` prints the package version and the condash window opens, both without arguments and with the ones its desktop entry (the menu icon) uses. In CI it also refuses the placeholder version `0.0.0`. You can run it locally after `make package`: it needs `xvfb` and `x11-utils`, uses a throwaway `HOME`, and opens nothing on your screen.

After packaging and that check, `_build.yml` runs `node scripts/finalize-update-manifests.mjs release` once before uploading artifacts. The script refreshes the Linux AppImage's generated size and SHA-512, including legacy metadata, while preserving its filename and the `.deb` entry. Every `latest*.yml` reference must then match a regular installer file's exact flat name, size and SHA-512; macOS and Windows metadata are validated without rewriting. NSIS explicitly emits `condash.Setup.<version>.exe` so its actual filename and manifest agree. Missing/unsafe names, malformed manifests or other reference/name/size/hash drift fail the build before upload. For read-only local verification, run the same command with `--check`; it rejects stale AppImage metadata too. Auto-update remains disabled, and this metadata check never installs or launches an artifact.

```
make build       # → dist-electron/main/index.js, dist-electron/preload/index.js, dist/, dist-cli/, dist-notices/
make package     # → release/{*.AppImage, *.deb, *.dmg, *.exe, latest*.yml}
```

`electron` and the native module `node-pty` stay external — esbuild leaves them as `require()` calls. `node-pty` loads from `node_modules`, where `electron-rebuild` builds it against the bundled Electron's Node ABI at install time; `electron-builder` packages it as it is (`npmRebuild: false`).

Every other package is copied into the bundles, so `node-pty` is the only one in `dependencies`: electron-builder puts in the installer all that is listed there. A new package goes in `devDependencies`, whether the main process or the renderer uses it, unless it is native. `tests/package-dependencies.test.ts` fails otherwise.

The bundles hold the code of these packages without their licence files, so the build ends by writing `dist-notices/THIRD-PARTY-NOTICES.txt`: the name, version and licence of every library and font in the app, and of all that these libraries depend on. The installed app has it beside `LICENSES.chromium.html` (in `condash.app/Contents/` on macOS). The build fails when a library gives neither a licence text nor a licence name: add it to `scripts/licences/licences.json`. A library that a package has copied into its own files is found by the source map, the module comments or the `dependencies` of that package; when none of them shows it, name it under `copies` in the same file.

CI follows a two-gate model: a **pull request gate** (its fast half also runs on every push to `main`), and a **release gate** that runs the full suite again on the exact commit being published, then builds the installers. Three reusable workflows — `_fast.yml`, `_playwright.yml`, `_build.yml` — carry the actual work, so the build steps (and the AppImage launch check) live in exactly one place.

- **`.github/workflows/ci.yml`** is the pull request gate, and the only CI that runs on a PR. It runs on every `pull_request` to `main` (including drafts) and on every `push` to `main`. `_fast.yml` is one Ubuntu job: `prettier --check` + `npm run typecheck` + `npm run build` + `npm run test:unit` (both halves of the split suite) + `npx knip` (the dead-code guard). Target ≤ 90 s. On every pull request, docs included, `_playwright.yml` runs in parallel with it: the full Playwright suite, split by file over four machines (`--shard`). A test that passed only on retry is named in the run's annotations. No installer build. Its `ci-light-gate` aggregator must be green before a merge.
- **`.github/workflows/release.yml`** runs only on `v*` tag push, and is where the Linux and Windows installer builds actually run. `validate-tag` checks tag shape + tag SHA reachable from `origin/main` — the version is **tag-derived**, so `_build.yml` injects `${TAG#v}` into `package.json` before electron-builder and there is no committed version to match; then the suite runs **inline on the tagged commit** in sequence — `_fast.yml` → `_playwright.yml` → `_build.yml` — and only if all three pass does `publish` create the Release and upload the installers. The suite is run for real against whatever is tagged; there is no commit-status stamp to read and no requirement to tag any particular commit. Sequencing the lanes means a cheap format/type error aborts before the expensive Playwright and installer lanes start.
- **`.github/workflows/release-macos.yml`** runs when a `release` run completes, and only acts if that run succeeded for a `v*` tag. It builds the `.dmg` through the same `_build.yml`, from the tagged commit, and uploads it with its blockmap and `latest-mac.yml` into the existing Release. It is a separate workflow because macOS runners can queue for a long time: the Linux and Windows Release and the apt repo do not wait for it, so a new Release has no `.dmg` for a while. If it fails or never gets a runner, use **Re-run all jobs** on it; the assets are replaced in place. Like every `workflow_run` workflow, it runs the version on `main`, not the one in the tag.

`_build.yml` takes three optional inputs: `os` (JSON array of runner labels), `ref` (commit to build) and `tag` (source of the version). Without them, as in a manual dispatch, it builds all three OSes from the current ref; dispatch from a version tag, because the Windows build needs a valid version.

Because the installers are built only at tag time, installer build regressions surface there rather than on the PR — run `make package` locally before tagging if you want earlier signal. A tag whose commit is broken is caught before any Release is created: the failing lane stops the pipeline and `publish` never runs, so the tag stays in git but nothing public ships. The exception is a macOS-only build failure, which surfaces after the Release is out and leaves it without a `.dmg`. The Windows installer leg is the load-bearing build check: `build/installer.nsh`'s NSIS hooks only assemble into the full installer template when `electron-builder` runs, so NSIS warning 6010 (treated as an error) only surfaces in the matrix.

Every job in the release and docs chains declares a **`timeout-minutes`**. Without one a job inherits GitHub's 360-minute default, so a hung step burns six hours before the pipeline gives up — which is how release `v4.111.0` was lost: an unbounded `apt-get update` stalled on a dead runner mirror, ran out the Playwright lane's budget, and `build`/`publish` were skipped, leaving a tag with no Release. The ceilings are sized from measured run history (build legs 1.4–5.9 min, docs build ~1.6 min), not guessed.

Package installs go through the local composite action **`.github/actions/apt-install`** rather than a bare `apt-get` — it bounds each call with `timeout -k`, waits for the dpkg lock instead of failing instantly on it, installs the repo's apt policy for the whole job before it does anything else, and can skip entirely when the binary is already on the runner image. It deliberately does **not** retry: the failure it exists for is a mirror stall, which a retry does not help, and nesting retry budgets inside a timeout is how three earlier versions of it were wrong. Re-running the lane is the retry. Two traps are worth knowing before editing any of this:

- A step-level `timeout-minutes` on a step that `uses:` a composite action **does not** propagate into that action's steps ([actions/runner#1979](https://github.com/actions/runner/issues/1979)). The action carries its own `timeout`, and the calling job's ceiling is the outer net. There are deliberately no step-level ceilings on `uses:` steps in this repo — the one that remains, on `Install Playwright browsers`, is a plain `run:` step where it genuinely applies.
- `npx playwright install --with-deps` runs apt *inside* itself, out of reach of any argument. The action therefore writes `/etc/apt/apt.conf.d/99-ci-timeouts` for the whole job as its first act — before its own skip probe, so the policy lands even when the install is skipped. apt ships with `Acquire::Retries` at 0 and no dpkg lock wait for `apt-get`, so without it a dropped index fetch is simply lost and a lock held by `unattended-upgrades` fails instantly.

The aggregator job **`ci-light-gate`** must be green before a merge. GitHub does not enforce it today: branch protection does not require it, so check it yourself. It always runs, and reports success only when `fast` and `playwright` both succeeded; on a push to `main`, `playwright` is skipped and that counts as success. If branch protection ever requires a check, require this one and not the inner `playwright` checks, whose names change with the number of machines.

## Documentation changes

This documentation site lives at `docs/` in the same repo. The mkdocs nav is at `mkdocs.yml`. To preview locally:

```bash
pip install mkdocs-material
mkdocs serve     # → http://localhost:8000
```

Conventions:

- Every **content page** in `get-started/`, `tutorials/`, `guides/`, `reference/`, and `explanation/` declares its **Audience** at the top, immediately under the H1. Section index pages, the home page, `legal.md`, and the in-app help bodies under `docs/help/` are exempt.
- Diátaxis layout: tutorials teach, guides solve, reference looks up, explanation explains.
- Cross-link to neighbouring pages.
- `docs/help/*.md` is a **special case**: those six files are loaded from inside the packaged asar by the in-app Help menu. Keep them self-contained, and use **absolute `https://condash.vcoeur.com/…` URLs** for every off-page link — `help-modal.tsx` routes only `http(s)`, `mailto:`, and in-page anchors, so a relative link renders as clickable text that silently does nothing inside the app. The filenames are an allowlist (`src/main/help.ts`), mirrored in the `HelpDocName` union, the Help menu, the modal's title map, `electron-builder.yml`, and `tests/help-loader.spec.ts` — renaming or adding one means touching all six.

Every code change that affects user-visible behaviour ships with a docs update in the same commit.

!!! warning "CI catches only part of the docs drift"

    `tests/config-docs-drift.test.ts` checks `docs/reference/config.md` against the settings schema, and `tests/cli-docs-drift.test.ts` checks the CLI pages. The rest is barely checked, and no test can tell whether a sentence is still true. So behaviour can change with a green build and a wrong page — **the docs are only as current as the commit that changed the code**. That is why "same commit" above is a hard rule rather than a nicety.

Docs also do **not** deploy on merge. `.github/workflows/docs.yml` triggers on a completed `release` workflow run or a manual dispatch, so a docs-only fix reaches `condash.vcoeur.com` at the next tag (or when someone dispatches the workflow), not when it lands on `main`.

## Issues, PRs, releases

- **Issues** — file at [`github.com/vcoeur/condash/issues`](https://github.com/vcoeur/condash/issues). For bugs, include the OS, the condash version (**Help → About Condash**), and a minimal repro tree if you can.
- **PRs** — branch from `main`, open a PR against `main`. The PR template asks for a Summary, a Changes list, and an optional Impact / Watchpoints section.
- **Releases** — tagged `vMAJOR.MINOR.PATCH`. PATCH for bug fixes and docs; MINOR for new behaviour; MAJOR for breaking config or Markdown changes. The version is derived from the tag — **no version-bump commit**; push the tag on a merged commit and `release.yml`'s `publish` job runs automatically (gated behind the heavy CI matrix). `release-macos.yml` adds the macOS installer afterwards.

## What to work on

Three good places to start:

1. **Issues tagged `good first issue`** at the issue tracker.
2. **A page that has drifted.** Because [nothing in CI checks the docs](#documentation-changes), a careful read of one reference page against its source file is genuinely useful work, and it needs no build environment.
3. **A feature you want yourself.** condash exists because someone wanted it; the next feature probably will too.

Before starting on anything large, open an issue with the proposed approach and link to the values it serves. A 200-word issue saves a 2000-word PR rewrite.

## See also

- [Values](values.md) — the principles a contribution should serve.
- [Non-goals](non-goals.md) — things contributions should not try to be.
- [Internals](internals.md) — load-bearing invariants worth understanding before touching the main process.
- [`AGENTS.md`](https://github.com/vcoeur/condash/blob/main/AGENTS.md) — the developer-instructions file checked into the repo (CLAUDE.md is the [agedum](../reference/skill.md#the-harness-launcher-agedum)-rendered view, gitignored).
