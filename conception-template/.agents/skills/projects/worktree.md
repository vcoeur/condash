# /projects — worktree (multi-repo branch management)

Multi-repo items use git worktrees at `<worktrees_path>/<branch>/<repo>/`, grouped by branch name. Worktrees let us work on several items simultaneously without switching branches in the main working copies at `<workspace_path>/<repo>/`. Both paths come from `.condash/settings.json` at the conception tree root.

The CLI owns the multi-app derivation, the protected-set logic, and the per-repo `git worktree` calls. The skill just translates user intent into CLI calls.

**The three raw `git` steps below are deliberate.** Switching a primary checkout's branch (`setup` step 3), fetching before setup (`setup` step 4), and deleting a local branch (`remove` step 4) all run in a **main app checkout** — never in the conception, where agents run no `git` command that writes. They are also outside this skill's tool grant on purpose: each needs the user's go-ahead, and a `git branch -d` refusal has to reach them rather than being swallowed.

```
/projects worktree <action> [branch]
```

| Action            | Meaning                                                                                              |
|-------------------|------------------------------------------------------------------------------------------------------|
| `setup <branch>`  | Create worktrees for every repo in the union of `apps` across items declaring `<branch>`.             |
| `remove <branch>` | Remove this branch's worktrees, protected-set aware.                                                  |
| `check <branch>`  | Per-repo state for one branch (declaring items, on-disk worktrees, local branches).                   |
| `list` / `status` | All repos with their worktrees + `branch` mismatch audit.                                             |

## `setup <branch>`

1. Confirm with the user.
2. `condash worktrees check <branch> --json` — preview which repos will get worktrees, what's already in place, and what's blocked (primary checkout already on the branch, pinned repos, etc.). Show this preview before acting.
3. **For every repo where `data.repos[].primaryOnBranch` is true** (the main checkout currently has the branch), the worktree can't be added until the primary moves. Ask the user which branch to switch the primary to, then `git -C <workspace_path>/<repo> checkout <other-branch>`. (This is the one operation the CLI defers to skill prose — it requires a user decision the CLI can't make.)
4. **Run setup:**

   ```bash
   condash worktrees setup <branch> [--no-env] [--no-install] [--base <ref>] --json
   ```

   **Per-repo `env: [...]`** in `.condash/settings.json` is the canonical way to copy gitignored files (e.g. `[".env", ".env.local"]`) from the primary into the worktree. Applied **unconditionally when set** — pass `--no-env` to skip. Re-running setup on an already-present worktree is **not** a no-op: it backfills only the declared files that worktree is missing, leaving a deliberately divergent copy (different ports so two branches run side by side) untouched. That is the repair for a worktree made by a raw `git worktree add`, made before `env:` was declared, or set up once with `--no-env`. `--no-env` suppresses both paths; `install:` deliberately does not re-run on the already-present path.

   **Per-repo `install: <cmd>`** in `.condash/settings.json` runs after the worktree is created (npm/pnpm/uv/etc.). Run **unconditionally when set** — pass `--no-install` to skip. Repos without an `install:` declaration are silently no-op.

   **Base ref.** The CLI reads `base` from every item declaring `<branch>` and uses it as the start point for new branches. All declaring items must agree on the base (the call fails with the disagreeing slugs otherwise). `--base <ref>` overrides the README field for one-shot setups. When no item declares `base` and `--base` isn't passed, new branches are created off the repo's default tip.

   **Fetch before setup.** Setup never fetches. With no declared base, a new branch starts from `origin/HEAD` as the clone last saw it, or from local `main` / `master` when `origin/HEAD` is unset (and from the main checkout's `HEAD` when neither exists); with a declared base, it starts from that ref as it stands in the clone. Before running setup, `git -C <workspace_path>/<repo> fetch origin` for each declaring repo. If the base is a local branch (a declared `develop`, or the `main` / `master` fallback), fast-forward that branch too; an `origin/…` base needs only the fetch. Without this, the branch starts from a stale base and you may re-implement or conflict with already-merged work, surfacing only at PR time.

   The CLI:
   - reads `apps` from every item declaring `<branch>` and unions the top-level repos,
   - skips repos with `pinned_branch:` (those track a different axis),
   - calls `git worktree add` per repo (creates the branch with `-b <branch> <base>` when missing),
   - blocks any repo whose declared `<base>` doesn't resolve locally — the reason field tells you to `git fetch` or create the base first,
   - returns `{created[], alreadyPresent[], blocked[], envCopied[], installRan[], base}` — `envCopied[]` covers the creation copy and the already-present backfill alike, and lists only files actually written, so a backfill that found everything in place contributes no entry.

5. **Final report.** End with the absolute worktree path on its own line, ready to paste:

   ```
   Worktree ready at: <worktrees_path>/<branch>/
     <repo-1>/  <repo-2>/  ...
   Next: `cd <worktrees_path>/<branch>/<repo>`.
   ```

## `remove <branch>`

1. Confirm with the user.
2. `condash worktrees check <branch> --json` — preview the state.
3. **Run remove:**

   ```bash
   condash worktrees remove <branch> [--repo <r>...] --json
   ```

   The CLI:
   - resolves the protected set (other active items on the same branch keep their worktrees),
   - calls `git worktree remove` per non-protected repo,
   - rmdirs `<worktrees_path>/<branch>/` if it's empty after,
   - returns `{removed[], protected[], notPresent[], parentRemoved}`.

   `--repo` overrides the Apps-derivation: useful when the closing item shares the branch with another item but you only want to remove the closing item's repos.
4. **Local branch cleanup** stays in skill prose because `git branch -d` refusal must surface to the user. For each `data.removed[].repo`:

   ```bash
   git -C <workspace_path>/<repo> branch -d <branch>
   ```

   If `-d` refuses, surface the message and stop. Don't fall back to `-D`. Don't push-delete the remote — that's GitHub's responsibility (the "Delete branch" button on the merged PR).

## `check <branch>`

```bash
condash worktrees check <branch> --json
```

Returns `{branch, worktreesRoot, declaringItems[], repos[], missing[], orphan[]}`. Each repo row carries `worktreeExists`, `localBranchExists`, `primaryOnBranch`, and an optional `pinnedBranch`.

Use this before any setup/remove, and any time the user asks "what's the state of branch X?".

## `list` / `status`

```bash
condash repos list --include-worktrees --json
condash worktrees mismatch --json
```

The first call returns every configured repo with its worktrees (path / branch / primary / dirty count). The second flags items declaring `branch` but missing the on-disk worktree — offer `/projects worktree setup <branch>` per missing branch.

Format the directory listing so the absolute path is the first line of each block, copy-paste ready.

## Per-repo overrides

A repo entry in `.condash/settings.json` may carry a `pinned_branch:` field; when set, the repo always stays on that branch and is **never** included in worktree setup, even when listed in a project's Apps. The CLI honours this automatically. Use this for repos whose branch tracks a different axis (e.g. a benchmark harness pinned to `main`, with the version under test selected by an in-tree config file).

**Multiple items on the same branch** is fine — worktrees are per-branch, not per-item. `remove` honours the protected set so closing one item never yanks worktrees out from under another.
