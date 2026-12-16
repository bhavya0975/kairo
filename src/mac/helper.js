// Native helper (src/mac/helper.swift): global hotkey, mic recording, floating status pill.
// Compiled once with swiftc and cached in ~/.kairo/bin.
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { CONFIG_DIR } from '../config.js';
import { KEY_CODES } from './keys.js';
import { runJxa } from './jxa.js';

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), 'helper.swift');

// Embedded in the binary so macOS can show why Kairo wants the microphone.
const INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.kairo.helper</string>
<key>CFBundleName</key><string>Kairo</string>
<key>NSMicrophoneUsageDescription</key><string>Kairo listens when you press its shortcut so you can speak tasks.</string>
<key>NSSpeechRecognitionUsageDescription</key><string>With "Hey Kairo" on, Kairo listens for its name on this Mac, without sending audio anywhere.</string>
</dict></plist>
`;

// US-layout virtual key codes for letters, digits and punctuation.
const ANSI = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15,
  y: 16, t: 17, 1: 18, 2: 19, 3: 20, 4: 21, 6: 22, 5: 23, '=': 24, 9: 25, 7: 26, '-': 27, 8: 28,
  0: 29, ']': 30, o: 31, u: 32, '[': 33, i: 34, p: 35, l: 37, j: 38, "'": 39, k: 40, ';': 41,
  '\\': 42, ',': 43, '/': 44, n: 45, m: 46, '.': 47, '`': 50,
};
const CARBON_MODS = { cmd: 256, command: 256, shift: 512, alt: 2048, option: 2048, opt: 2048, ctrl: 4096, control: 4096 };

// Single keys watched on their own (hold to talk, like Wispr Flow).
export const SOLO_KEYS = [
  'control', 'ctrl', 'option', 'alt', 'command', 'cmd', 'shift', 'fn', 'globe',
  'right_option', 'right_alt', 'right_command', 'right_cmd', 'right_control', 'right_ctrl', 'right_shift',
];

/**
 * "fn" -> { mode: 'mod', key: 'fn' }
 * "ctrl+alt+k" -> { mode: 'combo', keyCode: 40, mods: 6144 }
 */
export function parseHotkey(combo) {
  const solo = String(combo).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (SOLO_KEYS.includes(solo)) return { mode: 'mod', key: solo };
  const parts = String(combo).toLowerCase().split('+').map((p) => p.trim()).filter(Boolean);
  const key = parts.pop();
  let mods = 0;
  for (const m of parts) {
    if (!(m in CARBON_MODS)) throw new Error(`Unknown modifier "${m}" in hotkey "${combo}"`);
    mods |= CARBON_MODS[m];
  }
  const keyCode = key in KEY_CODES ? KEY_CODES[key] : ANSI[key];
  if (keyCode === undefined) throw new Error(`Unknown key "${key}" in hotkey "${combo}"`);
  if (!mods && !/^f\d+$/.test(key)) throw new Error(`Hotkey "${combo}" needs a modifier (cmd, ctrl, alt or shift), or use a single key: ${SOLO_KEYS.join(', ')}.`);
  return { mode: 'combo', keyCode, mods };
}

async function ensureBinary() {
  const hash = createHash('sha1').update(readFileSync(SOURCE)).update(INFO_PLIST).digest('hex').slice(0, 10);
  const dir = join(CONFIG_DIR, 'bin');
  const bin = join(dir, `kairo-helper-${hash}`);
  if (existsSync(bin)) return bin;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Remove helpers built from older versions of the source.
  for (const f of readdirSync(dir)) if (/^kairo-(hotkey|helper)-/.test(f)) rmSync(join(dir, f), { force: true });
  const plist = join(dir, 'Info.plist');
  writeFileSync(plist, INFO_PLIST);
  const flags = ['-O', SOURCE, '-o', bin, '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', plist];
  await new Promise((resolve, reject) => {
    execFile('swiftc', flags, { timeout: 180000 }, (err, _out, stderr) => {
      if (!err) return resolve();
      if (err.code === 'ENOENT') return reject(new Error('swiftc not found. Install the Xcode Command Line Tools: xcode-select --install'));
      reject(new Error(`Could not build the native helper: ${(stderr || err.message).trim().split('\n').slice(-3).join(' ')}`));
    });
  });
  return bin;
}

/**
 * Starts the native helper (push-to-talk key, mic, voice orb).
 * onKey(event) gets 'down' | 'up' | 'cancel' (single-key mode), 'hotkey' (combo mode),
 * or 'click' (the on-screen pill was clicked).
 * Throws if the key can't be watched or registered.
 */
let active = null;
/** The running helper (screen reading and drawing need it), or null in the CLI. */
export const activeHelper = () => active;

export async function startHelper(combo, onKey) {
  const hk = parseHotkey(combo);
  const bin = await ensureBinary();
  const argv = hk.mode === 'mod' ? ['mod', hk.key] : ['combo', String(hk.keyCode), String(hk.mods)];
  const child = spawn(bin, argv, { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => {
    stderr += d;
    if (process.env.KAIRO_DEBUG) process.stderr.write(String(d));
  });
  let recording = null; // { resolve, reject }
  const ocrWaiting = new Map(); // id -> resolve
  let ocrId = 0;
  const settle = (fn, value) => {
    const r = recording;
    recording = null;
    r?.[fn](value);
  };
  const lines = createInterface({ input: child.stdout });
  await new Promise((resolve, reject) => {
    lines.on('line', (line) => {
      if (line === 'ready') return resolve();
      if (['down', 'up', 'cancel', 'hotkey', 'click', 'wake', 'wake-cancel'].includes(line)) return onKey(line);
      if (line.startsWith('wake-text ')) return onKey('wake-text', line.slice(10));
      if (line.startsWith('wake-audio ')) return onKey('wake-audio', line.slice(11));
      if (line.startsWith('wake-error ')) return onKey('wake-error', line.slice(11));
      if (line.startsWith('ocr-result ')) {
        const [, id, json] = line.match(/^ocr-result (\S+) (.*)$/) || [];
        const done = ocrWaiting.get(id);
        ocrWaiting.delete(id);
        try { done?.(JSON.parse(json)); } catch { done?.([]); }
        return;
      }
      if (line.startsWith('recorded ')) settle('resolve', line.slice(9));
      else if (line === 'recorded-empty') settle('resolve', null);
      else if (line === 'recorded-cancel') settle('resolve', 'cancel');
      else if (line.startsWith('error ')) {
        const msg = line.slice(6);
        settle('reject', new Error(msg === 'mic-denied'
          ? 'Microphone blocked. Allow your terminal app in System Settings > Privacy & Security > Microphone, then restart Kairo.'
          : msg));
      }
    });
    child.once('exit', (code) => reject(new Error(stderr.trim() || `native helper exited (${code})`)));
    child.once('error', reject);
  });

  const send = (cmd) => {
    if (!child.killed && child.stdin.writable) child.stdin.write(cmd.replace(/[\r\n]+/g, ' ') + '\n');
  };
  let hideTimer = null;
  const api = {
    mode: hk.mode,
    /**
     * Starts recording. Resolves with a WAV path, null if nothing was said,
     * or 'cancel' if it was cancelled. Call stopRecording() / enableAutoStop() to end it.
     */
    record(path) {
      settle('reject', new Error('Recording restarted'));
      return new Promise((resolve, reject) => {
        recording = { resolve, reject };
        send(`record ${path}`);
      });
    },
    /** Stop by itself after the user stops talking; give up after noSpeechSec of silence. */
    enableAutoStop: (noSpeechSec) => send(noSpeechSec ? `autostop ${noSpeechSec}` : 'autostop'),
    stopRecording: () => send('stop-record'),
    cancelRecording: () => send('cancel-record'),
    /** mode: listen | think | work | done | error. hideAfter in ms (optional). */
    show(mode, text = '', hideAfter) {
      clearTimeout(hideTimer);
      send(`show ${mode} ${String(text).slice(0, 160)}`);
      if (hideAfter) hideTimer = setTimeout(() => send('hide'), hideAfter);
    },
    hide() {
      clearTimeout(hideTimer);
      send('hide');
    },
    sound: (name) => send(`sound ${name}`),
    /** On-device text recognition of an image. Resolves [{t, x, y, w, h}] normalized 0..1, top-left origin. */
    ocr(path) {
      const id = `o${++ocrId}`;
      return new Promise((resolve) => {
        ocrWaiting.set(id, resolve);
        send(`ocr ${id} ${path}`);
        setTimeout(() => ocrWaiting.has(id) && (ocrWaiting.delete(id), resolve([])), 20000);
      });
    },
    /** Draw on screen: { items: [{type, x, y, w, h, x2, y2, label}], seconds }. Screen points. */
    draw: (spec) => send(`draw ${JSON.stringify(spec)}`),
    clearDraw: () => send('clear-draw'),
    /** "Hey Kairo" always-on listening: 'on' | 'off' | 'pause' | 'resume'. */
    wake: (cmd) => send(`wake ${cmd}`),
    /** Keep the small pill on screen all the time (like Wispr Flow). */
    pill: (on, hint = '') => send(`pill ${on ? 'on' : 'off'} ${hint}`.trim()),
    stop: () => {
      if (active === api) active = null;
      child.kill();
    },
  };
  active = api;
  return api;
}

/** The Globe/Fn key setting. Returns null when it's fine for push-to-talk, otherwise what it does now. */
export async function globeKeyConflict() {
  return new Promise((resolve) => {
    execFile('defaults', ['read', 'com.apple.HIToolbox', 'AppleFnUsageType'], (err, out) => {
      const v = err ? 1 : Number(String(out).trim()); // unset = macOS default (change input source / emoji)
      const what = { 1: 'Change Input Source', 2: 'Show Emoji & Symbols', 3: 'Start Dictation' }[v];
      resolve(what || null);
    });
  });
}

/** Native "What should Kairo do?" box. Returns the text, or null if cancelled. */
export async function promptTask() {
  return runJxa(
    `
    const se = Application('System Events');
    const front = se.processes.whose({ frontmost: true })[0].name();
    se.includeStandardAdditions = true;
    se.activate();
    let text = null;
    try {
      const r = se.displayDialog('What should Kairo do?  (Fn Fn to dictate)', {
        defaultAnswer: '', withTitle: 'Kairo', buttons: ['Cancel', 'Go'],
        defaultButton: 'Go', cancelButton: 'Cancel', givingUpAfter: 120,
      });
      if (!r.gaveUp) text = r.textReturned;
    } catch (e) {}
    try { Application(front).activate(); } catch (e) {}
    delay(0.3);
    return text && text.trim() ? text.trim() : null;
  `,
    {},
    { timeout: 130000 }
  );
}

export async function notify(text, subtitle = '') {
  return runJxa(
    `const app = Application.currentApplication(); app.includeStandardAdditions = true;
     app.displayNotification(args.text, { withTitle: 'Kairo', subtitle: args.subtitle }); return true;`,
    { text: String(text).slice(0, 240), subtitle }
  ).catch(() => {});
}

/** Native Allow/Deny box for risky actions when the web UI is not open. */
export async function confirmNative(call) {
  const what = call.name === 'run_shell' ? call.args.command : call.args.script;
  const kind = call.name === 'run_shell' ? 'a shell command' : 'an AppleScript';
  try {
    return await runJxa(
      `
      const se = Application('System Events');
      se.includeStandardAdditions = true;
      se.activate();
      try {
        const r = se.displayDialog(args.msg, { withTitle: 'Kairo', buttons: ['Deny', 'Allow'], defaultButton: 'Deny', cancelButton: 'Deny', givingUpAfter: 120, withIcon: 'caution' });
        return !r.gaveUp && r.buttonReturned === 'Allow';
      } catch (e) { return false; }
    `,
      { msg: `Kairo wants to run ${kind}:\n\n${String(what || '').slice(0, 900)}` },
      { timeout: 130000 }
    );
  } catch {
    return false;
  }
}
