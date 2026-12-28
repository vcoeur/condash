# /knowledge — verify (conception-wide audit)

Audit the conception tree for convention drift: stale `**Verified:**` stamps, LFS coverage gaps, large plain-git binaries, dangling cross-repo references from sibling apps pointing into conception, unresolved relative Markdown links / anchors and `**Transferred:**` targets, `knowledge/**/index.md` orphans/danglers, and done projects missing their knowledge-promotion check. Every check lives in `condash` — there is no separate Python script.

This is the conception-wide **sweep**: the batched audit + verify + fix workflow. Every audit lives under these two verbs.

Trigger: `/knowledge verify`.

## Procedure

1. **Run the verification + audit in two calls:**

   ```bash
   condash knowledge verify --max-age 90 --json
   condash audit --include all --json
   ```

   Stamps are owned by `condash knowledge verify` (returns `data.stale[]`, `data.fresh`, `data.unstamped[]`, `data.maxAge`). Everything else lives under `condash audit` (returns `{summary, issues[]}` with one entry per finding). Both are pure read-only.

   `condash audit` is the umbrella verb. `--include` accepts `all` or any subset of `lfs,binaries,cross-repo,worktrees,index,links,stale-index,stale-verification,check-knowledge-deferred,check-knowledge,hooks`; the default (no flag) runs all checks. Use a narrower `--include` when iterating on a single class of finding.

2. **Triage by check and severity.**

   `condash audit` issues carry severity `error` (essential file missing — investigate first) > `warn` (real drift) > `info` (heuristic or freshness signal, defer unless asked).

3. **Report the punch-list** and handle each check per the rules below. Always confirm a batch of fixes with the user before writing — never auto-edit one issue, ask, then auto-edit the next.

## Handling by check

### Stale stamps (`condash knowledge verify` → `data.stale[]`)

One row per **file** whose oldest `**Verified:** YYYY-MM-DD <where>` stamp is older than `--max-age` days. Each row carries `relPath`, `line`, `verifiedAt`, `where`, `ageDays` for that oldest stamp, plus `stampCount` and `newest` (`{verifiedAt, line, where, ageDays}`). When `stampCount > 1` the file is sectioned: only the claim at `line` aged out, so say that in the punch-list rather than presenting the whole file as unread. List as a punch-list. For each stale stamp, optionally verify the SHA is still reachable:

```bash
git -C <workspace_path>/<app> rev-parse --verify <shortsha>
```

If unreachable, mark `SHA missing` — the fact may need re-verifying even if still correct. **Never auto-bump** — a bumped stamp without a re-read is a lie about freshness. Suggest the user re-read the current state of each referenced app and refresh each stale claim via `condash knowledge stamp <path> --line <row.line> --where <new-where>`. Pass `--line` from the row: on a sectioned file, stamping without it refuses, and stamping the wrong line would refresh a claim nobody re-read.

### `lfs` (report only — applying it is the user's step)

A `*.pdf|*.png|*.jpg|*.jpeg` under `projects/` is not tracked by git-lfs. Group the paths and report sizes (in `fix.sizeKb`). Tracking a path takes `git` commands that write **in the conception checkout**, which agents never run — so hand the commands over instead of running them:

```bash
git -C <conception-path> lfs track <path>
git -C <conception-path> add <path>
```

The user stops there too: the sweeper does the commit.

### `binaries` (informational)

A binary under `projects/` is > 50 kB and not in git-lfs. Usually resolved by fixing the matching `lfs` issue. Mention in the summary; don't act unless the file is intentionally plain-git.

### `cross-repo` (flag only)

A sibling app's `AGENTS.md` (or a legacy `CLAUDE.md`) references `../../conception/...` and the target doesn't resolve. Don't auto-fix — the reference may need re-pointing to a renamed file, not removal. For each:

1. Use `condash knowledge retrieve <name>` to find a likely renamed target.
2. If confident, propose the new path.
3. If not, propose removal.
4. Confirm before editing the sibling repo's instruction file — cross-repo writes affect other projects.

### `worktrees` (informational; offer setup)

Items declaring an active `branch` field but no on-disk worktree. Offer `/projects worktree setup <branch>` per missing branch. Don't auto-create — worktree setup has side effects (env copy, install).

### `index` (auto-fix candidate)

`knowledge/**/index.md` orphans (body files not listed in their parent index) and danglers (entries pointing at missing files). Both are fixed by `/knowledge index` (which calls `condash knowledge index`). Suggest running it.

### `links` (editorial)

Relative Markdown links under `knowledge/` and `projects/` whose target or heading anchor is missing, plus `**Transferred:**` markers whose bare-backticked or Markdown-link target no longer exists. The check ignores external schemes and code examples, and understands URL-encoded path segments, duplicate GitHub-style heading slugs, and explicit HTML anchors. Do not auto-fix: find the renamed target or remove the stale reference only after confirming the intended relationship.

### `check-knowledge` (editorial; mechanical recording)

A `status: done` project whose **last timeline entry isn't `Checked knowledge promotion`** — its promotion review is missing or stale. There is no one-shot auto-fix: the review is editorial. For each flagged project:

1. Do the real review — `condash projects scan-promotions <slug>` surfaces candidate findings; walk each through the three-question durability test and promote the durable ones via `/knowledge update` (stamping the origin `**Transferred:**`).
2. Record the result **mechanically, with a complete date**: `condash projects check-knowledge <slug> --record`. Never hand-type the marker — the verb keeps the date and format consistent. When closing only after this review, `condash projects close <slug> --knowledge-checked` records the same acknowledgement after `Closed.`; ordinary close does not.

The check may light up a **large historical backlog** (legacy done projects that predate the rule). There is deliberately no mass/backfill writer: stamping `Checked knowledge promotion` on a project nobody reviewed would make the marker lie. Work the backlog down the honest way — a real review per project (step 1–2), oldest or most-likely-to-have-promotions first — or leave the rest flagged as the genuine "not yet reviewed" TODO it is.

### `check-knowledge-deferred` (editorial)

A deferred promotion (`[knowledge-recheck:pending]`) whose blocking PR may now have merged. Re-run the three-question test; promote via `/knowledge update` or drop, then close the loop with a `[knowledge-recheck:done]` timeline marker. Never auto-promote.

## What this does *not* do

- **Does not auto-bump stamps.** A bumped stamp without a re-read is a lie about freshness.
- **Does not check content accuracy.** Only dates, SHAs, LFS coverage, and tree structure. A stamp may be fresh and still wrong if the original author got the facts wrong.
- **Does not rewrite body content.** Every refresh is a human decision.

## Related

- `/knowledge update` — what the user runs after re-reading an app's current state to refresh a stale claim.
- `/knowledge index` — regenerates `knowledge/**/index.md` trees. Fixes `index` audit findings.
- `condash projects check-knowledge <slug> --record` — record the knowledge-promotion marker mechanically (consistent date), after a real review. Resolves a `check-knowledge` finding for that project.
- `/projects worktree status` — surfaces the `worktrees` mismatch findings on the projects side.
