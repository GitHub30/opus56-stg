// Browser APIs that this app uses and that TypeScript's DOM library does not describe yet.

declare const __APP_VERSION__: string;

interface FilePickerAcceptType {
  description?: string;
  accept: Record<string, string | string[]>;
}
interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: FilePickerAcceptType[];
  excludeAcceptAllOption?: boolean;
  id?: string;
  startIn?: FileSystemHandle | 'desktop' | 'documents' | 'downloads' | 'pictures' | 'videos';
}
interface OpenFilePickerOptions {
  multiple?: boolean;
  types?: FilePickerAcceptType[];
  excludeAcceptAllOption?: boolean;
  id?: string;
}
interface FileSystemHandlePermissionDescriptor {
  mode?: 'read' | 'readwrite';
}
interface FileSystemHandle {
  queryPermission?(descriptor?: FileSystemHandlePermissionDescriptor): Promise<PermissionState>;
  requestPermission?(descriptor?: FileSystemHandlePermissionDescriptor): Promise<PermissionState>;
}
/** Only exists in workers. */
interface FileSystemSyncAccessHandle {
  write(data: BufferSource, options?: { at?: number }): number;
  truncate(size: number): void;
  close(): void;
}
interface FileSystemFileHandle {
  createSyncAccessHandle(): Promise<FileSystemSyncAccessHandle>;
}
interface Window {
  showSaveFilePicker?(options?: SaveFilePickerOptions): Promise<FileSystemFileHandle>;
  showOpenFilePicker?(options?: OpenFilePickerOptions): Promise<FileSystemFileHandle[]>;
  showDirectoryPicker?(options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: SaveFilePickerOptions['startIn'];
  }): Promise<FileSystemDirectoryHandle>;
  launchQueue?: {
    setConsumer(consumer: (params: { files?: readonly FileSystemFileHandle[]; targetURL?: string }) => void): void;
  };
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
interface WindowEventMap {
  beforeinstallprompt: BeforeInstallPromptEvent;
}

declare class CaptureController extends EventTarget {
  constructor();
  setFocusBehavior(behavior: 'focus-captured-surface' | 'focus-capturing-application' | 'no-focus-change'): void;
}

interface DisplayMediaStreamOptions {
  controller?: CaptureController;
  selfBrowserSurface?: 'include' | 'exclude';
  surfaceSwitching?: 'include' | 'exclude';
  systemAudio?: 'include' | 'exclude';
  windowAudio?: 'exclude' | 'window' | 'system';
  monitorTypeSurfaces?: 'include' | 'exclude';
  preferCurrentTab?: boolean;
}

/** WebMCP. Behind a flag or an origin trial, so every use is feature-detected. */
interface ModelContextTool {
  name: string;
  description: string;
  inputSchema?: object;
  execute(input: Record<string, unknown>): unknown;
  annotations?: { readOnlyHint?: boolean };
}
interface ModelContext {
  registerTool(tool: ModelContextTool, options?: { signal?: AbortSignal }): unknown;
}
interface Navigator {
  readonly modelContext?: ModelContext;
}
interface Document {
  readonly modelContext?: ModelContext;
}
