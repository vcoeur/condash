import { type JSX, Show } from 'solid-js';
import { Modal } from './modal';
import { ActionBar, Button } from './actions';
import './confirm-modal.css';

export interface ConfirmModalProps {
  /** Heading shown in the modal-head bar. */
  title: string;
  /** Optional secondary copy under the title; arbitrary JSX so callers can
   *  render lists or formatted spans. */
  body?: string | (() => JSX.Element);
  /** Default 'Confirm'. */
  confirmLabel?: string;
  /** Default 'Cancel'. */
  cancelLabel?: string;
  /** Style the confirm button as a destructive action (red accent). */
  destructive?: boolean;
  /** The button focused on open, and so the one Enter presses. Defaults to
   *  `close`; with `confirm`, an Enter pressed without reading goes through. */
  firstFocus?: 'close' | 'confirm';
  /** Extra class on the backdrop. */
  backdropClass?: string;
  /** Takes the focus on close when the opener cannot. */
  fallback?: () => HTMLElement | undefined;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Reusable confirmation dialog — the single confirm surface for the renderer,
 * replacing the native `window.confirm()` calls. The quit prompt, the Init
 * "lay down the template?" prompt, and the per-card force-stop / unsaved-edits
 * prompts all funnel through this one shape.
 *
 * It has no Enter handler on purpose: the focused button answers, so a key typed
 * in a terminal or another dialog never can.
 */
export function ConfirmModal(props: ConfirmModalProps) {
  let confirmButton!: HTMLButtonElement;

  return (
    <Modal
      class="confirm-modal"
      backdropClass={props.backdropClass}
      role="alertdialog"
      ariaLabel={props.title}
      title={props.title}
      firstFocus={() => (props.firstFocus === 'confirm' ? confirmButton : undefined)}
      fallback={props.fallback}
      onClose={props.onCancel}
    >
      <div class="confirm-body">
        <Show when={props.body !== undefined}>
          {typeof props.body === 'string' ? (
            <p class="confirm-message">{props.body}</p>
          ) : (
            (props.body as () => JSX.Element)()
          )}
        </Show>
        <ActionBar>
          <Button variant="default" onClick={props.onCancel}>
            {props.cancelLabel ?? 'Cancel'}
          </Button>
          <Button
            ref={confirmButton}
            variant="primary"
            tone={props.destructive === true ? 'danger' : undefined}
            onClick={props.onConfirm}
          >
            {props.confirmLabel ?? 'Confirm'}
          </Button>
        </ActionBar>
      </div>
    </Modal>
  );
}

/** What would take the unsaved edits of a window away. */
export type DiscardVerb = 'close' | 'leave' | 'reload';

const DISCARD_WORDS: Record<DiscardVerb, { title: string; action: string }> = {
  close: { title: 'Close', action: 'Closing' },
  leave: { title: 'Leave', action: 'Leaving' },
  reload: { title: 'Reload', action: 'Reloading' },
};

/** Asks before unsaved edits that cannot be saved from here are thrown away. */
export function DiscardEditsModal(
  props: { verb: DiscardVerb } & Pick<
    ConfirmModalProps,
    'backdropClass' | 'fallback' | 'onCancel' | 'onConfirm'
  >,
) {
  return (
    <ConfirmModal
      title={`${DISCARD_WORDS[props.verb].title} with unsaved changes?`}
      body={`You have unsaved edits. ${DISCARD_WORDS[props.verb].action} will discard them.`}
      confirmLabel="Discard changes"
      destructive
      backdropClass={props.backdropClass}
      fallback={props.fallback}
      onCancel={props.onCancel}
      onConfirm={props.onConfirm}
    />
  );
}

/** Asks before every answer given in a visual note is taken back, which nothing brings back. */
export function UndoAnswersModal(props: Pick<ConfirmModalProps, 'onCancel' | 'onConfirm'>) {
  return (
    <ConfirmModal
      title="Undo all changes?"
      body="The answers typed since you opened this note will be lost."
      confirmLabel="Undo all changes"
      destructive
      onCancel={props.onCancel}
      onConfirm={props.onConfirm}
    />
  );
}
