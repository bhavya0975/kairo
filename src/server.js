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
import { loadConfig, saveConfig, publicConfig } from './config.js';
import { PROVIDERS } from './providers/index.js';
import { startHelper, promptTask, notify, confirmNative, globeKeyConflict } from './mac/helper.js';
import { transcribe } from './stt.js';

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

  let agent = new Agent(cfg, confirm);
  const wire = (a) => {
    for (const ev of ['status', 'assistant', 'tool', 'tool_result', 'done', 'error']) a.on(ev, (d) => broadcast(ev, d));
    a.on('tool', ({ name, args }) => helper?.show('work', describeTool(name, args)));
    a.on('status', ({ state }) => {
      if (state === 'waiting for approval') helper?.show('error', 'Needs your approval');
    });
    a.on('done', ({ text }) => {
      helper?.sound('Glass');
      helper?.show('done', text || 'Done.', 6000);
    });
    a.on('error', ({ message }) => helper?.show('error', message, 6000));
  };
  wire(agent);

  const startTask = (task, source = 'ui') => {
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
  //   hold  -> talk while holding, release to run
  //   tap   -> hands-free: talk, it stops when you go quiet (tap again to finish early)
  //   press while Kairo is working -> stop
  const TAP_MS = 350;
  let phase = 'idle'; // idle | listening | transcribing | prompting
  let pressedAt = 0;
  let handsFree = false;
  let swallowUp = false;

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

  const listen = async () => {
    phase = 'listening';
    handsFree = false;
    const file = join(tmpdir(), `kairo-voice-${process.pid}-${Date.now()}.wav`);
    try {
      helper.sound('Tink');
      helper.show('listen');
      const recorded = await helper.record(file);
      if (recorded === 'cancel') return helper.hide();
      if (!recorded) return helper.show('error', "Didn't hear anything", 2000);
      phase = 'transcribing';
      helper.sound('Pop');
      helper.show('think');
      const text = await transcribe(file, cfg.stt);
      if (!text) return helper.show('error', "Couldn't make that out", 2500);
      if (agent.running) return;
      helper.show('think', text);
      startTask(text, 'voice');
    } catch (err) {
      helper.show('error', err.message, 7000);
    } finally {
      phase = 'idle';
      unlink(file).catch(() => {});
    }
  };

  const onKeyDown = () => {
    swallowUp = false;
    if (phase === 'listening' && handsFree) {
      // Second tap in hands-free mode: finish now.
      helper.stopRecording();
      swallowUp = true;
      return;
    }
    if (agent.running) {
      stopAll();
      helper.show('error', 'Stopped', 1800);
      swallowUp = true;
      return;
    }
    if (phase !== 'idle') {
      swallowUp = true;
      return;
    }
    pressedAt = Date.now();
    if (!cfg.stt) return; // typed fallback opens on release
    listen();
  };

  const onKeyUp = () => {
    if (swallowUp) return;
    const tap = Date.now() - pressedAt < TAP_MS;
    if (!cfg.stt) {
      if (phase === 'idle') typedFallback();
      return;
    }
    if (phase !== 'listening') return;
    if (tap) {
      handsFree = true;
      helper.enableAutoStop();
    } else {
      helper.stopRecording();
    }
  };

  const onKey = (ev) => {
    if (ev === 'down') return onKeyDown();
    if (ev === 'up') return onKeyUp();
    if (ev === 'cancel') {
      // Fn was used with another key (Fn+F1, Fn+arrow…): not a voice press.
      swallowUp = true;
      if (phase === 'listening' && !handsFree) helper.cancelRecording();
      return;
    }
    if (ev === 'hotkey') {
      // Classic shortcut (e.g. ctrl+alt+k): behaves like a tap.
      onKeyDown();
      pressedAt = 0;
      if (!swallowUp && phase === 'listening') {
        handsFree = true;
        helper.enableAutoStop();
      } else if (!swallowUp && !cfg.stt && phase === 'idle') {
        typedFallback();
      }
    }
  };

  const hotkeyStatus = { combo: cfg.hotkey, active: false, error: null, voice: cfg.stt?.provider || null, warning: null };
  if (cfg.hotkey && cfg.hotkey !== 'off') {
    try {
      helper = await startHelper(cfg.hotkey, onKey);
      hotkeyStatus.active = true;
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
        case 'GET /api/config':
          return send(200, { ...publicConfig(cfg), hotkeyStatus });
        case 'POST /api/config': {
          if (agent.running) return send(409, { error: 'Stop the current task first.' });
          const { provider, model, apiKey, baseUrl, confirmRisky, voiceKey } = body;
          if (provider && !PROVIDERS[provider]) return send(400, { error: 'Unknown provider' });
          const keys = {};
          if (apiKey) keys[provider || cfg.provider] = apiKey;
          if (voiceKey) keys.groq = voiceKey;
          saveConfig({
            provider: provider ?? cfg.provider,
            model: model ?? cfg.model,
            baseUrl: baseUrl ?? cfg.baseUrl,
            confirmRisky: confirmRisky ?? cfg.confirmRisky,
            keys,
          });
          cfg = loadConfig();
          hotkeyStatus.voice = cfg.stt?.provider || null;
          agent.removeAllListeners();
          agent = new Agent(cfg, confirm);
          wire(agent);
          return send(200, { ...publicConfig(cfg), hotkeyStatus });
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
  server.on('close', () => helper?.stop());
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
    default: return name;
  }
}
