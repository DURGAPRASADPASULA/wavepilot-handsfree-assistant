/**
 * WavePilot Offline-First PWA Static Server
 * Supports proper MIME types for .wasm, .task, .webmanifest, .mjs,
 * optional local HTTPS (via HTTPS_CERT / HTTPS_KEY env vars),
 * and COOP/COEP headers for WebAssembly multi-threading.
 */
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.K_SERVICE ? '0.0.0.0' : (process.env.HOST || '127.0.0.1');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.tflite': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.zip': 'application/zip',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.md': 'text/markdown; charset=utf-8'
};

function setSecurityHeaders(res, ext, urlPath) {
  // Enable cross-origin isolation for faster WASM / SharedArrayBuffer execution.
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  // Allow Service Worker root scope and ensure fresh SW checks.
  if (urlPath === '/sw.js') {
    res.setHeader('Service-Worker-Allowed', '/');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  } else if (urlPath.startsWith('/assets/models/') || urlPath.startsWith('/assets/vendor/')) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (ext === '.html' || ext === '.webmanifest') {
    res.setHeader('Cache-Control', 'no-cache');
  } else {
    res.setHeader('Cache-Control', 'no-cache');
  }
}

function handleRequest(req, res) {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  let urlPath = '/';
  try {
    urlPath = new URL(req.url || '/', 'http://localhost').pathname;
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  // Health endpoint for local/cloud readiness checks
  if (urlPath === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ status: 'ok', app: 'wavepilot' }));
    return;
  }

  // API endpoint reporting which local model files exist on disk
  if (urlPath === '/api/model-manifest') {
    const checks = [
      { id: 'vision-esm', path: '/assets/vendor/vision_bundle.mjs', label: 'Core Tracking Engine' },
      { id: 'wasm-js', path: '/assets/models/wasm/vision_wasm_internal.js', label: 'Performance Support' },
      { id: 'wasm-bin', path: '/assets/models/wasm/vision_wasm_internal.wasm', label: 'Fast Processing Pack' },
      { id: 'hand-task', path: '/assets/models/hand_landmarker.task', label: 'Hand Gesture Tracking' },
      { id: 'face-task', path: '/assets/models/face_landmarker.task', label: 'Head Movement Tracking' },
      { id: 'vosk-model', path: '/assets/models/voice/vosk-model-small-en-us-0.15.zip', label: 'Enhanced Offline Voice' }
    ].map((item) => {
      const fullPath = path.join(__dirname, item.path.replace(/^\/+/, ''));
      try {
        const stat = fs.statSync(fullPath);
        return { ...item, present: stat.isFile() && stat.size > 0, sizeBytes: stat.size };
      } catch {
        return { ...item, present: false, sizeBytes: 0 };
      }
    });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify({ generatedAt: new Date().toISOString(), files: checks }));
    return;
  }

  // Prevent directory traversal & block dotfiles/server internals
  const decoded = decodeURIComponent(urlPath);
  const safeRel = path.normalize(decoded).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
  if (
    safeRel.startsWith('.') ||
    safeRel.startsWith('scripts') ||
    safeRel === 'server.js' ||
    safeRel === 'package.json' ||
    safeRel.startsWith('node_modules')
  ) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  let filePath = path.join(__dirname, safeRel || 'index.html');
  if (urlPath === '/' || (!path.extname(filePath) && !fs.existsSync(filePath))) {
    filePath = path.join(__dirname, 'index.html');
  }

  // Double-check resolved path stays inside project root
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(__dirname + path.sep) && resolved !== __dirname) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Not Found', path: urlPath }));
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    setSecurityHeaders(res, ext, urlPath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size
    });

    if (method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(resolved);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });
}

const certPath = process.env.HTTPS_CERT;
const keyPath = process.env.HTTPS_KEY;

let server;
let proto = 'http';

if (certPath && keyPath && fs.existsSync(certPath) && fs.existsSync(keyPath)) {
  server = https.createServer(
    {
      cert: fs.readFileSync(certPath),
      key: fs.readFileSync(keyPath)
    },
    handleRequest
  );
  proto = 'https';
} else {
  server = http.createServer(handleRequest);
}

server.listen(PORT, HOST, () => {
  const displayHost = HOST === '127.0.0.1' ? 'localhost' : HOST;
  console.log(`WavePilot PWA listening at ${proto}://${displayHost}:${PORT}`);
  if (proto === 'http') {
    console.log('Tip: For mobile camera/mic testing over LAN, set HTTPS_CERT & HTTPS_KEY or use a tunnel.');
  }
});
