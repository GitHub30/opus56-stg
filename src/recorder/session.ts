import { signal } from '@preact/signals';
import { hold } from '../app/hold.ts';
import type { RecordSource, StartOptions } from '../app/state.ts';
import { app } from '../i18n/app.ts';
import { running } from '../media/speaker.ts';
import { toast } from '../ui/toast.tsx';
import { Recorder, type Recording } from './engine.ts';

export type Phase =
  /** The browser is asking what to share, or for the camera. */
  | { name: 'asking' }
  /** Nothing is being recorded yet: the request was turned down, or it is the camera's or whiteboard's turn to be set up. */
  | { name: 'idle'; problem: string | null }
  | { name: 'counting'; left: number }
  | { name: 'recording'; recorder: Recorder }
  | { name: 'saving' };

const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Browsers that do not hand over the sound of a track as it is need a running audio context for it. */
async function canHear() {
  if (typeof MediaStreamTrackProcessor === 'function') return true;
  const context = new AudioContext();
  const works = await running(context);
  void context.close();
  return works;
}

/** One attempt at recording something, from asking for permission to the finished file. */
export class Session {
  readonly phase = signal<Phase>({ name: 'idle', problem: null });
  /** What the camera sees, for the preview. */
  readonly preview = signal<MediaStream | null>(null);

  private streams: MediaStream[] = [];
  private mixer: AudioContext | null = null;
  private recorder: Recorder | null = null;
  private closed = false;

  constructor(
    readonly source: RecordSource,
    private readonly options: StartOptions,
    /** Takes over what was recorded. */
    private readonly done: (recording: Recording) => Promise<void>,
  ) {}

  /** Opens the browser's picker and records what is chosen. Has to be called from a click. */
  async recordScreen() {
    this.phase.value = { name: 'asking' };
    // The capture can deliver its first frame before the page has repainted, and that frame has to show the curtain.
    await nextPaint();
    const { frameRate, systemAudio } = this.options;
    const controller = typeof CaptureController === 'function' ? new CaptureController() : undefined;
    let stream: MediaStream;
    try {
      try {
        controller?.setFocusBehavior('focus-captured-surface');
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
    await this.begin(stream.getVideoTracks()[0], stream.getAudioTracks()[0] ?? null, true);
  }

  async openCamera() {
    this.phase.value = { name: 'asking' };
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: this.options.frameRate } },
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
    for (let left = countdown; left > 0; left--) {
      this.phase.value = { name: 'counting', left };
      await pause(1000);
      if (this.closed) return;
    }
    await this.begin(stream.getVideoTracks()[0], null, false);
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

  private async begin(video: MediaStreamVideoTrack, systemAudio: MediaStreamAudioTrack | null, watch: boolean) {
    try {
      const audio = await this.mix(systemAudio);
      const recorder = await Recorder.start({ video, audio, frameRate: this.options.frameRate, watch });
      this.recorder = recorder;
      if (this.closed) return this.cancel();
      // The browser's own "Stop sharing" button ends the track.
      video.addEventListener('ended', () => void this.stop());
      if (video.readyState === 'ended') return void this.stop();
      recorder.failed.catch((error: unknown) => {
        console.warn(error);
        void this.stop();
      });
      hold('recording', true);
      this.phase.value = { name: 'recording', recorder };
    } catch (error) {
      console.warn(error);
      this.release();
      this.phase.value = { name: 'idle', problem: app.value.record.failed };
    }
  }

  /** Joins system sound and microphone into one track. */
  private async mix(system: MediaStreamAudioTrack | null): Promise<MediaStreamAudioTrack | null> {
    let microphone: MediaStreamAudioTrack | null = null;
    if (this.options.microphone) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
        this.streams.push(stream);
        if (await canHear()) microphone = stream.getAudioTracks()[0];
      } catch (error) {
        console.warn('No microphone:', error);
      }
      if (!microphone) toast(app.value.record.noMicrophone);
    }
    if (!system || !microphone) return system ?? microphone;
    this.mixer = new AudioContext({ sampleRate: 48000 });
    const out = this.mixer.createMediaStreamDestination();
    for (const track of [system, microphone]) this.mixer.createMediaStreamSource(new MediaStream([track])).connect(out);
    return out.stream.getAudioTracks()[0];
  }

  async stop() {
    const { recorder } = this;
    if (!recorder || this.phase.value.name === 'saving' || this.closed) return;
    this.phase.value = { name: 'saving' };
    try {
      const recording = await recorder.stop();
      this.release();
      if (this.closed) recording.footage.release();
      else await this.done(recording);
    } catch (error) {
      console.warn(error);
      this.release();
      this.phase.value = { name: 'idle', problem: app.value.record.failed };
    }
    this.recorder = null;
    hold('recording', false);
  }

  cancel() {
    this.closed = true;
    void this.recorder?.cancel();
    this.recorder = null;
    this.release();
    hold('recording', false);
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
