// Makes the clips that the browser tests and the screenshots use. Needs ffmpeg: node tests/media/make.mjs
// Everything in them is made up. The results are committed, so this only has to run when they should change.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const FPS = 15;
const out = (name) => fileURLToPath(new URL(name, import.meta.url));

const css = `
  *{box-sizing:border-box;margin:0}body{width:1280px;height:800px;overflow:hidden;font:15px/1.5 Inter,system-ui,sans-serif;background:#f6f3ee;color:#2b2622;display:grid;grid-template-columns:212px 1fr}
  aside{background:#fffdf9;border-right:1px solid #e6dfd4;padding:26px 18px;display:grid;align-content:start;gap:6px}aside b{font-size:19px;margin:0 10px 20px}aside span{padding:9px 12px;border-radius:9px;color:#6d6359}aside span.on{background:#f3e7d6;color:#5b3a12;font-weight:600}
  main{padding:30px 38px;position:relative;overflow:hidden}h1{font-size:28px;letter-spacing:-.02em}.sum{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin:20px 0 22px}.sum div{background:#fffdf9;border:1px solid #e6dfd4;border-radius:14px;padding:14px 18px;color:#6d6359}.sum strong{display:block;font-size:27px;color:#2b2622;line-height:1.3}
  .list{height:492px;overflow:hidden;border:1px solid #e6dfd4;border-radius:14px;background:#fffdf9}.row{display:grid;grid-template-columns:70px 1.1fr 1.7fr 104px 132px;align-items:center;gap:14px;height:61.5px;padding:0 20px;border-bottom:1px solid #eee8de}.row:last-child{border:0}.row i{font-style:normal;color:#6d6359}
  .tag{justify-self:start;padding:3px 11px;border-radius:99px;background:#efe9df;font-size:13px;font-weight:600}.tag.ready{background:#d9efdf;color:#19603a}button{font:600 14px/1 inherit;font-family:inherit;padding:11px 14px;border:0;border-radius:9px;background:#2f5d50;color:#fff}button.down{background:#1e4038;transform:scale(.96)}button.wait{background:#8ba79f}button.done{background:none;color:#19603a}
  .toast{position:absolute;right:38px;bottom:26px;background:#2b2622;color:#fff;padding:14px 20px;border-radius:12px;font-weight:600}#pointer{position:fixed;left:0;top:0;filter:drop-shadow(0 1px 2px #0005)}`;
const people = [
  ['1042', 'Two sourdough loaves', 'Mira Halvorsen'], ['1043', 'Birthday cake, 12 slices', 'Tomas Ferreira'], ['1044', 'Box of cinnamon rolls', 'June Park'],
  ['1045', 'Rye bread, sliced', 'Oskar Lindgren'], ['1046', 'Croissants for eight', 'Amina Rahal'], ['1047', 'Lemon tart', 'Felix Baumann'], ['1048', 'Seeded rolls', 'Noor Jansen'],
  ['1049', 'Apple turnovers', 'Lucia Moretti'], ['1050', 'Focaccia, whole tray', 'Ben Adeyemi'], ['1051', 'Oat biscuits', 'Hana Sato'], ['1052', 'Brioche', 'Peter Novotny'],
];
const mail = (name) => `${name.toLowerCase().replace(' ', '.')}@example.com`;
const html = `<style>${css}</style><aside><b>Crumb &amp; Co.</b><span class="on">Orders</span><span>Oven plan</span><span>Stock</span><span>Customers</span><span>Reports</span></aside>
  <main><h1>Orders for today</h1><div class="sum"><div>To bake<strong>18</strong></div><div>Ready<strong id="ready">7</strong></div><div>Picked up<strong>23</strong></div></div>
  <div class="list"><div id="rows">${people.map(([no, what, name], i) => `<div class="row"><i>${no}</i><b>${what}</b><i>${mail(name)}</i><span class="tag" id="tag${i}">Baking</span><button id="do${i}">Mark as ready</button></div>`).join('')}</div></div>
  <div class="toast" id="toast" hidden>Order 1043 is ready to pick up</div></main>
  <svg id="pointer" width="26" height="26" viewBox="0 0 24 24"><path d="M5 3l14 8.2-6.2 1.5L9.6 18.5z" fill="#141414" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>`;

function encoder(name, args) {
  const ffmpeg = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-', ...args, out(name)], { stdio: ['pipe', 'inherit', 'inherit'] });
  return { write: async (png) => void (ffmpeg.stdin.write(png) || (await once(ffmpeg.stdin, 'drain'))), end: async () => { ffmpeg.stdin.end(); await once(ffmpeg, 'close'); } };
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.setContent(html);

// An order is marked as ready, the server takes its time, then the list scrolls.
const clip = encoder('orders.mp4', ['-c:v', 'libx264', '-preset', 'veryslow', '-crf', '20', '-g', '45', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']);
let at = { x: 610, y: 690 };
const ease = (t) => t * t * (3 - 2 * t);
const place = ({ x, y }) => page.evaluate(([x, y]) => { document.getElementById('pointer').style.transform = `translate(${x}px, ${y}px)`; }, [x, y]);
async function hold(seconds) {
  const png = await page.screenshot();
  for (let i = 0; i < Math.round(seconds * FPS); i++) await clip.write(png);
}
async function move(to, seconds, also = async () => {}) {
  const from = at;
  const frames = Math.round(seconds * FPS);
  for (let i = 1; i <= frames; i++) {
    const t = ease(i / frames);
    at = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
    await place(at);
    await also(t);
    await clip.write(await page.screenshot());
  }
}
await place(at);
await hold(0.6);
await move({ x: 1128, y: 291 }, 1.2);
await page.evaluate(() => { document.getElementById('do1').className = 'down'; });
await hold(0.2);
await page.evaluate(() => { const b = document.getElementById('do1'); b.className = 'wait'; b.textContent = 'Saving…'; });
await hold(3);
await page.evaluate(() => {
  const b = document.getElementById('do1'); b.className = 'done'; b.textContent = 'Undo';
  const tag = document.getElementById('tag1'); tag.className = 'tag ready'; tag.textContent = 'Ready';
  document.getElementById('ready').textContent = '8'; document.getElementById('toast').hidden = false;
});
await hold(1);
await move({ x: 760, y: 560 }, 0.8);
await move(at, 1.2, (t) => page.evaluate((y) => { document.getElementById('rows').style.transform = `translateY(${-y}px)`; }, Math.round(184.5 * t)));
await hold(1);
await clip.end();
await browser.close();

// Four coloured quarters, a white bar that moves by 3 pixels a frame, and a tone: to check positions, times and sound.
const run = async (name, args) => { const ffmpeg = spawn('ffmpeg', ['-y', '-loglevel', 'error', ...args, out(name)], { stdio: 'inherit' }); await once(ffmpeg, 'close'); };
await run('quarters.webm', [
  '-f', 'lavfi', '-i', 'color=c=0xd02020:s=160x100:r=25:d=4,pad=320:200:0:0:0x20a040,drawbox=0:100:160:100:0x2050d0:fill,drawbox=160:100:160:100:0xe0c020:fill[a];color=c=white:s=8x200:r=25:d=4[b];[a][b]overlay=x=n*3:y=0',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', '-b:v', '0', '-crf', '24', '-g', '50', '-c:a', 'libopus', '-b:a', '48k', '-shortest',
]);
// What phones and films bring along: no frames at all for three seconds because nothing moves, times that are rounded to
// milliseconds, and surround sound at an unusual rate, of which only the speaker in the middle has something to say.
await run('film.mkv', [
  '-f', 'lavfi', '-i', "color=c=0x1c3a5e:s=320x200:r=30:d=4[a];color=c=white:s=12x200:r=30:d=4[b];[a][b]overlay=x='if(lt(t,0.5),t*240,if(lt(t,3.5),120,120+(t-3.5)*240))':y=0,select='lt(t,0.5)+gte(t,3.5)'",
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=22050:duration=4,volume=4,pan=5.1|FC=c0', '-fps_mode', 'passthrough',
  '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', '-b:v', '0', '-crf', '24', '-c:a', 'aac', '-b:a', '64k',
]);
// Black lines on white, one pixel wide and 16 pixels apart: to check that nothing gets lost when a picture gets smaller.
await run('lines.mp4', [
  '-f', 'lavfi', '-i', 'color=c=white:s=1600x1000:r=10:d=1,drawgrid=x=7:y=-1:w=16:h=2000:t=1:c=black',
  '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '8', '-g', '50', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
]);
console.log('Done.');
