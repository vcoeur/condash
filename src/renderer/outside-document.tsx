import { Match, Switch } from 'solid-js';
import { isHtmlNote } from '@shared/file-category';
import type { UseToast } from './hooks/use-toast';
import type { GuardWindow } from './hooks/window-guards';
import { HtmlNoteModal } from './html-note-modal';
import { MdxModal } from './mdx-modal';
import { NoteModal } from './note-modal';

/** A document outside the conception, with the text that main read on the click. */
export interface OutsideDocument {
  path: string;
  text: string;
}

/**
 * Shows a document outside the conception in the viewer of its kind, read-only. The
 * text is all there is: nothing here reads or writes the file, and a link to another
 * file is refused, or the document could choose what opens next.
 */
export function OutsideDocumentWindow(props: {
  document: OutsideDocument;
  dark: boolean;
  onClose: () => void;
  onOpenInEditor: (path: string) => void;
  flashToast: UseToast['flashToast'];
}) {
  // Nothing can be typed here, so there is nothing to ask before the window goes.
  const guardWindow: GuardWindow = () => {};
  const refuseLink = (): void =>
    props.flashToast('Not opened: this document is outside the conception.', 'info');
  /** The viewers use one callback for their own button and for links to other files. */
  const openInEditor = (path: string): void => {
    if (path === props.document.path) props.onOpenInEditor(path);
    else refuseLink();
  };
  const links = {
    onWikilink: refuseLink,
    onOpenMarkdown: refuseLink,
    onOpenPdf: refuseLink,
    onOpenImage: refuseLink,
    onOpenHtml: refuseLink,
    onOpenMdx: refuseLink,
    onOpenHtmlNote: refuseLink,
  };

  return (
    <Switch
      fallback={
        <NoteModal
          {...links}
          guardWindow={guardWindow}
          state={{
            path: props.document.path,
            readOnly: true,
            outsideText: props.document.text,
          }}
          dark={props.dark}
          onClose={props.onClose}
          onOpenInEditor={openInEditor}
          onOpenDeliverable={refuseLink}
        />
      }
    >
      <Match when={isHtmlNote(props.document.path)}>
        <HtmlNoteModal
          {...links}
          guardWindow={guardWindow}
          path={props.document.path}
          outsideText={props.document.text}
          dark={props.dark}
          onClose={props.onClose}
          onOpenInEditor={openInEditor}
        />
      </Match>
      <Match when={props.document.path.toLowerCase().endsWith('.mdx')}>
        <MdxModal
          {...links}
          guardWindow={guardWindow}
          path={props.document.path}
          outsideText={props.document.text}
          onClose={props.onClose}
          onOpenInEditor={openInEditor}
        />
      </Match>
    </Switch>
  );
}
