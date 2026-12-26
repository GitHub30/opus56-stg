// Serves dist/ the way GitHub Pages does: under the base path, compressed, with ten-minute caching and 404.html.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { BASE } from './site.mjs';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const isInside = (file) => file === dist || file.startsWith(dist + sep);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
};
const packed = new Map();

export function serve(port = Number(process.env.PORT ?? 4173)) {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (path === '/') return response.writeHead(302, { location: BASE }).end();
    let file = path.startsWith(BASE) ? join(dist, normalize(path.slice(BASE.length))) : '';
    if (isInside(file) && existsSync(file) && statSync(file).isDirectory()) {
      if (!path.endsWith('/')) return response.writeHead(301, { location: `${path}/` }).end();
      file = join(file, 'index.html');
    }
    const found = isInside(file) && existsSync(file);
    if (!found) file = join(dist, '404.html');
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    const headers = { 'content-type': type, 'cache-control': 'max-age=600', vary: 'Accept-Encoding' };
    if (/text|javascript|json|xml|svg/.test(type) && /gzip/.test(request.headers['accept-encoding'] ?? '')) {
      const stamp = `${file}:${statSync(file).mtimeMs}`;
      if (!packed.has(stamp)) packed.set(stamp, gzipSync(readFileSync(file)));
      return response.writeHead(found ? 200 : 404, { ...headers, 'content-encoding': 'gzip', 'content-length': packed.get(stamp).length }).end(packed.get(stamp));
    }
    response.writeHead(found ? 200 : 404, { ...headers, 'content-length': statSync(file).size });
    createReadStream(file).pipe(response);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ url: `http://localhost:${server.address().port}${BASE}`, close: () => server.close() })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(`Serving ${(await serve()).url}`);
