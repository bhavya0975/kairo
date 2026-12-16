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
const HALLUCINATIONS = /^(thank you\.?|thanks for watching!?|you|\.|bye\.?)$/i;

export function cleanTranscript(text) {
  const t = text.trim();
  return HALLUCINATIONS.test(t) ? '' : t;
}
