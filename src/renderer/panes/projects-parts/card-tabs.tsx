import { createMemo, createSignal, For, Show } from 'solid-js';
import { Caret, TerminalIcon } from '../../icons';
import { unlinkProjectFromTab } from '../../link-store';
import { readCollapseMap, writeCollapseEntry } from './data';

/** The terminal tabs a card is linked to, at the bottom of the card. */
export function CardTabs(props: {
  slug: string;
  tabs: { sid: string; label: string }[];
  onFocusTab: (sid: string) => void;
}) {
  // Linked-tabs fold in the relations zone — the card's link signal AND
  // control (2026-08 v2: replaces the meta-row chip + portaled popover, which
  // the user's visual review rejected; the fold also carries the accent the
  // chip used to — see .row.linked-any / .row.linked-active in the CSS).
  // Collapsed by default; the expanded state persists per card in the same
  // localStorage collapse map the sections use (key `links.<slug>`), so it
  // survives the card moving to another section or another parent.
  //
  // The stored value is a memo on
  // `props.tabs`, not a mount-time read — the Link button can add the first
  // link, and a prune can remove the last, without remounting this card, and
  // the fold must then pick up its persisted state rather than freeze on the
  // linkless-time answer. The `&&` keeps the localStorage read off unlinked
  // cards — the vast majority — entirely. A user toggle overrides the stored
  // value for the life of the mount and writes it back for the next one.
  const linksStorageKey = `links.${props.slug}`;
  const storedLinksExpanded = createMemo(
    (): boolean => props.tabs.length > 0 && readCollapseMap()[linksStorageKey] === true,
  );
  const [linksToggled, setLinksToggled] = createSignal<boolean | null>(null);
  const linksExpanded = (): boolean => linksToggled() ?? storedLinksExpanded();
  const toggleLinks = (): void => {
    const next = !linksExpanded();
    setLinksToggled(next);
    writeCollapseEntry(linksStorageKey, next);
  };

  return (
    <Show when={props.tabs.length > 0}>
      <div class="row-relations">
        {/* Linked-tabs fold — the card's link signal AND control (2026-08
            v2: replaces the meta-row chip + portaled popover, rejected by
            the user's visual review). Collapsed by default, persisted per
            card (key `links.<slug>`). The
            header is accent-tinted with a full-width underline — subtle
            (linked-any) vs strong (linked-active) — see the CSS. The
            expanded body reuses the .link-row* vocabulary: glyph + label +
            focus → + unlink ×. When the last link goes, the fold disappears
            entirely — no popover-style close logic needed. */}
        <div class="linked-tabs-banner">
          <button
            type="button"
            class="linked-tabs-toggle"
            aria-expanded={linksExpanded()}
            title={
              linksExpanded()
                ? 'Collapse linked tabs'
                : `Expand ${props.tabs.length} linked tab${props.tabs.length === 1 ? '' : 's'}`
            }
            onClick={(event) => {
              event.stopPropagation();
              toggleLinks();
            }}
          >
            <Caret expanded={linksExpanded()} />
            <TerminalIcon />
            <span class="linked-tabs-toggle-label">Linked tabs</span>
            <span class="linked-tabs-toggle-count">{props.tabs.length}</span>
          </button>
          <Show when={linksExpanded()}>
            <For each={props.tabs}>
              {(tab) => (
                <div class="link-row">
                  <span class="link-row-glyph" aria-hidden="true">
                    <TerminalIcon />
                  </span>
                  <span class="link-row-label">{tab.label}</span>
                  <button
                    type="button"
                    class="link-row-focus"
                    title={`Focus ${tab.label}`}
                    aria-label={`Focus ${tab.label}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onFocusTab(tab.sid);
                    }}
                  >
                    →
                  </button>
                  <button
                    type="button"
                    class="link-row-unlink"
                    title={`Unlink ${tab.label}`}
                    aria-label={`Unlink ${tab.label}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      unlinkProjectFromTab(props.slug, tab.sid);
                    }}
                  >
                    ×
                  </button>
                </div>
              )}
            </For>
          </Show>
        </div>
      </div>
    </Show>
  );
}
