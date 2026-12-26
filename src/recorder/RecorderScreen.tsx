import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { app } from '../i18n/app.ts';
import { IconRecord } from '../ui/icons.tsx';
import type { Recorder } from './engine.ts';
import type { Session } from './session.ts';

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export function RecordingControls({ session, recorder, onCancel }: { session: Session; recorder: Recorder; onCancel: () => void }) {
  const t = app.value.record;
  const paused = recorder.paused.value;
  const stop = useRef<HTMLButtonElement>(null);
  useEffect(() => stop.current?.focus(), []);
  return (
    <>
      <p class={`rec-clock ${paused ? 'rec-clock--paused' : ''}`}>
        <i />
        <span>{clock(recorder.elapsed.value)}</span>
        <span class="visually-hidden">{paused ? t.paused : t.recording}</span>
      </p>
      <button type="button" class="btn btn--primary rec-stop" ref={stop} onClick={() => void session.stop()}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect width="16" height="16" rx="3" fill="currentColor" /></svg>
        {t.stop}
      </button>
      <div class="rec-more">
        <button type="button" class="btn" onClick={() => (paused ? recorder.resume() : recorder.pause())}>{paused ? t.resume : t.pause}</button>
        <button type="button" class="btn btn--quiet" onClick={onCancel}>{t.cancel}</button>
      </div>
    </>
  );
}

/** What is on screen while something else is being recorded: the curtain, and a panel with the controls. */
export function RecorderScreen({ session, onCancel }: { session: Session; onCancel: () => void }) {
  const phase = session.phase.value;
  const t = app.value.record;
  let content: ComponentChildren;
  if (phase.name === 'recording')
    content = (
      <>
        <RecordingControls session={session} recorder={phase.recorder} onCancel={onCancel} />
        <p>{t.explain}</p>
        <p class="fine">{t.hideBar}</p>
      </>
    );
  else if (phase.name === 'saving') content = <><div class="spinner" /><p role="status">{t.saving}</p></>;
  else if (phase.name === 'asking')
    content = phase.what === 'microphone' ? <><h1>{t.idle}</h1><p>{t.askingMicrophone}</p></> : <><h1>{t.choose}</h1><p>{t.chooseHint}</p></>;
  else
    content = (
      <>
        <h1>{t.idle}</h1>
        {phase.name === 'idle' && phase.problem && <p role="alert">{phase.problem}</p>}
        <button type="button" class="btn btn--primary rec-stop" onClick={() => void session.recordScreen()}><IconRecord />{t.chooseAgain}</button>
        <button type="button" class="btn btn--quiet" onClick={onCancel}>{t.back}</button>
      </>
    );
  return (
    <main class="curtain">
      <div class="panel rec-panel">{content}</div>
    </main>
  );
}
