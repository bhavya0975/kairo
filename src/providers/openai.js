import { fetchWithRetry } from './retry.js';
// OpenAI-compatible Chat Completions adapter.
// Works with OpenAI, OpenRouter, Groq, Together, Gemini (OpenAI endpoint),
// Ollama and LM Studio: anything that speaks /chat/completions with tools.

export function toOpenAIMessages(system, messages) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content.map(partToOpenAI) });
    } else if (m.role === 'assistant') {
      const msg = { role: 'assistant', content: m.text || null };
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.args) },
        }));
      }
      out.push(msg);
    } else if (m.role === 'tool') {
      // Tool messages only carry text, so images go in a follow-up user message.
      const images = [];
      for (const r of m.results) {
        const text = r.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
        const imgs = r.content.filter((p) => p.type === 'image');
        images.push(...imgs);
        out.push({
          role: 'tool',
          tool_call_id: r.id,
          content: (r.isError ? 'ERROR: ' : '') + (text || (imgs.length ? '(screenshot attached below)' : '(ok)')),
        });
      }
      if (images.length) {
        out.push({ role: 'user', content: [{ type: 'text', text: 'Screenshot from the last tool call:' }, ...images.map(partToOpenAI)] });
      }
    }
  }
  return out;
}

function partToOpenAI(p) {
  if (p.type === 'image') return { type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.data}` } };
  return { type: 'text', text: p.text };
}

export async function callOpenAI({ apiKey, baseUrl, model, system, tools, messages, signal }) {
  const body = {
    model,
    messages: toOpenAIMessages(system, messages),
    tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
    tool_choice: 'auto',
  };
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const res = await fetchWithRetry(`${(baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    signal,
    headers,
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`OpenAI-compatible API ${res.status}: ${json?.error?.message || JSON.stringify(json)}`);
  const msg = json.choices?.[0]?.message || {};
  const toolCalls = (msg.tool_calls || []).map((c) => ({
    id: c.id,
    name: c.function.name,
    args: safeJson(c.function.arguments),
  }));
  return { text: (msg.content || '').trim(), toolCalls, usage: json.usage };
}

function safeJson(s) {
  try {
    return typeof s === 'string' ? JSON.parse(s || '{}') : s || {};
  } catch {
    return {};
  }
}
