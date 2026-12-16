// Spoken answers with Kokoro-82M, a free open-source voice model (Apache-2.0) that runs on your Mac.
// Kairo itself has no dependencies, so Kokoro is installed on first use into ~/.kairo/tts
// (about 400 MB with its runtime, plus an 88 MB model), and runs in its own worker process.
// Until it is ready, and if it ever fails, Kairo speaks with the built-in macOS voice instead.
//
// KAIRO_SPEAK: kokoro (default) | say (macOS voice) | off
// KAIRO_TTS_VOICE: a Kokoro voice, e.g. af_heart (default), af_bella, am_michael, bf_emma
import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONFIG_DIR } from './config.js';

export const TTS_DIR = join(CONFIG_DIR, 'tts');
const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const PKG = 'kokoro-js@^1';

// The worker lives next to its node_modules so `import 'kokoro-js'` resolves there.
const WORKER = `// Kairo TTS worker (written by Kairo). Reads JSON lines, writes WAV files.
import { KokoroTTS } from 'kokoro-js';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
const [, , outDir, voiceDefault] = process.argv;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let tts;
try {
  tts = await KokoroTTS.from_pretrained(${JSON.stringify(MODEL)}, { dtype: 'q8', device: 'cpu' });
} catch (e) {
  out({ fatal: e.message });
  process.exit(1);
}
out({ ready: true });
let chain = Promise.resolve();
createInterface({ input: process.stdin })
  .on('line', (line) => {
    chain = chain.then(async () => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      try {
        const audio = await tts.generate(msg.text, { voice: msg.voice || voiceDefault });
        const file = join(outDir, 'kairo-tts-' + process.pid + '-' + msg.id + '.wav');
        await audio.save(file);
        out({ id: msg.id, file });
      } catch (e) {
        out({ id: msg.id, error: e.message });
      }
    });
  })
  .on('close', () => process.exit(0));
`;

export function kokoroInstalled() {
  return existsSync(join(TTS_DIR, 'node_modules', 'kokoro-js', 'package.json'));
}

/** Installs kokoro-js into ~/.kairo/tts with npm. Safe to call again. */
export async function installKokoro(log = () => {}) {
  mkdirSync(TTS_DIR, { recursive: true, mode: 0o700 });
  const pkg = join(TTS_DIR, 'package.json');
  if (!existsSync(pkg)) writeFileSync(pkg, JSON.stringify({ private: true, type: 'module' }, null, 2));
  writeFileSync(join(TTS_DIR, 'worker.mjs'), WORKER);
  if (kokoroInstalled()) return;
  log('Installing the free Kokoro voice (one time, about 400 MB)…');
  await new Promise((resolve, reject) => {
    execFile('npm', ['install', PKG, '--no-audit', '--no-fund', '--loglevel=error'], { cwd: TTS_DIR, timeout: 15 * 60 * 1000 }, (err, _o, stderr) =>
      err ? reject(new Error(`Could not install Kokoro: ${(stderr || err.message).trim().split('\n').pop()}`)) : resolve()
    );
  });
}

/** Turns an answer into something pleasant to hear: no markdown, no URLs, not too long. */
export function speakable(text, max = 600) {
  let s = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*|__|[*_#>]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'the link')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > max) {
    const cut = s.slice(0, max);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    s = end > 80 ? cut.slice(0, end + 1) : cut + '…';
  }
  return s;
}

/** Splits text into sentences so the first one plays while the rest are generated. */
export function sentences(text) {
  const parts = text.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g) || [text];
  const out = [];
  for (const p of parts.map((x) => x.trim()).filter(Boolean)) {
    // Glue very short pieces ("Done.") to the next one: fewer gaps.
    if (out.length && out[out.length - 1].length < 25) out[out.length - 1] += ' ' + p;
    else out.push(p);
  }
  return out;
}

export class Speaker {
  constructor({ mode = 'kokoro', voice = 'af_heart', log = () => {} } = {}) {
    this.mode = mode;
    this.voice = voice;
    this.log = log;
    this.worker = null;
    this.ready = false;
    this.preparing = null;
    this.waiting = new Map(); // id -> { resolve, reject }
    this.nextId = 1;
    this.gen = 0; // bumps on every speak()/stop() so old speech stops
    this.player = null;
    this.status = mode === 'kokoro' ? 'starting' : mode;
  }

  /** Installs (first time) and starts Kokoro in the background. */
  prepare() {
    if (this.mode !== 'kokoro') return Promise.resolve();
    if (!this.preparing) {
      this.preparing = (async () => {
        try {
          this.status = kokoroInstalled() ? 'loading' : 'installing';
          await installKokoro(this.log);
          this.status = 'loading';
          await this.startWorker();
          this.status = 'ready';
        } catch (err) {
          this.status = 'fallback';
          this.log(`${err.message} Using the macOS voice instead.`);
          this.preparing = null;
        }
      })();
    }
    return this.preparing;
  }

  startWorker() {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [join(TTS_DIR, 'worker.mjs'), tmpdir(), this.voice], {
        cwd: TTS_DIR,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      this.worker = child;
      createInterface({ input: child.stdout }).on('line', (line) => {
        if (!line.startsWith('{')) return; // ignore library chatter
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.ready) {
          this.ready = true;
          return resolve();
        }
        if (msg.fatal) return reject(new Error(`Kokoro failed to load: ${msg.fatal}.`));
        const w = this.waiting.get(msg.id);
        if (!w) return;
        this.waiting.delete(msg.id);
        msg.error ? w.reject(new Error(msg.error)) : w.resolve(msg.file);
      });
      child.once('exit', (code) => {
        this.ready = false;
        this.worker = null;
        for (const [, w] of this.waiting) w.reject(new Error('Kokoro stopped'));
        this.waiting.clear();
        if (this.status === 'ready') this.status = 'fallback';
        reject(new Error(`Kokoro worker exited (${code}).`));
      });
      child.once('error', reject);
    });
  }

  synth(text) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.stdin.write(JSON.stringify({ id, text, voice: this.voice }) + '\n');
    });
  }

  play(cmd, args) {
    return new Promise((resolve) => {
      const p = spawn(cmd, args, { stdio: 'ignore' });
      this.player = p;
      p.once('exit', () => {
        if (this.player === p) this.player = null;
        resolve();
      });
      p.once('error', () => resolve());
    });
  }

  /** Speaks text, stopping anything already playing. Resolves true if it finished uninterrupted. Never throws. */
  async speak(text) {
    if (this.mode === 'off') return true;
    this.stop();
    const gen = this.gen;
    const clean = speakable(text);
    if (!clean) return true;
    if (this.mode === 'say' || !this.ready) {
      if (this.mode === 'kokoro') this.prepare();
      await this.play('say', [clean]);
      return gen === this.gen;
    }
    // Ask for every sentence now (the worker makes them in order); play each as it lands.
    const files = sentences(clean).map((s) => this.synth(s).catch(() => null));
    for (const pending of files) {
      const file = await pending;
      if (!file) continue;
      if (gen === this.gen) await this.play('afplay', [file]);
      unlink(file).catch(() => {});
    }
    return gen === this.gen;
  }

  stop() {
    this.gen++;
    if (this.player) {
      this.player.kill();
      this.player = null;
    }
  }

  close() {
    this.stop();
    this.worker?.kill();
  }
}
