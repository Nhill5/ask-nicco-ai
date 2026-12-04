// Zero-dependency local server: serves public/ and routes /api/chat to the real handler,
// shimming Vercel's req.body and res.status().json(). `npm run dev:vercel` runs the real runtime.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import handler from '../api/chat.js';

// Load keys from .env.local if present (unlike `node --env-file`, a missing file isn't fatal).
try {
  process.loadEnvFile('.env.local');
} catch {}

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(process.cwd(), 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

async function handleApi(req, res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 100_000) throw new Error('Body too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  // Like Vercel: parsed JSON when possible, otherwise the raw string (which the handler rejects).
  try {
    req.body = raw ? JSON.parse(raw) : undefined;
  } catch {
    req.body = raw;
  }
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (obj) => res.setHeader('Content-Type', 'application/json; charset=utf-8').end(JSON.stringify(obj));
  await handler(req, res);
}

http
  .createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname === '/api/chat') return await handleApi(req, res);

      // Resolve, then confirm we're still inside public/ (blocks ../ including encoded %2f).
      const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).slice(1);
      const file = path.resolve(PUBLIC_DIR, rel);
      if (!file.startsWith(PUBLIC_DIR + path.sep)) return res.writeHead(403).end('Forbidden');
      const content = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(content);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'EISDIR') return res.writeHead(404).end('Not found');
      console.error(err);
      if (!res.headersSent) res.writeHead(500);
      res.end('Server error');
    }
  })
  .listen(PORT, () => {
    console.log(`Ask Nicco running at http://localhost:${PORT}`);
    if (!process.env.GEMINI_API_KEY && !process.env.GROQ_API_KEY) {
      console.warn('Warning: no GEMINI_API_KEY or GROQ_API_KEY set. Copy .env.example to .env.local and add a key.');
    }
  });
