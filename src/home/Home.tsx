import { LIMITS_CHECKED, SERVICES } from '../export/limits.ts';
import { formatDate, formatMegabytes, formatNumber, page } from '../i18n/index.ts';
import { Demo } from './Demo.tsx';
import { Launcher } from './Launcher.tsx';
import { EditFigure } from './figures.tsx';

/** Attempts of a size search, in MB. Purely an illustration of how it closes in on the limit. */
const ATTEMPTS = [14.6, 7.9, 11.3, 9.4, 10.2, 9.9];

export function Home() {
  const t = page.value;
  return (
    <>
      <div class="hero">
        <div class="hero__text">
          <h1>{t.hero.title}</h1>
          <p class="lead">{t.hero.lead}</p>
          <Launcher />
        </div>
        <Demo />
      </div>

      <section class="section section--split" aria-labelledby="hides">
        <div>
          <h2 id="hides">{t.hides.title}</h2>
          {t.hides.body.map((text) => <p key={text}>{text}</p>)}
        </div>
        <ul class="marks">{t.hides.points.map((text) => <li key={text}>{text}</li>)}</ul>
      </section>

      <section class="section" aria-labelledby="limits">
        <div class="section--split">
          <div>
            <h2 id="limits">{t.limits.title}</h2>
            <p>{t.limits.body}</p>
          </div>
          <div class="search" aria-hidden="true">
            {ATTEMPTS.map((mb, i) => (
              <div key={mb} class={`search__try ${mb > 10 ? 'search__try--over' : ''} ${i === ATTEMPTS.length - 1 ? 'search__try--best' : ''}`}>
                <i style={`--size:${mb / 15}`} />
                <span>{formatNumber(mb, { minimumFractionDigits: 1 })} MB</span>
              </div>
            ))}
            <span class="search__limit">10 MB</span>
          </div>
        </div>
        <table class="table">
          <thead>
            <tr><th scope="col">{t.limits.service}</th><th scope="col">{t.limits.image}</th><th scope="col">{t.limits.video}</th></tr>
          </thead>
          <tbody>
            {SERVICES.map((s) => (
              <tr key={s.id}>
                <th scope="row">
                  <span class="table__name">{s.name}{s.paid && <>{' '}<span class="table__plan nowrap">{t.limits.paid}</span></>}</span>{' '}
                  <a href={s.source} rel="noopener" target="_blank" aria-label={`${t.limits.source}: ${s.name}${s.paid ? ` ${t.limits.paid}` : ''}`}>{t.limits.source}</a>
                </th>
                {[s.image, s.video].map((limit, i) => (
                  <td key={i}>{limit === null ? <span class="muted">{t.limits.none}</span> : <span class="nowrap">{formatMegabytes(limit)}</span>}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <p class="fine">{t.limits.checked(formatDate(new Date(`${LIMITS_CHECKED}T00:00:00Z`)))}</p>
        <p class="fine">{t.limits.github}</p>
      </section>

      <section class="section" aria-labelledby="edit">
        <h2 id="edit">{t.edit.title}</h2>
        <dl class="features">
          {t.edit.items.map(([name, text], i) => (
            <div key={name}>
              <dt><EditFigure index={i} />{name}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section class="section" aria-labelledby="steps">
        <h2 id="steps">{t.steps.title}</h2>
        <ol class="steps">
          {t.steps.items.map(([name, text]) => <li key={name}><h3>{name}</h3><p>{text}</p></li>)}
        </ol>
      </section>

      <section class="section section--split" aria-labelledby="ai">
        <div>
          <h2 id="ai">{t.ai.title}</h2>
          <p>{t.ai.body}</p>
          <p class="fine">{t.ai.note}</p>
        </div>
        <dl class="plain">
          {t.ai.items.map(([name, text]) => <div key={name}><dt>{name}</dt><dd>{text}</dd></div>)}
        </dl>
      </section>

      <section class="section" aria-labelledby="compare">
        <h2 id="compare">{t.compare.title}</h2>
        <p>{t.compare.body}</p>
        <table class="table table--compare" role="table">
          <thead role="rowgroup">
            <tr role="row"><td role="cell" /><th role="columnheader" scope="col">KurokoRec</th><th role="columnheader" scope="col">ScreenToGif</th></tr>
          </thead>
          <tbody role="rowgroup">
            {t.compare.rows.map(([name, ours, theirs]) => (
              <tr key={name} role="row">
                <th role="rowheader" scope="row">{name}</th>
                <td role="cell" data-of="KurokoRec">{ours}</td>
                <td role="cell" data-of="ScreenToGif">{theirs}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>{t.compare.advice}</p>
      </section>

      <section class="section" aria-labelledby="faq">
        <h2 id="faq">{t.faq.title}</h2>
        <div class="faq">
          {t.faq.items.map(([question, answer]) => (
            <details key={question}>
              <summary><h3>{question}</h3></summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}
