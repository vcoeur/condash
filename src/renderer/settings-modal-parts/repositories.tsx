import { For, type JSX, Show } from 'solid-js';
import { isSectionMarker, type RawRepo, type RawSubmoduleRepo } from '@shared/config-types';
import type { SettingsLine } from '@shared/settings-catalog';
import { ItemField, ItemList } from './item-list';
import { useSettings } from './settings-context';
import { fieldIdOf } from './unsaved-changes';

type Repo = Exclude<RawRepo, string | { section: string }>;

const REPO_FIELDS = [
  { name: 'name', label: 'Name', placeholder: 'repo-name' },
  { name: 'handle', label: 'Handle', placeholder: 'The name' },
  { name: 'run', label: 'Run command', placeholder: 'make dev' },
  { name: 'path', label: 'Path', placeholder: 'The name' },
  { name: 'label', label: 'Label', placeholder: 'Friendly subtitle' },
  { name: 'force_stop', label: 'Force stop', placeholder: 'fuser -k 5600/tcp' },
  { name: 'install', label: 'Install command', placeholder: 'npm install' },
  { name: 'pinned_branch', label: 'Pinned branch', placeholder: 'main' },
] as const;

/** An entry of the list; a name alone is the short form of a repository. */
const repoOf = (entry: RawRepo): Repo =>
  typeof entry === 'string' ? { name: entry } : (entry as Repo);

/** Whether an entry has something else than what locates it: its name or its path. */
function isUnlocated({ name, path, ...others }: Repo): boolean {
  const { label, run, force_stop, install, pinned_branch, env } = others;
  const hasContent = [label, run, force_stop, install, pinned_branch, env?.length].some(Boolean);
  return hasContent && !name?.trim() && !path?.trim();
}

function summaryOf(entry: RawRepo) {
  if (isSectionMarker(entry)) return { name: entry.section, isHeading: true };
  const repo = repoOf(entry);
  return {
    name: repo.name || repo.path || '',
    code: repo.handle && `#${repo.handle}`,
    command: repo.run,
    problem: isUnlocated(repo) ? 'a name or path is required' : undefined,
  };
}

function RepoFields(props: {
  /** What the ids of its fields start with. */
  fieldId: string;
  repo: () => Repo;
  change: (repo: Repo) => Promise<void>;
  subRepos?: JSX.Element;
}): JSX.Element {
  return (
    <>
      <For each={REPO_FIELDS}>
        {({ name, label, placeholder }) => (
          <ItemField
            id={`${props.fieldId}.${name}`}
            label={label}
            placeholder={placeholder}
            problem={
              name === 'name' && isUnlocated(props.repo())
                ? 'Name — or a path, required'
                : undefined
            }
            value={() => props.repo()[name]}
            save={(text) => props.change({ ...props.repo(), [name]: text })}
          />
        )}
      </For>
      <ItemField
        id={`${props.fieldId}.env`}
        label="Env files (comma-separated)"
        placeholder=".env, .env.local"
        value={() => props.repo().env?.join(', ')}
        save={(text) => {
          const files = text.split(',').map((file) => file.trim());
          const env = files.filter(Boolean);
          return props.change({ ...props.repo(), env: env.length > 0 ? env : undefined });
        }}
      />
      {props.subRepos}
    </>
  );
}

export function Repositories(props: { line: SettingsLine }): JSX.Element {
  const { drafts, valueOf } = useSettings();
  const [setting] = props.line.settings;
  const fieldIdOfRow = (key: number): string => `${fieldIdOf(setting)}.${key}`;
  return (
    <ItemList
      items={() => valueOf(setting) as RawRepo[]}
      onChange={(repos) => drafts.changeValue(setting, repos)}
      summaryOf={summaryOf}
      additions={[
        { label: 'Add repository', makeItem: () => ({ name: '' }) },
        { label: 'Add heading', makeItem: () => ({ section: 'New section' }) },
      ]}
      onDragging={drafts.setDraggingRepo}
    >
      {({ item, key, change }) => (
        <Show
          when={!isSectionMarker(item())}
          fallback={
            <ItemField
              id={`${fieldIdOfRow(key)}.section`}
              label="Heading"
              value={() => (item() as { section: string }).section}
              save={(section) => change({ section })}
            />
          }
        >
          <RepoFields
            fieldId={fieldIdOfRow(key)}
            repo={() => repoOf(item())}
            change={change}
            subRepos={
              <div class="settings-sub-repos">
                <span>Repositories inside this one</span>
                <ItemList
                  items={() => repoOf(item()).submodules ?? []}
                  onChange={(submodules) => void change({ ...repoOf(item()), submodules })}
                  summaryOf={summaryOf}
                  additions={[
                    { label: 'Add sub repo', makeItem: (): RawSubmoduleRepo => ({ name: '' }) },
                  ]}
                >
                  {(sub) => (
                    <RepoFields
                      fieldId={fieldIdOfRow(sub.key)}
                      repo={() => repoOf(sub.item())}
                      change={(repo) => sub.change(repo as RawSubmoduleRepo)}
                    />
                  )}
                </ItemList>
              </div>
            }
          />
        </Show>
      )}
    </ItemList>
  );
}
