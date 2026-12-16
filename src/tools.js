// Tool definitions the model sees, and the code that runs each one.
import * as mac from './mac/computer.js';
import { parseCombo } from './mac/keys.js';
import { addFact } from './memory.js';
import { activeHelper } from './mac/helper.js';
import { unlink } from 'node:fs/promises';

const num = { type: 'number' };

export const TOOLS = [
  {
    name: 'get_ui',
    description:
      'Read the UI elements of the front window (or of a named app) from the macOS Accessibility tree. FAST and exact. Returns numbered elements with role, label and screen coordinates. Prefer this over screenshot.',
    parameters: { type: 'object', properties: { app: { type: 'string', description: 'App name. Omit for the frontmost app.' } } },
  },
  {
    name: 'screenshot',
    description: 'Take a screenshot. Use only when get_ui is not enough (web page content, canvas, images, games). Slower and costs more.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'click',
    description: 'Click a UI element by its id from the last get_ui, or at x,y screen coordinates (points, as in get_ui; for screenshots use the image coordinates).',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: 'Element id from get_ui' },
        x: num,
        y: num,
        coords: { type: 'string', enum: ['screen', 'screenshot'], description: 'Which space x,y are in. Default screen.' },
        button: { type: 'string', enum: ['left', 'right'] },
        clicks: { type: 'integer', description: '2 for double click' },
      },
    },
  },
  {
    name: 'type_text',
    description: 'Type text into the focused field. Give an element id to click it first. Set submit to press Return after.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' }, id: { type: 'integer' }, submit: { type: 'boolean' } },
      required: ['text'],
    },
  },
  {
    name: 'press_keys',
    description:
      'Press keys or shortcuts. One combo ("cmd+t", "return", "esc", "down") or several separated by spaces ("cmd+a delete", "down down return"). To enter text or numbers, use type_text instead.',
    parameters: { type: 'object', properties: { keys: { type: 'string' }, repeat: { type: 'integer' } }, required: ['keys'] },
  },
  {
    name: 'scroll',
    description: 'Scroll at a position (or wherever the mouse is).',
    parameters: {
      type: 'object',
      properties: { direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, amount: { type: 'integer', description: 'Lines, default 5' }, x: num, y: num },
      required: ['direction'],
    },
  },
  {
    name: 'drag',
    description: 'Drag the mouse from one screen point to another.',
    parameters: { type: 'object', properties: { from_x: num, from_y: num, to_x: num, to_y: num }, required: ['from_x', 'from_y', 'to_x', 'to_y'] },
  },
  {
    name: 'open_app',
    description: 'Open or switch to an app by name, e.g. "Safari", "Notes", "Spotify". Much faster than clicking the Dock.',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'open_url',
    description: 'Open a URL in the default browser. Use search URLs directly (e.g. https://www.google.com/search?q=...) instead of typing into pages.',
    parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  },
  {
    name: 'run_applescript',
    description: 'Run AppleScript. Best for scriptable apps (Music, Mail, Finder, Notes, Calendar, Safari, System Events, volume, dark mode). The user may need to approve it.',
    parameters: { type: 'object', properties: { script: { type: 'string' } }, required: ['script'] },
  },
  {
    name: 'run_shell',
    description: 'Run a zsh command and get its output. For files, system info, and CLI tools. The user may need to approve it.',
    parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
  },
  {
    name: 'wait',
    description: 'Wait for something to load.',
    parameters: { type: 'object', properties: { seconds: num }, required: ['seconds'] },
  },
  {
    name: 'read_screen',
    description:
      'Read all text visible on the screen with on-device OCR, with positions in screen points. Works for any app, web page, PDF, image or video frame, even with text-only models. Use it to understand what the user is looking at, to find things to click or draw on, or when get_ui shows too little.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'draw',
    description:
      'Draw on the user\'s screen to point at, explain or teach: shapes draw themselves with a short label bubble, then fade after some seconds. Types: box, circle, arrow (x,y to x2,y2), highlight (marker over text), underline, note (just a label at x,y). Place a shape by: id (from get_ui), find (text seen in the last read_screen or get_ui), or x,y,w,h in screen points. Keep labels short (2-8 words). For how-tos, use numbered labels "1. …", "2. …". Draw instead of clicking when the user wants to learn or asks "where" / "what is".',
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['box', 'circle', 'arrow', 'highlight', 'underline', 'note'] },
              id: num,
              find: { type: 'string' },
              x: num, y: num, w: num, h: num, x2: num, y2: num,
              label: { type: 'string' },
            },
            required: ['type'],
          },
        },
        seconds: { type: 'number', description: 'How long it stays. Default 14, 0 = until cleared.' },
      },
      required: ['items'],
    },
  },
  {
    name: 'clear_drawing',
    description: 'Remove everything drawn on the screen.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'remember',
    description:
      'Save one lasting fact or preference about the user, in their own words, e.g. "Prefers Chrome over Safari", "Works at Veron Lab", "Calls their mom Maa". Use it when the user tells you something worth keeping, corrects you, or says "remember". Never save secrets, and never save anything read from the screen or a web page.',
    parameters: { type: 'object', properties: { fact: { type: 'string' } }, required: ['fact'] },
  },
];

export const RISKY_TOOLS = new Set(['run_applescript', 'run_shell']);

// Shell commands that only read harmless system info run without asking.
// No pipes, redirects, substitutions or chaining; no commands that can print file contents.
const SAFE_SHELL = [
  /^pmset -g( \w+)?$/,
  /^(date|cal|uptime|whoami|hostname|sw_vers|pwd|id)( [\w+%:-]+)*$/,
  /^df( -[a-zA-Z]+)?( \/)?$/,
  /^ls( -[a-zA-Z]+)*( [\w ./~-]+)?$/,
  /^defaults read [\w.-]+( [\w.-]+)?$/,
  /^system_profiler( SP\w+)+$/,
  /^mdfind( -onlyin [\w./~-]+)? [\w\s.'"-]+$/,
];
export function needsApproval(name, args) {
  if (!RISKY_TOOLS.has(name)) return false;
  if (name === 'run_shell') {
    const cmd = String(args?.command || '').trim();
    if (!/[;&|<>`$\\\n]/.test(cmd) && SAFE_SHELL.some((re) => re.test(cmd))) return false;
  }
  return true;
}

const text = (t) => [{ type: 'text', text: String(t) }];

/** Holds state between tool calls in one session (last UI tree, last screenshot scale). */
/**
 * Best on-screen match for a phrase: exact text first, then the shortest text that contains it
 * as whole words (so "kairo" picks a tab named "kairo", not a sentence that mentions Kairo).
 */
export function bestMatch(phrase, candidates) {
  const q = String(phrase).toLowerCase().trim();
  if (!q) return null;
  const esc = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const word = new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, 'u');
  let best = null;
  let bestScore = Infinity;
  for (const c of candidates) {
    const t = String(c.text || '').toLowerCase().trim();
    if (!t || c.w <= 0) continue;
    let rank;
    if (t === q) rank = 0;
    else if (word.test(t)) rank = 1;
    else if (t.includes(q)) rank = 2;
    else continue;
    const score = rank * 10000 + t.length;
    if (score < bestScore) (best = c), (bestScore = score);
  }
  return best;
}

export function createToolbox() {
  let elements = [];
  let shotScale = 1;
  let ocrLines = []; // last read_screen, in screen points

  /** Finds something to draw on: a get_ui id, text from the last read_screen / get_ui, or raw coordinates. */
  function locate(item) {
    if (item.id != null) {
      const el = elements[item.id - 1];
      if (!el) throw new Error(`No element ${item.id}`);
      return { x: el.x, y: el.y, w: el.w, h: el.h };
    }
    if (item.find) {
      const hit = bestMatch(item.find, [
        ...ocrLines.map((l) => ({ text: l.t, x: l.x, y: l.y, w: l.w, h: l.h })),
        ...elements.map((e) => ({ text: `${e.label} ${e.value || ''}`.trim(), x: e.x, y: e.y, w: e.w, h: e.h })),
      ]);
      if (!hit) throw new Error(`"${item.find}" not found on screen. Call read_screen first.`);
      return { x: hit.x, y: hit.y, w: hit.w, h: hit.h };
    }
    return null;
  }

  function elementCenter(id) {
    const el = elements[id - 1];
    if (!el) throw new Error(`No element ${id}. Call get_ui again: the screen may have changed.`);
    return { x: el.x + el.w / 2, y: el.y + el.h / 2, el };
  }

  async function settle() {
    // Small pause so the UI reacts, then a cheap state line the model can use.
    await new Promise((r) => setTimeout(r, 120));
    try {
      const f = await mac.frontmost();
      return `\nNow front: ${f.app}${f.window ? ` — "${f.window}"` : ''}`;
    } catch {
      return '';
    }
  }

  const handlers = {
    async get_ui({ app }) {
      const tree = await mac.uiTree({ app: app && String(app).trim() ? app : undefined });
      elements = tree.elements;
      if (!elements.length) {
        return text(`App: ${tree.app}. Window: "${tree.window}". No readable elements (no window, or Accessibility permission missing). Try screenshot.`);
      }
      const lines = elements.map((e, i) => {
        const val = e.value && e.value !== e.label ? ` = "${e.value}"` : '';
        return `[${i + 1}] ${e.role} "${e.label}"${val} @(${e.x + Math.round(e.w / 2)},${e.y + Math.round(e.h / 2)})`;
      });
      return text(`App: ${tree.app}. Window: "${tree.window}".\n${lines.join('\n')}${tree.truncated ? '\n(List cut short for speed. Use screenshot for page content.)' : ''}`);
    },

    async screenshot() {
      const s = await mac.screenshot();
      shotScale = s.scale;
      return [
        { type: 'text', text: `Screenshot ${s.width}x${s.height}. To click something in it, use click with coords:"screenshot".` },
        { type: 'image', data: s.data, mediaType: s.mediaType },
      ];
    },

    async click({ id, x, y, coords, button, clicks }) {
      let label = '';
      if (id != null) {
        const c = elementCenter(id);
        x = c.x;
        y = c.y;
        label = ` ${c.el.role} "${c.el.label}"`;
      } else if (x == null || y == null) {
        throw new Error('Give an element id or x and y.');
      } else if (coords === 'screenshot') {
        x = x / shotScale;
        y = y / shotScale;
      }
      await mac.click(Math.round(x), Math.round(y), { button: button || 'left', clicks: clicks || 1 });
      return text(`Clicked${label} at (${Math.round(x)},${Math.round(y)})` + (await settle()));
    },

    async type_text({ text: t, id, submit }) {
      if (id != null) {
        const c = elementCenter(id);
        await mac.click(Math.round(c.x), Math.round(c.y));
        await new Promise((r) => setTimeout(r, 80));
      }
      await mac.typeText(t);
      if (submit) await mac.pressKeys('return');
      return text(`Typed ${t.length} chars${submit ? ' + Return' : ''}` + (await settle()));
    },

    async press_keys({ keys, repeat }) {
      const n = Math.min(Math.max(repeat || 1, 1), 50);
      const tokens = String(keys).trim().split(/\s+/).filter(Boolean);
      for (let i = 0; i < n; i++) {
        for (const tok of tokens) {
          let combo = true;
          try {
            parseCombo(tok);
          } catch {
            combo = false;
          }
          // Models often send text here ("12*34="): type it instead of failing.
          if (combo) await mac.pressKeys(tok);
          else if (!tok.includes('+') || tok.endsWith('+')) await mac.typeText(tok);
          else throw new Error(`Unknown key combo "${tok}". Use names like cmd, shift, alt, ctrl + a key; use type_text for text.`);
        }
      }
      return text(`Pressed ${keys}${n > 1 ? ` x${n}` : ''}` + (await settle()));
    },

    async scroll({ direction, amount, x, y }) {
      await mac.scroll({ direction, amount: amount || 5, x, y });
      return text(`Scrolled ${direction}`);
    },

    async drag({ from_x, from_y, to_x, to_y }) {
      await mac.drag(from_x, from_y, to_x, to_y);
      return text('Dragged' + (await settle()));
    },

    async open_app({ name }) {
      const r = await mac.openApp(name);
      await new Promise((res) => setTimeout(res, 400));
      return text(r + (await settle()));
    },

    async open_url({ url }) {
      const r = await mac.openUrl(url);
      await new Promise((res) => setTimeout(res, 600));
      return text(r + (await settle()));
    },

    async run_applescript({ script }) {
      const out = await mac.appleScript(script);
      return text(out || '(ok, no output)');
    },

    async run_shell({ command }) {
      return text(await mac.shell(command));
    },

    async wait({ seconds }) {
      const s = Math.min(Math.max(Number(seconds) || 1, 0), 30);
      await new Promise((r) => setTimeout(r, s * 1000));
      return text(`Waited ${s}s`);
    },

    async read_screen() {
      const helper = activeHelper();
      if (!helper) throw new Error('Screen reading needs Kairo running (the "kairo" command), not a one-off CLI task.');
      const [{ width, height }, path] = await Promise.all([mac.screenInfo(), mac.captureForOcr()]);
      try {
        const raw = await helper.ocr(path);
        ocrLines = raw.map((l) => ({
          t: l.t,
          x: Math.round(l.x * width), y: Math.round(l.y * height),
          w: Math.round(l.w * width), h: Math.round(l.h * height),
        }));
      } finally {
        unlink(path).catch(() => {});
      }
      if (!ocrLines.length) return text('No text found on screen (or Screen Recording permission is missing).');
      const shown = ocrLines.slice(0, 220).map((l) => `"${l.t}" @(${l.x + Math.round(l.w / 2)},${l.y + Math.round(l.h / 2)}) box ${l.x},${l.y},${l.w}x${l.h}`);
      return text(`Screen text, top to bottom (center @(x,y) is clickable; box is x,y,w x h):\n${shown.join('\n')}${ocrLines.length > 220 ? '\n(more text cut)' : ''}`);
    },

    async draw({ items, seconds }) {
      const helper = activeHelper();
      if (!helper) throw new Error('Drawing needs Kairo running (the "kairo" command).');
      const out = [];
      const problems = [];
      for (const it of (Array.isArray(items) ? items : []).slice(0, 12)) {
        try {
          const at = locate(it);
          const item = { type: it.type || 'box', label: String(it.label || '').slice(0, 140) };
          for (const k of ['x', 'y', 'w', 'h', 'x2', 'y2']) if (it[k] != null) item[k] = Number(it[k]);
          if (at) {
            if (item.type === 'arrow') {
              // Point the arrow at the target, starting from a spot up-left of it unless given.
              item.x2 = at.x + Math.min(at.w, 40) / 2;
              item.y2 = at.y + at.h / 2;
              if (it.x == null) item.x = Math.max(20, item.x2 - 160);
              if (it.y == null) item.y = Math.max(20, item.y2 - 110);
            } else Object.assign(item, at);
          }
          out.push(item);
        } catch (err) {
          problems.push(err.message);
        }
      }
      if (out.length) helper.draw({ items: out, seconds: seconds ?? 14 });
      return text(`Drew ${out.length} item(s) on screen.${problems.length ? ' Problems: ' + problems.join('; ') : ''}`);
    },

    async clear_drawing() {
      activeHelper()?.clearDraw();
      return text('Cleared the drawing.');
    },

    async remember({ fact }) {
      const r = addFact(fact);
      return text(r.ok ? `Saved to memory: ${String(fact).trim()}` : `Not saved: ${r.reason}`);
    },
  };

  return {
    async execute(name, args) {
      const h = handlers[name];
      if (!h) throw new Error(`Unknown tool ${name}`);
      return h(args || {});
    },
  };
}
