import { createSignal, For, type JSX, onMount, Show } from 'solid-js';
import { Button } from '../actions';
import { Caret } from '../icons';
import { moveItem } from './data';
import { createDragOrder } from './drag-order';
import { EditableRows } from './editable-rows';
import { Marked, useSettings } from './settings-context';

/** What the line of a closed item tells. */
interface ItemSummary {
  name: string;
  /** What identifies it, after its name. */
  code?: string;
  /** What it runs, on the right. */
  command?: string;
  mark?: string;
  problem?: string;
  isHeading?: boolean;
}

interface ItemRow<Item> {
  item: () => Item;
  /** Names the fields of the item for `bindText`, wherever it moves. */
  key: number;
  change: (item: Item) => Promise<void>;
}

/** A list whose items are one line each, which opens to be edited. */
export function ItemList<Item>(props: {
  items: () => readonly Item[];
  onChange: (items: Item[]) => void;
  summaryOf: (item: Item) => ItemSummary;
  additions: { label: string; makeItem: () => Item }[];
  /** Told when a drag starts and ends. The items cannot be dragged without it. */
  onDragging?: (isDragging: boolean) => void;
  /** The fields of an item. */
  children: (row: ItemRow<Item>) => JSX.Element;
}): JSX.Element {
  /** The item that was just added opens, to be filled. */
  let isAdding = false;
  const add = (makeItem: () => Item): void => {
    isAdding = true;
    props.onChange([...props.items(), makeItem()]);
    isAdding = false;
  };
  const drag =
    props.onDragging &&
    createDragOrder(
      props.items,
      (from, to) => {
        const moved = props.items().slice();
        moved.splice(to, 0, ...moved.splice(from, 1));
        props.onChange(moved);
      },
      props.onDragging,
    );
  let list!: HTMLDivElement;
  let additions!: HTMLDivElement;
  /** Remove an item, and keep the focus beside it. */
  const remove = (place: number): void => {
    props.onChange(props.items().filter((_, other) => other !== place));
    const neighbour = list.children[place] ?? list.lastElementChild;
    const head = neighbour?.querySelector<HTMLElement>('.settings-item-head');
    (head ?? additions.querySelector('button'))?.focus();
  };
  return (
    <>
      <div ref={list} class="settings-items" hidden={props.items().length === 0}>
        <EditableRows each={props.items()}>
          {(item, index, key) => {
            const isNew = isAdding;
            const [isOpen, setOpen] = createSignal(isNew);
            const summary = (): ItemSummary => props.summaryOf(item());
            let form: HTMLDivElement | undefined;
            let upButton!: HTMLButtonElement;
            let downButton!: HTMLButtonElement;
            /** At an end of the list, the button pressed is disabled: the other takes the focus. */
            const move = (step: -1 | 1): void => {
              const [pressed, other] = step < 0 ? [upButton, downButton] : [downButton, upButton];
              props.onChange(moveItem(props.items().slice(), index(), step));
              if (pressed.disabled) other.focus();
            };
            onMount(() => {
              if (isNew) form?.querySelector('input')?.focus();
            });
            return (
              <div
                class="settings-item"
                classList={{
                  'settings-item--heading': summary().isHeading,
                  'settings-item--dragging': drag?.isDragging(index()),
                  'settings-item--drop-target': drag?.isDropTarget(index()),
                }}
                data-invalid={summary().problem ? 'true' : undefined}
                // A text of an open item is selected with the same gesture.
                draggable={drag && !isOpen() ? true : undefined}
                onDragStart={(event) => {
                  // A text dragged from a field of the item goes its own way.
                  if (event.target !== event.currentTarget) return;
                  event.dataTransfer?.setData('text/plain', String(index()));
                  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
                  drag?.onDragStart(index());
                }}
                onDragOver={(event) => {
                  if (!drag?.isActive()) return;
                  event.preventDefault();
                  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
                  drag.onDragOver(index());
                }}
                onDrop={(event) => {
                  if (!drag?.isActive()) return;
                  event.preventDefault();
                  drag.onDrop(index());
                }}
                onDragEnd={() => drag?.onDragEnd()}
              >
                <button
                  type="button"
                  class="settings-item-head"
                  aria-expanded={isOpen()}
                  onClick={() => setOpen(!isOpen())}
                >
                  <Show when={drag}>
                    <span class="settings-item-handle" title="Drag to reorder" aria-hidden="true">
                      ⋮⋮
                    </span>
                  </Show>
                  <Caret expanded={isOpen()} />
                  <b>
                    <Marked text={summary().name || 'New'} />
                  </b>
                  <Show when={summary().code}>
                    {(code) => (
                      <code>
                        <Marked text={code()} />
                      </code>
                    )}
                  </Show>
                  <Show when={summary().problem}>
                    <small class="settings-item-problem">{summary().problem}</small>
                  </Show>
                  <span class="settings-item-space" />
                  <Show when={summary().command}>
                    {(command) => (
                      <code class="settings-item-command">
                        <Marked text={command()} />
                      </code>
                    )}
                  </Show>
                  <Show when={summary().mark}>
                    <small>{summary().mark}</small>
                  </Show>
                </button>
                <Show when={isOpen()}>
                  <div ref={form} class="settings-item-form">
                    {props.children({
                      item,
                      key,
                      change: async (next) =>
                        props.onChange(
                          props.items().map((other, place) => (place === index() ? next : other)),
                        ),
                    })}
                    <div class="settings-item-actions">
                      <Button
                        ref={upButton}
                        type="button"
                        size="sm"
                        disabled={index() === 0}
                        onClick={() => move(-1)}
                      >
                        Move up
                      </Button>
                      <Button
                        ref={downButton}
                        type="button"
                        size="sm"
                        disabled={index() === props.items().length - 1}
                        onClick={() => move(1)}
                      >
                        Move down
                      </Button>
                      <Button type="button" size="sm" onClick={() => remove(index())}>
                        Remove
                      </Button>
                    </div>
                  </div>
                </Show>
              </div>
            );
          }}
        </EditableRows>
      </div>
      <div ref={additions} class="settings-item-additions">
        <For each={props.additions}>
          {({ label, makeItem }) => (
            <Button type="button" size="sm" onClick={() => add(makeItem)}>
              + {label}
            </Button>
          )}
        </For>
      </div>
    </>
  );
}

/** A text of an item. */
export function ItemField(props: {
  /** Starts with that of its setting, then the key of its row. */
  id: string;
  label: string;
  value: () => string | undefined;
  save: (text: string) => Promise<void>;
  placeholder?: string;
  /** Said in place of the name of the field: a line of its own would move what is below
   *  away from the click that leaves another field. */
  problem?: string;
}): JSX.Element {
  const { drafts } = useSettings();
  return (
    <label>
      <Show when={props.problem} fallback={<span>{props.label}</span>}>
        <span class="settings-field-error">{props.problem}</span>
      </Show>
      <input
        type="text"
        spellcheck={false}
        placeholder={props.placeholder}
        aria-invalid={props.problem !== undefined}
        {...drafts.bindText(props.id, props.value, props.save)}
      />
    </label>
  );
}

/** A box of an item: checked or left out of the file. */
export function ItemBox(props: {
  isChecked: boolean | undefined;
  onChange: (isChecked: true | undefined) => void;
  children: JSX.Element;
}): JSX.Element {
  return (
    <label class="settings-checkbox">
      <input
        type="checkbox"
        checked={props.isChecked === true}
        onChange={(event) => props.onChange(event.currentTarget.checked || undefined)}
      />
      <span>{props.children}</span>
    </label>
  );
}
