import { setOption, startOptions } from '../app/state.ts';
import { page } from '../i18n/index.ts';
import { IconMic } from './icons.tsx';

/** Whether to record what is said. It is on every screen that a recording starts from. */
export const MicrophoneSwitch = () => (
  <label class="check">
    <input type="checkbox" checked={startOptions.value.microphone} onChange={(e) => setOption('microphone', e.currentTarget.checked)} />
    <IconMic size={18} />{page.value.start.microphone}
  </label>
);
