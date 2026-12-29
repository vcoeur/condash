import { createSignal, type JSX, onCleanup } from 'solid-js';
import { errorMessage } from '../error-message';
import { Switch } from './fields/bound';
import { useSettings } from './settings-context';

/**
 * The switch of performance recording, outside the drafts: `perfSetEnabled` saves it and
 * applies it to the running recorder, which only reads the file when condash starts.
 */
export function PerfRecordingSwitch(props: { id: string }): JSX.Element {
  const { drafts } = useSettings();
  const [isRecording, setRecording] = createSignal(false);
  const readVitals = (): void =>
    void window.condash.perfVitals().then(
      ({ recording }) => setRecording(recording),
      () => undefined,
    );
  readVitals();
  // The Diagnostics pane has the same switch, and a change of conception turns it off.
  const timer = setInterval(readVitals, 2500);
  onCleanup(() => clearInterval(timer));

  const apply = (isOn: boolean): void => {
    setRecording(isOn);
    void window.condash.perfSetEnabled(isOn).then(
      ({ recording }) => setRecording(recording),
      (err) => {
        drafts.setError(errorMessage(err));
        readVitals();
      },
    );
  };
  return <Switch id={props.id} isOn={isRecording()} onChange={apply} />;
}
