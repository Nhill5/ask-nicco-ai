import { buildSystemPrompt } from '../lib/prompt.js';
import { generateAnswer } from '../lib/llm.js';

const MAX_MESSAGES = 10;
const MAX_USER_CHARS = 500;
const MAX_ASSISTANT_CHARS = 2000;

const FRIENDLY_ERROR =
  "Sorry, I can't answer right now. Please try again in a minute, or contact Nicco directly using the links at the top of the page.";

// ---- Rate limiting (in-memory, per warm instance: best effort, resets on cold start) ----
const hits = new Map(); // ip -> number[] (timestamps)

function rateLimited(ip) {
  const max = Number(process.env.RATE_LIMIT_MAX ?? 20);
  const windowMs = Number(process.env.RATE_LIMIT_WINDOW_MS ?? 10 * 60 * 1000);
  if (!max) return false;

  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  const limited = recent.length >= max;
  if (!limited) recent.push(now);
  hits.set(ip, recent);

  if (hits.size > 5000) {
    for (const [key, times] of hits) {
      if (!times.some((t) => now - t < windowMs)) hits.delete(key);
    }
  }
  return limited;
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
  return req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown';
}

// ---- Origin check: only the site itself (plus ALLOWED_ORIGINS) may call this from a browser ----
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser clients (curl, the guardrail script) send no Origin
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (originHost === host) return true;
  const extra = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return extra.includes(origin);
}

// ---- Validation ----
function validate(body) {
  if (!body || typeof body !== 'object') return 'Request body must be JSON.';
  const { messages } = body;
  if (!Array.isArray(messages) || messages.length === 0) return '"messages" must be a non-empty array.';
  if (messages.length > MAX_MESSAGES) return `At most ${MAX_MESSAGES} messages are allowed.`;
  for (const m of messages) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') {
      return 'Each message needs role "user" or "assistant" and string content.';
    }
    if (!m.content.trim()) return 'Messages cannot be empty.';
    if (m.role === 'user' && m.content.length > MAX_USER_CHARS) {
      return `Questions are limited to ${MAX_USER_CHARS} characters.`;
    }
    if (m.role === 'assistant' && m.content.length > MAX_ASSISTANT_CHARS) return 'Message too long.';
  }
  if (messages[messages.length - 1].role !== 'user') return 'The last message must be from the user.';
  return null;
}

/** Plain text for display and speech: strip common markdown the model may still emit. */
function toPlainText(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|\s)\*(\S.*?)\*/g, '$1$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)')
    .trim();
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (!originAllowed(req)) return res.status(403).json({ error: 'Forbidden origin.' });
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: 'Invalid JSON.' });
    }
  }

  const problem = validate(body);
  if (problem) return res.status(400).json({ error: problem });

  if (rateLimited(clientIp(req))) {
    return res
      .status(429)
      .json({ error: "You've asked a lot of questions in a short time. Please wait a few minutes and try again." });
  }

  // Gemini requires the conversation to start with a user turn.
  const messages = body.messages.map(({ role, content }) => ({ role, content: content.trim() }));
  while (messages.length && messages[0].role !== 'user') messages.shift();

  try {
    const { text, provider } = await generateAnswer(buildSystemPrompt(), messages);
    // Privacy: log counts/providers only, never conversation content.
    console.log(JSON.stringify({ event: 'answer', provider, turns: messages.length }));
    return res.status(200).json({ answer: toPlainText(text) });
  } catch (err) {
    console.error(JSON.stringify({ event: 'llm_error', message: String(err.message).slice(0, 300) }));
    return res.status(502).json({ error: FRIENDLY_ERROR });
  }
}
