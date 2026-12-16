// API keys live in the macOS Keychain, never in a config file.
// Each provider's key is a generic password: service "dev.kairo", account "<provider>".
// Keys are passed to `security` on stdin, so they never appear in the process list.
import { execFileSync, spawnSync } from 'node:child_process';

const SERVICE = 'dev.kairo';
const SAFE_KEY = /^[A-Za-z0-9_\-.:]{8,400}$/;
const SAFE_NAME = /^[a-z0-9_-]{1,40}$/;

export function getSecret(name) {
  if (!SAFE_NAME.test(name)) return null;
  try {
    const out = execFileSync('security', ['find-generic-password', '-s', SERVICE, '-a', name, '-w'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    });
    return out.toString().trim() || null;
  } catch {
    return null;
  }
}

export function setSecret(name, value) {
  if (!SAFE_NAME.test(name)) throw new Error(`Bad secret name "${name}"`);
  const key = String(value).trim();
  if (!SAFE_KEY.test(key)) throw new Error('That API key has unexpected characters or length. Paste just the key.');
  const r = spawnSync('security', ['-i'], {
    input: `add-generic-password -U -s ${SERVICE} -a ${name} -l "Kairo ${name} API key" -w "${key}"\n`,
    timeout: 5000,
  });
  if (r.status !== 0 || getSecret(name) !== key) throw new Error('Could not save the key to the macOS Keychain.');
}

export function deleteSecret(name) {
  if (!SAFE_NAME.test(name)) return;
  spawnSync('security', ['delete-generic-password', '-s', SERVICE, '-a', name], { stdio: 'ignore', timeout: 5000 });
}

export function hasSecret(name) {
  return getSecret(name) !== null;
}
