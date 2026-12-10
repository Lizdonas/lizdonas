/**
 * =============================================================================
 * 🚀 SERVIDOR DE PRODUCCIÓN — LIZ DONAS (Render / Railway / Koyeb / VPS)
 * =============================================================================
 * Sirve la aplicación compilada en `dist/` + todas las rutas `/api/*`
 * (Auth OTP, Stock, Pedidos, Delivery, Web Push VAPID y Comprobantes).
 *
 * Comandos típicos en Render / Railway / Koyeb:
 *   Build Command: npm install && npm run build
 *   Start Command: npm start
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { authApiMiddleware } from './server/auth.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.join(__dirname, 'dist');
const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

const apiHandler = authApiMiddleware();

function serveStatic(req, res) {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);

  if (urlPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, service: 'liz-donas', uptime: Math.round(process.uptime()) }));
    return;
  }

  let relPath = urlPath === '/' ? '/index.html' : urlPath;
  // Evitar path traversal
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(DIST_DIR, safePath);

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // Permitir rutas sin .html (/admin -> /admin.html, /delivery -> /delivery.html)
    if (fs.existsSync(filePath + '.html')) {
      filePath = filePath + '.html';
    } else {
      filePath = path.join(DIST_DIR, 'index.html');
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const isNoCache = ext === '.html' || path.basename(filePath) === 'sw.js' || path.basename(filePath) === 'manifest.json';

  const headers = {
    'Content-Type': contentType,
    'Cache-Control': isNoCache ? 'no-cache, must-revalidate' : 'public, max-age=86400'
  };

  if (path.basename(filePath) === 'sw.js') {
    headers['Service-Worker-Allowed'] = '/';
  }

  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer((req, res) => {
  apiHandler(req, res, () => serveStatic(req, res));
});

server.listen(PORT, HOST, () => {
  console.log(`\n🍩 =========================================================`);
  console.log(`🍩 LIZ DONAS — SERVIDOR DE PRODUCCIÓN ACTIVO`);
  console.log(`🍩 URL: http://${HOST}:${PORT}`);
  console.log(`🍩 =========================================================\n`);
});
