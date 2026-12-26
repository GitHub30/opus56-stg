import { page } from '../i18n/index.ts';

/** The idea in one picture: the curtain is on screen, opens, closes, and its part of the timeline is marked as cut. */
export function Demo() {
  const t = page.value.demo;
  return (
    <div class="demo" aria-hidden="true">
      <div class="demo__screen">
        <div class="demo__window">
          <div class="demo__title"><i /><i /><i /></div>
          <div class="demo__side"><i /><i /><i /><i /></div>
          <div class="demo__body">
            <b />
            <div class="demo__row"><i /><span class="demo__switch"><i /></span></div>
            <div class="demo__row"><i /><span class="demo__switch demo__switch--live"><i /></span></div>
            <div class="demo__row"><i /><span class="demo__switch"><i /></span></div>
            <div class="demo__done"><i /></div>
          </div>
        </div>
        <svg class="demo__pointer" width="26" height="26" viewBox="0 0 24 24">
          <path d="M5 3l14 8.2-6.2 1.5L9.6 18.5z" fill="#141414" stroke="#fff" stroke-width="1.5" stroke-linejoin="round" />
        </svg>
        <div class="demo__curtain" />
        <span class="demo__rec"><i />REC</span>
      </div>
      <div class="demo__track">
        <span class="demo__cut" /><span class="demo__keep"><i /><i /><i /><i /><i /><i /></span><span class="demo__cut" />
        <span class="demo__head" />
      </div>
      <div class="demo__legend"><span>{t.cut}</span><span>{t.kept}</span></div>
    </div>
  );
}
