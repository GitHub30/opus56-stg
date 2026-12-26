import { signal } from '@preact/signals';
import { hold } from '../app/hold.ts';
import { startOptions, type RecordSource } from '../app/state.ts';
import { app } from '../i18n/app.ts';
import { running } from '../media/speaker.ts';
import { deleteProject, saveProject } from '../storage/projects.ts';
import { toast } from '../ui/toast.tsx';
import { Recorder, type Recording } from './engine.ts';
import { createTap } from './sound.ts';

export type Phase =
  /** The browser is asking what to share, or for permission. */
  | { name: 'asking'; what: 'screen' | 'camera' | 'microphone' }
  /** Nothing is being recorded yet: the request was turned down, or it is the camera's or whiteboard's turn to be set up. */
  | { name: 'idle'; problem: string | null }
  /** Null while it is not known yet whether there is anything to wait for. */
  | { name: 'counting'; left: number | null }
  | { name: 'recording'; recorder: Recorder }
  | { name: 'saving' };

const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Whether the browser still has to ask for the microphone. It asks on this page, which nobody would see if it had
 * already made way for the window that is to be recorded.
 */
async function willAskForMicrophone() {
  try {
    return (await navigator.permissions.query({ name: 'microphone' })).state === 'prompt';
  } catch {
    // Not every browser tells.
    return false;
  }
}

/** A name that sorts by date and works as a file name on every system. */
function nameFor(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return app.value.editor.recording(`${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}${two(date.getMinutes())}`);
}

/** One attempt at recording something, from asking for permission to the finished file. */
export class Session {
  /** Of the project it becomes. */
  readonly id = crypto.randomUUID();
  name = '';
  readonly phase = signal<Phase>({ name: 'idle', problem: null });
  /** What the camera sees, for the preview. */
  readonly preview = signal<MediaStream | null>(null);

  private streams: MediaStream[] = [];
  private mixer: AudioContext | null = null;
  private recorder: Recorder | null = null;
  private closed = false;
  /** A project without anything in it, by which the footage is found if the page does not live to see the end. */
  private note: Promise<unknown> = Promise.resolve();

  constructor(
    readonly source: RecordSource,
    /** Takes over what was recorded. */
    private readonly done: (recording: Recording, session: Session) => Promise<void>,
  ) {}

  /** Opens the browser's picker and records what is chosen. Has to be called from a click. */
  async recordScreen() {
    this.phase.value = { name: 'asking', what: 'screen' };
    const { frameRate, systemAudio, microphone } = startOptions.peek();
    const stayInFront = microphone && (await willAskForMicrophone());
    // The capture can deliver its first frame before the page has repainted, and that frame has to show the curtain.
    await nextPaint();
    const controller = typeof CaptureController === 'function' ? new CaptureController() : undefined;
    let stream: MediaStream;
    try {
      try {
        controller?.setFocusBehavior(stayInFront ? 'no-focus-change' : 'focus-captured-surface');
      } catch {
        // Only a convenience: without it the person switches windows by hand.
      }
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: frameRate, max: frameRate }, cursor: 'always' } as MediaTrackConstraints,
        audio: systemAudio && { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        controller,
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
        systemAudio: systemAudio ? 'include' : 'exclude',
        monitorTypeSurfaces: 'include',
      } as DisplayMediaStreamOptions);
    } catch (error) {
      this.refuse(error);
      return;
    }
    this.streams.push(stream);
    if (this.closed) return this.release();
    if (systemAudio && stream.getAudioTracks().length === 0) toast(app.value.record.noSystemAudio);
    const voice = await this.listen();
    if (this.closed) return;
    await this.begin(stream.getVideoTracks()[0], [...stream.getAudioTracks(), ...voice], true);
  }

  async openCamera() {
    this.phase.value = { name: 'asking', what: 'camera' };
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: startOptions.peek().frameRate } },
      });
      this.streams.push(stream);
      if (this.closed) return this.release();
      this.preview.value = stream;
      this.phase.value = { name: 'idle', problem: null };
    } catch (error) {
      this.refuse(error);
    }
  }

  /** Counts down, then records a stream that is already there. */
  async recordStream(stream: MediaStream, countdown: number) {
    this.phase.value = { name: 'counting', left: null };
    const voice = await this.listen();
    if (this.closed) return;
    for (let left = countdown; left > 0; left--) {
      this.phase.value = { name: 'counting', left };
      await pause(1000);
      if (this.closed) return;
    }
    await this.begin(stream.getVideoTracks()[0], voice, false);
  }

  private refuse(error: unknown) {
    if (this.closed) return;
    const { name } = error as DOMException;
    const t = app.value.record;
    const dismissed = name === 'NotAllowedError' || name === 'AbortError' || name === 'InvalidStateError';
    if (!dismissed) console.warn(error);
    const missing = name === 'NotFoundError' || name === 'OverconstrainedError';
    this.phase.value = {
      name: 'idle',
      problem: missing ? t.notFound : dismissed ? (this.source === 'screen' ? t.dismissed : t.cameraRefused) : t.failed,
    };
  }

  private async begin(video: MediaStreamVideoTrack, sounds: MediaStreamAudioTrack[], watch: boolean) {
    try {
      const audio = await this.mix(sounds);
      const recorder = await Recorder.start({ video, audio, frameRate: startOptions.peek().frameRate, watch });
      this.recorder = recorder;
      if (this.closed) return this.cancel();
      this.name = nameFor(new Date());
      const { name: footage, lasting } = recorder.file;
      if (lasting) this.note = saveProject({ id: this.id, name: this.name, savedAt: Date.now(), footage, project: null, image: null }).catch(() => undefined);
      // The browser's own "Stop sharing" button ends the track.
      video.addEventListener('ended', () => void this.stop());
      if (video.readyState === 'ended') return void this.stop();
      recorder.failed.catch(() => void this.stop());
      hold('recording', true);
      this.phase.value = { name: 'recording', recorder };
    } catch (error) {
      console.warn(error);
      this.release();
      this.phase.value = { name: 'idle', problem: app.value.record.failed };
    }
  }

  /** Opens the microphone, if it is wanted. */
  private async listen(): Promise<MediaStreamAudioTrack[]> {
    if (!startOptions.peek().microphone) return [];
    // Usually it has been allowed before, and there is nothing to answer.
    const late = window.setTimeout(() => (this.phase.value = { name: 'asking', what: 'microphone' }), 300);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      this.streams.push(stream);
      if (this.closed) this.release();
      return stream.getAudioTracks();
    } catch (error) {
      console.warn('No microphone:', error);
      toast(app.value.record.noMicrophone);
      return [];
    } finally {
      clearTimeout(late);
    }
  }

  /**
   * Joins system sound and microphone. Even a single one goes through the mixer, which delivers silence when nothing comes
   * in: the recorder would wait for it, and keep all pictures in memory until then.
   */
  private async mix(tracks: MediaStreamAudioTrack[]): Promise<AudioWorkletNode | MediaStreamAudioTrack | null> {
    if (tracks.length === 0) return null;
    // Whether a track can also be recorded without a mixer. In Firefox it cannot, and all of them have to run at the same rate.
    const direct = typeof MediaStreamTrackProcessor === 'function';
    // There is no hurry. Otherwise the browser keeps so little in stock that it runs out soon after the start.
    const mixer = new AudioContext({ latencyHint: 'playback', ...(direct && { sampleRate: 48000 }) });
    const works = await running(mixer);
    const tap = works ? await createTap(mixer).catch((error: unknown) => (console.warn(error), null)) : null;
    if (!tap) {
      void mixer.close();
      // One can do without it, but where there are two, the second is the microphone.
      if (tracks.length > 1 || !(works || direct)) toast(app.value.record.noMicrophone);
      return works || direct ? tracks[0] : null;
    }
    this.mixer = mixer;
    for (const track of tracks) mixer.createMediaStreamSource(new MediaStream([track])).connect(tap);
    return tap;
  }

  async stop() {
    const { recorder } = this;
    if (!recorder || this.phase.value.name === 'saving' || this.closed) return;
    this.phase.value = { name: 'saving' };
    try {
      const recording = await recorder.stop();
      this.release();
      if (recording) await this.done(recording, this);
      else {
        this.forget();
        const t = app.value.record;
        this.phase.value = { name: 'idle', problem: recorder.problem === 'full' ? t.noRoom : recorder.problem ? t.failed : t.nothing };
      }
    } catch (error) {
      console.warn(error);
      this.release();
      this.phase.value = { name: 'idle', problem: app.value.record.failed };
    }
    this.recorder = null;
    hold('recording', false);
  }

  /** Not while it is being saved, which does not take long. */
  cancel() {
    if (this.phase.value.name === 'saving') return;
    this.closed = true;
    if (this.recorder) {
      this.forget();
      void this.recorder.cancel();
    }
    this.recorder = null;
    this.release();
    hold('recording', false);
  }

  private forget() {
    void this.note.then(() => deleteProject(this.id)).catch(() => undefined);
  }

  /** Gives back the screen, the camera and the microphone. */
  private release() {
    for (const stream of this.streams) for (const track of stream.getTracks()) track.stop();
    this.streams = [];
    this.preview.value = null;
    void this.mixer?.close();
    this.mixer = null;
  }
}
