/** What the script adds to an exported note: a bar for the answers, and dialogs. */
export const TOOLS_CSS = `
:host {
  all: initial !important;
  color-scheme: light dark !important;
  display: block !important;
}
/* In reach once there is something to copy; before that, not in the way. */
:host([data-has-changes]) {
  position: sticky !important;
  bottom: 0 !important;
  z-index: 1 !important;
}
* { box-sizing: border-box }
.bar, dialog {
  font: 15px/1.5 var(--wf-font-text);
  color: var(--wf-ink);
  background: var(--wf-paper);
}
.bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px 14px;
  padding: 10px 16px calc(10px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--wf-line);
}
.bar p, .message p { margin: 0 }
.bar p { color: var(--wf-muted) }
button {
  min-width: 44px;
  min-height: 44px;
  padding: 6px 14px;
  border: 1px solid var(--wf-line);
  border-radius: var(--wf-radius);
  font: inherit;
  color: var(--wf-ink);
  background: var(--wf-card);
  cursor: pointer;
}
button.main {
  border-color: var(--wf-accent);
  color: var(--wf-accent-fg);
  background: var(--wf-accent);
}
button:disabled { opacity: 0.5; cursor: default }
:is(button, textarea):focus-visible { outline: 2px solid var(--wf-accent); outline-offset: 2px }
dialog { border: 1px solid var(--wf-line); border-radius: 10px }
dialog::backdrop { background: rgb(0 0 0 / 50%) }
.message { width: min(640px, calc(100vw - 24px)); padding: 18px }
.message[open] { display: grid; gap: 12px }
.message textarea {
  width: 100%;
  height: 40vh;
  padding: 10px;
  border: 1px solid var(--wf-line);
  border-radius: 6px;
  /* Phones zoom into a smaller text when it takes the focus. */
  font: 16px/1.4 var(--wf-font-code);
  color: inherit;
  background: var(--wf-card);
}
.message button { justify-self: end }
.diagram {
  width: 100vw;
  height: 100vh;
  height: 100dvh;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: 0;
}
.diagram[open] { display: flex; flex-direction: column }
.head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--wf-line);
}
.head h2 {
  flex: 1;
  margin: 0;
  overflow: hidden;
  font: 600 15px/1.4 var(--wf-font-text);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  cursor: grab;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
}
.stage:active { cursor: grabbing }
.canvas { position: absolute; top: 0; left: 0; transform-origin: 0 0 }
@media print { :host { display: none !important } }
`;
