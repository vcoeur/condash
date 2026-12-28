import { createSignal } from 'solid-js';
import type { ModalState } from './modal-types';

/** Display label for a modal state — used to render "← Back to <X>" on
 *  the next note's back button when the user navigates deeper. */
function modalLabel(m: NonNullable<ModalState>): string {
  if (m.title) return m.title;
  const base = m.path.split('/').pop();
  return base && base.length > 0 ? base : m.path;
}

export interface ModalRouterDeps {
  /** Read the currently-displayed modal state. */
  modal: () => ModalState;
  /** Set the currently-displayed modal state. */
  setModal: (next: ModalState) => void;
  /** Set the PDF preview path (closing it = setting null). */
  setPdfPath: (next: string | null) => void;
  /** Run `leave` once the modal on screen may go: at once, after a question, or never. */
  leaveModalThen: (leave: () => void) => void;
}

export interface ModalRouter {
  /** Push the current modal onto the stack and open `next` in its place,
   *  filling in `next.backLabel` from the previous modal so the chain
   *  unwinds with sensible labels. If no modal is open, just open `next`; the file
   *  already open only comes to the top. */
  navigateInModal: (next: NonNullable<ModalState>) => void;
  /** Pop one entry off the in-modal history. If empty, fall through to the
   *  close path so the back button still works for a document opened directly
   *  from a project, which is still there underneath. */
  handleModalBack: () => void;
  /** Any close (× / Esc) is an explicit "leave the reading thread" — wipe
   *  the in-modal history along with the modal itself. */
  closeChildModal: (clear: () => void) => void;
}

/** Create the in-modal navigation router. */
export function createModalRouter(deps: ModalRouterDeps): ModalRouter {
  // In-modal navigation history. Each entry is the modal state we were
  // showing before the user clicked a relative .md link or wikilink. The
  // back button pops one off; close (× / Esc) clears the whole stack.
  const [modalStack, setModalStack] = createSignal<NonNullable<ModalState>[]>([]);

  const navigateInModal = (next: NonNullable<ModalState>) => {
    const cur = deps.modal();
    if (!cur) {
      deps.setModal(next);
    } else if (cur.path === next.path) {
      deps.setModal({ ...next, backLabel: cur.backLabel });
    } else {
      deps.leaveModalThen(() => {
        setModalStack((s) => [...s, cur]);
        deps.setModal({ ...next, backLabel: next.backLabel ?? modalLabel(cur) });
      });
    }
  };

  const closeChildModal = (clear: () => void) => {
    clear();
    setModalStack([]);
  };

  const handleModalBack = () => {
    const stack = modalStack();
    if (stack.length === 0) {
      closeChildModal(() => deps.setModal(null));
      return;
    }
    const prev = stack[stack.length - 1];
    setModalStack(stack.slice(0, -1));
    deps.setModal(prev);
  };

  return {
    navigateInModal,
    handleModalBack,
    closeChildModal,
  };
}
