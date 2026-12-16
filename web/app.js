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
// Tiny safe markdown: **bold** and `code`, built with DOM nodes (no innerHTML).
function rich(cls, text) {
  const e = el('div', cls);
  for (const part of String(text).split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/)) {
    if (!part) continue;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) e.append(el('strong', null, part.slice(2, -2)));
    else if (part.startsWith('`') && part.endsWith('`') && part.length > 2) e.append(el('code', null, part.slice(1, -1)));
    else e.append(document.createTextNode(part));
  }
  return e;
}
function add(node) {
  $('empty')?.remove();
  const w = $('working');
  if (w && node !== w) feed.insertBefore(node, w);
  else feed.append(node);
  feed.scrollTop = feed.scrollHeight;
  return node;
}
// "Working…" indicator: animated bars + live label, always last in the feed.
function setWorking(on, label) {
  let w = $('working');
  if (!on) return w?.remove();
  if (!w) {
    w = el('div', 'working');
    w.id = 'working';
    const bars = el('span', 'bars');
    for (let i = 0; i < 4; i++) bars.append(el('i'));
    w.append(bars, el('span', 'label', 'Thinking'));
    add(w);
  }
  if (label) w.querySelector('.label').textContent = label;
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
  $('state').textContent = state === 'idle' ? 'Ready' : state.charAt(0).toUpperCase() + state.slice(1);
  const busy = state !== 'idle';
  $('dot').className = 'dot' + (!busy ? '' : state.startsWith('waiting') ? ' wait' : ' busy');
  $('statusPill').classList.toggle('busy', busy);
  setRunning(busy);
  setWorking(busy && !state.startsWith('waiting'), busy ? state.charAt(0).toUpperCase() + state.slice(1) : '');
});
events.addEventListener('user', (e) => {
  const { text, source } = JSON.parse(e.data);
  const m = add(el('div', 'msg user', text));
  if (source === 'hotkey') m.title = 'From the global hotkey';
});
events.addEventListener('assistant', (e) => {
  const { text, final } = JSON.parse(e.data);
  if (!final) add(rich('msg assistant', text));
});
events.addEventListener('tool', (e) => {
  const { id, name, args } = JSON.parse(e.data);
  if (name === 'remember') {
    add(el('div', 'learned', `Learned: ${args?.fact || ''}`));
    return;
  }
  const row = el('div', 'step');
  row.append(el('span', 'name', name), el('span', 'args', short(args)));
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
  setWorking(false);
  const m = rich('msg assistant final', text || 'Done.');
  m.append(el('span', 'meta', `${n} steps · ${seconds}s`));
  add(m);
});
events.addEventListener('error', (e) => {
  if (!e.data) return; // connection hiccup, EventSource retries by itself
  const { message } = JSON.parse(e.data);
  setWorking(false);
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
  syncSend();
}
function syncSend() {
  $('send').disabled = !input.value.trim();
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
  input.style.height = Math.min(input.scrollHeight, 180) + 'px';
  syncSend();
}
input.addEventListener('input', autosize);
document.querySelectorAll('.chip').forEach((c) => (c.onclick = () => submit(c.querySelector('.txt').textContent.trim())));
$('quitBtn').onclick = async () => {
  if (!confirm('Quit Kairo? The voice key stops working until you run "kairo" again.')) return;
  await api('/api/quit', {}).catch(() => {});
  events.close();
  const q = el('div', 'quit');
  q.append(el('h2', null, 'Kairo has quit.'), el('p', null, 'Run "kairo" in your terminal to start it again.'));
  const m = el('main');
  m.append(q);
  document.body.replaceChildren(m);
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
  renderHotkeyHint();
  loadHealth();
  $('speak').checked = config.speak !== 'off';
  $('wake').checked = Boolean(config.wake);
  memory = await api('/api/memory').catch(() => ({ profile: {}, facts: [], stats: {} }));
  renderPersonal();
  if (!memory.onboarded) openOnboarding();
  else if (config.providers[config.provider]?.needsKey && !config.hasKey) openSettings();
}
function renderHotkeyHint() {
  const hk = config.hotkeyStatus;
  const key = hk ? prettyCombo(hk.combo) : '';
  const solo = hk && !hk.combo.includes('+');
  $('hotkeyHint').textContent = !hk
    ? ''
    : config.wake && hk.wakeError
      ? `Hey Kairo is off: ${hk.wakeError}`
      : config.wake && hk.active
        ? `Say "Hey Kairo, …" or ${hk.shortcut.toLowerCase()}`
    : hk.error
      ? `Shortcut off: ${hk.error}`
      : hk.active && hk.voice
        ? solo
          ? `${hk.shortcut} or hold it to talk`
          : `Press ${key} anywhere and talk`
        : hk.active
          ? `Press ${key} to type a task. Add a free Groq key to talk.`
          : '';
}

// First-run checklist on the welcome screen: shows only what still needs doing.
async function loadHealth() {
  const box = $('setup');
  if (!box) return;
  const { checks } = await api('/api/health').catch(() => ({ checks: [] }));
  const todo = checks.filter((c) => !c.ok).length;
  box.hidden = todo === 0;
  $('setupCount').textContent = `${checks.length - todo} of ${checks.length} done`;
  $('setupList').replaceChildren(
    ...checks.map((c) => {
      const li = el('li', c.ok ? 'ok' : 'todo');
      const body = el('div');
      body.append(el('span', 't', c.title));
      if (!c.ok) body.append(el('span', 'fix', c.fix));
      li.append(el('span', 'mark'), body);
      return li;
    })
  );
}
window.addEventListener('focus', () => $('setup') && loadHealth());
function prettyCombo(combo) {
  const solo = { fn: 'fn', globe: 'fn', right_option: 'Right ⌥', right_alt: 'Right ⌥', right_command: 'Right ⌘', right_cmd: 'Right ⌘', right_control: 'Right ⌃', right_ctrl: 'Right ⌃', right_shift: 'Right ⇧' };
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
  $('speakMode').value = config.speak;
  $('ttsVoice').value = config.ttsVoice;
  syncSpeakFields();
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
const TTS_STATUS = {
  installing: 'Downloading the Kokoro voice (one time). The macOS voice speaks until it is ready.',
  loading: 'Loading the Kokoro voice…',
  starting: 'Kokoro starts the first time Kairo speaks.',
  ready: 'Kokoro is ready. Runs on your Mac, nothing leaves it.',
  fallback: 'Kokoro could not start, so the macOS voice is used.',
};
function syncSpeakFields() {
  const mode = $('speakMode').value;
  $('ttsVoiceRow').hidden = mode !== 'kokoro';
  $('ttsHint').textContent = mode === 'kokoro' ? TTS_STATUS[config.ttsStatus] || '' : mode === 'say' ? 'Uses the voice built into macOS.' : '';
}
$('speakMode').onchange = syncSpeakFields;
$('wake').onchange = async () => {
  try {
    config = { ...config, ...(await api('/api/config', { wake: $('wake').checked })) };
    renderHotkeyHint();
  } catch (err) {
    add(el('div', 'msg error', err.message));
  }
};
// Quick toggle under the input: on = the engine picked in Settings (Kokoro by default).
$('speak').onchange = async () => {
  try {
    config = { ...config, ...(await api('/api/config', { speak: $('speak').checked ? (config.speak !== 'off' ? config.speak : 'kokoro') : 'off' })) };
  } catch (err) {
    add(el('div', 'msg error', err.message));
  }
};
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
      speak: $('speakMode').value,
      ttsVoice: $('ttsVoice').value,
    });
    $('speak').checked = config.speak !== 'off';
    renderHotkeyHint();
    loadHealth();
  } catch (err) {
    add(el('div', 'msg error', err.message));
  }
});

syncSend();
// ---------- personal: greeting, shortcut keys, stats, share ----------
let memory = { profile: {}, facts: [], stats: {} };
const REPO = 'https://github.com/bhavya0975/kairo';
const KEY_CAP = { control: '⌃ control', ctrl: '⌃ control', option: '⌥ option', alt: '⌥ option', command: '⌘ command', cmd: '⌘ command', shift: '⇧ shift', fn: 'fn', globe: 'fn' };

function keyCaps(box) {
  const hk = config?.hotkeyStatus;
  if (!box || !hk) return;
  const name = String(hk.combo).toLowerCase();
  const cap = KEY_CAP[name] || KEY_CAP[name.replace(/^right_/, '')] || name.replace(/_/g, ' ');
  const n = hk.combo.includes('+') ? 1 : hk.taps || 2;
  box.replaceChildren(...Array.from({ length: n }, () => el('kbd', null, hk.combo.includes('+') ? prettyCombo(hk.combo) : cap)));
}

function shareLink(text, label = 'Share') {
  const a = el('a', 'share', label);
  a.href = `https://x.com/intent/post?text=${encodeURIComponent(text)}`;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

function renderPersonal() {
  const p = memory.profile || {};
  const h = new Date().getHours();
  const part = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  if ($('greeting')) $('greeting').textContent = p.name ? `${part}, ${p.name}.` : '';
  keyCaps($('heroKeys'));
  if ($('heroHint') && config?.hotkeyStatus) $('heroHint').textContent = `${config.hotkeyStatus.shortcut} anywhere, or click the pill at the bottom of your screen, and just say it.`;
  const st = memory.stats || {};
  const line = $('statsLine');
  if (line && st.tasks) {
    line.hidden = false;
    const txt = el('span');
    txt.append('Kairo has done ', el('b', null, `${st.tasks} task${st.tasks === 1 ? '' : 's'}`), ' for you');
    line.replaceChildren(txt, shareLink(`My Mac has done ${st.tasks} things for me just by voice, with Kairo. Free and open source: ${REPO}`));
  }
}

events.addEventListener('stats', (e) => {
  const { stats, task, seconds } = JSON.parse(e.data);
  memory.stats = stats;
  const last = [...feed.querySelectorAll('.msg.final')].pop();
  if (!last || !task) return;
  const said = task.length > 90 ? task.slice(0, 87) + '…' : task;
  last.append(shareLink(`I told my Mac "${said}" and Kairo did it in ${seconds}s. Free and open source: ${REPO}`, 'Share this'));
});

// ---------- onboarding ----------
const APPS = ['Chrome', 'Safari', 'Arc', 'Mail', 'Gmail', 'Calendar', 'Notes', 'Notion', 'Slack', 'WhatsApp', 'Messages', 'Spotify', 'VS Code', 'Figma', 'Finder', 'Zoom', 'Excel', 'ChatGPT'];
const ob = $('onboard');
let obStep = 0;

function obShow(step) {
  obStep = step;
  ob.querySelectorAll('.ob-step').forEach((s) => (s.hidden = Number(s.dataset.step) !== step));
  ob.querySelectorAll('.ob-progress i').forEach((d, i) => d.classList.toggle('on', i <= step));
  $('obBack').hidden = step === 0;
  $('obSkip').hidden = step === 2;
  $('obNext').textContent = step === 2 ? 'Start using Kairo' : 'Continue';
  if (step === 2) obShortcut();
}

async function obShortcut() {
  const hk = config.hotkeyStatus || {};
  $('obShortcutText').textContent = `${hk.shortcut || 'Double-tap control'} anywhere and talk. Or click the little pill at the bottom of your screen. I stop listening when you go quiet.`;
  keyCaps($('obKeys'));
  $('obVoiceKey').hidden = Boolean(config.voice);
  $('obWake').checked = true; // suggested on; the person decides here
  const { checks } = await api('/api/health').catch(() => ({ checks: [] }));
  $('obChecks').replaceChildren(
    ...checks.filter((c) => c.id !== 'voice').map((c) => {
      const li = el('li', c.ok ? 'ok' : 'todo');
      const body = el('div');
      body.append(el('span', null, c.title));
      if (!c.ok) body.append(el('span', 'fix', c.fix));
      li.append(el('span', 'mark'), body);
      return li;
    })
  );
}

function openOnboarding() {
  const p = memory.profile || {};
  $('obName').value = p.name || '';
  $('obAbout').value = p.about || '';
  $('obLang').value = p.language || '';
  const picked = new Set(p.apps || []);
  $('obApps').replaceChildren(
    ...APPS.map((name) => {
      const b = el('button', picked.has(name) ? 'on' : '', name);
      b.type = 'button';
      b.onclick = () => b.classList.toggle('on');
      return b;
    })
  );
  $('obStyle').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === (p.style || 'short')));
  obShow(0);
  if (!ob.open) ob.showModal();
}
$('obStyle').querySelectorAll('button').forEach((b) => (b.onclick = () => $('obStyle').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b))));
$('obBack').onclick = () => obShow(Math.max(0, obStep - 1));
$('obSkip').onclick = () => obShow(obStep + 1);
ob.addEventListener('cancel', (e) => e.preventDefault()); // Esc: stay; use Skip / Start
$('obNext').onclick = async () => {
  if (obStep < 2) return obShow(obStep + 1);
  const profile = {
    name: $('obName').value,
    about: $('obAbout').value,
    apps: [...$('obApps').querySelectorAll('button.on')].map((b) => b.textContent),
    style: $('obStyle').querySelector('button.on')?.dataset.v || 'short',
    language: $('obLang').value,
  };
  try {
    memory = await api('/api/memory', { profile, onboarded: true });
    const groq = $('obGroq').value.trim();
    const wakeOn = $('obWake').checked;
    if (groq || wakeOn !== Boolean(config.wake)) config = await api('/api/config', { voiceKey: groq || undefined, wake: wakeOn });
    $('wake').checked = Boolean(config.wake);
  } catch (err) {
    add(el('div', 'msg error', err.message));
  }
  ob.close();
  renderPersonal();
  renderHotkeyHint();
  loadHealth();
  if (config.providers[config.provider]?.needsKey && !config.hasKey) openSettings();
};

// ---------- memory panel ----------
const memDlg = $('memoryDlg');
function memRow(k, v, onRemove) {
  const r = el('div', 'item');
  if (k) r.append(el('span', 'k', k));
  r.append(el('span', 'v', v));
  if (onRemove) {
    const x = el('button', 'x', '×');
    x.type = 'button';
    x.title = 'Forget this';
    x.onclick = onRemove;
    r.append(x);
  }
  return r;
}
function renderMemory() {
  const p = memory.profile || {};
  const rows = [
    ['Name', p.name], ['About', p.about], ['Apps', (p.apps || []).join(', ')],
    ['Answers', p.style === 'detailed' ? 'A bit more detail' : 'Short'], ['Language', p.language],
  ].filter(([, v]) => v);
  $('memProfile').replaceChildren(...(rows.length ? rows.map(([k, v]) => memRow(k, v)) : [el('div', 'empty-row', 'Nothing yet. Tap Edit profile.')]));
  const facts = memory.facts || [];
  $('memFacts').replaceChildren(
    ...(facts.length
      ? facts.map((f, i) => memRow(null, f.text, async () => {
          memory = await api('/api/memory', { facts: facts.filter((_, j) => j !== i) });
          renderMemory();
        }))
      : [el('div', 'empty-row', 'Kairo learns as you talk. Say "remember that I prefer Chrome".')])
  );
}
$('memoryBtn').onclick = async () => {
  memory = await api('/api/memory').catch(() => memory);
  renderMemory();
  memDlg.showModal();
};
$('memClose').onclick = () => memDlg.close();
$('memEdit').onclick = () => {
  memDlg.close();
  openOnboarding();
};
$('memAdd').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('memNew').value.trim();
  if (!text) return;
  memory = await api('/api/memory', { facts: [...(memory.facts || []), { text, source: 'you' }] });
  $('memNew').value = '';
  renderMemory();
});
$('memWipe').onclick = async () => {
  if (!confirm('Forget everything Kairo knows about you? This cannot be undone.')) return;
  memory = await api('/api/memory', { wipe: true });
  renderMemory();
  renderPersonal();
};

loadConfig().catch((err) => add(el('div', 'msg error', `Could not load config: ${err.message}`)));
input.focus();
