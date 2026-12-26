import { useEffect, useRef } from 'preact/hooks';
import { app } from '../i18n/app.ts';
import { IconRecord } from '../ui/icons.tsx';
import { MicrophoneSwitch } from '../ui/MicrophoneSwitch.tsx';
import { RecordingControls } from './RecorderScreen.tsx';
import type { Session } from './session.ts';

export function CameraScreen({ session, onCancel }: { session: Session; onCancel: () => void }) {
  const phase = session.phase.value;
  const stream = session.preview.value;
  const video = useRef<HTMLVideoElement>(null);
  const t = app.value.record;
  useEffect(() => {
    if (video.current) video.current.srcObject = stream;
  }, [stream]);

  return (
    <main class="camera">
      <h1 class="visually-hidden">{t.camera}</h1>
      <div class="camera__view">
        <video ref={video} autoPlay muted playsInline />
        {phase.name === 'counting' && <span class="camera__count" role="status">{phase.left}</span>}
      </div>
      <div class="camera__bar">
        {phase.name === 'recording' && <RecordingControls session={session} recorder={phase.recorder} onCancel={onCancel} />}
        {phase.name === 'saving' && <p role="status">{t.saving}</p>}
        {phase.name === 'asking' && <p>{phase.what === 'microphone' ? t.askingMicrophone : t.askingCamera}</p>}
        {phase.name === 'idle' && (
          <>
            {phase.problem && <p role="alert">{phase.problem}</p>}
            {stream && <MicrophoneSwitch />}
            {stream
              ? <button type="button" class="btn btn--primary" onClick={() => void session.recordStream(stream, 3)}><IconRecord />{t.start}</button>
              : <button type="button" class="btn btn--primary" onClick={() => void session.openCamera()}>{t.tryAgain}</button>}
            <button type="button" class="btn btn--quiet" onClick={onCancel}>{t.back}</button>
          </>
        )}
      </div>
    </main>
  );
}
