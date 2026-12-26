import { useComputed } from '@preact/signals';
import { useEffect, useLayoutEffect, useMemo, useState } from 'preact/hooks';
import { Header } from '../app/Header.tsx';
import { ExportDialog } from '../export/ExportDialog.tsx';
import { app } from '../i18n/app.ts';
import { clock } from '../ui/format.ts';
import {
  IconCrop, IconCut, IconDownload, IconHide, IconKeyboard, IconMark, IconMinus, IconMuted, IconNext, IconPause, IconPlay, IconPlus, IconPrev, IconRange, IconRedo,
  IconSound, IconSparkle, IconSpeed, IconSplit, IconTrash, IconUndo,
} from '../ui/icons.tsx';
import { Dialog } from '../ui/controls.tsx';
import { AiPanel } from '../ai/AiPanel.tsx';
import { stopAi } from '../ai/job.ts';
import { cutTarget, keepOnly, markRange, removeChosen, split } from './actions.ts';
import { startAnalysis, stopAnalysis } from './analysis.ts';
import { CropPanel, CutPanel, HidePanel, MarkPanel, ratioOf, SpeedPanel } from './panels.tsx';
import { Player } from './player.ts';
import { turnedSize } from './project.ts';
import { Stage } from './Stage.tsx';
import { canRedo, canUndo, chosen, cropRatio, current, flush, keptCount, length, project, range, redo, rename, setPoster, tool, type Document, type Tool, undo } from './store.ts';
import { Timeline, zoom } from './Timeline.tsx';
import { nextKept, outputDuration, toOutput } from './timeline.ts';

const TOOLS: [Tool, typeof IconCut][] = [
  ['cut', IconCut], ['crop', IconCrop], ['hide', IconHide], ['mark', IconMark], ['speed', IconSpeed], ['ai', IconSparkle],
];
const PANELS = { cut: CutPanel, crop: CropPanel, hide: HidePanel, mark: MarkPanel, speed: SpeedPanel, ai: AiPanel };

const typing = (event: KeyboardEvent) => {
  const element = event.target as HTMLElement;
  return element.matches('input:not([type=checkbox], [type=radio], [type=range]), textarea, select, [contenteditable]');
};

function useShortcuts(player: Player, document: Document, actions: { export: () => void; help: () => void }) {
  useEffect(() => {
    const { duration } = document.media;
    const press = (event: KeyboardEvent) => {
      if (window.document.querySelector('dialog[open]') || event.defaultPrevented || event.isComposing) return;
      const command = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (command && !event.altKey && (key === 'z' || key === 'y')) {
        // Text fields keep their own undo.
        if (typing(event)) return;
        event.preventDefault();
        if (key === 'y' || event.shiftKey) redo();
        else undo();
        return;
      }
      if (command && !event.altKey && (key === 's' || key === 'e')) {
        event.preventDefault();
        actions.export();
        return;
      }
      if (command || event.altKey || typing(event)) return;
      const time = player.time.peek();
      const button = (event.target as HTMLElement).closest('button, a, summary, input, [role=slider]');
      const table: Record<string, () => unknown> = {
        ' ': () => player.toggle(),
        k: () => player.toggle(),
        arrowleft: () => (event.shiftKey ? player.seek(time - 1) : player.step(-1)),
        arrowright: () => (event.shiftKey ? player.seek(time + 1) : player.step(1)),
        home: () => player.seek(nextKept(project.peek().segments, 0) ?? 0),
        end: () => player.seek(duration),
        i: () => markRange('start', time, duration),
        o: () => markRange('end', time, duration),
        s: () => split(time),
        delete: () => removeChosen() || (range.peek() || keptCount.peek() > 1 ? cutTarget(time) : undefined),
        escape: () => {
          chosen.value = null;
          range.value = null;
        },
        '?': actions.help,
      };
      table.backspace = table.delete;
      const action = table[key];
      // Space and the arrows belong to a control that has the focus.
      if (!action || (button && [' ', 'arrowleft', 'arrowright', 'home', 'end'].includes(key))) return;
      event.preventDefault();
      action();
    };
    addEventListener('keydown', press);
    return () => removeEventListener('keydown', press);
  }, [player, document]);
}

function Transport({ player, document }: { player: Player; document: Document }) {
  const t = app.value.editor;
  const { media } = document;
  const playing = player.playing.value;
  const at = useComputed(() => clock(toOutput(project.value.segments, player.time.value)));
  const total = useComputed(() => clock(length.value));
  const selected = range.value;
  const canCut = selected !== null || keptCount.value > 1;
  const button = (label: string, Icon: typeof IconPrev, run: () => void, disabled = false, class_ = '') => (
    <button type="button" class={`icon-btn ${class_}`} aria-label={label} title={label} disabled={disabled} onClick={run}><Icon /></button>
  );
  return (
    <div class="transport">
      <div class="transport__group">
        {button(t.previousFrame, IconPrev, () => player.step(-1), false, 'transport__step')}
        <button type="button" class="icon-btn transport__play" aria-label={playing ? t.pause : t.play} title={`${playing ? t.pause : t.play} (Space)`} onClick={() => player.toggle()}>
          {playing ? <IconPause /> : <IconPlay />}
        </button>
        {button(t.nextFrame, IconNext, () => player.step(1), false, 'transport__step')}
        <p class="transport__time"><span>{at}</span><span class="muted"> / {total}</span></p>
        {media.audio && button(player.muted.value ? t.unmute : t.mute, player.muted.value ? IconMuted : IconSound, () => player.mute(!player.muted.peek()))}
      </div>
      <div class="transport__group transport__edit">
        <button type="button" class="btn btn--small" title={`${t.split} (S)`} onClick={() => split(player.time.peek())}><IconSplit size={18} /><span>{t.split}</span></button>
        <button type="button" class="btn btn--small" disabled={!canCut} title={canCut ? `${t.cut.remove} (Delete)` : t.cut.hint} onClick={() => cutTarget(player.time.peek())}>
          <IconTrash size={18} /><span>{t.delete}</span>
        </button>
        {selected && <button type="button" class="btn btn--small" title={t.cut.keepOnly} onClick={() => keepOnly(selected)}><IconRange size={18} /><span>{t.keep}</span></button>}
      </div>
      <div class="transport__group transport__zoom">
        {button(t.zoomOut, IconMinus, () => (zoom.value = Math.max(1, zoom.peek() / 1.6)), zoom.value <= 1)}
        {button(t.zoomIn, IconPlus, () => (zoom.value = zoom.peek() * 1.6))}
      </div>
    </div>
  );
}

function Shortcuts({ onClose }: { onClose: () => void }) {
  const t = app.value.editor;
  const rows: [string[], string][] = [
    [['Space'], t.play], [['←', '→'], t.keys.step], [['Shift', '←', '→'], t.keys.second], [['I', 'O'], t.keys.range], [['S'], t.split],
    [['Delete'], t.keys.remove], [['Ctrl', 'Z'], t.undo], [['Ctrl', 'Shift', 'Z'], t.redo], [['Ctrl', 'E'], t.export], [['Esc'], t.clearSelection], [['?'], t.keys.title],
  ];
  return (
    <Dialog title={t.keys.title} onClose={onClose}>
      <dl class="keys">
        {rows.map(([keys, what]) => <div key={what}><dt>{keys.map((k) => <kbd key={k}>{k}</kbd>)}</dt><dd>{what}</dd></div>)}
      </dl>
    </Dialog>
  );
}

export function Editor({ onHome }: { onHome: () => void }) {
  const document = current.value!;
  const { media } = document;
  const t = app.value.editor;
  const cropped = useComputed(() => tool.value !== 'crop');
  const player = useMemo(() => new Player(media, project, cropped), [media]);
  const [dialog, setDialog] = useState<'export' | 'help' | null>(null);
  const active = tool.value;
  const Panel = PANELS[active];

  useEffect(() => {
    player.seek(nextKept(project.peek().segments, 0) ?? 0);
    startAnalysis(document);
    zoom.value = 1;
    setPoster(() => player.poster());
    return () => {
      setPoster(null);
      player.dispose();
      stopAi();
      stopAnalysis();
    };
  }, [player]);

  // On the way to the start page, which shows a small picture of the project. That can only be made while the canvas is there.
  useLayoutEffect(() => () => {
    if (current.peek()?.media === media) void flush();
  }, [media]);

  const openExport = () => {
    player.pause();
    if (outputDuration(project.peek().segments) > 0) setDialog('export');
  };
  useShortcuts(player, document, { export: openExport, help: () => setDialog('help') });

  const turned = turnedSize(project.value, media.width, media.height);
  return (
    <div class="studio">
      <Header onHome={onHome}>
        <input
          class="studio__name" type="text" value={document.name} aria-label={t.name} maxLength={120} spellcheck={false}
          onChange={(event) => (event.currentTarget.value = rename(event.currentTarget.value))}
        />
        <button type="button" class="icon-btn" aria-label={t.undo} title={`${t.undo} (Ctrl+Z)`} disabled={!canUndo.value} onClick={undo}><IconUndo /></button>
        <button type="button" class="icon-btn" aria-label={t.redo} title={`${t.redo} (Ctrl+Shift+Z)`} disabled={!canRedo.value} onClick={redo}><IconRedo /></button>
        <button type="button" class="icon-btn studio__help" aria-label={t.keys.title} title={`${t.keys.title} (?)`} onClick={() => setDialog('help')}><IconKeyboard /></button>
        <button type="button" class="btn btn--primary studio__export" onClick={openExport}><IconDownload size={18} />{t.export}</button>
      </Header>
      <h1 class="visually-hidden">{document.name}</h1>
      <nav class="tools" aria-label={t.toolbar}>
        {TOOLS.map(([id, Icon]) => (
          <button
            key={id} type="button" aria-pressed={active === id}
            onClick={() => {
              if (tool.peek() !== id) chosen.value = null;
              tool.value = id;
            }}
          >
            <Icon size={22} /><span>{t.tools[id]}</span>
          </button>
        ))}
      </nav>
      <Stage player={player} media={media} ratio={ratioOf(cropRatio.value, turned)} />
      <aside class="side" aria-label={t.tools[active]}>
        <h2>{t.tools[active]}</h2>
        <Panel player={player} media={media} />
      </aside>
      <div class="deck">
        <Transport player={player} document={document} />
        <Timeline player={player} media={media} />
      </div>
      {dialog === 'export' && <ExportDialog document={document} onClose={() => setDialog(null)} />}
      {dialog === 'help' && <Shortcuts onClose={() => setDialog(null)} />}
    </div>
  );
}
