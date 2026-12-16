// Everything Kairo does to the Mac lives here.
// Strategy for speed: read the Accessibility tree (text, cheap, exact coordinates)
// and only fall back to screenshots when the tree is not enough.
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runJxa, runAppleScript, run } from './jxa.js';
import { parseCombo } from './keys.js';

const MAX_SHOT_WIDTH = 1280; // keeps screenshots cheap and inside model limits

export async function screenInfo() {
  return runJxa(`
    ObjC.import('AppKit');
    const f = $.NSScreen.mainScreen.frame;
    return { width: f.size.width, height: f.size.height };
  `);
}

/** True when the app running Kairo (your terminal) has Accessibility permission. */
export async function accessibilityTrusted() {
  return runJxa(`ObjC.import('ApplicationServices'); return $.AXIsProcessTrusted();`);
}

export async function frontmost() {
  return runJxa(`
    const se = Application('System Events');
    const p = se.processes.whose({ frontmost: true })[0];
    let title = '';
    try {
      for (const w of p.windows()) {
        let main = false;
        try { main = w.attributes.byName('AXMain').value(); } catch (e) {}
        if (main) { title = w.name() || ''; break; }
      }
    } catch (e) {}
    return { app: p.name(), window: title };
  `);
}

/**
 * Reads the UI elements of the front window of an app (frontmost by default).
 * Returns { app, window, elements: [{ id, role, label, x, y, w, h }] }.
 */
export async function uiTree({ app, maxNodes = 220, maxDepth = 12, budgetMs = 2500 } = {}) {
  return runJxa(
    `
    const se = Application('System Events');
    const proc = args.app ? se.processes.byName(args.app) : se.processes.whose({ frontmost: true })[0];
    const appName = proc.name();
    const out = [];
    const INTERESTING = /Button|TextField|TextArea|CheckBox|RadioButton|PopUp|MenuButton|ComboBox|Link|Tab|Slider|Cell|Row|MenuItem|SearchField|Incrementor|DisclosureTriangle|StaticText|Image|Heading/;
    function batch(coll, key) { try { return coll[key]() || []; } catch (e) { return []; } }
    const started = Date.now();
    let truncated = false;
    function walk(spec, depth) {
      if (depth > args.maxDepth || out.length >= args.maxNodes) return;
      if (Date.now() - started > args.budgetMs) { truncated = true; return; }
      const coll = spec.uiElements;
      const roles = batch(coll, 'role');
      if (!roles.length) return;
      const names = batch(coll, 'name'), titles = batch(coll, 'title'), descs = batch(coll, 'description');
      const pos = batch(coll, 'position'), sizes = batch(coll, 'size');
      let vals = batch(coll, 'value');
      for (let i = 0; i < roles.length && out.length < args.maxNodes; i++) {
        const role = String(roles[i] || '').replace(/^AX/, '');
        let v = vals[i];
        v = (typeof v === 'string' || typeof v === 'number') ? String(v) : '';
        const label = [names[i], titles[i], descs[i]].filter((s) => s && typeof s === 'string').filter((s, k, a) => a.indexOf(s) === k).join(' | ');
        const p = pos[i], s = sizes[i];
        const visible = p && s && s[0] > 1 && s[1] > 1;
        if (visible && (label || v) && INTERESTING.test(role)) {
          out.push({ role, label: label.slice(0, 80), value: v.slice(0, 80), x: Math.round(p[0]), y: Math.round(p[1]), w: Math.round(s[0]), h: Math.round(s[1]) });
        } else if (visible && /TextField|TextArea|SearchField|ComboBox/.test(role)) {
          out.push({ role, label: '(empty)', value: v.slice(0, 80), x: Math.round(p[0]), y: Math.round(p[1]), w: Math.round(s[0]), h: Math.round(s[1]) });
        }
        walk(coll[i], depth + 1);
      }
    }
    let windowTitle = '';
    try {
      // Apps like Chrome keep invisible helper windows at index 0: pick the main standard window.
      const wins = proc.windows();
      let win = null;
      for (const w of wins) { try { if (w.attributes.byName('AXMain').value()) { win = w; break; } } catch (e) {} }
      if (!win) for (const w of wins) { try { if (w.subrole() === 'AXStandardWindow') { win = w; break; } } catch (e) {} }
      if (!win && wins.length) win = wins[0];
      if (win) { windowTitle = win.name() || ''; walk(win, 0); }
    } catch (e) {}
    return { app: appName, window: windowTitle, elements: out, truncated: truncated || out.length >= args.maxNodes };
  `,
    { app, maxNodes, maxDepth, budgetMs },
    { timeout: 25000 }
  );
}

/** Takes a JPEG screenshot, scaled to screen points (capped at MAX_SHOT_WIDTH). */
export async function screenshot() {
  const { width, height } = await screenInfo();
  const outW = Math.min(Math.round(width), MAX_SHOT_WIDTH);
  const scale = outW / width; // image px per screen point
  const path = join(tmpdir(), `kairo-shot-${process.pid}-${Date.now()}.jpg`);
  try {
    await run('screencapture', ['-x', '-C', '-t', 'jpg', path]);
    await run('sips', ['--resampleWidth', String(outW), '-s', 'formatOptions', '70', path]);
    const data = (await readFile(path)).toString('base64');
    return { data, mediaType: 'image/jpeg', width: outW, height: Math.round(height * scale), scale };
  } finally {
    unlink(path).catch(() => {});
  }
}

/** Full-resolution capture of the main display (for on-device OCR). Caller deletes the file. */
export async function captureForOcr() {
  const path = join(tmpdir(), `kairo-ocr-${process.pid}-${Date.now()}.png`);
  await run('screencapture', ['-x', '-m', '-t', 'png', path]);
  return path;
}

/** What the user is looking at right now: front app, window, and any selected text. */
export async function liveContext() {
  return runJxa(`
    const se = Application('System Events');
    const p = se.processes.whose({ frontmost: true })[0];
    let app = '', win = '', sel = '';
    try { app = p.name(); } catch (e) {}
    try {
      for (const w of p.windows()) {
        let main = false;
        try { main = w.attributes.byName('AXMain').value(); } catch (e) {}
        if (main) { win = w.name() || ''; break; }
      }
    } catch (e) {}
    try {
      const f = p.attributes.byName('AXFocusedUIElement').value();
      sel = f.attributes.byName('AXSelectedText').value() || '';
    } catch (e) {}
    return { app, window: win, selection: String(sel).slice(0, 2000) };
  `).catch(() => ({ app: '', window: '', selection: '' }));
}

const MOUSE = `
  ObjC.import('CoreGraphics');
  function post(type, x, y, button, clicks) {
    const e = $.CGEventCreateMouseEvent(null, type, $.CGPointMake(x, y), button);
    if (clicks) $.CGEventSetIntegerValueField(e, 1, clicks);
    $.CGEventPost(0, e);
  }
`;

export async function click(x, y, { button = 'left', clicks = 1 } = {}) {
  return runJxa(
    MOUSE +
      `
    const right = args.button === 'right';
    const down = right ? 3 : 1, up = right ? 4 : 2, btn = right ? 1 : 0;
    post(5, args.x, args.y, 0, 0);
    delay(0.03);
    for (let n = 1; n <= args.clicks; n++) {
      post(down, args.x, args.y, btn, n);
      post(up, args.x, args.y, btn, n);
    }
    return true;
  `,
    { x, y, button, clicks }
  );
}

export async function moveMouse(x, y) {
  return runJxa(MOUSE + `post(5, args.x, args.y, 0, 0); return true;`, { x, y });
}

export async function drag(fromX, fromY, toX, toY) {
  return runJxa(
    MOUSE +
      `
    post(5, args.fx, args.fy, 0, 0); delay(0.05);
    post(1, args.fx, args.fy, 0, 1); delay(0.05);
    const steps = 12;
    for (let i = 1; i <= steps; i++) {
      post(6, args.fx + (args.tx - args.fx) * i / steps, args.fy + (args.ty - args.fy) * i / steps, 0, 0);
      delay(0.015);
    }
    post(2, args.tx, args.ty, 0, 1);
    return true;
  `,
    { fx: fromX, fy: fromY, tx: toX, ty: toY }
  );
}

export async function scroll({ direction = 'down', amount = 5, x, y } = {}) {
  const dy = direction === 'up' ? amount : direction === 'down' ? -amount : 0;
  const dx = direction === 'left' ? amount : direction === 'right' ? -amount : 0;
  return runJxa(
    MOUSE +
      `
    if (args.x != null && args.y != null) { post(5, args.x, args.y, 0, 0); delay(0.03); }
    const e = $.CGEventCreateScrollWheelEvent2(null, 1, 2, args.dy, args.dx, 0);
    $.CGEventPost(0, e);
    return true;
  `,
    { dx, dy, x, y }
  );
}

export async function pressKeys(combo) {
  const { key, code, modifiers } = parseCombo(combo);
  return runJxa(
    `
    const se = Application('System Events');
    const opts = args.modifiers.length ? { using: args.modifiers } : {};
    if (args.code !== null) se.keyCode(args.code, opts); else se.keystroke(args.key, opts);
    return true;
  `,
    { key, code, modifiers }
  );
}

/** Types text. Short ASCII is typed; long or non-ASCII text is pasted (much faster). */
export async function typeText(text) {
  const usePaste = text.length > 40 || /[^\x20-\x7E]/.test(text);
  if (!usePaste) {
    return runJxa(`Application('System Events').keystroke(args.text); return true;`, { text });
  }
  return runJxa(
    `
    const app = Application.currentApplication();
    app.includeStandardAdditions = true;
    let prev = null;
    try { prev = app.theClipboard(); } catch (e) {}
    app.setTheClipboard(args.text);
    delay(0.05);
    Application('System Events').keystroke('v', { using: 'command down' });
    delay(0.25);
    if (typeof prev === 'string') { try { app.setTheClipboard(prev); } catch (e) {} }
    return true;
  `,
    { text }
  );
}

export async function openApp(name) {
  await run('open', ['-a', name]);
  return `Opened ${name}`;
}

export async function openUrl(url) {
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url;
  await run('open', [url]);
  return `Opened ${url}`;
}

export async function appleScript(script) {
  return runAppleScript(script);
}

export async function shell(command) {
  return new Promise((resolve) => {
    import('node:child_process').then(({ exec }) => {
      exec(command, { timeout: 60000, maxBuffer: 5 * 1024 * 1024, shell: '/bin/zsh' }, (err, stdout, stderr) => {
        const out = (stdout || '') + (stderr ? `\n[stderr]\n${stderr}` : '');
        resolve((err && !out ? `Error: ${err.message}` : out).slice(0, 8000) || '(no output)');
      });
    });
  });
}
