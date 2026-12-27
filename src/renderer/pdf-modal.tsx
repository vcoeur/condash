import { createResource, Show } from 'solid-js';
import { Modal } from './modal';
import { Button } from './actions';
import { createStoppedPreview, StoppedPreview } from './stopped-preview';
import './pdf-modal.css';

export function PdfModal(props: {
  path: string;
  onClose: () => void;
  onOpenInOs: (path: string) => void;
  onReveal: (path: string) => void;
}) {
  // Build the `file://` URL in main via `pathToFileURL`. That's the only
  // path-to-URL conversion that handles Windows drive letters and percent-
  // encoding correctly across all three OSes — doing it in the renderer
  // would either require a Node module (not available in the sandbox) or
  // re-implementing the rules by hand.
  const [resolved] = createResource(
    () => props.path,
    (path) => window.condash.pdfToFileUrl(path),
  );
  let page: HTMLElement | undefined;
  const preview = createStoppedPreview(() => resolved()?.url);

  return (
    <Modal
      class="pdf-modal"
      ariaLabel={`PDF: ${resolved()?.filename ?? 'document'}`}
      title={resolved()?.filename ?? ''}
      path={props.path}
      onClose={props.onClose}
      firstFocus={() => page}
      shows={resolved()?.url}
      headExtra={
        <>
          <Button
            variant="default"
            class="btn--modal-head"
            onClick={() => props.onReveal(props.path)}
            title="Reveal in file manager"
          >
            ⤷
          </Button>
          <Button
            variant="default"
            class="btn--modal-head"
            onClick={() => props.onOpenInOs(props.path)}
            title="Open in OS default viewer"
          >
            ↗
          </Button>
        </>
      }
    >
      <div class="pdf-body">
        <Show when={preview.isStopped()}>
          <StoppedPreview>The ↗ button opens it in the default viewer.</StoppedPreview>
        </Show>
        <Show keyed when={!preview.isStopped() && resolved()?.url}>
          {(url) => (
            // Harden the embedded webview that renders the PDF:
            //   - `webpreferences=...` keeps Node off, isolates the
            //     context, and runs the renderer in the OS sandbox.
            // A defence-in-depth `web-contents-created` handler in
            // main/index.ts re-applies these settings if a future
            // webview ships without the attribute.
            //
            // Deliberately NO `partition`: Chromium's built-in PDF
            // viewer is a component extension registered only in the
            // default session, so a custom partition loads the viewer
            // chrome (scrollbars) but never paints the pages — a blank
            // PDF. The webview only ever loads a local, path-validated
            // `file://` PDF that sets no cookies or localStorage, so a
            // partition would isolate nothing while breaking rendering.
            <webview
              ref={(element) => {
                page = element;
                preview.setWebview(element);
              }}
              src={url}
              class="pdf-webview"
              webpreferences="contextIsolation=true,nodeIntegration=false,sandbox=true"
            />
          )}
        </Show>
      </div>
    </Modal>
  );
}
