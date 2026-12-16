import { callAnthropic } from './anthropic.js';
import { callOpenAI } from './openai.js';

export const PROVIDERS = {
  anthropic: { label: 'Anthropic (Claude)', defaultModel: 'claude-sonnet-5-5', needsKey: true, call: callAnthropic },
  openai: { label: 'OpenAI', defaultModel: 'gpt-5', needsKey: true, call: callOpenAI, baseUrl: 'https://api.openai.com/v1' },
  groq: { label: 'Groq (very fast)', defaultModel: 'openai/gpt-oss-120b', needsKey: true, vision: false, call: callOpenAI, baseUrl: 'https://api.groq.com/openai/v1' },
  openrouter: { label: 'OpenRouter', defaultModel: 'anthropic/claude-sonnet-5.5', needsKey: true, call: callOpenAI, baseUrl: 'https://openrouter.ai/api/v1' },
  ollama: { label: 'Ollama (local, free)', defaultModel: 'qwen2.5vl', needsKey: false, call: callOpenAI, baseUrl: 'http://localhost:11434/v1' },
  custom: { label: 'Custom OpenAI-compatible', defaultModel: '', needsKey: false, call: callOpenAI },
};

export function callModel(cfg, req) {
  const p = PROVIDERS[cfg.provider];
  if (!p) throw new Error(`Unknown provider "${cfg.provider}". Use one of: ${Object.keys(PROVIDERS).join(', ')}`);
  if (p.needsKey && !cfg.apiKey) throw new Error(`No API key for ${p.label}. Run "kairo setup" or add it in the web UI settings.`);
  return p.call({
    apiKey: cfg.apiKey,
    baseUrl: cfg.baseUrl || p.baseUrl,
    model: cfg.model || p.defaultModel,
    ...req,
  });
}
