# Ask Nicco

A small, free website where recruiters type or speak a question about Nicco Hill's professional background and get a short answer, optionally read aloud. Answers come only from [`data/profile.md`](data/profile.md); everything else is politely declined.

```
Browser (public/)  ── POST /api/chat ──▶  Vercel function (api/chat.js)
  text + mic (SpeechRecognition)              validation, rate limit, origin check
  read aloud (speechSynthesis)                system prompt = rules + profile.md (lib/answer.js)
                                              Groq → Gemini fallback (lib/answer.js)
```

No npm dependencies. Requires Node 20.12 or newer.

## 1. Get free API keys

You need at least one; set both so one covers when the other is down.

- **Groq (primary, answers in under a second):** create a key at [console.groq.com/keys](https://console.groq.com/keys).
- **Gemini (fallback):** sign in at [Google AI Studio](https://aistudio.google.com/apikey) and create an API key.

Free-tier model names and limits change often. The defaults are `openai/gpt-oss-120b` then `openai/gpt-oss-20b` (Groq), then `gemini-flash-lite-latest` (Gemini). If either stops working, check the providers' model lists ([Gemini](https://ai.google.dev/gemini-api/docs/models), [Groq](https://console.groq.com/docs/models)) and set `GEMINI_MODEL` / `GROQ_MODEL`.

## 2. Run locally

```powershell
# install Node.js LTS first: https://nodejs.org (or: winget install OpenJS.NodeJS.LTS)
cd ask-nicco
copy .env.example .env.local     # then paste your key(s) into .env.local
npm run dev                      # http://localhost:3000
```

`npm run dev` uses a tiny built-in server (`scripts/dev-server.js`). To use the real Vercel runtime instead: `npm run dev:vercel` (asks you to log in to Vercel).

Voice input needs Chrome or Edge, and works on `localhost` or HTTPS only.

## 3. Test the guardrails

With the server running, in a second terminal:

```powershell
npm run test:guardrails
```

It checks input validation, then sends the off-topic, injection and missing-info questions from the build plan and prints every answer. Read each one: the script flags obvious problems (prompt leaks, code, speaking as Nicco), but a human has to judge the rest. Tune the rules in `lib/answer.js` if an answer is wrong. Add `RATE_LIMIT_MAX=0` to `.env.local` so repeated runs aren't rate-limited. Against the live site: `$env:BASE_URL="https://your-site.vercel.app"; npm run test:guardrails`.

## 4. Update what the bot knows

Edit `data/profile.md`, then redeploy (pushing to GitHub redeploys automatically once connected to Vercel).

- Keep it factual, third person, organized by section.
- Anything still marked `[TODO ...]` is treated as unknown: the bot says it doesn't have that detail.
- **Never add:** home address, phone number, salary history or expectations, family, health, religion, politics, or anything you wouldn't put on LinkedIn. Assume anything in this file can be repeated to anyone.

Also replace the `href="#"` contact links in `public/index.html` (they stay hidden until you do). To host the résumé on the site itself, put it at `public/resume.pdf` and link to `/resume.pdf`.

## 5. Deploy to Vercel (free Hobby plan)

1. Push this folder to a new GitHub repository (`.env.local` is git-ignored; never commit keys).
2. In [Vercel](https://vercel.com/new), import the repository. Framework preset: **Other**. Leave build settings empty (`vercel.json` serves `public/`).
3. In **Settings → Environment Variables**, add `GROQ_API_KEY` and `GEMINI_API_KEY` (at least one). Redeploy.
4. Optional: rename the project to get `ask-nicco.vercel.app`, or add a custom domain later. If you serve the site from more than one domain, list the others in `ALLOWED_ORIGINS`.
5. Run the guardrail script against the live URL.

Then add the link to the résumé, LinkedIn "Featured" section and email signature.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `GROQ_API_KEY` | (none) | Primary LLM |
| `GEMINI_API_KEY` | (none) | Fallback when Groq errors or hits quota |
| `GROQ_MODEL` | `openai/gpt-oss-120b,openai/gpt-oss-20b` | Groq model IDs, tried in order (each has its own 8K tokens/min free limit) |
| `GEMINI_MODEL` | `gemini-flash-lite-latest` | Gemini model ID |
| `ALLOWED_ORIGINS` | (none) | Extra browser origins allowed to call the API |
| `RATE_LIMIT_MAX` | `20` | Requests per IP per window (`0` disables) |
| `RATE_LIMIT_WINDOW_MS` | `600000` | Rate-limit window (10 minutes) |

## Notes and limits

- **Rate limiting is in-memory** and per serverless instance, so it resets on cold starts. That's enough to stop casual abuse; for something sturdier, store counts in Upstash Redis (free tier).
- **Privacy:** the server logs only counts, providers and error messages, never questions or answers. Note that Gemini's free tier may use prompts to improve Google's products; the profile is public information anyway, but recruiters' questions pass through it.
- **Limits enforced:** 10 messages of history, 500 characters per question, plain-text answers capped by the prompt at 2-4 sentences.
- The API key and system prompt never reach the browser.

## Project layout

```
public/            index.html, styles.css, app.js (chat UI, mic, read-aloud)
api/chat.js        serverless endpoint
lib/answer.js      system prompt (rules + profile.md), Groq call + Gemini fallback
data/profile.md    the only knowledge source
tests/guardrails.test.js   prints answers to guardrail questions for review
scripts/dev-server.js      zero-dependency local server
```
