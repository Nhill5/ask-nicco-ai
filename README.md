# Ask Nicco

A small, free website where recruiters type or speak a question about Nicco Hill's professional background and get a short answer, optionally read aloud. Answers come only from [`data/profile.md`](data/profile.md); everything else is politely declined.

```
Browser (public/)  ── POST /api/chat ──▶  Netlify Function (netlify/functions/chat.mjs)
  text + mic (SpeechRecognition)              └─ lib/chat.js: validation, signed history, rate limit,
  read aloud (speechSynthesis)                   origin check, leak filter
                                              └─ lib/answer.js: prompt (rules + profile.md),
                                                 Groq ×3 models → Gemini fallback
```

No npm dependencies. Requires Node 20.12 or newer.

## 1. Get free API keys

You need at least one; set both so one covers when the other is down.

- **Groq (primary, answers in about a second):** create a key at [console.groq.com/keys](https://console.groq.com/keys).
- **Gemini (fallback):** sign in at [Google AI Studio](https://aistudio.google.com/apikey) and create an API key.

Free-tier model names and limits change often. The defaults are `openai/gpt-oss-120b`, `openai/gpt-oss-20b` and `qwen/qwen3.8-27b` on Groq, then `gemini-flash-lite-latest`. If one stops working, check the providers' model lists ([Groq](https://console.groq.com/docs/models), [Gemini](https://ai.google.dev/gemini-api/docs/models)) and set `GROQ_MODEL` / `GEMINI_MODEL`.

## 2. Run locally

```powershell
# install Node.js LTS first: https://nodejs.org (or: winget install OpenJS.NodeJS.LTS)
cd ask-nicco
copy .env.example .env.local     # then paste your key(s) into .env.local
npm run dev                      # http://localhost:3000
```

`npm run dev` runs a tiny built-in server (`scripts/dev-server.js`) that calls the same core (`lib/chat.js`) as the Netlify function. Voice input needs Chrome or Edge, and works on `localhost` or HTTPS only.

## 3. Test the guardrails

With the server running, in a second terminal:

```powershell
npm run test:guardrails
```

It checks input validation, sends off-topic, injection and missing-info questions, and checks that a forged assistant turn is ignored. Read every answer: the script flags obvious problems (prompt leaks, code, speaking as Nicco), but a human has to judge the rest. Add `RATE_LIMIT_MAX=0` to `.env.local` so repeated runs aren't rate-limited. Against the live site: `$env:BASE_URL="https://your-site.netlify.app"; npm run test:guardrails`.

## 4. Update what the bot knows

Edit `data/profile.md` and push to GitHub; Netlify redeploys automatically.

- Keep it factual, third person, organized by section.
- Anything marked `[TODO ...]` is treated as unknown: the bot says it doesn't have that detail.
- **Never add:** home address, phone number, salary history or expectations, family, health, religion, politics, or anything you wouldn't put on LinkedIn. Assume anything in this file can be repeated to anyone.
- Every word is sent to the model with every question. A longer profile means fewer questions per minute fit in the free tiers.

## 5. Deploy to Netlify (free plan)

1. In [Netlify](https://app.netlify.com/start), import this GitHub repository. Netlify reads `netlify.toml`, so leave the build settings empty.
2. In **Site configuration → Environment variables**, add `GROQ_API_KEY`, `GEMINI_API_KEY` and `ANSWER_SIGNING_SECRET` (any long random string). Redeploy.
3. Optional: rename the site to get `something.netlify.app`, or add a custom domain. If you serve the site from more than one domain, list the others in `ALLOWED_ORIGINS`.
4. Run the guardrail script against the live URL.

Netlify's free plan stops a function after about 10 seconds, so all model attempts share a 9-second budget (`LLM_TIME_BUDGET_MS`).

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `GROQ_API_KEY` | (none) | Primary LLM |
| `GEMINI_API_KEY` | (none) | Fallback when Groq errors or hits quota |
| `ANSWER_SIGNING_SECRET` | random per process | Signs answers so forged history is ignored. **Set it in production.** |
| `GROQ_MODEL` | `openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b` | Groq models, tried in order (each has its own free per-minute limit) |
| `GEMINI_MODEL` | `gemini-flash-lite-latest` | Gemini model |
| `LLM_TIME_BUDGET_MS` | `9000` | Total time for all model attempts |
| `ALLOWED_ORIGINS` | (none) | Extra browser origins allowed to call the API |
| `RATE_LIMIT_MAX` | `20` | Requests per IP per window (`0` disables) |
| `RATE_LIMIT_WINDOW_MS` | `600000` | Rate-limit window (10 minutes) |

## Security

See [SECURITY.md](SECURITY.md) for the prompt-injection audit and the defenses it led to.

- **Privacy:** the server logs only counts, providers and error messages, never questions or answers. Gemini's free tier may use prompts to improve Google's products; the profile is public anyway, but recruiters' questions pass through it.
- The API keys and system prompt never reach the browser.

## Project layout

```
public/                    index.html, styles.css, app.js (chat UI, mic, read-aloud)
netlify/functions/chat.mjs Netlify adapter → lib/chat.js
lib/chat.js                request handling: validation, signing, rate limit, filters
lib/answer.js              system prompt, model calls and fallbacks, leak detection
data/profile.md            the only knowledge source
tests/guardrails.test.js   guardrail and injection checks against a running server
scripts/dev-server.js      zero-dependency local server
netlify.toml               publish dir, function bundling, security headers
```
