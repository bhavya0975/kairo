// Maps key names like "cmd+shift+t" to System Events keystrokes / key codes.

export const KEY_CODES = {
  return: 36, enter: 36, tab: 48, space: 49, delete: 51, backspace: 51,
  escape: 53, esc: 53, left: 123, right: 124, down: 125, up: 126,
  pageup: 116, pagedown: 121, home: 115, end: 119, forwarddelete: 117,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100,
  f9: 101, f10: 109, f11: 103, f12: 111,
  f13: 105, f14: 107, f15: 113, f16: 106, f17: 64, f18: 79, f19: 80,
};

const MODIFIERS = {
  cmd: 'command down', command: 'command down', meta: 'command down', super: 'command down',
  shift: 'shift down',
  alt: 'option down', option: 'option down', opt: 'option down',
  ctrl: 'control down', control: 'control down',
  fn: 'function down',
};

/** Parses "cmd+shift+t" into { key: 't', code: null, modifiers: [...] }. */
export function parseCombo(combo) {
  const raw = String(combo).trim();
  // Allow a literal "+" key, e.g. "cmd++".
  const parts = raw.endsWith('++') ? [...raw.slice(0, -2).split('+'), '+'] : raw.split('+');
  const cleaned = parts.map((p) => p.trim()).filter((p) => p.length > 0);
  if (cleaned.length === 0) throw new Error(`Empty key combo: "${combo}"`);
  const keyPart = cleaned.pop();
  const modifiers = cleaned.map((m) => {
    const mod = MODIFIERS[m.toLowerCase()];
    if (!mod) throw new Error(`Unknown modifier "${m}" in "${combo}"`);
    return mod;
  });
  const lower = keyPart.toLowerCase();
  if (lower in KEY_CODES) return { key: null, code: KEY_CODES[lower], modifiers };
  if (keyPart.length === 1) return { key: lower, code: null, modifiers };
  throw new Error(`Unknown key "${keyPart}" in "${combo}"`);
}
