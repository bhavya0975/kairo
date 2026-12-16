const token = document.querySelector('meta[name="kairo-token"]').content;
const $ = (id) => document.getElementById(id);
const feed = $('feed');
const input = $('input');
let running = false;
let config = null;

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', 'x-kairo-token': token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// ---------- feed rendering (textContent only: never inject HTML) ----------
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function add(node) {
  $('empty')?.remove();
  feed.append(node);
  feed.scrollTop = feed.scrollHeight;
  return node;
}
function short(obj) {
  const s = Object.entries(obj || {})
    .map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v) : v}`)
    .join(' ');
  return s.length > 140 ? s.slice(0, 137) + '…' : s;
}

const steps = new Map();

// ---------- live events ----------
const events = new EventSource(`/api/events?token=${token}`);
events.addEventListener('status', (e) => {
  const { state } = JSON.parse(e.data);
  $('state').textContent = state;
  $('dot').className = 'dot' + (state === 'idle' ? '' : state.startsWith('waiting') ? ' wait' : ' busy');
  setRunning(state !== 'idle');
});
events.addEventListener('user', (e) => {
  const { text, source } = JSON.parse(e.data);
  const m = add(el('div', 'msg user', text));
  if (source === 'hotkey') m.title = 'From the global hotkey';
});
events.addEventListener('assistant', (e) => {
  const { text, final } = JSON.parse(e.data);
  if (!final) add(el('div', 'msg assistant', text));
});
events.addEventListener('tool', (e) => {
  const { id, name, args } = JSON.parse(e.data);
  const row = el('div', 'step');
  row.append(el('span', 'name', `› ${name}`), el('span', 'args', short(args)));
  steps.set(id, row);
  add(row);
});
events.addEventListener('tool_result', (e) => {
  const { id, isError, text, image } = JSON.parse(e.data);
  const row = steps.get(id);
  if (isError && row) {
    row.classList.add('err');
    row.title = text;
    add(el('div', 'step err', `  ${text}`));
  }
  if (image) {
    const img = el('img', 'shot');
    img.src = image;
    img.alt = 'screenshot';
    img.onclick = () => img.classList.toggle('big');
    add(img);
  }
});
events.addEventListener('done', (e) => {
  const { text, steps: n, seconds } = JSON.parse(e.data);
  const m = el('div', 'msg assistant final', text || 'Done.');
  m.append(el('span', 'meta', `${n} steps · ${seconds}s`));
  add(m);
  if ($('speak').checked && text && 'speechSynthesis' in window) {
    speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  }
});
events.addEventListener('error', (e) => {
  if (!e.data) return; // connection hiccup, EventSource retries by itself
  const { message } = JSON.parse(e.data);
  add(el('div', 'msg error', message));
});
events.addEventListener('confirm', (e) => {
  const { id, name, args } = JSON.parse(e.data);
  const node = $('confirmTpl').content.firstElementChild.cloneNode(true);
  node.querySelector('.confirm-title').textContent = `Kairo wants to run ${name === 'run_shell' ? 'a shell command' : 'an AppleScript'}:`;
  node.querySelector('pre').textContent = args.command || args.script || '';
  const decide = async (approve) => {
    node.querySelectorAll('button').forEach((b) => (b.disabled = true));
    node.querySelector('.confirm-actions').replaceChildren(el('span', 'meta', approve ? 'Allowed' : 'Denied'));
    await api('/api/confirm', { id, approve }).catch(() => {});
  };
  node.querySelector('.allow').onclick = () => decide(true);
  node.querySelector('.deny').onclick = () => decide(false);
  add(node);
});

function setRunning(on) {
  running = on;
  $('send').hidden = on;
  $('stop').hidden = !on;
}

// ---------- sending tasks ----------
async function submit(text) {
  text = text.trim();
  if (!text || running) return;
  if (config && config.providers[config.provider]?.needsKey && !config.hasKey) {
    openSettings();
    return;
  }
  input.value = '';
  autosize();
  setRunning(true);
  try {
    await api('/api/task', { text });
  } catch (err) {
    setRunning(false);
    add(el('div', 'msg error', err.message));
  }
}

$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  submit(input.value);
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit(input.value);
  }
});
function autosize() {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 160) + 'px';
}
input.addEventListener('input', autosize);
document.querySelectorAll('.chip').forEach((c) => (c.onclick = () => submit(c.textContent)));
$('quitBtn').onclick = async () => {
  if (!confirm('Quit Kairo? The voice key stops working until you run "kairo" again.')) return;
  await api('/api/quit', {}).catch(() => {});
  events.close();
  document.body.replaceChildren(el('main', 'empty', 'Kairo has quit. Run "kairo" in your terminal to start it again.'));
};
$('stop').onclick = () => api('/api/stop', {}).catch(() => {});
$('newBtn').onclick = async () => {
  if (running) return;
  await api('/api/reset', {}).catch(() => {});
  location.reload();
};
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && running) api('/api/stop', {}).catch(() => {});
});

// ---------- voice input (Web Speech API, free, no key) ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const mic = $('mic');
let rec = null;
let listening = false;
if (!SR) {
  mic.disabled = true;
  mic.title = 'Voice input is not supported in this browser. Use Chrome, Edge or Safari.';
} else {
  rec = new SR();
  rec.continuous = false;
  rec.interimResults = true;
  rec.lang = navigator.language || 'en-US';
  rec.onresult = (e) => {
    let finalText = '';
    let interim = '';
    for (const r of e.results) (r.isFinal ? (finalText += r[0].transcript) : (interim += r[0].transcript));
    input.value = finalText || interim;
    autosize();
    if (finalText) {
      stopListening();
      submit(finalText);
    }
  };
  rec.onend = () => stopListening();
  rec.onerror = (e) => {
    stopListening();
    if (e.error !== 'no-speech' && e.error !== 'aborted') add(el('div', 'msg error', `Voice: ${e.error}`));
  };
  mic.onclick = () => (listening ? rec.stop() : startListening());
  document.addEventListener('keydown', (e) => {
    if (e.altKey && e.code === 'Space') {
      e.preventDefault();
      listening ? rec.stop() : startListening();
    }
  });
}
function startListening() {
  if (running) return;
  try {
    rec.start();
    listening = true;
    mic.classList.add('on');
  } catch {}
}
function stopListening() {
  listening = false;
  mic.classList.remove('on');
}

// ---------- settings ----------
const dlg = $('settings');
async function loadConfig() {
  config = await api('/api/config');
  const sel = $('provider');
  sel.replaceChildren(
    ...Object.entries(config.providers).map(([id, p]) => {
      const o = el('option', null, p.label);
      o.value = id;
      return o;
    })
  );
  const hk = config.hotkeyStatus;
  renderHotkeyHint();
  if (config.providers[config.provider]?.needsKey && !config.hasKey) openSettings();
}
function renderHotkeyHint() {
  const hk = config.hotkeyStatus;
  const key = hk ? prettyCombo(hk.combo) : '';
  const solo = hk && !hk.combo.includes('+');
  $('hotkeyHint').textContent = !hk
    ? ''
    : hk.error
      ? ` · Shortcut off: ${hk.error}`
      : hk.active && hk.voice
        ? solo
          ? ` · Hold ${key} anywhere and talk. Tap it for hands-free.`
          : ` · Press ${key} anywhere and talk`
        : hk.active
          ? ` · Press ${key} anywhere to type a task (add a free Groq key in Settings to talk instead)`
          : '';
  if (hk?.warning && !document.getElementById('globeWarn')) {
    const w = el('div', 'msg error', hk.warning);
    w.id = 'globeWarn';
    feed.prepend(w); // keep the welcome screen visible
  }
}
function prettyCombo(combo) {
  const solo = { fn: '🌐 Fn', globe: '🌐 Fn', right_option: 'Right ⌥', right_alt: 'Right ⌥', right_command: 'Right ⌘', right_cmd: 'Right ⌘', right_control: 'Right ⌃', right_ctrl: 'Right ⌃', right_shift: 'Right ⇧' };
  if (solo[combo.toLowerCase()]) return solo[combo.toLowerCase()];
  const sym = { cmd: '⌘', command: '⌘', shift: '⇧', alt: '⌥', option: '⌥', opt: '⌥', ctrl: '⌃', control: '⌃' };
  return combo.split('+').map((p) => sym[p.toLowerCase()] || p.toUpperCase()).join('');
}
function fillSettings() {
  $('provider').value = config.provider;
  $('model').value = config.model;
  $('baseUrl').value = config.baseUrl || '';
  $('confirmRisky').checked = config.confirmRisky;
  $('apiKey').value = '';
  $('voiceKey').value = '';
  $('voiceHint').textContent = config.voice
    ? `Voice is on (${config.voice === 'groq' ? 'Groq Whisper, free' : 'OpenAI Whisper'}).`
    : 'Get a free key at console.groq.com. Then press the shortcut and talk.';
  syncProviderFields();
}
function syncProviderFields() {
  const id = $('provider').value;
  const p = config.providers[id];
  $('baseUrlRow').hidden = !(id === 'custom' || id === 'ollama');
  if (id !== config.provider) $('model').value = p.defaultModel;
  $('keyHint').textContent =
    id === config.provider && config.hasKey ? 'A key is saved. Leave empty to keep it.' : p.needsKey ? 'Required for this provider.' : 'Optional for this provider.';
}
function openSettings() {
  fillSettings();
  dlg.showModal();
}
$('provider').onchange = syncProviderFields;
$('settingsBtn').onclick = openSettings;
dlg.addEventListener('close', async () => {
  if (dlg.returnValue !== 'save') return;
  try {
    config = await api('/api/config', {
      provider: $('provider').value,
      model: $('model').value.trim(),
      baseUrl: $('baseUrlRow').hidden ? '' : $('baseUrl').value.trim(),
      apiKey: $('apiKey').value.trim() || undefined,
      confirmRisky: $('confirmRisky').checked,
      voiceKey: $('voiceKey').value.trim() || undefined,
    });
    renderHotkeyHint();
  } catch (err) {
    add(el('div', 'msg error', err.message));
  }
});

loadConfig().catch((err) => add(el('div', 'msg error', `Could not load config: ${err.message}`)));
input.focus();
