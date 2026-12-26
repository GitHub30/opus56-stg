import { app } from '../i18n/app.ts';
import { toast } from './toast.tsx';

export const copyText = (text: string): void =>
  void navigator.clipboard.writeText(text).then(() => toast(app.value.export.copied), () => toast(app.value.export.copyFailed, { tone: 'error' }));
