// Local web UI server. Binds to 127.0.0.1 only.
// Every API call needs a random per-launch token, and the Host header is checked,
// so other websites open in your browser cannot drive your computer through Kairo.
import { createServer } from 'node:http';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Agent } from './agent.js';
import { loadConfig, saveConfig, publicConfig, tapCount, shortcutLabel } from './config.js';
import { PROVIDERS } from './providers/index.js';
import { startHelper, promptTask, notify, confirmNative, globeKeyConflict } from './mac/helper.js';
import { transcribe, cleanTranscript } from './stt.js';
import { accessibilityTrusted } from './mac/computer.js';
import { Speaker, kokoroInstalled } from './tts.js';
import { loadMemory, saveMemory, cleanProfile, recordTask } from './memory.js';

// "Hey Kairo" and how speech recognizers tend to spell it, at the start of what was said.
// Only a greeting at the very start ("Hey Kairo, …"), for push-to-talk and follow-ups.
const WAKE_LEAD = /^\s*(?:(?:hey|hi|ok(?:ay)?)[\s,]+)?(?:kairo|cairo|kairos|kyron)\b[\s,.!?:;-]*/i;
const WAKE_NAME = /^.*?\b(?:hey |hi |ok(?:ay)? )?(?:kairo|cairo|kyro|kiro|kairos|kyra|kero|chiro|kyron|gyro|kairoh)(?:'s)?\b[\s,.!?:;-]*/is;

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.png': 'image/png',
};

export async function startServer({ port } = {}) {
  let cfg = loadConfig();
  port = port || cfg.port;
  const token = randomBytes(24).toString('hex');
  const clients = new Set();
  const pending = new Map(); // confirm id -> resolve

  const broadcast = (type, data) => {
    const line = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(line);
  };

  const confirm = (call) => {
    // Nobody has the web UI open (e.g. a task from the hotkey): ask with a native dialog.
    if (clients.size === 0) return confirmNative(call);
    return new Promise((resolve) => {
      const id = randomUUID();
      pending.set(id, resolve);
      broadcast('confirm', { id, name: call.name, args: call.args });
    });
  };

  // Native helper: global hotkey + microphone + floating status pill (like Skydive).
  let helper = null;

  // Spoken answers. Kokoro loads in the background; until then the macOS voice fills in.
  const speaker = new Speaker({ mode: cfg.speak, voice: cfg.ttsVoice, log: (m) => console.log(`[kairo] ${m}`) });
  if (cfg.speak === 'kokoro' && kokoroInstalled()) speaker.prepare();

  let agent = new Agent(cfg, confirm);
  let current = null; // { text, source } of the task being run
  const wire = (a) => {
    for (const ev of ['status', 'assistant', 'tool', 'tool_result', 'done', 'error']) a.on(ev, (d) => broadcast(ev, d));
    a.on('tool', ({ name, args }) => helper?.show('work', describeTool(name, args)));
    a.on('status', ({ state }) => {
      if (state === 'waiting for approval') helper?.show('error', 'Needs your approval');
    });
    a.on('done', ({ text }) => {
      helper?.sound('Glass');
      helper?.show('done', text || 'Done.', 6000);
      if (!text) return;
      const source = current?.source;
      setTimeout(async () => {
        if (cfg.wake) helper?.wake('pause'); // never hear its own voice
        const finished = await speaker.speak(text); // after the chime
        if (cfg.wake && phase === 'idle') helper?.wake('resume');
        // Real-time conversation: answer out loud, then listen for a follow-up.
        if (finished && cfg.converse && source === 'voice' && cfg.stt && helper && phase === 'idle' && !agent.running) listen(true, true);
      }, 250);
    });
    a.on('done', ({ steps, seconds }) => {
      try {
        const stats = recordTask({ steps, seconds, source: current?.source });
        broadcast('stats', { stats, task: current?.text || '', seconds, steps });
      } catch {}
    });
    a.on('error', ({ message }) => helper?.show('error', message, 6000));
  };
  wire(agent);

  const startTask = (task, source = 'ui') => {
    speaker.stop();
    current = { text: task, source };
    broadcast('user', { text: task, source });
    agent
      .run(task)
      .then((text) => source !== 'ui' && notify(text || 'Done.'))
      .catch((err) => source !== 'ui' && notify(err.message, 'Failed'));
  };

  const stopAll = () => {
    agent.stop();
    for (const [, resolve] of pending) resolve(false);
    pending.clear();
  };

  // Voice key, like Wispr Flow:
  //   double-tap control (or triple-tap fn) -> hands-free: talk, it stops when you go quiet
  //   hold fn        -> push-to-talk: talk while holding, release to run
  //   click the pill -> same as the taps
  //   any of these while Kairo listens -> finish now; while it works -> stop
  // The mic only turns on once a voice press is certain, never for a plain Fn tap.
  const HOLD_MS = 400; // pressed longer than this (with no other key or click) = hold to talk
  const TAP_GAP_MS = 550; // max time between the releases of two taps
  const debug = process.env.KAIRO_DEBUG ? (...m) => console.log('[kairo]', ...m) : () => {};
  let phase = 'idle'; // idle | listening | transcribing | prompting
  let pressedAt = 0;
  let keyIsDown = false;
  let handsFree = false;
  let swallowUp = false;
  let holdTimer = null;
  let taps = 0;
  let lastTapAt = 0;

  const typedFallback = async () => {
    phase = 'prompting';
    try {
      const task = await promptTask();
      if (task && !agent.running) startTask(task, 'hotkey');
    } catch {
    } finally {
      phase = 'idle';
    }
  };

  const listen = async (free, followUp = false) => {
    phase = 'listening';
    handsFree = free;
    if (cfg.wake) helper.wake('pause'); // one listener at a time
    const file = join(tmpdir(), `kairo-voice-${process.pid}-${Date.now()}.wav`);
    try {
      if (!followUp) helper.sound('Tink');
      helper.show('listen', followUp ? 'Anything else?' : free ? 'Listening…' : '');
      const recording = helper.record(file);
      if (free) helper.enableAutoStop(followUp ? 4 : undefined);
      const recorded = await recording;
      if (recorded === 'cancel') return helper.hide();
      if (!recorded) return followUp ? helper.hide() : helper.show('error', "Didn't hear anything", 2000);
      phase = 'transcribing';
      helper.sound('Pop');
      helper.show('think');
      const text = (await transcribe(file, cfg.stt)).replace(WAKE_LEAD, '');
      if (!text) return helper.show('error', "Couldn't make that out", 2500);
      if (agent.running) return;
      helper.show('think', text);
      startTask(text, 'voice');
    } catch (err) {
      helper.show('error', err.message, 7000);
    } finally {
      phase = 'idle';
      unlink(file).catch(() => {});
      if (cfg.wake) helper.wake('resume');
    }
  };

  /** Multi-tap, pill click, or combo shortcut: start hands-free, or finish / stop. */
  const activate = () => {
    if (phase === 'listening') return helper.stopRecording();
    if (agent.running) {
      stopAll();
      return helper.show('error', 'Stopped', 1800);
    }
    if (phase !== 'idle') return;
    if (!cfg.stt) return typedFallback();
    listen(true);
  };

  // Actions happen on a clean release, never on press: Control is also used for shortcuts
  // (⌃C, ⌃-click), and the helper reports those as "cancel" before the release.
  const onKeyDown = () => {
    keyIsDown = true;
    swallowUp = false;
    pressedAt = Date.now();
    clearTimeout(holdTimer);
    if (phase !== 'idle' || agent.running) return; // a tap on release finishes / stops
    holdTimer = setTimeout(() => {
      if (!keyIsDown || phase !== 'idle' || agent.running) return;
      taps = 0;
      speaker.stop();
      if (!cfg.stt) {
        swallowUp = true;
        return typedFallback();
      }
      listen(false); // push-to-talk
    }, HOLD_MS);
  };

  const onKeyUp = () => {
    keyIsDown = false;
    clearTimeout(holdTimer);
    if (swallowUp) return;
    if (phase === 'listening' && !handsFree) return helper.stopRecording(); // end of hold
    if (Date.now() - pressedAt >= HOLD_MS) return;
    // A clean tap.
    speaker.stop();
    if (phase === 'listening' || agent.running) {
      taps = 0;
      return activate(); // finish listening / stop the task
    }
    if (phase !== 'idle') return;
    const now = Date.now();
    taps = now - lastTapAt < TAP_GAP_MS ? taps + 1 : 1;
    lastTapAt = now;
    debug('tap', taps);
    if (taps >= tapCount(cfg)) {
      taps = 0;
      debug('multi-tap: activate');
      activate();
    }
  };

  // "Hey Kairo": the request audio (from the name on) goes to Whisper when a voice key exists,
  // because it is more accurate than on-device recognition. The on-device text is the fallback.
  let wakeAudio = null;
  const refineWake = async (onDevice) => {
    const file = wakeAudio;
    wakeAudio = null;
    if (!file || !cfg.stt) return onDevice;
    try {
      const heard = await transcribe(file, cfg.stt);
      const rest = WAKE_NAME.test(heard) ? heard.replace(WAKE_NAME, '').trim() : heard.trim();
      return rest.length >= 2 ? rest : onDevice;
    } catch {
      return onDevice;
    } finally {
      unlink(file).catch(() => {});
    }
  };

  const onKey = (ev, payload) => {
    debug('key', ev, { phase, taps, running: agent.running });
    if (ev === 'down') return onKeyDown();
    if (ev === 'up') return onKeyUp();
    if (ev === 'cancel') {
      // Fn was used with another key (Fn+F1, Fn+arrow…): not a voice press.
      clearTimeout(holdTimer);
      taps = 0;
      swallowUp = true;
      if (phase === 'listening' && !handsFree) helper.cancelRecording();
      return;
    }
    // "Hey Kairo …": the helper heard the name on-device and passes only the words after it.
    if (ev === 'wake') {
      speaker.stop();
      if (!agent.running && phase === 'idle') {
        phase = 'wake';
        helper.sound('Tink');
        helper.show('listen', 'Listening…');
      }
      return;
    }
    if (ev === 'wake-cancel') {
      if (phase === 'wake') {
        phase = 'idle';
        helper.hide();
      }
      return;
    }
    if (ev === 'wake-audio') {
      if (wakeAudio) unlink(wakeAudio).catch(() => {});
      wakeAudio = payload;
      return;
    }
    if (ev === 'wake-text') {
      const onDevice = cleanTranscript(String(payload || ''));
      if (agent.running) {
        if (wakeAudio) unlink(wakeAudio).catch(() => {}), (wakeAudio = null);
        if (/^(stop|cancel|never ?mind|wait)\b/i.test(onDevice)) {
          stopAll();
          helper.show('error', 'Stopped', 1800);
        }
        return;
      }
      if (phase !== 'wake' && phase !== 'idle') return;
      phase = 'transcribing';
      helper.sound('Pop');
      helper.show('think', onDevice);
      (async () => {
        const said = cleanTranscript(await refineWake(onDevice));
        phase = 'idle';
        if (!said) return helper.hide();
        if (agent.running) return;
        helper.show('think', said);
        startTask(said, 'voice');
      })();
      return;
    }
    if (ev === 'wake-error') {
      console.log(`[kairo] Hey Kairo is off: ${payload}`);
      hotkeyStatus.wakeError = payload;
      return;
    }
    if (ev === 'hotkey' || ev === 'click') {
      speaker.stop();
      activate();
    }
  };

  const hotkeyStatus = { combo: cfg.hotkey, shortcut: shortcutLabel(cfg), taps: tapCount(cfg), active: false, error: null, voice: cfg.stt?.provider || null, warning: null };
  if (cfg.hotkey && cfg.hotkey !== 'off') {
    try {
      helper = await startHelper(cfg.hotkey, onKey);
      hotkeyStatus.active = true;
      if (cfg.pill) helper.pill(true, cfg.wake ? 'Say "Hey Kairo", or click' : `Click or ${shortcutLabel(cfg).toLowerCase()} to talk`);
      if (cfg.wake) helper.wake('on');
      if (helper.mode === 'mod' && /^(fn|globe)$/.test(cfg.hotkey)) {
        const conflict = await globeKeyConflict();
        if (conflict) {
          hotkeyStatus.warning = `Your 🌐/Fn key is set to "${conflict}". Change it to "Do Nothing" in System Settings > Keyboard > "Press 🌐 key to".`;
        }
      }
    } catch (err) {
      hotkeyStatus.error = err.message;
    }
  }

  const tokenOk = (given) => {
    if (!given || given.length !== token.length) return false;
    return timingSafeEqual(Buffer.from(given), Buffer.from(token));
  };

  const server = createServer(async (req, res) => {
    try {
      const host = (req.headers.host || '').split(':')[0];
      if (host !== '127.0.0.1' && host !== 'localhost') {
        res.writeHead(403).end('Forbidden host');
        return;
      }
      const url = new URL(req.url, `http://${req.headers.host}`);

      // Static files. The token is injected into index.html only.
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
        const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        // Only top-level files and web/fonts/*: no other folders, no "..".
        if (file.includes('..') || (file.includes('/') && !/^fonts\/[\w.-]+$/.test(file))) {
          res.writeHead(404).end();
          return;
        }
        let body = await readFile(join(WEB_DIR, file)).catch(() => null);
        if (!body) {
          res.writeHead(404).end('Not found');
          return;
        }
        if (file === 'index.html') body = body.toString().replace('__KAIRO_TOKEN__', token);
        res.writeHead(200, {
          'content-type': TYPES[extname(file)] || 'application/octet-stream',
          'cache-control': 'no-store',
          'x-frame-options': 'DENY',
          'content-security-policy': "default-src 'self'; img-src 'self' data:; font-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
        });
        res.end(body);
        return;
      }

      // SSE can't send headers, so it takes the token as a query param.
      if (url.pathname === '/api/events') {
        if (!tokenOk(url.searchParams.get('token'))) {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`event: status\ndata: ${JSON.stringify({ state: agent.running ? 'working' : 'idle' })}\n\n`);
        clients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 15000);
        req.on('close', () => {
          clearInterval(ping);
          clients.delete(res);
        });
        return;
      }

      if (!tokenOk(req.headers['x-kairo-token'])) {
        res.writeHead(401).end('Bad token');
        return;
      }
      const body = req.method === 'POST' ? await readJson(req) : {};
      const send = (code, data) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data));

      switch (`${req.method} ${url.pathname}`) {
        case 'GET /api/health': {
          // First-run checklist for the UI: what still needs doing before voice control works.
          const trusted = await accessibilityTrusted().catch(() => false);
          const globe = helper?.mode === 'mod' && /^(fn|globe)$/.test(cfg.hotkey) ? await globeKeyConflict() : null;
          const needsKey = PROVIDERS[cfg.provider]?.needsKey;
          return send(200, {
            checks: [
              { id: 'key', ok: !needsKey || Boolean(cfg.apiKey), title: 'AI key added', fix: 'Open Settings and paste your key. Groq is free.' },
              { id: 'voice', ok: Boolean(cfg.stt), title: 'Voice turned on', fix: 'Add a free Groq key in Settings (console.groq.com).' },
              { id: 'access', ok: Boolean(trusted), title: 'Accessibility allowed', fix: 'System Settings > Privacy & Security > Accessibility: turn on your terminal app, then restart Kairo.' },
              { id: 'shortcut', ok: hotkeyStatus.active && !globe, title: `Shortcut ready (${hotkeyStatus.shortcut.toLowerCase()})`, fix: hotkeyStatus.error || (globe ? `System Settings > Keyboard > "Press 🌐 key to": choose "Do Nothing" (now "${globe}").` : 'Restart Kairo.') },
            ],
          });
        }
        case 'GET /api/config':
          return send(200, { ...publicConfig(cfg), hotkeyStatus, ttsStatus: speaker.status });
        case 'GET /api/memory':
          return send(200, loadMemory());
        case 'POST /api/memory': {
          // Onboarding answers and edits from "What Kairo knows". Kept on this Mac only.
          const m = loadMemory();
          if (body.profile) m.profile = cleanProfile(body.profile);
          if (Array.isArray(body.facts)) {
            m.facts = body.facts
              .map((f) => ({ text: String(f?.text ?? f).replace(/\s+/g, ' ').trim().slice(0, 200), source: f?.source || 'you', at: f?.at || new Date().toISOString().slice(0, 10) }))
              .filter((f) => f.text.length >= 3)
              .slice(-80);
          }
          if (body.onboarded !== undefined) m.onboarded = Boolean(body.onboarded);
          if (body.wipe) Object.assign(m, { profile: {}, facts: [] });
          saveMemory(m);
          return send(200, m);
        }
        case 'POST /api/config': {
          if (agent.running) return send(409, { error: 'Stop the current task first.' });
          const { provider, model, apiKey, baseUrl, confirmRisky, voiceKey, speak, ttsVoice } = body;
          if (provider && !PROVIDERS[provider]) return send(400, { error: 'Unknown provider' });
          if (speak && !['kokoro', 'say', 'off'].includes(speak)) return send(400, { error: 'Unknown speak mode' });
          if (ttsVoice && !/^[a-z]{2}_[a-z]+$/.test(ttsVoice)) return send(400, { error: 'Bad voice name' });
          const keys = {};
          if (apiKey) keys[provider || cfg.provider] = apiKey;
          if (voiceKey) keys.groq = voiceKey;
          saveConfig({
            provider: provider ?? cfg.provider,
            model: model ?? cfg.model,
            baseUrl: baseUrl ?? cfg.baseUrl,
            confirmRisky: confirmRisky ?? cfg.confirmRisky,
            speak: speak ?? cfg.speak,
            ttsVoice: ttsVoice ?? cfg.ttsVoice,
            wake: typeof body.wake === 'boolean' ? body.wake : cfg.wake,
            keys,
          });
          cfg = loadConfig();
          if (typeof body.wake === 'boolean' && helper) {
            hotkeyStatus.wakeError = null;
            helper.wake(cfg.wake ? 'on' : 'off');
            if (cfg.pill) helper.pill(true, cfg.wake ? 'Say "Hey Kairo", or click' : `Click or ${shortcutLabel(cfg).toLowerCase()} to talk`);
          }
          if (speaker.mode !== cfg.speak || speaker.voice !== cfg.ttsVoice) {
            speaker.stop();
            speaker.mode = cfg.speak;
            speaker.voice = cfg.ttsVoice;
            if (cfg.speak === 'kokoro') speaker.prepare();
            else speaker.status = cfg.speak;
          }
          hotkeyStatus.voice = cfg.stt?.provider || null;
          agent.removeAllListeners();
          agent = new Agent(cfg, confirm);
          wire(agent);
          return send(200, { ...publicConfig(cfg), hotkeyStatus, ttsStatus: speaker.status });
        }
        case 'POST /api/task': {
          const task = String(body.text || '').trim();
          if (!task) return send(400, { error: 'Empty task' });
          if (agent.running) return send(409, { error: 'Already working. Stop first.' });
          startTask(task); // results stream over SSE
          return send(202, { ok: true });
        }
        case 'POST /api/stop':
          agent.stop();
          for (const [, resolve] of pending) resolve(false);
          pending.clear();
          return send(200, { ok: true });
        case 'POST /api/quit':
          send(200, { ok: true });
          stopAll();
          speaker.close();
          helper?.hide();
          setTimeout(() => {
            helper?.stop();
            process.exit(0);
          }, 150);
          return;
        case 'POST /api/reset':
          if (agent.running) return send(409, { error: 'Stop the current task first.' });
          agent.reset();
          return send(200, { ok: true });
        case 'POST /api/confirm': {
          const resolve = pending.get(body.id);
          if (!resolve) return send(404, { error: 'No such request' });
          pending.delete(body.id);
          resolve(Boolean(body.approve));
          return send(200, { ok: true });
        }
        default:
          return send(404, { error: 'Not found' });
      }
    } catch (err) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  server.on('close', () => {
    helper?.stop();
    speaker.close();
  });
  return { server, url: `http://127.0.0.1:${port}/`, port, hotkeyStatus };
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('Bad JSON'));
      }
    });
  });
}

function describeTool(name, args = {}) {
  switch (name) {
    case 'open_app': return `Opening ${args.name}`;
    case 'open_url': {
      try { return `Opening ${new URL(/^[a-z]+:/i.test(args.url) ? args.url : 'https://' + args.url).host}`; } catch { return 'Opening a link'; }
    }
    case 'get_ui': return 'Looking at the screen';
    case 'screenshot': return 'Taking a screenshot';
    case 'click': return 'Clicking';
    case 'type_text': return 'Typing';
    case 'press_keys': return `Pressing ${args.keys}`;
    case 'scroll': return 'Scrolling';
    case 'drag': return 'Dragging';
    case 'run_applescript': return 'Running AppleScript';
    case 'run_shell': return 'Running a command';
    case 'wait': return 'Waiting';
    case 'read_screen': return 'Reading the screen';
    case 'draw': return 'Showing you';
    case 'clear_drawing': return 'Clearing';
    case 'remember': return 'Remembering that';
    default: return name;
  }
}
