// Speech-to-text through an OpenAI-compatible /audio/transcriptions endpoint.
// Default: Groq's free Whisper (whisper-large-v3-turbo). Falls back to OpenAI if only that key exists.
import { readFile } from 'node:fs/promises';
import { fetchWithRetry } from './providers/retry.js';

export const STT_PROVIDERS = {
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'whisper-large-v3-turbo' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'whisper-1' },
};

/** stt = { provider, apiKey, model?, language? } */
export async function transcribe(wavPath, stt, signal) {
  const p = STT_PROVIDERS[stt.provider];
  const form = new FormData();
  form.append('file', new Blob([await readFile(wavPath)], { type: 'audio/wav' }), 'speech.wav');
  form.append('model', stt.model || p.model);
  form.append('response_format', 'json');
  form.append('temperature', '0');
  if (stt.language) form.append('language', stt.language);
  const res = await fetchWithRetry(`${p.baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${stt.apiKey}` },
    body: form,
    signal,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Speech-to-text ${res.status}: ${json?.error?.message || JSON.stringify(json)}`);
  return cleanTranscript(json.text || '');
}

// Whisper sometimes "hears" these on near-silence.
// Whisper "hears" these in silence or background noise.
const HALLUCINATIONS = /^(thank you( (so much|very much))?( for watching)?[.!]?|thanks( for watching)?[.!]?|you|\.+|bye[.!]?|gracias[.!]?|merci[.!]?|danke[.!]?|obrigad[oa][.!]?|ありがとうございました。?|谢谢[。！]?|subtitles by .*|\[music\]|\(music\)|music|♪+)$/i;

export function cleanTranscript(text) {
  // Whisper sometimes loops on silence: "I have no idea what to do. I have no idea what to do. …"
  // A sentence said 3+ times is a loop: drop it. A sentence said twice in a row: keep one.
  const parts = String(text).match(/[^.!?。！？]+[.!?。！？]*/g) || [];
  const key = (s) => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').trim();
  const counts = new Map();
  for (const p of parts) counts.set(key(p), (counts.get(key(p)) || 0) + 1);
  const kept = [];
  for (const p of parts) {
    const k = key(p);
    if (!k || counts.get(k) >= 3) continue;
    if (kept.length && key(kept[kept.length - 1]) === k) continue;
    if (HALLUCINATIONS.test(p.trim())) continue;
    kept.push(p.trim());
  }
  const t = kept.join(' ').trim();
  return HALLUCINATIONS.test(t) ? '' : t;
}
