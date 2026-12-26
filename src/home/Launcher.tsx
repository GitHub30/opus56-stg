import { useRef } from 'preact/hooks';
import { signal } from '@preact/signals';
import { launch, warmUp } from '../app/launch.ts';
import { startOptions, type StartOptions } from '../app/state.ts';
import { formatMoment, page } from '../i18n/index.ts';
import { IconBoard, IconCamera, IconMic, IconOpen, IconRecord, IconSound } from '../ui/icons.tsx';

export const FILE_TYPES = 'video/*,image/*,.mkv,.mov';

/** The project that was open last, once storage has been read. */
export const lastProject = signal<{ name: string; savedAt: number; image: string | null } | null>(null);

function set<K extends keyof StartOptions>(key: K, value: StartOptions[K]) {
  startOptions.value = { ...startOptions.value, [key]: value };
}

export function Launcher() {
  const t = page.value.start;
  const picker = useRef<HTMLInputElement>(null);
  const options = startOptions.value;
  const last = lastProject.value;

  return (
    <section class="launcher" aria-labelledby="start" onPointerEnter={warmUp} onFocusCapture={warmUp}>
      <h2 id="start" class="visually-hidden">{t.title}</h2>

      <div class="needs-capture">
        <button type="button" class="launcher__record" onClick={() => launch.record('screen')}>
          <IconRecord size={30} />
          <span>
            <strong>{t.screen}</strong>
            <span>{t.screenHint}</span>
          </span>
        </button>
        <div class="launcher__options">
          <label class="check">
            <input type="checkbox" checked={options.systemAudio} onChange={(e) => set('systemAudio', e.currentTarget.checked)} />
            <IconSound size={18} />{t.systemAudio}
          </label>
          <label class="check">
            <input type="checkbox" checked={options.microphone} onChange={(e) => set('microphone', e.currentTarget.checked)} />
            <IconMic size={18} />{t.microphone}
          </label>
          <label class="launcher__rate">
            {t.frameRate}
            <select value={options.frameRate} onChange={(e) => set('frameRate', Number(e.currentTarget.value) as StartOptions['frameRate'])}>
              {[15, 30, 60].map((rate) => <option key={rate} value={rate} selected={rate === options.frameRate}>{rate} fps</option>)}
            </select>
          </label>
        </div>
      </div>
      <p class="lacks-capture launcher__note">{t.noScreen}</p>

      <div class="launcher__others">
        <button type="button" class="tile" onClick={() => picker.current!.click()}>
          <IconOpen size={22} /><strong>{t.open}</strong><span>{t.openHint}</span>
        </button>
        <button type="button" class="tile" onClick={() => launch.record('camera')}>
          <IconCamera size={22} /><strong>{t.camera}</strong>
        </button>
        <button type="button" class="tile" onClick={() => launch.record('board')}>
          <IconBoard size={22} /><strong>{t.board}</strong>
        </button>
      </div>
      <input
        ref={picker} type="file" accept={FILE_TYPES} multiple hidden aria-hidden="true" tabIndex={-1}
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = '';
          if (files.length) launch.open(files);
        }}
      />
      <p class="launcher__drop needs-mouse">{t.drop}</p>

      {last && (
        <div class="resume">
          {last.image && <img src={last.image} alt="" width="96" height="60" />}
          <div>
            <strong>{t.resume}</strong>
            <span>{t.resumeWhen(last.name, formatMoment(new Date(last.savedAt)))}</span>
          </div>
          <button type="button" class="btn btn--small" onClick={() => launch.discard()}>{t.discard}</button>
          <button type="button" class="btn btn--small btn--primary" onClick={() => launch.resume()}>{t.open}</button>
        </div>
      )}
    </section>
  );
}
