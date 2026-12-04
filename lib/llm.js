// Gemini (primary) + Groq (fallback). No SDKs: plain fetch, Node 20+.
// Model names change often; override with GEMINI_MODEL / GROQ_MODEL env vars.

const TEMPERATURE = 0.3;
// Generous because some Flash models spend output tokens on internal "thinking";
// the prompt itself keeps answers to 2-4 sentences.
const MAX_OUTPUT_TOKENS = 1024;
const TIMEOUT_MS = 15000;

const GEMINI_MODEL = () => process.env.GEMINI_MODEL || 'gemini-flash-latest';
const GROQ_MODEL = () => process.env.GROQ_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct';

class LLMError extends Error {
  constructor(provider, status, message) {
    super(`${provider} ${status}: ${message}`);
    this.provider = provider;
    this.status = status;
  }
}

/**
 * @param {string} systemPrompt
 * @param {{role: 'user'|'assistant', content: string}[]} messages
 * @returns {Promise<{text: string, provider: string}>}
 */
export async function generateAnswer(systemPrompt, messages) {
  const errors = [];

  if (process.env.GEMINI_API_KEY) {
    try {
      return { text: await callGemini(systemPrompt, messages), provider: 'gemini' };
    } catch (err) {
      errors.push(err);
    }
  }

  if (process.env.GROQ_API_KEY) {
    try {
      return { text: await callGroq(systemPrompt, messages), provider: 'groq' };
    } catch (err) {
      errors.push(err);
    }
  }

  if (errors.length === 0) throw new Error('No LLM API key configured (GEMINI_API_KEY / GROQ_API_KEY).');
  throw new AggregateError(errors, errors.map((e) => e.message).join(' | '));
}

async function callGemini(systemPrompt, messages) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL())}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': process.env.GEMINI_API_KEY,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      generationConfig: { temperature: TEMPERATURE, maxOutputTokens: MAX_OUTPUT_TOKENS },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (!res.ok) throw new LLMError('gemini', res.status, await safeErrorText(res));

  const data = await res.json();
  const candidate = data.candidates?.[0];
  const text = (candidate?.content?.parts || [])
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();
  if (!text) {
    const reason = candidate?.finishReason || data.promptFeedback?.blockReason || 'empty';
    throw new LLMError('gemini', 502, `no text (${reason})`);
  }
  return text;
}

async function callGroq(systemPrompt, messages) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
    },
    body: JSON.stringify({
      model: GROQ_MODEL(),
      messages: [{ role: 'system', content: systemPrompt }, ...messages],
      temperature: TEMPERATURE,
      max_tokens: MAX_OUTPUT_TOKENS,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (!res.ok) throw new LLMError('groq', res.status, await safeErrorText(res));

  const data = await res.json();
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new LLMError('groq', 502, 'no text');
  return text;
}

async function safeErrorText(res) {
  try {
    const body = await res.json();
    return (body.error?.message || JSON.stringify(body)).slice(0, 200);
  } catch {
    return res.statusText;
  }
}
