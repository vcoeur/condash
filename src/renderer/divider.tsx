/** How far one press of an arrow key moves a divider. */
const KEY_STEP_PX = 20;

/** The pixels that an arrow key moves a divider by, or 0 for any other key. */
export function stepOfKey(event: KeyboardEvent, lessKey: string, moreKey: string): number {
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return 0;
  if (event.key === lessKey) return -KEY_STEP_PX;
  return event.key === moreKey ? KEY_STEP_PX : 0;
}

export interface DividerProps {
  class: string;
  /** How the line runs: Left and Right move a vertical one, Up and Down a horizontal one. */
  orientation: 'horizontal' | 'vertical';
  /** What the divider sizes, for a screen reader. */
  label: string;
  value: number;
  min: number;
  max: number;
  title: string;
  hidden?: boolean;
  onDragStart: (event: MouseEvent) => void;
  /** An arrow asks for that many pixels more, or less when negative. */
  onStep: (pixels: number) => void;
}

/** A line between two parts of the window, moved with the mouse or the arrows. */
export function Divider(props: DividerProps) {
  const handleKey = (event: KeyboardEvent): void => {
    const step =
      props.orientation === 'vertical'
        ? stepOfKey(event, 'ArrowLeft', 'ArrowRight')
        : stepOfKey(event, 'ArrowDown', 'ArrowUp');
    if (!step) return;
    event.preventDefault();
    props.onStep(step);
  };
  return (
    <div
      class={props.class}
      style={{ display: props.hidden ? 'none' : undefined }}
      role="separator"
      tabindex={0}
      aria-orientation={props.orientation}
      aria-label={props.label}
      aria-valuemin={Math.round(props.min)}
      aria-valuemax={Math.round(props.max)}
      aria-valuenow={Math.round(props.value)}
      title={props.title}
      onMouseDown={(event) => props.onDragStart(event)}
      onKeyDown={handleKey}
    />
  );
}
