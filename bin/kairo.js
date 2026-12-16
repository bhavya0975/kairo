#!/usr/bin/env node
// kairo            start the web UI (voice + text) and open it
// kairo "task"     run one task from the terminal
// kairo setup      pick a provider and save your API key
// kairo doctor     check macOS permissions and config
import { createInterface } from 'node:readline/promises';
import { stdin, stdout, exit, argv, platform } from 'node:process';
import { execFile } from 'node:child_process';

if (platform !== 'darwin') {
  console.error('Kairo controls macOS and only runs on a Mac.');
  exit(1);
}

const [major] = process.versions.node.split('.').map(Number);
if (major < 18) {
  console.error('Kairo needs Node.js 18 or newer.');
  exit(1);
}

const { loadConfig, saveConfig, CONFIG_FILE } = await import('../src/config.js');
const { PROVIDERS } = await import('../src/providers/index.js');

const c = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
};

const args = argv.slice(2);
const cmd = args[0];

if (cmd === '-h' || cmd === '--help' || cmd === 'help') {
  console.log(`${c.bold('Kairo')} — open-source AI that controls your Mac.

  kairo                 Start the web UI (talk or type) at http://127.0.0.1:4747
  kairo "<task>"        Run one task from the terminal
  kairo setup           Choose a provider and save your API key
  kairo doctor          Check permissions and config
  kairo forget          Delete every API key Kairo saved in your Keychain
  kairo --no-open       Start the web UI without opening a browser

While Kairo runs, double-tap Control anywhere (or click the pill) and talk.
Or hold Control and release to run. Voice uses Groq's free Whisper.
KAIRO_HOTKEY: control (default), option, command, fn, right_option, ctrl+alt+k…, or "off". KAIRO_TAPS: 2 (default) or 3.

Config: env vars, ./.env, or ${CONFIG_FILE}`);
  exit(0);
}

if (cmd === 'setup') await setup();
else if (cmd === 'forget') await forget();
else if (cmd === 'doctor') await doctor();
else if (!cmd || cmd === '--no-open' || cmd === 'ui') await ui(!args.includes('--no-open'));
else await runTask(args.join(' '));

async function setup() {
  const rl = createInterface({ input: stdin, output: stdout });
  const ids = Object.keys(PROVIDERS);
  console.log(c.bold('\nPick a provider:'));
  ids.forEach((id, i) => console.log(`  ${i + 1}. ${PROVIDERS[id].label}`));
  const pick = ids[Number(await rl.question('\nNumber [1]: ')) - 1] || ids[0];
  const p = PROVIDERS[pick];
  const model = (await rl.question(`Model [${p.defaultModel || 'required'}]: `)).trim() || p.defaultModel;
  let baseUrl = '';
  if (pick === 'custom') baseUrl = (await rl.question('Base URL (e.g. http://localhost:1234/v1): ')).trim();
  const key = p.needsKey || pick === 'custom' ? (await rl.question(`API key${p.needsKey ? '' : ' (optional)'}: `)).trim() : '';
  const voiceKey = pick === 'groq' ? '' : (await rl.question('Free Groq key for voice, from console.groq.com (optional, Enter to skip): ')).trim();
  rl.close();
  const keys = {};
  if (key) keys[pick] = key;
  if (voiceKey) keys.groq = voiceKey;
  saveConfig({ provider: pick, model, baseUrl, keys });
  console.log(c.green(`\nSettings saved to ${CONFIG_FILE}. Keys saved to your macOS Keychain (search "dev.kairo" in Keychain Access).`));
  console.log(`Next: run ${c.cyan('kairo doctor')}, then ${c.cyan('kairo')}.`);
}

async function forget() {
  const { deleteSecret, hasSecret } = await import('../src/secrets.js');
  const removed = [];
  for (const id of [...Object.keys(PROVIDERS), 'groq', 'openai']) {
    if (hasSecret(id)) {
      deleteSecret(id);
      removed.push(id);
    }
  }
  console.log(removed.length ? c.green(`Deleted keys from Keychain: ${[...new Set(removed)].join(', ')}`) : 'No Kairo keys in the Keychain.');
}

async function doctor() {
  const mac = await import('../src/mac/computer.js');
  const cfg = loadConfig();
  let ok = true;
  const line = (pass, label, hint) => {
    if (!pass) ok = false;
    console.log(`${pass ? c.green('✔') : c.red('✘')} ${label}${!pass && hint ? `\n    ${c.dim(hint)}` : ''}`);
  };
  console.log(c.bold('\nKairo doctor\n'));
  line(true, `Node ${process.versions.node}`);
  line(Boolean(PROVIDERS[cfg.provider]), `Provider: ${cfg.provider} / model: ${cfg.model || '(none)'}`);
  line(!PROVIDERS[cfg.provider]?.needsKey || Boolean(cfg.apiKey), 'API key present', 'Run "kairo setup" or set ANTHROPIC_API_KEY / OPENAI_API_KEY.');

  let axOk = false;
  try {
    axOk = (await mac.accessibilityTrusted()) === true;
  } catch {}
  line(axOk, 'Accessibility permission (read UI, click, type)', 'System Settings > Privacy & Security > Accessibility: turn on your terminal app (Terminal, iTerm, VS Code...). Restart the terminal.');

  let srOk = false;
  try {
    await mac.screenshot();
    srOk = true;
  } catch {}
  line(srOk, 'Screen Recording permission (screenshots)', 'System Settings > Privacy & Security > Screen & System Audio Recording: turn on your terminal app. Restart the terminal.');

  const helperMod = await import('../src/mac/helper.js');
  if (/^(fn|globe)$/i.test(cfg.hotkey)) {
    const conflict = await helperMod.globeKeyConflict();
    line(!conflict, 'Fn (🌐) key free for push-to-talk', conflict ? `It's set to "${conflict}". System Settings > Keyboard > "Press 🌐 key to" > Do Nothing.` : '');
  }
  {
    const { kokoroInstalled } = await import('../src/tts.js');
    const k = kokoroInstalled();
    line(cfg.speak !== 'kokoro' || k, `Spoken answers: ${cfg.speak}${cfg.speak === 'kokoro' ? (k ? ' (installed)' : ' (downloads the first time Kairo speaks)') : ''}`, 'Nothing to do: Kairo installs Kokoro by itself. Or set KAIRO_SPEAK=say.');
  }
  line(Boolean(cfg.stt), `Voice (speech-to-text): ${cfg.stt ? cfg.stt.provider + ' Whisper' : 'off'}`, 'Add a free Groq key (console.groq.com/keys): "kairo setup" or GROQ_API_KEY.');

  console.log(ok ? c.green('\nAll good. Run "kairo".\n') : c.yellow('\nFix the items above, then run "kairo doctor" again.\n'));
  exit(ok ? 0 : 1);
}

async function ui(open) {
  const { startServer } = await import('../src/server.js');
  let started;
  try {
    started = await startServer();
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      console.error(c.red(`Port ${loadConfig().port} is busy. Is Kairo already running? Set KAIRO_PORT to use another port.`));
      exit(1);
    }
    throw err;
  }
  console.log(`\n${c.bold('Kairo')} is running at ${c.cyan(started.url)}`);
  const hk = started.hotkeyStatus;
  const solo = hk.combo && !hk.combo.includes('+');
  if (hk.active && hk.voice && solo) console.log(`Voice: ${c.bold(hk.shortcut)} or click the pill at the bottom of your screen, then talk. Or hold ${hk.combo} and release to run. Press it while Kairo works to stop.`);
  else if (hk.active && hk.voice) console.log(`Voice: press ${c.cyan(hk.combo)} anywhere and talk. It stops when you go quiet.`);
  else if (hk.active) console.log(`Shortcut: press ${c.cyan(hk.combo)} anywhere to type a task. Add a free Groq key (GROQ_API_KEY) to talk instead.`);
  else if (hk.error) console.log(c.yellow(`Shortcut ${hk.combo} is off: ${hk.error}`));
  if (hk.warning) console.log(c.yellow(hk.warning));
  console.log(c.dim('Press Ctrl+C to quit.\n'));
  if (open) execFile('open', [started.url]);
}

async function runTask(task) {
  const { Agent } = await import('../src/agent.js');
  const cfg = loadConfig();
  const confirm = async (call) => {
    const what = call.name === 'run_shell' ? call.args.command : call.args.script;
    if (!stdin.isTTY) {
      // No one can answer (script or pipe): deny safely instead of hanging.
      console.log(c.yellow(`\nDenied ${call.name} (no terminal to ask; set KAIRO_CONFIRM=false to allow):\n`) + what);
      return false;
    }
    const rl = createInterface({ input: stdin, output: stdout });
    console.log(c.yellow(`\nKairo wants to run ${call.name}:\n`) + what);
    const a = (await rl.question(c.yellow('Allow? [y/N] '))).trim().toLowerCase();
    rl.close();
    return a === 'y' || a === 'yes';
  };
  const agent = new Agent(cfg, confirm);
  agent.on('assistant', ({ text, final }) => !final && console.log(c.dim(text)));
  agent.on('tool', ({ name, args }) => console.log(`${c.cyan('›')} ${name} ${c.dim(short(args))}`));
  agent.on('tool_result', ({ isError, text }) => isError && console.log(c.red(`  ${text}`)));
  agent.on('done', ({ text, steps, seconds }) => console.log(`\n${text}\n${c.dim(`${steps} steps, ${seconds}s`)}`));
  process.on('SIGINT', () => {
    console.log(c.yellow('\nStopping...'));
    agent.stop();
    setTimeout(() => exit(130), 300);
  });
  console.log(c.dim(`${cfg.provider} / ${cfg.model}`));
  try {
    await agent.run(task);
    exit(0);
  } catch (err) {
    console.error(c.red(err.message));
    exit(1);
  }
}

function short(o) {
  const s = JSON.stringify(o);
  return s.length > 120 ? s.slice(0, 117) + '...' : s;
}
