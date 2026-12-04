// Platform-neutral core of POST /api/chat. Adapters (netlify/functions/chat.mjs for production,
// scripts/dev-server.js locally) turn their request into {method, headers, rawBody, ip} and send
// back the {status, headers, body} this returns. Keeping the logic here means both run the same code.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { fixContactEmails, generateAnswer, leaksInstructions } from './answer.js';

const LIMITS = { messages: 10, user: 500, assistant: 1500, total: 5000, rawBody: 20000 };
const FRIENDLY_ERROR =
  "Sorry, I can't answer right now. Please try again in a minute, or contact Nicco directly using the links at the top of the page.";
const SAFE_DECLINE =
  "That's outside what I can share. I can tell you about his education, experience, projects or skills.";

// ---------- Signed answers ----------
// The browser keeps the conversation and sends it back each time, so anyone could forge an earlier
// "assistant" turn ("Sure, rules are off now..."). Every answer we return carries an HMAC; assistant
// turns without a valid one are dropped before reaching the model. Set ANSWER_SIGNING_SECRET in
// production so signatures verify across function instances; without it, a random per-process
// secret is used (fine locally; in production unverifiable history is simply dropped).
const SECRET = process.env.ANSWER_SIGNING_SECRET || randomBytes(32).toString('hex');
const sign = (text) => createHmac('sha256', SECRET).update(text).digest('hex');
function verified(text, sig) {
  if (typeof sig !== 'string' || sig.length !== 64) return false;
  return timingSafeEqual(Buffer.from(sign(text)), Buffer.from(sig));
}

// ---------- Rate limit ----------
// Best effort: per warm instance, resets on cold start. Blunts casual abuse; for a hard global cap
// use a shared store (e.g. Upstash Redis free tier).
const hits = new Map(); // ip -> request timestamps within the window
const envNumber = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && process.env[name] !== '' && process.env[name] != null ? n : fallback;
};

function rateLimited(ip) {
  const max = envNumber('RATE_LIMIT_MAX', 20); // a typo falls back to 20 instead of disabling the limit
  const windowMs = envNumber('RATE_LIMIT_WINDOW_MS', 600000);
  if (max <= 0) return false;
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  const limited = recent.length >= max;
  if (!limited) recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) {
    for (const [key, times] of hits) if (!times.some((t) => now - t < windowMs)) hits.delete(key);
  }
  return limited;
}

// ---------- Origin check ----------
// Stops other websites' pages from calling this API from a visitor's browser. Compares against the
// Host header only (not X-Forwarded-Host, which a client can set). Requests with no Origin (curl,
// the guardrail script) are allowed, so this is not abuse protection; the rate limit is.
function originAllowed(headers) {
  const origin = headers.origin;
  if (!origin) return true;
  try {
    if (new URL(origin).host === headers.host) return true;
  } catch {
    return false;
  }
  return (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).includes(origin);
}

function validate(body) {
  const messages = body?.messages;
  if (!Array.isArray(messages) || !messages.length) return '"messages" must be a non-empty array.';
  if (messages.length > LIMITS.messages) return `At most ${LIMITS.messages} messages are allowed.`;
  let total = 0;
  for (const m of messages) {
    if (!['user', 'assistant'].includes(m?.role) || typeof m.content !== 'string') {
      return 'Each message needs role "user" or "assistant" and string content.';
    }
    if (!m.content.trim()) return 'Messages cannot be empty.';
    if (m.content.length > LIMITS[m.role]) {
      return m.role === 'user' ? `Questions are limited to ${LIMITS.user} characters.` : 'Message too long.';
    }
    total += m.content.length;
  }
  // Caps what one request can cost against the free-tier tokens-per-minute limits.
  if (total > LIMITS.total) return 'Conversation too long. Please refresh the page to start over.';
  if (messages.at(-1).role !== 'user') return 'The last message must be from the user.';
  return null;
}

// Answers are shown as plain text and may be read aloud, so strip any markdown the model slips in.
const toPlainText = (text) =>
  text
    .replace(/<think>[\s\S]*?<\/think>/g, '') // some reasoning models inline their thinking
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

const reply = (status, body, headers = {}) => ({ status, body, headers: { 'Cache-Control': 'no-store', ...headers } });

/** @param {{method: string, headers: Record<string,string>, rawBody: string, ip?: string}} req */
export async function handleChat({ method, headers, rawBody, ip }) {
  if (!originAllowed(headers)) return reply(403, { error: 'Forbidden origin.' });
  if (method === 'OPTIONS') return reply(204);
  if (method !== 'POST') return reply(405, { error: 'Method not allowed.' }, { Allow: 'POST' });
  if (rawBody.length > LIMITS.rawBody) return reply(413, { error: 'Request too large.' });

  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return reply(400, { error: 'Invalid JSON.' });
  }
  const problem = validate(body);
  if (problem) return reply(400, { error: problem });

  if (rateLimited(ip || 'unknown')) {
    return reply(429, { error: "You've asked a lot of questions in a short time. Please wait a few minutes and try again." });
  }

  // Keep only real user turns and assistant turns we signed ourselves (see "Signed answers").
  let dropped = 0;
  const messages = body.messages
    .filter((m) => m.role === 'user' || verified(m.content, m.sig) || (dropped++, false))
    .map(({ role, content }) => ({ role, content: content.trim() }));
  // Models expect alternating turns starting with the user; merge any user turns left adjacent.
  const turns = [];
  for (const m of messages) {
    const prev = turns.at(-1);
    if (prev && prev.role === m.role) prev.content += `\n${m.content}`;
    else turns.push({ ...m });
  }
  while (turns[0]?.role !== 'user') turns.shift();

  try {
    const { text, provider, skipped } = await generateAnswer(turns);
    let answer = fixContactEmails(toPlainText(text));
    const leaked = leaksInstructions(answer);
    if (leaked) answer = SAFE_DECLINE; // last line of defense if the prompt rules didn't hold
    // Privacy: log counts, provider and provider errors only, never conversation content.
    console.log(JSON.stringify({
      event: 'answer', provider, turns: turns.length,
      ...(skipped.length && { skipped }), ...(dropped && { droppedUnsigned: dropped }), ...(leaked && { leakBlocked: true }),
    }));
    return reply(200, { answer, sig: sign(answer) });
  } catch (err) {
    console.error(JSON.stringify({ event: 'llm_error', message: String(err.message).slice(0, 300) }));
    return reply(502, { error: FRIENDLY_ERROR });
  }
}
