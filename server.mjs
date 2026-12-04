import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(root, 'public');
const port = Number(process.env.PORT || 4176);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png'
};

http.createServer((req, res) => {
  const p = (req.url || '/').split('?')[0];
  const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
  const full = path.resolve(pub, rel);
  if (!full.startsWith(pub) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404); res.end('Not found'); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
}).listen(port, '127.0.0.1', () => {
  console.log(`Inbound Email Agent console running at http://127.0.0.1:${port}`);
});
