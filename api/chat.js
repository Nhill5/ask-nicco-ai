// POST /api/chat: {messages: [{role, content}]} -> {answer}. Helpers live in lib/ because
// Vercel turns every file under api/ into its own endpoint.
import { generateAnswer } from '../lib/answer.js';

const LIMITS = { messages: 10, user: 500, assistant: 2000 };
const FRIENDLY_ERROR =
  "Sorry, I can't answer right now. Please try again in a minute, or contact Nicco directly using the links at the top of the page.";

// Best-effort rate limit: per warm instance, resets on cold start. Good enough to blunt casual abuse.
const hits = new Map(); // ip -> request timestamps within the window

function rateLimited(ip) {
  const max = Number(process.env.RATE_LIMIT_MAX ?? 20);
  const windowMs = Number(process.env.RATE_LIMIT_WINDOW_MS ?? 600000);
  if (!max) return false;
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  const limited = recent.length >= max;
  if (!limited) recent.push(now);
  hits.set(ip, recent);
  // Keep memory bounded: occasionally sweep IPs with no hits left in the window.
  if (hits.size > 5000) {
    for (const [key, times] of hits) if (!times.some((t) => now - t < windowMs)) hits.delete(key);
  }
  return limited;
}

// Browsers always send Origin on cross-site POSTs, so this stops other sites from spending our
// LLM quota. Non-browser clients (curl, the guardrail script) send none and are allowed.
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  let host;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  if (host === (req.headers['x-forwarded-host'] || req.headers.host)) return true;
  return (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).includes(origin);
}

function validate(body) {
  const messages = body?.messages;
  if (!Array.isArray(messages) || !messages.length) return '"messages" must be a non-empty array.';
  if (messages.length > LIMITS.messages) return `At most ${LIMITS.messages} messages are allowed.`;
  for (const m of messages) {
    if (!['user', 'assistant'].includes(m?.role) || typeof m.content !== 'string') {
      return 'Each message needs role "user" or "assistant" and string content.';
    }
    if (!m.content.trim()) return 'Messages cannot be empty.';
    if (m.content.length > LIMITS[m.role]) {
      return m.role === 'user' ? `Questions are limited to ${LIMITS.user} characters.` : 'Message too long.';
    }
  }
  if (messages.at(-1).role !== 'user') return 'The last message must be from the user.';
  return null;
}

// Answers are shown as plain text and may be read aloud, so strip any markdown the model slips in.
const toPlainText = (text) =>
  text
    .replace(/\*\*(.+?)\*\*/g, '$1') // bold
    .replace(/(^|\s)\*(\S.*?)\*/g, '$1$2') // italics
    .replace(/^#{1,6}\s+/gm, '') // headings
    .replace(/^\s*[-*•]\s+/gm, '') // bullets
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)') // links keep their URL
    // Humanizer safety net (the prompt asks for these too, but models slip):
    .replace(/\s*—\s*/g, ', ') // em dash, a classic AI tell
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"') // curly -> straight quotes
    .replace(/‑/g, '-') // non-breaking hyphen some models emit
    .trim();

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!originAllowed(req)) return res.status(403).json({ error: 'Forbidden origin.' });
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  let body = req.body; // Vercel parses JSON bodies, but leaves the string if the content type is off
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: 'Invalid JSON.' });
    }
  }
  const problem = validate(body);
  if (problem) return res.status(400).json({ error: problem });

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown';
  if (rateLimited(ip)) {
    return res.status(429).json({ error: "You've asked a lot of questions in a short time. Please wait a few minutes and try again." });
  }

  // Gemini rejects conversations that don't start with a user turn.
  const messages = body.messages.map(({ role, content }) => ({ role, content: content.trim() }));
  while (messages[0].role !== 'user') messages.shift();

  try {
    const { text, provider, skipped } = await generateAnswer(messages);
    // Privacy: log counts, provider and provider errors only, never conversation content.
    console.log(JSON.stringify({ event: 'answer', provider, turns: messages.length, ...(skipped.length && { skipped }) }));
    return res.status(200).json({ answer: toPlainText(text) });
  } catch (err) {
    console.error(JSON.stringify({ event: 'llm_error', message: String(err.message).slice(0, 300) }));
    return res.status(502).json({ error: FRIENDLY_ERROR });
  }
}
