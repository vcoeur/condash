import { createEffect, createSignal, on } from 'solid-js';

/** The events of a row that is dragged to another place of its list. */
export interface DragOrder {
  onDragStart: (index: number) => void;
  onDragOver: (index: number) => void;
  onDrop: (index: number) => void;
  onDragEnd: () => void;
  /** Whether a row of this list is dragged, and not a text or a file. */
  isActive: () => boolean;
  isDragging: (index: number) => boolean;
  isDropTarget: (index: number) => boolean;
}

/**
 * @param items The rows of the list.
 * @param move Moves a row to the place that another one has.
 * @param onDragging Told when a drag starts and ends.
 */
export function createDragOrder(
  items: () => readonly unknown[],
  move: (from: number, to: number) => void,
  onDragging: (isDragging: boolean) => void,
): DragOrder {
  const [dragIndex, setDragIndex] = createSignal<number | null>(null);
  const [dropIndex, setDropIndex] = createSignal<number | null>(null);
  const endDrag = (): void => {
    setDragIndex(null);
    setDropIndex(null);
  };
  createEffect(() => onDragging(dragIndex() !== null));
  // A save that ends during a drag may bring another list, where the position is that of
  // another row. The dragged row may be gone, and then no `dragend` comes.
  createEffect(on(items, endDrag));
  return {
    onDragStart: setDragIndex,
    onDragOver: (index) => {
      if (dragIndex() !== null) setDropIndex(index);
    },
    onDrop: (index) => {
      const from = dragIndex();
      if (from === null) return;
      endDrag();
      // The row goes above the one it is dropped on, which moves up once it has left.
      const to = from < index ? index - 1 : index;
      if (from !== to) move(from, to);
    },
    onDragEnd: endDrag,
    isActive: () => dragIndex() !== null,
    isDragging: (index) => dragIndex() === index,
    isDropTarget: (index) => dropIndex() === index && dragIndex() !== index,
  };
}
