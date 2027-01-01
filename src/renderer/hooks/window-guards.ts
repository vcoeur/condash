import {
  batch,
  createEffect,
  createRenderEffect,
  createSignal,
  onCleanup,
  untrack,
} from 'solid-js';
import { focusTopWindow } from '../modal-helpers';

/** Tells the user that a text could not be saved.
 *  @param name What it belongs to, as the user knows it. */
export type ReportFailedSave = (name: string) => void;

/** Where one window takes the place of the last: two never show there at once. */
export type WindowPlace = 'markdown' | 'mdx' | 'htmlNote' | 'next' | 'overlay';

/** What a window with unsaved text answers for before something takes it away. */
export interface WindowGuard {
  /** Without one, no other window can replace it. */
  place?: WindowPlace;
  /** Any element of the window. A text typed outside of the windows has none. */
  element?: () => Element | undefined;
  hasUnsaved: () => boolean;
  /** The window's own question. Without one, `isAskingForWindow` asks in its place. */
  question?: {
    /** Ask, then run `leave` in the update that closes the question. Leaving throws
     *  nothing away: another window may still say no. When the question offers a save and
     *  it fails, the question closes and the failure is reported, since another window
     *  may cover the error of this one. */
    ask: (leave: () => void, reportFailedSave: ReportFailedSave) => void;
    isAsking: () => boolean;
    /** Whether the user can work on while it asks. What they ask for then takes its place. */
    mayBeReplaced?: () => boolean;
  };
}

/** Registers a guard for as long as the calling component is mounted. */
export type GuardWindow = (guard: WindowGuard) => void;

export interface WindowGuards {
  guardWindow: GuardWindow;
  /** Ask each window with unsaved text in turn, the top one first, then run `leave`.
   *  One refusal drops the request, and so does a question already on screen, unless it may
   *  be replaced. What `leave` calls does not ask the same windows again.
   *  @param places Ask only the windows shown there; all of them by default. */
  leaveWindowsThen: (
    leave: () => void,
    reportFailedSave: ReportFailedSave,
    places?: readonly WindowPlace[],
  ) => void;
  /** Show the other windows again beside a question that may be replaced. It stays in its
   *  window, and its answer still counts. */
  showOthers: () => void;
  /** Whether a window shown there has unsaved text. */
  hasUnsavedIn: (place: WindowPlace) => boolean;
  /** Whether anything at all is unsaved. */
  hasUnsaved: () => boolean;
  /** Whether a question about unsaved text has to be answered first, whatever asked it. */
  isAsking: () => boolean;
  /** True while a window that has no question of its own must be asked about. */
  isAskingForWindow: () => boolean;
  answerForWindow: (mayLeave: boolean) => void;
}

/** The window on top: the windows share one z-index, so it is the last in the document. */
function topmost(guards: WindowGuard[]): WindowGuard | undefined {
  return guards.reduce<WindowGuard | undefined>((top, guard) => {
    const element = guard.element?.();
    const topElement = top?.element?.();
    if (!top || !topElement) return element || !top ? guard : top;
    if (!element) return top;
    const isAfter = topElement.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING;
    return isAfter ? guard : top;
  }, undefined);
}

const mayBeReplaced = ({ question }: WindowGuard): boolean => question?.mayBeReplaced?.() === true;

export function createWindowGuards(): WindowGuards {
  const guards = new Set<WindowGuard>();
  const [asked, setAsked] = createSignal<{ guard: WindowGuard; leave: () => void } | null>(null);

  /** The windows that said yes, while what they agreed to is carried out. */
  let agreed: ReadonlySet<WindowGuard> = new Set();

  const guardWindow: GuardWindow = (guard) => {
    guards.add(guard);
    onCleanup(() => {
      guards.delete(guard);
      if (untrack(asked)?.guard === guard) setAsked(null);
    });
  };

  const leaveWindowsThen: WindowGuards['leaveWindowsThen'] = (leave, reportFailedSave, places) => {
    const current = asked();
    if (current && !mayBeReplaced(current.guard)) return;
    const answered = new Set(agreed);
    const nextToAsk = (): WindowGuard | undefined =>
      topmost(
        [...guards].filter(
          (guard) =>
            (!places || (guard.place && places.includes(guard.place))) &&
            !answered.has(guard) &&
            guard.hasUnsaved(),
        ),
      );
    const leaveAgreed = (): void => {
      const before = agreed;
      agreed = answered;
      try {
        leave();
      } finally {
        agreed = before;
      }
    };
    const askNext = (): void =>
      batch(() => {
        const guard = nextToAsk();
        if (!guard) {
          setAsked(null);
          leaveAgreed();
          return;
        }
        const goOn = (): void => {
          answered.add(guard);
          askNext();
        };
        setAsked({ guard, leave: goOn });
        guard.question?.ask(goOn, reportFailedSave);
      });
    // Not in one update when no question closes with it: an opener may count on what
    // it opens being there at once.
    if (nextToAsk()) askNext();
    else leaveAgreed();
  };

  // Shows the asking window alone (`modal-base.css`), before its question takes the focus.
  createRenderEffect<Element | undefined>((previous) => {
    const backdrop = asked()?.guard.element?.()?.closest('.modal-backdrop') ?? undefined;
    previous?.removeAttribute('data-asking');
    backdrop?.setAttribute('data-asking', '');
    // A window that comes back would be over the one in which the user types.
    if (previous && !backdrop) queueMicrotask(focusTopWindow);
    return backdrop;
  });
  createEffect(() => {
    if (asked()?.guard.question?.isAsking() === false) setAsked(null);
  });

  return {
    guardWindow,
    leaveWindowsThen,
    showOthers: () => {
      const current = untrack(asked);
      if (current && mayBeReplaced(current.guard)) setAsked(null);
    },
    hasUnsavedIn: (place) =>
      [...guards].some((guard) => guard.place === place && guard.hasUnsaved()),
    hasUnsaved: () => [...guards].some((guard) => guard.hasUnsaved()),
    isAsking: () =>
      [...guards].some(
        (guard) =>
          (asked()?.guard === guard || guard.question?.isAsking() === true) &&
          !mayBeReplaced(guard),
      ),
    isAskingForWindow: () => asked() !== null && !asked()!.guard.question,
    answerForWindow: (mayLeave) => {
      if (mayLeave) asked()?.leave();
      else setAsked(null);
    },
  };
}
