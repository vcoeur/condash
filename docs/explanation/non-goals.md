---
title: Non-goals · condash explanation
description: Things condash will deliberately not do. Each entry has a why — read it before opening a "while we're at it" PR.
---

# Non-goals

> **Audience.** Developer — anyone considering a change to condash.

Things condash will deliberately not do. Each entry has a *why* — read it before opening a "while we're at it" PR.

## No code editing in condash

condash is a Markdown reader/editor and a project dashboard. Source files (`.ts`, `.py`, `.tsx`, etc.) open in the user's IDE via the `open_with` slots. The CodeMirror editor inside the renderer is for Markdown content only — project READMEs, knowledge notes, and item notes. Config is not a text-editing surface by default: the Settings modal is a set of typed form controls, with **Open settings.json** / **Open .condash/settings.json** buttons that hand the file to your OS default handler when you want the raw thing. Raw JSON does remain editable — the note editor gives any `.json` file JSON highlighting, and `src/main/write-config.ts` routes those saves back through the same zod canonicalisers the form uses — but the typed form is the surface the product is designed around.

**Why**: an IDE is a different product. Trying to be one would mean LSP integration, language servers, multi-file refactoring, debugger UI — none of which serve the dashboard's role. Users already have a real IDE configured via `open_with.main_ide`.

## No general-purpose terminal

The xterm pane has two roles, and only two:

1. **Log view** for dev apps started by the Run button — see the output of `make dev` without context-switching.
2. **Project-scoped shell** so the user can interact with an AI agent or scripts in the right cwd without leaving condash.

Features that would push it toward "competing with your real terminal" — **nested splits** (beyond the 2-column dock), advanced multiplexing, **shell-history *text* search**, theme picker, GPU-acceleration tuning — are out of scope. The user already has Konsole / iTerm / Wezterm / etc. configured via `open_with.terminal`.

What *is* in scope, even though one could argue it edges toward "real terminal":

- **A 2-column dock** with cross-column tab drag-and-drop. The user often works two projects at once and wants to see both shells side-by-side without launching out. No further nesting — at most two columns.
- **Output search inside the live session** (Ctrl+F via `addon-search`). The searchable buffer is the visible session output, not a multi-session history database.
- **Prompt-jump navigation** (Ctrl+↑/↓ on OSC 133 marks). Moves between prompts within the current session — a navigation aid for long output, not a history grep.
- **Programming-font ligatures** as a single on/off toggle in the settings modal. One binary preference, not a configuration surface; ligatures off by default.

**Why**: terminal emulators are a mature product category. Reinventing one inside an Electron renderer is a poor trade. The pane exists because *embedding* unlocks the live runner badge, the per-repo Stop button, and the bottom-of-window status board — none of which a launched-out terminal can provide. The four in-scope items above are the ones that make the *embedded* dock usable for its two roles; everything beyond them is the user's real terminal's job.

## No JSON-format migration

`.condash/settings.json` stays JSON. Migrating to YAML, TOML, or a fenced Markdown block is a non-goal.

**Why**: see [Config files](../reference/config.md) — stdlib parsing, strict schema validation, reliable in-app editing. A Markdown-first tree can comfortably contain one structured-data file.

## No LSP / code intelligence

No language server integration, no go-to-definition, no diagnostics. Even for Markdown — the editor is plain CM6 with Markdown syntax highlighting and wikilink decoration, nothing more.

**Why**: same reason as "no code editing." The IDE owns this surface.

## No recording of terminals

condash keeps the output of a terminal in memory, for as long as the tab is open. It writes none of it to disk, and Search does not cover it.

**Why**: condash did record terminals until `v4.161.0`, and it was not used: see [Removed features](#removed-features). Agents such as Claude Code, Codex and opencode keep their own logs, and reading those is a possible later direction, not planned.

## No multi-window UI

One visible `BrowserWindow`. Modals (note, PDF, help, settings) are in-renderer overlays. The terminal pane is a bottom strip in the same window.

The one exception is invisible by design: **Export as PDF** spins up a hidden, sandboxed, script-free `BrowserWindow` (`src/main/export-pdf.ts`) purely so `printToPDF` captures the rendered note — markdown or visual (`.mdx`, `.note.html`) — and not the app UI. It never shows, never takes focus, and is destroyed when the print returns.

**Why**: window state is hard. Multi-window means restoring layouts, focus tracking, drag-between-windows. The dashboard's job is "one place to see what's going on" — multiple windows fight that goal.

## No code signing / OS-store distribution (yet)

condash ships unsigned `.deb`, `.AppImage`, `.dmg`, and `.exe` builds. Code-signing certificates and the App Store / Microsoft Store funnels are out of scope until there's a clear request from a user blocked by signature requirements.

**Why**: cost (certs, store fees, review cycles) without a current audience. Re-evaluate when someone hits a blocker that the [SmartScreen / Gatekeeper bypass](../get-started/index.md#install) doesn't solve.

## No telemetry / usage reporting

condash collects nothing and phones home for nothing.

**Why**: it's a personal-tool category. Telemetry would buy us nothing the user can't tell us directly.

## No HTTP API or browser frontend

The Electron build talks IPC end-to-end. There is no embedded HTTP server, no `condash-serve` headless mode (the Tauri lineage shipped one), and no `127.0.0.1:<port>` to drive Playwright at. End-to-end tests run inside Electron itself.

**Why**: a dual front door (HTTP + IPC) is twice the surface to keep coherent. The Tauri build needed HTTP because Tauri *is* an HTTP server wrapped in a webview; Electron has direct IPC, so the cost-benefit collapses.

## No shared checkout / no cross-machine lock

The sync lock is a pid-based file under the git dir (`condash-sync.lock`) — it arbitrates between cooperating processes on the **same machine** and nothing else. Two machines pointed at one shared checkout (NFS, SSHFS, a VM's shared folder) cannot be made safe: pids are not globally unique, and file locking over those filesystems is not reliable. Collaboration works by giving each machine its own checkout, all pushing to one shared remote. Default `ff-only` refuses divergence; opt-in [safe-merge](../guides/auto-commit.md#safe-merge-recovery) can join clean/generated-row-only histories in isolation and apply only to a rechecked clean checkout. It is not a general conflict resolver or a lock against arbitrary editors.

**Why**: a cross-machine lock is a distributed-systems problem; each collaborator rebasing their own checkout is a solved one. A second writer on a shared checkout would also reintroduce the three-way corruption the sweeper exists to dissolve.

## Removed features

Four features were built, shipped, and then removed because they were not used. To look at one again, read the old file from the last tag that has it: `git show <tag>:<path>`. `git ls-tree -r --name-only <tag>` lists the files of a tag.

| Feature | Last version |
|---|---|
| Dashboard, Automations | `v4.147.1` |
| Voice | `v4.159.0` |
| Logs | `v4.161.0` |

- **The Dashboard** was the first tab of the terminal pane. A language model wrote a summary of each terminal and a title for its tab. Code: `src/main/dashboard/`, `src/renderer/panes/dashboard.tsx`. Guide: `docs/guides/dashboard.md`.
- **Automations** was a working pane of saved agent prompts with fields to fill in, run by hand or on a schedule without a tab. Code: `src/main/tasks.ts`, `src/main/task-scheduler.ts`, `src/renderer/panes/tasks.tsx`. Guide: `docs/guides/tasks-pane.md`.
- **Voice** was two buttons in the terminal strip and a push-to-talk shortcut. **Dictate** recorded the microphone and typed the transcript in the terminal tab; **Read** read the recent output of the tab aloud. Both sent their data to OpenRouter. Code: `src/main/voice/`, `src/main/ipc/voice.ts`, `src/shared/voice-capture.ts`, `src/renderer/ptt.ts`, `src/renderer/terminal-pane/voice-session.ts` and `voice-recorder.ts` next to it, `src/renderer/settings-modal-parts/sections-voice.tsx`. Guide: `docs/guides/voice-dictation.md`. Rules: "Voice dictation + readback" in `AGENTS.md`.
- **Logs** recorded the output of each terminal tab in a text file, when *Record terminal sessions to disk* was on. A working pane listed the sessions by day and opened one in a window with its own search. Search had a **Logs** filter, and `condash logs` listed, read and followed the same files for scripts and agents. Code: `src/main/terminal-logger.ts` and `terminal-logger-janitor.ts`, `seal-orphan-logs.ts`, `logs-format.ts`, `logs-query.ts` and `logs-redact.ts` next to them, `src/main/ipc/logs.ts`, `src/cli/commands/logs.ts`, `src/renderer/panes/logs.tsx`, `src/renderer/logs-modal.tsx`. Guide: `docs/guides/logs-pane.md`. Rules: "Per-conception logs" in `AGENTS.md`.

Their settings (`dashboard`, `taskConfig`, `cardMinWidth.tasks`, `voice`, `terminal.logging`, `cardMinWidth.logs`) are dropped from an older file when it is read, and leave the file at the next save the app makes. The API keys in `dashboard` and `voice` go with them: copy a key you still need first. Voice stored no other file, and `~/.config/agents/.env`, which it only read, is untouched. The files of the other three stay where they are, and condash no longer reads, changes or deletes them (auto-commit still commits `tasks/`, like any other file of the tree):

| Path in the conception | What it holds | Can be deleted |
|---|---|---|
| `.condash/dashboard/` | Old summaries of terminal output | Yes |
| `.condash/logs/YYYY/MM/DD/` | Old recordings of terminal output, which may hold secrets that were printed. Nothing trims them any more: they stay until you delete them | Yes |
| `.condash/scheduled/<slug>/`, `.condash/manual/<slug>/` | Recorded runs of Automations | Yes |
| `tasks/<slug>/` | Your prompts (`task.json`, `prompt.md`) | Yes, if you no longer want them |

**Why**: an unused feature still has to be maintained. The Dashboard and Automations each cost a scheduler or a model call in the background, their own settings and their own stored files. Voice added cases to Settings, the keyboard, the focus and the terminal strip, and needed the microphone permission. Logs parsed all terminal output a second time in the main process, and needed its own rules for crashes, trimming and reading a file while it is written. For a prompt you run often, use a [project action](../reference/config.md#terminalprojectactions) bound to an agent; for a schedule, use your system's timer.

### If voice is built again

- Keep the keys and every network call in the main process, and remove keys from errors. Ask for the microphone for the app window only, never for a webview.
- Fix the target tab when the recording starts. Insert the final text once, without Enter, and never retry a stop whose result is unknown: the text may already be there.
- Give each recording its own owner. A key release, a late reply or a cancel acts on that recording only, and every way out (tab closed, controls gone, window left) releases the microphone.
- Captions are a preview: show them outside the terminal, and transcribe the whole recording again at the end.
- Never switch to another provider or model after an error. Say what failed, and whether something was inserted.
- Keep it off by default, and test it with Chromium's fake microphone and no key, so that no test reaches a provider.

### If Logs is built again

- Read the logs that agents already keep before writing new ones: a second copy of the same session has to be parsed, trimmed and protected.
- Keep it off by default, and never promise to remove secrets: patterns miss some.
- Write each new line once. Rewriting the whole file at each save costs more as the session grows; only the part of the screen that can still change needs a rewrite.
- Never let a failed write replace the history of a file with what is still in memory: retry at the next save.
- Close the file of a session that a crash left open, but only when its terminal is not alive.
- Scan the output once and share the result: a second full parse in the main process slows the whole app.

## Revision log

### 2026-12-28 — Logs removed

The recording of terminals is gone, with its pane, its search filter, its settings and `condash logs`. The recordings already on disk stay, and are no longer trimmed. "No log search index" lost its subject and is now "No recording of terminals". [Removed features](#removed-features) says where to find the code.

### 2026-12-28 — Voice removed

Dictate, Read and push-to-talk are gone, with their settings and the microphone permission: no page of condash can use the microphone or the camera. [Removed features](#removed-features) says where to find the code.

### 2026-12-26 — the Dashboard and Automations removed

Both are gone from the app, and [Removed features](#removed-features) says where to find them.

### 2026-10-01 — opt-in isolated divergence recovery

`safe-merge` adds conservative two-parent recovery without changing `ff-only`, rebasing or introducing a cross-machine lock. Human conflicts remain manual; one desktop notification per session-scoped blocked episode makes retained local commits visible.

### 2026-08-01 — collaboration revamp

The sweeper now fetches before pushing and fast-forwards an ahead-only remote, so a small team sharing one conception remote keeps every push a fast-forward; on a genuine divergence it commits local work but refuses to push until a human runs `git pull --rebase`. The "no shared checkout / no cross-machine lock" entry is new: multi-machine collaboration stays per-checkout, and the pid-based lock remains single-machine by design.

### 2026-04-30 — terminal pane scope revision

The "No general-purpose terminal" entry was rewritten. The four post-`v2.0.0` features that the original prose forbade — 2-column dock, cross-column tab DnD, in-pane output search (Ctrl+F), and the ligature toggle — were not silent drift. They each serve the dock's two roles (log view + project-scoped shell) inside the embedded constraint, and the user explicitly wants them. The revised entry lists them as *in-scope* with the constraint that any further expansion (nested splits, multi-session search, theme picker, etc.) remains out.

OSC 133 prompt-jump (Ctrl+↑/↓) was added at the same time as the revamp; it navigates landmarks inside the current session and is therefore on-pillar with "log view", not a history grep.

The "no shell-history search" bullet was sharpened to "no shell-history *text* search" so that prompt-jump and live-output Ctrl+F aren't ambiguous.

## How to update this document

This file is *append-only in spirit*: don't soften an existing non-goal silently. If you think one needs revisiting, open an issue with a concrete user story, get sign-off, then edit the entry **and** add a dated paragraph to the Revision log explaining what changed and why. Removing a non-goal is a deliberate scope expansion, not a cleanup.
