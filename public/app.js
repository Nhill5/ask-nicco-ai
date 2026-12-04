// Ask Nicco front end: chat over POST /api/chat, plus optional browser voice input and read-aloud.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const log = $('log'), form = $('form'), input = $('input'), sendBtn = $('send'), micBtn = $('mic');
  const chips = $('chips'), readAloud = $('readAloud'), stopBtn = $('stopSpeaking'), statusEl = $('status');
  const synth = window.speechSynthesis; // undefined where text-to-speech is unsupported
  const history = []; // {role, content, sig?}[]; the API is stateless, so the client owns the conversation
  let busy = false;

  // Placeholder contact links stay hidden until real URLs replace href="#".
  document.querySelectorAll('.links a[href="#"]').forEach((a) => (a.hidden = true));

  // ---------- Chat ----------
  // Only Nicco's own sites and email become clickable, so a manipulated answer can't hand visitors
  // a phishing link. Anything else stays plain text.
  const LINK_HOSTS = ['linkedin.com', 'github.com', 'midwestcon.live'];
  const LINK_EMAILS = []; // add the public contact email from data/profile.md, lowercase
  const linkable = (s) => {
    if (!s.startsWith('http')) return LINK_EMAILS.includes(s.toLowerCase());
    try {
      const host = new URL(s).hostname;
      return LINK_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
    } catch {
      return false;
    }
  };

  // Builds the bubble from text nodes and <a> elements only: model output is never parsed as HTML.
  // The regex matches a URL (minus trailing punctuation) or an email address.
  function addMessage(role, text, extraClass = '') {
    const div = document.createElement('div');
    const p = div.appendChild(document.createElement('p'));
    div.className = `msg ${role} ${extraClass}`.trim();
    let last = 0;
    for (const m of text.matchAll(/https?:\/\/[^\s)]+[^\s).,;!?]|[\w.+-]+@[\w-]+\.[\w.-]*\w/g)) {
      if (!linkable(m[0])) continue;
      const a = document.createElement('a');
      a.textContent = m[0];
      if (m[0].startsWith('http')) Object.assign(a, { href: m[0], target: '_blank', rel: 'noopener noreferrer' });
      else a.href = `mailto:${m[0]}`;
      p.append(text.slice(last, m.index), a);
      last = m.index + m[0].length;
    }
    p.append(text.slice(last));
    log.append(div);
    log.scrollTop = log.scrollHeight;
    return div;
  }

  function setBusy(value) {
    busy = value;
    for (const btn of [sendBtn, ...chips.children]) btn.disabled = value;
    document.body.classList.toggle('thinking', value); // mascot blinks while waiting
  }

  // The newest turns that fit the server's limits (10 messages, 5000 characters), starting with a
  // question so the model sees a well-formed conversation.
  function recentHistory() {
    const out = [];
    let chars = 0;
    for (let i = history.length - 1; i >= 0 && out.length < 10; i--) {
      chars += history[i].content.length;
      if (chars > 4800) break;
      out.unshift(history[i]);
    }
    while (out.length > 1 && out[0].role !== 'user') out.shift();
    return out;
  }

  async function ask(question, viaVoice = false) {
    question = question.trim().slice(0, 500);
    if (!question || busy) return;
    stopSpeaking();
    // Voice question -> spoken answer by default; typed -> silent. The user can still flip the toggle.
    if (synth) readAloud.checked = viaVoice;
    addMessage('user', question);
    history.push({ role: 'user', content: question });
    input.value = '';
    setBusy(true);
    const typing = addMessage('bot', 'Thinking', 'typing'); // CSS appends a pulsing "…"
    const body = JSON.stringify({ messages: recentHistory() });
    let answer, sig, error;
    try {
      const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      const data = await res.json().catch(() => ({})); // error pages may not be JSON
      if (res.ok && data.answer) ({ answer, sig } = data);
      else error = data.error || 'Something went wrong. Please try again.';
    } catch {
      error = 'Network error. Please check your connection and try again.';
    }
    typing.remove();
    if (answer) {
      // sig is the server's signature on this answer; without it the server ignores the turn later.
      history.push({ role: 'assistant', content: answer, sig });
      addMessage('bot', answer);
      if (readAloud.checked) speak(answer);
    } else {
      history.pop(); // drop the unanswered question so it isn't resent as context
      addMessage('bot', error, 'error');
    }
    setBusy(false);
    if (!viaVoice) input.focus(); // don't pop the mobile keyboard open after a voice question
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    ask(input.value);
  });
  chips.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (chip) ask(chip.textContent);
  });

  // ---------- Read aloud (speechSynthesis) ----------
  let voice = null;
  function pickVoice() {
    const voices = synth.getVoices();
    const us = voices.filter((v) => v.lang === 'en-US');
    // Prefer the higher-quality neural/cloud voices when the browser offers them.
    voice = us.find((v) => /natural|google|online/i.test(v.name)) || us[0] ||
      voices.find((v) => v.lang?.startsWith('en')) || null;
  }

  function speak(text) {
    synth.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    if (voice) utter.voice = voice;
    utter.lang = voice ? voice.lang : 'en-US';
    utter.onstart = () => setSpeaking(true);
    utter.onend = utter.onerror = () => setSpeaking(false);
    synth.speak(utter);
  }

  function setSpeaking(on) {
    stopBtn.hidden = !on;
    document.body.classList.toggle('speaking', on); // mascot "talks" while reading aloud
  }

  function stopSpeaking() {
    synth?.cancel();
    setSpeaking(false);
  }

  if (synth) {
    pickVoice();
    synth.addEventListener?.('voiceschanged', pickVoice); // Chrome loads voices async; first list is often empty
    stopBtn.addEventListener('click', stopSpeaking);
    readAloud.addEventListener('change', () => readAloud.checked || stopSpeaking());
  } else {
    readAloud.closest('.toggle').hidden = true;
  }

  // ---------- Voice input (SpeechRecognition) ----------
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    micBtn.hidden = true;
    $('voiceHint').hidden = false;
    return;
  }
  const DENIED = 'Microphone permission was denied. You can still type your question.';
  const VOICE_ERRORS = {
    'not-allowed': DENIED,
    'service-not-allowed': DENIED,
    'no-speech': "Didn't catch that. Tap the mic and try again.",
  };
  let recognition = null; // non-null only while listening

  function setListening(on) {
    const label = on ? 'Stop listening' : 'Ask with your voice';
    micBtn.classList.toggle('recording', on);
    document.body.classList.toggle('listening', on); // mascot turns orange while listening
    micBtn.setAttribute('aria-pressed', on);
    micBtn.setAttribute('aria-label', label);
    micBtn.title = label;
    statusEl.textContent = on ? 'Listening…' : '';
  }

  function startListening() {
    if (busy) return;
    stopSpeaking(); // otherwise the mic could transcribe our own read-aloud
    const rec = new Recognition();
    rec.lang = 'en-US';
    rec.interimResults = true; // show words in the input as they are recognized
    rec.continuous = false; // end automatically after a pause, then auto-send
    let finalText = '', errorMessage = '';
    // e.results holds every result of this session, so rebuild both strings from scratch each time.
    rec.onresult = (e) => {
      const results = Array.from(e.results);
      finalText = results.filter((r) => r.isFinal).map((r) => r[0].transcript).join('');
      input.value = results.map((r) => r[0].transcript).join('').trim(); // live interim preview
    };
    rec.onerror = (e) => {
      // 'aborted' means recognition was cancelled deliberately; nothing to tell the user.
      if (e.error !== 'aborted') errorMessage = VOICE_ERRORS[e.error] || 'Voice input had a problem. You can type your question instead.';
    };
    rec.onend = () => {
      recognition = null;
      setListening(false);
      statusEl.textContent = errorMessage; // after setListening() so the message stays visible
      if (finalText.trim()) ask(finalText, true);
    };
    try {
      rec.start();
      recognition = rec;
      setListening(true);
    } catch {
      setListening(false);
    }
  }

  micBtn.addEventListener('click', () => (recognition ? recognition.stop() : startListening()));
})();
