(() => {
  'use strict';

  const MAX_HISTORY = 10; // matches the server limit
  const MAX_CHARS = 500;

  const log = document.getElementById('log');
  const form = document.getElementById('form');
  const input = document.getElementById('input');
  const sendBtn = document.getElementById('send');
  const micBtn = document.getElementById('mic');
  const chips = document.getElementById('chips');
  const readAloud = document.getElementById('readAloud');
  const stopBtn = document.getElementById('stopSpeaking');
  const voiceHint = document.getElementById('voiceHint');
  const statusEl = document.getElementById('status');

  /** @type {{role: 'user'|'assistant', content: string}[]} */
  const history = [];
  let busy = false;

  // Hide placeholder contact links until real URLs are filled in.
  document.querySelectorAll('.links a').forEach((a) => {
    if (a.getAttribute('href') === '#') a.hidden = true;
  });

  // ---------- Chat ----------

  function addMessage(role, text, extraClass) {
    const div = document.createElement('div');
    div.className = `msg ${role === 'user' ? 'user' : 'bot'}${extraClass ? ` ${extraClass}` : ''}`;
    const p = document.createElement('p');
    appendLinkified(p, text);
    div.appendChild(p);
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
    return div;
  }

  // Turns URLs and emails into links without ever using innerHTML.
  function appendLinkified(el, text) {
    const re = /(https?:\/\/[^\s)]+[^\s).,;!?]|[\w.+-]+@[\w-]+\.[\w.-]*\w)/g;
    let last = 0;
    for (const match of text.matchAll(re)) {
      if (match.index > last) el.appendChild(document.createTextNode(text.slice(last, match.index)));
      const a = document.createElement('a');
      const value = match[0];
      a.textContent = value;
      if (value.includes('@') && !value.startsWith('http')) {
        a.href = `mailto:${value}`;
      } else {
        a.href = value;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
      el.appendChild(a);
      last = match.index + value.length;
    }
    if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
  }

  function setBusy(value) {
    busy = value;
    sendBtn.disabled = value;
    chips.querySelectorAll('button').forEach((b) => (b.disabled = value));
  }

  async function ask(question, { viaVoice = false } = {}) {
    question = question.trim().slice(0, MAX_CHARS);
    if (!question || busy) return;

    stopSpeaking();
    // Default: read aloud after a voice question, not after a typed one. The user can still toggle it.
    if ('speechSynthesis' in window) readAloud.checked = viaVoice;

    addMessage('user', question);
    history.push({ role: 'user', content: question });
    input.value = '';
    setBusy(true);
    const typing = addMessage('bot', 'Thinking', 'typing');

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: history.slice(-MAX_HISTORY) }),
      });
      const data = await res.json().catch(() => ({}));
      typing.remove();

      if (!res.ok || !data.answer) {
        history.pop(); // don't keep a question that never got an answer
        addMessage('bot', data.error || 'Something went wrong. Please try again.', 'error');
        return;
      }

      history.push({ role: 'assistant', content: data.answer });
      addMessage('bot', data.answer);
      if (readAloud.checked) speak(data.answer);
    } catch {
      typing.remove();
      history.pop();
      addMessage('bot', 'Network error. Please check your connection and try again.', 'error');
    } finally {
      setBusy(false);
      if (!viaVoice) input.focus();
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    ask(input.value);
  });

  chips.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (chip) ask(chip.textContent);
  });

  // ---------- Text-to-speech ----------

  let voice = null;

  function pickVoice() {
    const voices = window.speechSynthesis.getVoices();
    voice =
      voices.find((v) => v.lang === 'en-US' && /natural|google|online/i.test(v.name)) ||
      voices.find((v) => v.lang === 'en-US') ||
      voices.find((v) => v.lang && v.lang.startsWith('en')) ||
      null;
  }

  function speak(text) {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    if (voice) utter.voice = voice;
    utter.lang = voice ? voice.lang : 'en-US';
    utter.rate = 1;
    utter.onstart = () => (stopBtn.hidden = false);
    utter.onend = utter.onerror = () => (stopBtn.hidden = true);
    window.speechSynthesis.speak(utter);
  }

  function stopSpeaking() {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    stopBtn.hidden = true;
  }

  if ('speechSynthesis' in window) {
    pickVoice();
    window.speechSynthesis.addEventListener?.('voiceschanged', pickVoice);
    stopBtn.addEventListener('click', stopSpeaking);
    readAloud.addEventListener('change', () => {
      if (!readAloud.checked) stopSpeaking();
    });
  } else {
    readAloud.closest('.toggle').hidden = true;
  }

  // ---------- Speech-to-text ----------

  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  if (!Recognition) {
    micBtn.hidden = true;
    voiceHint.hidden = false;
    return;
  }

  let recognition = null;
  let listening = false;

  function setListening(value) {
    listening = value;
    micBtn.classList.toggle('recording', value);
    micBtn.setAttribute('aria-pressed', String(value));
    micBtn.setAttribute('aria-label', value ? 'Stop listening' : 'Ask with your voice');
    micBtn.title = value ? 'Stop listening' : 'Ask with your voice';
    statusEl.textContent = value ? 'Listening…' : '';
  }

  function startListening() {
    if (busy) return;
    stopSpeaking();
    recognition = new Recognition();
    recognition.lang = 'en-US';
    recognition.interimResults = true;
    recognition.continuous = false; // stops automatically after a pause
    recognition.maxAlternatives = 1;

    let finalText = '';

    recognition.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) finalText += result[0].transcript;
        else interim += result[0].transcript;
      }
      input.value = (finalText + interim).trim();
    };

    let errorMessage = '';

    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        errorMessage = 'Microphone permission was denied. You can still type your question.';
      } else if (event.error === 'no-speech') {
        errorMessage = "Didn't catch that. Tap the mic and try again.";
      } else if (event.error !== 'aborted') {
        errorMessage = 'Voice input had a problem. You can type your question instead.';
      }
    };

    recognition.onend = () => {
      setListening(false);
      statusEl.textContent = errorMessage;
      const text = finalText.trim();
      if (text) ask(text, { viaVoice: true });
    };

    try {
      recognition.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  }

  micBtn.addEventListener('click', () => {
    if (listening && recognition) recognition.stop();
    else startListening();
  });
})();
