/**
 * Launchers (agents) section of the Settings modal — a personal (per-machine)
 * setting in the global `settings.json`. Each agent is a `{ id, label, command }`
 * terminal launcher; the section is a vertical list of cards with add / remove /
 * move-up-down. No drag-and-drop (HTML5 DnD is broken under condash's Wayland
 * Ozone backend) — order via the ↑/↓ buttons.
 */

import { Show, type JSX } from 'solid-js';
import type { Agent } from '@shared/types';
import { type BindTextFn, type RawConfig } from './data';
import { EditableRows } from './editable-rows';
import { SectionShell } from './section-shell';
import { Button } from '../actions';

interface AgentsSectionProps {
  /** Draft-aware config getter for the global file. */
  parsed: () => RawConfig;
  bindText: BindTextFn;
  /** Stage a mutation to the global tree draft. */
  patch: (mutator: (config: RawConfig) => void) => Promise<void>;
}

export function AgentsSection(props: AgentsSectionProps): JSX.Element {
  const agents = (): Agent[] => props.parsed().agents ?? [];

  const updateAgents = (mutate: (entries: Agent[]) => Agent[]): Promise<void> =>
    props.patch((c) => {
      c.agents = mutate((c.agents ?? []).slice());
    });

  const addAgent = (): Promise<void> =>
    updateAgents((entries) => [...entries, { id: '', label: '', command: '' }]);

  const removeAgent = (index: number): Promise<void> =>
    updateAgents((entries) => entries.filter((_, i) => i !== index));

  const moveAgent = (index: number, delta: -1 | 1): Promise<void> =>
    updateAgents((entries) => {
      const target = index + delta;
      if (target < 0 || target >= entries.length) return entries;
      const next = entries.slice();
      const [removed] = next.splice(index, 1);
      next.splice(target, 0, removed);
      return next;
    });

  const updateField = (index: number, patch: Partial<Agent>): Promise<void> =>
    updateAgents((entries) => entries.map((a, i) => (i === index ? { ...a, ...patch } : a)));

  // A row with a label or command but no id can't be launched or referenced —
  // flag it like RepoRow flags a missing name. A wholly-blank row is just a
  // not-yet-filled placeholder and stays unmarked.
  const idMissing = (a: Agent): boolean =>
    Boolean(a.command.trim() || a.label.trim()) && !a.id.trim();

  return (
    <SectionShell
      id="agents"
      title="Launchers"
      scope="global"
      hint={
        <p class="settings-hint">
          Terminal launchers listed in the tab-strip spawn dropdown — personal tools, the same in
          every conception. Each is a <code>label</code> shown in the menu plus a{' '}
          <code>command</code> run in a fresh tab; <code>id</code> is a stable identity referenced
          by project actions. Point <code>command</code> at a wrapper on your <code>PATH</code>{' '}
          (e.g. <code>claude-kimi</code>) or inline it (e.g. <code>claude</code>). The command
          inherits the terminal's environment — condash injects no provider env or tokens. Mark
          agents <em>Favourite</em> to show them directly in the new-tab menu; the rest move under a{' '}
          <code>More ▸</code> fly-out (with none marked, every agent is listed inline). Enable{' '}
          <em>Seed prompt via flags</em> when the command speaks agedum's <code>--prompt</code> so
          project actions pass the prompt in argv instead of typing it into the live TUI.
        </p>
      }
    >
      <div class="settings-bucket">
        <EditableRows each={agents()}>
          {(entry, index) => (
            <div class="settings-agent-card" data-invalid={idMissing(entry()) ? 'true' : undefined}>
              <div class="settings-agent-card-head">
                <span class="settings-agent-card-title">
                  <Show when={entry().favorite === true}>
                    <span class="settings-agent-card-star" title="Favourite" aria-hidden="true">
                      ★
                    </span>
                  </Show>
                  {entry().label.trim() || `Agent ${index() + 1}`}
                </span>
                <span class="settings-agent-row-actions">
                  <Button
                    variant="default"
                    class="btn--modal-head"
                    title="Move up"
                    disabled={index() === 0}
                    onClick={() => void moveAgent(index(), -1)}
                  >
                    ↑
                  </Button>
                  <Button
                    variant="default"
                    class="btn--modal-head"
                    title="Move down"
                    disabled={index() === agents().length - 1}
                    onClick={() => void moveAgent(index(), 1)}
                  >
                    ↓
                  </Button>
                  <Button
                    variant="default"
                    class="btn--modal-head"
                    title="Remove agent"
                    aria-label="Remove agent"
                    onClick={() => void removeAgent(index())}
                  >
                    ×
                  </Button>
                </span>
              </div>
              <div class="settings-agent-card-fields">
                <label>
                  <span>Label</span>
                  <input
                    type="text"
                    placeholder="Claude · Kimi"
                    {...props.bindText(
                      `global.agents[${index()}].label`,
                      () => entry().label,
                      (v) => updateField(index(), { label: v }),
                    )}
                  />
                </label>
                <label>
                  <span>Command</span>
                  <input
                    type="text"
                    placeholder="claude-kimi"
                    {...props.bindText(
                      `global.agents[${index()}].command`,
                      () => entry().command,
                      (v) => updateField(index(), { command: v }),
                    )}
                  />
                </label>
                <label>
                  {/* In place of the name of the field: a line of its own would move what is
                      below away from the click that leaves another field. */}
                  <Show when={idMissing(entry())} fallback={<span>Id</span>}>
                    <span class="settings-label-error">Id — required to launch</span>
                  </Show>
                  <input
                    type="text"
                    placeholder="claude-kimi"
                    classList={{ 'settings-input--invalid': idMissing(entry()) }}
                    aria-invalid={idMissing(entry())}
                    {...props.bindText(
                      `global.agents[${index()}].id`,
                      () => entry().id,
                      (v) => updateField(index(), { id: v }),
                    )}
                  />
                </label>
              </div>
              <div class="settings-agent-card-flags">
                <label class="settings-checkbox">
                  <input
                    type="checkbox"
                    checked={entry().favorite === true}
                    onChange={(e) =>
                      void updateField(index(), { favorite: e.currentTarget.checked || undefined })
                    }
                  />
                  <span>
                    Favourite — show directly in the new-tab menu (non-favourites move under{' '}
                    <code>More ▸</code>)
                  </span>
                </label>
                <label class="settings-checkbox">
                  <input
                    type="checkbox"
                    checked={entry().promptFlags === true}
                    onChange={(e) =>
                      void updateField(index(), {
                        promptFlags: e.currentTarget.checked || undefined,
                      })
                    }
                  />
                  <span>
                    Seed prompt via <code>--prompt</code> (command must accept it, e.g. agedum)
                  </span>
                </label>
              </div>
            </div>
          )}
        </EditableRows>
        <div class="settings-list-actions">
          <Button variant="default" onClick={() => void addAgent()}>
            + Add agent
          </Button>
        </div>
      </div>
    </SectionShell>
  );
}
