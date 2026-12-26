import { useRef } from 'preact/hooks';
import { signal } from '@preact/signals';
import { launch, studio } from '../app/launch.ts';
import { formatMoment, page } from '../i18n/index.ts';
import { claim } from '../storage/footage.ts';
import { deleteProject, loadProject, saveProject, tidy } from '../storage/projects.ts';
import { IconTrash } from '../ui/icons.tsx';
import { toast } from '../ui/toast.tsx';

interface Listed {
  id: string;
  name: string;
  savedAt: number;
  /** Address of a small picture. */
  image: string | null;
}

/** Projects from earlier visits, newest first, once storage has been read. */
export const projects = signal<Listed[]>([]);

/** Deletes a project at once. Its footage goes when the way back is no longer offered. */
async function discard(id: string) {
  await studio.peek()?.abandon(id);
  const project = await loadProject(id);
  if (!project) return;
  const footage = await claim(project.footage);
  await deleteProject(id);
  const t = page.peek().start;
  toast(t.discarded(project.name), {
    seconds: 8,
    action: { label: t.undo, run: () => void saveProject(project).finally(footage.release) },
    unused: () => {
      footage.release();
      void tidy();
    },
  });
}

export function Projects() {
  const t = page.value.start;
  const list = useRef<HTMLUListElement>(null);
  if (projects.value.length === 0) return null;

  const remove = async (id: string, at: number) => {
    projects.value = projects.value.filter((project) => project.id !== id);
    await discard(id);
    // The button that was pressed is gone. Those who use a keyboard go on with the next one.
    const left = list.current?.querySelectorAll<HTMLElement>('.icon-btn') ?? [];
    left[Math.min(at, left.length - 1)]?.focus();
  };

  return (
    <section class="projects" aria-labelledby="projects">
      <h3 id="projects">{t.resume}</h3>
      <ul ref={list}>
        {projects.value.map(({ id, name, savedAt, image }, at) => (
          <li key={id}>
            <button type="button" class="projects__open" onClick={() => launch.resume(id)}>
              {image ? <img src={image} alt="" width="64" height="40" /> : <i />}
              <span><strong>{name}</strong><span>{t.edited(formatMoment(new Date(savedAt)))}</span></span>
            </button>
            <button type="button" class="icon-btn" aria-label={t.discard(name)} title={t.discard(name)} onClick={() => void remove(id, at)}>
              <IconTrash size={18} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
