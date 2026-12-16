// Anthropic Messages API adapter (raw fetch, no SDK).
// Converts Kairo's neutral conversation format to Anthropic's and back.
import { fetchWithRetry } from './retry.js';

export function toAnthropicMessages(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content.map(partToAnthropic) });
    } else if (m.role === 'assistant') {
      const content = [];
      if (m.text) content.push({ type: 'text', text: m.text });
      for (const c of m.toolCalls || []) content.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args });
      out.push({ role: 'assistant', content });
    } else if (m.role === 'tool') {
      out.push({
        role: 'user',
        content: m.results.map((r) => ({
          type: 'tool_result',
          tool_use_id: r.id,
          is_error: r.isError || undefined,
          content: r.content.map(partToAnthropic),
        })),
      });
    }
  }
  return out;
}

function partToAnthropic(p) {
  if (p.type === 'image') return { type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } };
  return { type: 'text', text: p.text };
}

export async function callAnthropic({ apiKey, baseUrl, model, system, tools, messages, signal }) {
  const anthropicTools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  // Prompt caching on the static prefix (system + tools) makes each step faster and cheaper.
  if (anthropicTools.length) anthropicTools[anthropicTools.length - 1].cache_control = { type: 'ephemeral' };
  const body = {
    model,
    max_tokens: 4096,
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    tools: anthropicTools,
    messages: toAnthropicMessages(messages),
  };
  const res = await fetchWithRetry(`${baseUrl || 'https://api.anthropic.com'}/v1/messages`, {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${json?.error?.message || JSON.stringify(json)}`);
  const text = json.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  const toolCalls = json.content
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({ id: b.id, name: b.name, args: b.input || {} }));
  return { text, toolCalls, usage: json.usage };
}
