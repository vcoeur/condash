import { createSignal } from 'solid-js';
import type { JSX } from 'solid-js';
import { useSettings } from '../settings-context';
import type { SettingFieldProps } from './bound';

/** Serialise a keyboard event to the modifier-chained string format the
 *  rest of condash uses (`Ctrl+Shift+V`, `Cmd+Left`, etc.). Returns null
 *  for events that produced no key character (modifier-only press, IME). */
function serializeShortcut(e: KeyboardEvent): string | null {
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.metaKey) parts.push('Cmd');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  const k = e.key;
  // Don't accept a bare modifier as the final key — the user is still
  // composing.
  if (k === 'Control' || k === 'Meta' || k === 'Alt' || k === 'Shift') return null;
  if (k.length === 1) {
    parts.push(k.toUpperCase());
  } else {
    // Named keys: pass-through, capitalising. e.g. 'ArrowLeft' → 'Left',
    // 'Backquote' is unlikely as e.key, but if so leave it. Browsers emit
    // 'ArrowLeft' on arrow keys — strip the 'Arrow' prefix for legibility.
    parts.push(k.replace(/^Arrow/, ''));
  }
  return parts.join('+');
}

/** Click-to-capture keyboard shortcut input. When idle, renders the stored
 *  shortcut as a chip-like button; when capturing, listens for the next
 *  full key combination and stores its serialisation. Esc aborts;
 *  Backspace gives the default back. */
export function ShortcutField(props: SettingFieldProps): JSX.Element {
  const { drafts, valueOf } = useSettings();
  const [capturing, setCapturing] = createSignal(false);
  const handleKey = (e: KeyboardEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    // The Enter that started the capture, still held down.
    if (e.repeat) return;
    if (e.key === 'Escape') {
      setCapturing(false);
      return;
    }
    if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      drafts.changeValue(props.setting, '');
      setCapturing(false);
      return;
    }
    const serial = serializeShortcut(e);
    if (!serial) return;
    drafts.changeValue(props.setting, serial);
    setCapturing(false);
  };
  return (
    <button
      type="button"
      id={props.id}
      disabled={props.isDisabled}
      class="settings-shortcut"
      classList={{ 'settings-shortcut--capturing': capturing() }}
      onClick={() => setCapturing((c) => !c)}
      onKeyDown={(e) => {
        if (!capturing()) return;
        handleKey(e);
      }}
      title={
        capturing()
          ? 'Press a key combination (Esc to cancel, Backspace for the default)'
          : 'Click to rebind'
      }
    >
      {capturing() ? 'Press the keys, Esc to cancel' : (valueOf(props.setting) as string)}
    </button>
  );
}
