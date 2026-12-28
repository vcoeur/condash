import {
  batch,
  createEffect,
  createRenderEffect,
  createSignal,
  onCleanup,
  untrack,
} from 'solid-js';

/** Tells the user that a text could not be saved.
 *  @param name What it belongs to, as the user knows it. */
export type ReportFailedSave = (name: string) => void;

/** What a window with unsaved text answers for when the conception is about to change. */
export interface WindowGuard {
  /** Any element of the window. A text typed outside of the windows has none. */
  element?: () => Element | undefined;
  hasUnsaved: () => boolean;
  /** The window's own question. Without one, `isAskingForWindow` asks in its place. */
  question?: {
    /** Ask, then run `leave` in the update that closes the question. Leaving throws
     *  nothing away: another window may still say no. A save that fails closes the
     *  question and is reported, since another window may cover the error of this one. */
    ask: (leave: () => void, reportFailedSave: ReportFailedSave) => void;
    isAsking: () => boolean;
  };
}

/** Registers a guard for as long as the calling component is mounted. */
export type GuardWindow = (guard: WindowGuard) => void;

export interface WindowGuards {
  guardWindow: GuardWindow;
  /** Ask each window with unsaved text in turn, the top one first, then run `leave`.
   *  One refusal drops the request, and so does a question already on screen. */
  leaveWindowsThen: (leave: () => void, reportFailedSave: ReportFailedSave) => void;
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

export function createWindowGuards(): WindowGuards {
  const guards = new Set<WindowGuard>();
  const [asked, setAsked] = createSignal<{ guard: WindowGuard; leave: () => void } | null>(null);

  const guardWindow: GuardWindow = (guard) => {
    guards.add(guard);
    onCleanup(() => {
      guards.delete(guard);
      if (untrack(asked)?.guard === guard) setAsked(null);
    });
  };

  const leaveWindowsThen: WindowGuards['leaveWindowsThen'] = (leave, reportFailedSave) => {
    if (asked()) return;
    const answered = new Set<WindowGuard>();
    const askNext = (): void =>
      batch(() => {
        const guard = topmost([...guards].filter((it) => !answered.has(it) && it.hasUnsaved()));
        if (!guard) {
          setAsked(null);
          leave();
          return;
        }
        const goOn = (): void => {
          answered.add(guard);
          askNext();
        };
        setAsked({ guard, leave: goOn });
        guard.question?.ask(goOn, reportFailedSave);
      });
    askNext();
  };

  // Shows the asking window alone (`modal-base.css`), before its question takes the focus.
  createRenderEffect<Element | undefined>((previous) => {
    const backdrop = asked()?.guard.element?.()?.closest('.modal-backdrop') ?? undefined;
    previous?.removeAttribute('data-asking');
    backdrop?.setAttribute('data-asking', '');
    return backdrop;
  });
  createEffect(() => {
    if (asked()?.guard.question?.isAsking() === false) setAsked(null);
  });

  return {
    guardWindow,
    leaveWindowsThen,
    isAskingForWindow: () => asked() !== null && !asked()!.guard.question,
    answerForWindow: (mayLeave) => {
      if (mayLeave) asked()?.leave();
      else setAsked(null);
    },
  };
}
