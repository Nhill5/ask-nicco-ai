# Ask Nicco

**An AI recruiter assistant that answers questions about my professional background by text or voice, using only facts I've approved.**

**Live demo:** [ask-nicco.netlify.app](https://ask-nicco.netlify.app)

![Ask Nicco: a dark, space-themed chat page with a green blob mascot](docs/screenshot.png)

Recruiters type or speak a question ("What did he build at his last internship?", "Is he open to relocating?") and get a short, plain-English answer, optionally read aloud. The assistant only knows what's in one Markdown file. It says so when a detail is missing, and it declines anything personal or off-topic. It runs entirely on free tiers: $0/month to host.

## Highlights

- **Grounded answers, no guessing.** The model is told the résumé file is its only source, to treat `[TODO]` lines as unknown, and to point to contact info instead of inventing facts.
- **Tested against untrusted input.** I checked how the assistant handles prompt injection and forged chat history, then fixed what got through (see [Security evaluation](#security-evaluation)).
- **Multi-model fallback inside a 9-second budget.** Three Groq models are tried in order, then Gemini, all sharing one time budget so the request finishes before the serverless function's ~10 s limit. Rate-limited models are skipped automatically.
- **Voice in and out** with the browser's Web Speech API (no paid speech service).
- **Zero dependencies.** Vanilla HTML/CSS/JS front end and a Node serverless function using built-in `fetch` and `crypto`. No frameworks, no `node_modules`.
- **Humanized writing style.** Answer-style rules adapted from the MIT-licensed [humanizer](https://github.com/blader/humanizer) guide keep replies short and free of chatbot filler.
- **Automated guardrail tests.** One script checks validation, off-topic and injection questions, missing-info questions and forged history against local or live deployments.

## Security evaluation

In December 2026, a local test run covered about 57 model tests and 45 HTTP probes. I wanted to know whether the assistant would stick to my profile, keep its internal instructions private, and reject bad requests or untrusted chat history. Some replies repeated internal instructions. The server also trusted assistant messages it hadn't sent. I added a filter for copied instructions and made the server check the signature on past assistant replies. In the retest, the filter caught all four disclosure cases we rechecked, and the server ignored unsigned assistant messages. [SECURITY.md](./SECURITY.md) has the findings and retest notes. These checks ran locally, so they don't tell me how the live app handles every prompt injection attempt.

## How it works

```
Browser (public/)  -- POST /api/chat -->  Netlify Function (netlify/functions/chat.mjs)
  text + mic (SpeechRecognition)            '- lib/chat.js: validation, signature check, rate limit,
  read aloud (speechSynthesis)                 origin check, leak filter, output cleanup
                                            '- lib/answer.js: system prompt (rules + profile.md),
                                               Groq x3 models -> Gemini fallback
```

The API is stateless: the browser keeps the conversation and sends recent turns with each question. Each answer comes back with a signature, and only signed assistant turns are trusted on the next request.

| Layer | Tech |
|---|---|
| Front end | HTML, CSS (animated space backdrop, CSS-only mascot), vanilla JavaScript |
| Voice | Web Speech API (`SpeechRecognition`, `speechSynthesis`) |
| Backend | Netlify Functions (Node 20+), platform-neutral core in `lib/` |
| LLMs | Groq (`gpt-oss-120b`, `gpt-oss-20b`, `qwen3`) with Google Gemini fallback |
| Security | HMAC-SHA256 signing, leak filter, CSP and security headers, rate limiting |
| Testing | Node script for guardrail and injection checks (`npm run test:guardrails`) |

## Run it yourself

This public copy ships with a **template** `data/profile.md`; the live site uses a filled-in version kept out of the repo. Fill in the template to make an assistant for your own résumé.

1. Get free API keys from [Groq](https://console.groq.com/keys) and/or [Google AI Studio](https://aistudio.google.com/apikey).
2. Run locally (Node 20.12+):

   ```bash
   git clone https://github.com/Nhill5/ask-nicco-ai.git
   cd ask-nicco-ai
   cp .env.example .env.local   # paste your key(s) into .env.local
   npm run dev                  # http://localhost:3000
   ```

3. Edit `data/profile.md`: factual, third person, nothing you wouldn't put on LinkedIn. Add your contact email to `LINK_EMAILS` in `public/app.js` and the Email link in `public/index.html`.
4. Test: `npm run test:guardrails` (with the dev server running; add `RATE_LIMIT_MAX=0` to `.env.local`).
5. Deploy: import the repo in [Netlify](https://app.netlify.com/start) (it reads `netlify.toml`), add `GROQ_API_KEY`, `GEMINI_API_KEY` and `ANSWER_SIGNING_SECRET` (any long random string) as environment variables, and redeploy.

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `GROQ_API_KEY` | (none) | Primary LLM |
| `GEMINI_API_KEY` | (none) | Fallback when Groq errors or hits quota |
| `ANSWER_SIGNING_SECRET` | random per process | Signs answers so forged history is ignored. **Set it in production.** |
| `GROQ_MODEL` | `openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b` | Groq models, tried in order |
| `GEMINI_MODEL` | `gemini-flash-lite-latest` | Gemini model |
| `LLM_TIME_BUDGET_MS` | `9000` | Total time for all model attempts |
| `ALLOWED_ORIGINS` | (none) | Extra browser origins allowed to call the API |
| `RATE_LIMIT_MAX` | `20` | Requests per IP per window (`0` disables) |
| `RATE_LIMIT_WINDOW_MS` | `600000` | Rate-limit window (10 minutes) |

On Netlify's free plan, set these as plain environment variables: the CLI's `--secret` and `--scope` options need a paid plan and silently store nothing on the free one.

## Project layout

```
public/                    index.html, styles.css, app.js (chat UI, mic, read-aloud)
netlify/functions/chat.mjs Netlify adapter -> lib/chat.js
lib/chat.js                request handling: validation, signing, rate limit, filters
lib/answer.js              system prompt, model calls and fallbacks, leak detection
data/profile.md            the only knowledge source (template in this repo)
tests/guardrails.test.js   guardrail and injection checks against a running server
scripts/dev-server.js      zero-dependency local server
netlify.toml               publish dir, function bundling, security headers
```

## Privacy

The server logs only counts, provider names and errors, never questions or answers. API keys and the system prompt never reach the browser. Note that Gemini's free tier may use prompts to improve Google's products.

## License

[MIT](LICENSE). The answer-style rules are adapted from [blader/humanizer](https://github.com/blader/humanizer) (MIT).
