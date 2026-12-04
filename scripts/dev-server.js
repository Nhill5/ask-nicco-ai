// Zero-dependency local server: serves public/ and routes /api/chat to the same core the Netlify
// function uses (lib/chat.js). Run with `npm run dev`.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { handleChat } from '../lib/chat.js';

// Load keys from .env.local if present (unlike `node --env-file`, a missing file isn't fatal).
try {
  process.loadEnvFile('.env.local');
} catch {}

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(process.cwd(), 'public');
const MAX_BODY = 100_000;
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
    if ((size += chunk.length) > MAX_BODY) return res.writeHead(413).end('Request too large');
    chunks.push(chunk);
  }
  const { status, headers, body } = await handleChat({
    method: req.method,
    headers: req.headers,
    rawBody: Buffer.concat(chunks).toString('utf8'),
    ip: req.socket.remoteAddress,
  });
  if (body !== undefined) headers['Content-Type'] = 'application/json; charset=utf-8';
  res.writeHead(status, headers).end(body === undefined ? undefined : JSON.stringify(body));
}

http
  .createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname === '/api/chat') return await handleApi(req, res);

      let rel;
      try {
        rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).slice(1);
      } catch {
        return res.writeHead(400).end('Bad request'); // malformed %-encoding
      }
      if (rel.includes('\0')) return res.writeHead(400).end('Bad request');
      // Resolve, then confirm we're still inside public/ (blocks ../ including encoded %2f).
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
