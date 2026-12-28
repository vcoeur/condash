// Inline runner rows for the Code pane. Each surfaces one code-side terminal
// session — typically a `make run` started via the repo's Run button — with
// repo / branch metadata, a collapsible mini xterm (~20 lines), and a pop-out
// button that re-sides the session to "my" so it lives in the bottom pane.

import {
  createComputed,
  createEffect,
  createSignal,
  createMemo,
  For,
  on,
  onCleanup,
  Show,
} from 'solid-js';
import type { TermSession, RepoEntry, TerminalXtermPrefs, Worktree } from '@shared/types';
import type { MountedTerm } from './xterm-mount';
import { rendererPerf } from './perf-renderer';
import { decideFit, MAX_FIT_ATTEMPTS } from './terminal-pane/fit-when-ready';
import { createTransitionBuffers } from './terminal-pane/transition-buffers';
import { Caret } from './icons';
import { StopIcon } from './icons';

interface CodeRunRowsProps {
  visible: boolean;
  sessions: readonly TermSession[];
  repos: readonly RepoEntry[];
  xtermPrefs?: TerminalXtermPrefs;
  onClose: (id: string) => void;
}

/** Single parent listener fans out term events into per-row handlers.
 *  Previously each row registered its own `onTermData` / `onTermExit`
 *  subscription — N rows meant N main↔renderer bridge listeners and N
 *  per-event no-op id checks. Rows now claim/release a slot in these
 *  Maps on mount/cleanup. */
type DataHandler = (data: string, epoch: number) => void;
type ExitHandler = (code: number) => void;

export function CodeRunRows(props: CodeRunRowsProps) {
  const dataHandlers = new Map<string, DataHandler>();
  const exitHandlers = new Map<string, ExitHandler>();

  const offData = window.condash.onTermData(({ id, data, epoch }) => {
    dataHandlers.get(id)?.(data, epoch);
  });
  const offExit = window.condash.onTermExit(({ id, code }) => {
    exitHandlers.get(id)?.(code);
  });
  onCleanup(() => {
    offData();
    offExit();
  });

  // A row that leaves with the focus gives it to the row that takes its place, never to
  // the Stop button there.
  let list: HTMLDivElement | undefined;
  let focusedIndex = -1;
  const rows = (): Element[] => [...(list?.children ?? [])];
  const count = (): number => props.sessions.length;
  createComputed(
    on(count, () => {
      focusedIndex = rows().findIndex((row) => row.contains(document.activeElement));
    }),
  );
  createEffect(
    on(
      count,
      (left) => {
        if (focusedIndex < 0 || document.activeElement !== document.body) return;
        const row = left > 0 ? rows()[Math.min(focusedIndex, left - 1)] : undefined;
        const heir = row?.querySelector<HTMLElement>('.code-run-head');
        (heir ?? document.getElementById('code-tab-runs'))?.focus();
      },
      { defer: true },
    ),
  );

  return (
    <Show when={props.sessions.length > 0}>
      <section class="code-runs">
        <div class="code-runs-list card-grid" ref={list}>
          <For each={props.sessions}>
            {(session) => (
              <CodeRunRow
                visible={props.visible}
                session={session}
                repos={props.repos}
                xtermPrefs={props.xtermPrefs}
                dataHandlers={dataHandlers}
                exitHandlers={exitHandlers}
                onClose={() => props.onClose(session.id)}
              />
            )}
          </For>
        </div>
      </section>
    </Show>
  );
}

function repoMeta(
  repos: readonly RepoEntry[],
  name: string | undefined,
  cwd: string | undefined,
): { repo?: RepoEntry; branch?: string; displayName?: string } {
  if (!name) return {};
  const repo = repos.find((r) => r.name === name);
  if (!repo) return {};
  // Match the session back to the specific worktree it was spawned in via
  // `cwd`, mirroring the repo-card resolution in `panes/code.tsx`. Falling
  // back to the primary worktree (as the previous version did) mislabels
  // every non-default-branch run as the primary's branch.
  const worktrees: readonly Worktree[] = repo.worktrees ?? [];
  let branch: string | undefined;
  if (cwd) {
    const wt = worktrees.find((w) => w.path === cwd);
    if (wt) {
      branch = wt.branch ?? '(detached)';
    } else if (cwd === repo.path) {
      branch = worktrees.find((w) => w.primary)?.branch ?? undefined;
    }
  }
  // The `#handle` titles the active-run row, matching the repo card.
  const displayName = `#${repo.handle}`;
  return { repo, branch, displayName };
}

function CodeRunRow(props: {
  visible: boolean;
  session: TermSession;
  repos: readonly RepoEntry[];
  xtermPrefs?: TerminalXtermPrefs;
  dataHandlers: Map<string, DataHandler>;
  exitHandlers: Map<string, ExitHandler>;
  onClose: () => void;
}) {
  // Active-run rows start collapsed — the user may have many running, and an
  // auto-expanded xterm grabs vertical space they didn't ask for. Click the
  // header to peek in.
  const [expanded, setExpanded] = createSignal(false);
  const meta = createMemo(() => repoMeta(props.repos, props.session.repo, props.session.cwd));

  const stopLabel = (): string => {
    const branch = meta().branch;
    return `Stop ${props.session.repo ?? 'the run'}${branch ? ` on ${branch}` : ''}`;
  };

  // Build the xterm element once and re-park it under the row's host every
  // time the row is expanded. Disposing on collapse loses the live stream
  // and the scrollback — which the previous version did, leaving an empty
  // terminal after expand/collapse cycles.
  const xtermElement = document.createElement('div');
  xtermElement.className = 'xterm-host';
  let host: HTMLDivElement | undefined;
  let mounted: MountedTerm | null = null;
  let mountPromise: Promise<void> | null = null;
  // Main does not order `termData` against the `termAttach` reply: output that
  // comes before the Terminal exists waits here, and output older than the
  // attach is skipped, since the replay holds it.
  const parked = createTransitionBuffers();
  let attachedEpoch = 0;
  // Set by onCleanup. A mount completing after the row unmounted would
  // otherwise leak a live Terminal on a detached element, pinned in
  // `liveTerms` forever — dispose it immediately instead.
  let disposed = false;

  const ensureMounted = (): Promise<void> => {
    if (mounted) return Promise.resolve();
    if (mountPromise) return mountPromise;
    mountPromise = (async () => {
      // xterm + its addons are dynamic-imported on first terminal open so they
      // stay out of the boot chunk (the module is cached after the first load).
      // The pty's geometry rides along on the same Promise.all: the replay below
      // is a raw pty tail, and parsing it at xterm's 80×24 default wraps every
      // row a wider pty emitted. An alternate-screen `run:` command (bacon,
      // cargo-watch, an agent) is affected exactly as a "my terms" tab is —
      // and this pane has no Refresh affordance to repair it afterwards.
      const [{ mountXterm }, attach, geometry] = await Promise.all([
        import('./xterm-mount'),
        window.condash.termAttach(props.session.id),
        Promise.resolve(window.condash.termGeometry?.(props.session.id) ?? null).catch(() => null),
      ]);
      // The row may have unmounted while the chunk / attach were in flight —
      // bail before creating the Terminal (mountXterm itself is synchronous).
      if (disposed || !expanded() || !props.visible) {
        mountPromise = null;
        parked.clear();
        return;
      }
      mounted = mountXterm(xtermElement, props.session.id, {
        replay: attach?.output,
        geometry: geometry ?? undefined,
        prefs: props.xtermPrefs,
      });
      attachedEpoch = attach?.epoch ?? 0;
      parked.dropBefore(props.session.id, attachedEpoch);
      mounted.term.write(parked.take(props.session.id));
    })();
    return mountPromise;
  };

  /** Fit the run row's terminal to its host, retrying while the just-expanded row
   *  is still resolving its box. Guarded by the same `decideFit` the terminal
   *  pane uses: `FitAddon.proposeDimensions()` clamps a zero-height host to a
   *  finite 2×1 instead of failing, and committing that resizes the run's pty to
   *  a screen no program can draw into. */
  const fitRunTerm = (attemptsLeft = MAX_FIT_ATTEMPTS): void => {
    const term = mounted;
    if (!term || disposed || !expanded() || !props.visible) return;
    let dims: { cols: number; rows: number } | undefined;
    try {
      dims = term.fit.proposeDimensions();
    } catch {
      dims = undefined;
    }
    const action = decideFit(dims, attemptsLeft, {
      width: xtermElement.clientWidth,
      height: xtermElement.clientHeight,
    });
    if (action === 'retry') {
      requestAnimationFrame(() => fitRunTerm(attemptsLeft - 1));
      return;
    }
    if (action === 'giveup') return;
    try {
      term.fit.fit();
    } catch {
      /* host not laid out yet */
    }
  };

  // Re-attach the xterm element to whichever host node is currently mounted.
  // createEffect re-runs when expanded() flips back on.
  createEffect(() => {
    if (!expanded() || !props.visible || !host) {
      // Collapsed row → release the WebGL context back to the pool (F1).
      mounted?.setVisible(false);
      return;
    }
    void ensureMounted().then(() => {
      if (disposed || !expanded() || !props.visible) {
        mounted?.setVisible(false);
        return;
      }
      if (host && xtermElement.parentElement !== host) {
        host.appendChild(xtermElement);
      }
      mounted?.setVisible(true);
      requestAnimationFrame(() => fitRunTerm());
    });
  });

  // Stream live data into the local xterm. Buffered output is in main; the
  // live stream goes through the parent's onTermData regardless of expand
  // state. The parent fans events out via the shared Map keyed on session
  // id so there is one main↔renderer bridge listener total, not one per
  // row.
  props.dataHandlers.set(props.session.id, (data, epoch) => {
    if (!mounted) {
      if (mountPromise) parked.buffer(props.session.id, data, epoch);
      return;
    }
    if (epoch < attachedEpoch) return;
    // F6's production counter. Every chunk is parsed into this row's terminal
    // whether or not the row is expanded — the mount is deliberately kept alive
    // across a collapse — so a collapsed row costs a full ANSI parse per chunk
    // for output nobody is looking at. Whether that matters has never been
    // measured outside a synthetic profile; these two counters are the
    // measurement, and they cost nothing while recording is off.
    if (!expanded() || !props.visible) {
      rendererPerf.count('codeRunCollapsedWrites');
      rendererPerf.count('codeRunCollapsedBytes', data.length);
    }
    rendererPerf.timeWrite(
      mounted.term,
      data,
      expanded() && props.visible ? 'codeRunWrite' : 'codeRunHiddenWrite',
    );
  });
  props.exitHandlers.set(props.session.id, (code) => {
    mounted?.term.write(`\r\n\x1b[33m[process exited ${code}]\x1b[0m\r\n`);
  });

  onCleanup(() => {
    disposed = true;
    props.dataHandlers.delete(props.session.id);
    props.exitHandlers.delete(props.session.id);
    mounted?.dispose();
    mounted = null;
    xtermElement.remove();
  });

  return (
    <article
      class="code-run-row"
      classList={{
        expanded: expanded(),
        exited: props.session.exited !== undefined,
      }}
    >
      <header
        class="code-run-head"
        role="button"
        tabIndex={0}
        aria-expanded={expanded()}
        onClick={() => setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          // Don't intercept Enter/Space when focus is on the inner Stop
          // button — that button has its own click handler we shouldn't
          // double-fire. Native button activation already works there.
          const target = e.target as HTMLElement | null;
          if (target?.closest('button')) return;
          e.preventDefault();
          setExpanded((v) => !v);
        }}
      >
        <Caret expanded={expanded()} />
        <span class="dot" aria-hidden="true" />
        <span class="repo">{meta().displayName ?? props.session.repo ?? '(detached)'}</span>
        <Show when={meta().branch}>
          <span class="branch">{meta().branch}</span>
        </Show>
        <Show
          when={props.session.exited === undefined}
          fallback={<span class="status status-exited">exited {props.session.exited}</span>}
        >
          <span class="status status-live">running</span>
        </Show>
        <span class="spacer" />
        <button
          class="repo-action stop"
          onClick={(e) => {
            e.stopPropagation();
            props.onClose();
          }}
          title="Stop and close row"
          aria-label={stopLabel()}
        >
          <StopIcon />
        </button>
      </header>
      <Show when={expanded()}>
        <div
          class="code-run-host"
          ref={(el) => {
            host = el;
          }}
        />
      </Show>
    </article>
  );
}
