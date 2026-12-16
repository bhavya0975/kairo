// fetch with retries for rate limits (429) and brief server errors.
// Free tiers (e.g. Groq) rate-limit often; waiting a few seconds usually fixes it.

const MAX_TRIES = 4;
const MAX_WAIT_MS = 30000;

const REQUEST_TIMEOUT_MS = 90000;

export async function fetchWithRetry(url, init, { onWait } = {}) {
  for (let attempt = 1; ; attempt++) {
    // Never hang forever on a stuck connection.
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = init?.signal ? (AbortSignal.any ? AbortSignal.any([init.signal, timeout]) : init.signal) : timeout;
    let res;
    try {
      res = await fetch(url, { ...init, signal });
    } catch (err) {
      if (timeout.aborted && !init?.signal?.aborted) {
        if (attempt >= MAX_TRIES) throw new Error(`No reply from ${new URL(url).host} after ${REQUEST_TIMEOUT_MS / 1000}s`);
        continue;
      }
      throw err;
    }
    const retryable = res.status === 429 || res.status === 503 || res.status === 529;
    if (!retryable || attempt >= MAX_TRIES) return res;
    const wait = Math.min(retryAfterMs(res) ?? 1000 * 2 ** attempt, MAX_WAIT_MS);
    onWait?.(wait, res.status);
    if (process.env.KAIRO_DEBUG || !onWait) {
      process.stderr.write(`[kairo] ${new URL(url).host} returned ${res.status}; retrying in ${(wait / 1000).toFixed(1)}s\n`);
    }
    await sleep(wait, init?.signal);
  }
}

function retryAfterMs(res) {
  const h = res.headers.get('retry-after');
  if (h) {
    const secs = Number(h);
    if (!Number.isNaN(secs)) return Math.ceil(secs * 1000) + 250;
    const date = Date.parse(h);
    if (!Number.isNaN(date)) return Math.max(date - Date.now(), 0) + 250;
  }
  // Groq / OpenAI style: "x-ratelimit-reset-tokens: 7.66s" or "2m59.56s"
  const reset = res.headers.get('x-ratelimit-reset-tokens') || res.headers.get('x-ratelimit-reset-requests');
  if (reset) {
    const m = reset.match(/(?:(\d+)m)?(?:([\d.]+)s)?(?:(\d+)ms)?/);
    if (m && (m[1] || m[2] || m[3])) return (Number(m[1] || 0) * 60 + Number(m[2] || 0)) * 1000 + Number(m[3] || 0) + 250;
  }
  return null;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new Error('Stopped.'));
    }, { once: true });
  });
}
