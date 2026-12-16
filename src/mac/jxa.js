// Runs JavaScript for Automation (JXA) scripts through osascript.
// Arguments are passed as one JSON string so nothing needs escaping.
import { execFile } from 'node:child_process';

export function runJxa(script, args = {}, { timeout = 20000 } = {}) {
  const wrapped = `function run(argv) {
    const args = JSON.parse(argv[0] || '{}');
    const result = (function (args) { ${script} })(args);
    return JSON.stringify(result === undefined ? null : result);
  }`;
  return new Promise((resolve, reject) => {
    execFile(
      'osascript',
      ['-l', 'JavaScript', '-e', wrapped, JSON.stringify(args)],
      { timeout, maxBuffer: 20 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || err.message || '').trim();
          return reject(new Error(cleanError(msg)));
        }
        const out = stdout.trim();
        try {
          resolve(out ? JSON.parse(out) : null);
        } catch {
          resolve(out);
        }
      }
    );
  });
}

export function runAppleScript(script, { timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('osascript', ['-e', script], { timeout, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(cleanError((stderr || err.message).trim())));
      resolve(stdout.trim());
    });
  });
}

export function run(cmd, args, { timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve(stdout);
    });
  });
}

function cleanError(msg) {
  if (/not allowed assistive access|-1719|-25211/i.test(msg)) {
    return 'macOS blocked UI access. Grant Accessibility permission to your terminal (System Settings > Privacy & Security > Accessibility), then restart it. ' + msg;
  }
  return msg.replace(/^execution error: /, '');
}
