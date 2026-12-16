// Settings: environment variables > .env in the current folder > ~/.kairo/config.json.
// API keys:  environment variables > .env > macOS Keychain (service "dev.kairo").
// Keys are never written to config.json, and leave this machine only to the provider you pick.
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PROVIDERS } from './providers/index.js';
import { getSecret, setSecret } from './secrets.js';

export const CONFIG_DIR = join(homedir(), '.kairo');
export const CONFIG_FILE = join(CONFIG_DIR, 'config.json');

const ENV_KEY_FOR = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  groq: 'GROQ_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  custom: 'KAIRO_API_KEY',
  ollama: 'KAIRO_API_KEY',
};

function loadDotEnv() {
  const path = join(process.cwd(), '.env');
  if (!existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

export function readSaved() {
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return {};
  }
}

/** Saves settings. Any `keys` ({ provider: key }) go to the Keychain, never to the file. */
export function saveConfig(patch) {
  const next = { ...readSaved(), ...patch };
  const keys = next.keys || {};
  delete next.keys;
  for (const [name, value] of Object.entries(keys)) if (value) setSecret(name, value);
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
  chmodSync(CONFIG_FILE, 0o600);
  return next;
}

export function loadConfig() {
  const env = { ...loadDotEnv(), ...process.env };
  let saved = readSaved();
  if (saved.keys) {
    // Older versions kept keys in config.json: move them into the Keychain.
    try {
      saveConfig({});
      saved = readSaved();
    } catch {}
  }
  const keyFor = (name) => getSecret(name) || saved.keys?.[name] || '';
  let provider = env.KAIRO_PROVIDER || saved.provider;
  if (!provider) {
    // Pick whatever key the user already has.
    provider = env.ANTHROPIC_API_KEY ? 'anthropic' : env.OPENAI_API_KEY ? 'openai' : env.GROQ_API_KEY ? 'groq' : env.OPENROUTER_API_KEY ? 'openrouter' : 'anthropic';
  }
  return {
    provider,
    model: env.KAIRO_MODEL || (saved.provider === provider ? saved.model : '') || PROVIDERS[provider]?.defaultModel || '',
    apiKey: env[ENV_KEY_FOR[provider]] || keyFor(provider),
    baseUrl: env.KAIRO_BASE_URL || (provider === 'openai' && env.OPENAI_BASE_URL) || saved.baseUrl || '',
    confirmRisky: (env.KAIRO_CONFIRM ?? String(saved.confirmRisky ?? true)) !== 'false',
    maxSteps: Number(env.KAIRO_MAX_STEPS || saved.maxSteps || 40),
    port: Number(env.KAIRO_PORT || saved.port || 4747),
    // Voice key. Double-tap Control by default: fn clashes with the emoji picker on many Macs.
    hotkey: env.KAIRO_HOTKEY || saved.hotkey || 'control',
    taps: Number(env.KAIRO_TAPS || saved.taps) >= 1 ? Math.min(4, Number(env.KAIRO_TAPS || saved.taps)) : null,
    // Spoken answers: kokoro (free, open source, local) | say (macOS voice) | off.
    speak: ['kokoro', 'say', 'off'].includes(env.KAIRO_SPEAK || saved.speak) ? env.KAIRO_SPEAK || saved.speak : 'kokoro',
    ttsVoice: env.KAIRO_TTS_VOICE || saved.ttsVoice || 'af_heart',
    // "Hey Kairo": always-on listening for Kairo's name, on-device. Opt-in.
    wake: (env.KAIRO_WAKE ?? String(saved.wake ?? false)) === 'true' || env.KAIRO_WAKE === 'on',
    // After a spoken answer to a voice request, keep listening a few seconds for a follow-up.
    converse: (env.KAIRO_CONVERSE ?? String(saved.converse ?? true)) !== 'false' && (env.KAIRO_CONVERSE ?? '') !== 'off',
    // The always-there pill at the bottom of the screen. KAIRO_PILL=off hides it when idle.
    pill: (env.KAIRO_PILL ?? String(saved.pill ?? true)) !== 'off' && (env.KAIRO_PILL ?? String(saved.pill ?? true)) !== 'false',
    // Screenshots need a vision model. Text-only models still work through the UI tree.
    stt: sttConfig(env, keyFor),
    vision: env.KAIRO_VISION ? env.KAIRO_VISION !== 'false' : saved.vision ?? PROVIDERS[provider]?.vision !== false,
  };
}

// Voice uses Groq's free Whisper if a Groq key exists, otherwise OpenAI's.
function sttConfig(env, keyFor) {
  if (env.KAIRO_STT === 'off') return null;
  const groq = env.GROQ_API_KEY || keyFor('groq');
  const openai = env.OPENAI_API_KEY || (env.KAIRO_STT === 'openai' || !groq ? keyFor('openai') : '');
  const language = env.KAIRO_STT_LANGUAGE || undefined;
  const model = env.KAIRO_STT_MODEL || undefined;
  if (groq && env.KAIRO_STT !== 'openai') return { provider: 'groq', apiKey: groq, language, model };
  if (openai) return { provider: 'openai', apiKey: openai, language, model };
  return null;
}

/** How many taps start hands-free voice: 2 for modifier keys, 3 for fn (fewer accidents). */
export function tapCount(cfg) {
  return cfg.taps || (/^(fn|globe)$/i.test(cfg.hotkey) ? 3 : 2);
}

/** "Double-tap control" / "Triple-tap fn" / "Press ctrl+alt+k". */
export function shortcutLabel(cfg) {
  const key = String(cfg.hotkey).replace(/_/g, ' ');
  if (/\+/.test(key)) return `Press ${key}`;
  return `${['', 'Tap', 'Double-tap', 'Triple-tap', 'Quadruple-tap'][tapCount(cfg)]} ${key}`;
}

export function publicConfig(cfg) {
  return {
    provider: cfg.provider,
    model: cfg.model,
    baseUrl: cfg.baseUrl,
    hasKey: Boolean(cfg.apiKey),
    confirmRisky: cfg.confirmRisky,
    hotkey: cfg.hotkey,
    taps: tapCount(cfg),
    shortcut: shortcutLabel(cfg),
    voice: cfg.stt ? cfg.stt.provider : null,
    speak: cfg.speak,
    ttsVoice: cfg.ttsVoice,
    wake: cfg.wake,
    providers: Object.fromEntries(
      Object.entries(PROVIDERS).map(([id, p]) => [id, { label: p.label, defaultModel: p.defaultModel, needsKey: p.needsKey }])
    ),
  };
}
