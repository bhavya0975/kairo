# Security

Kairo controls a real computer, so security reports matter a lot.

## Reporting

Please **don't open a public issue** for a vulnerability. Use GitHub's private reporting: **Security → Report a vulnerability** on this repository.

Include what you found, how to reproduce it, and what an attacker could do. You'll get a reply within a few days.

## In scope

- Anything that lets a website, document or other app make Kairo act without the user asking. That includes the local server at `127.0.0.1:4747`, its token, and prompt injection that bypasses the approval step.
- Leaking API keys from the Keychain, logs or files.
- Running commands without approval while `KAIRO_CONFIRM` is on.

## How Kairo protects you

- The web server binds only to `127.0.0.1`, checks the `Host` header, and needs a random token on every launch.
- API keys live in the macOS Keychain (service `dev.kairo`) and are passed to `security` on stdin, never as command-line arguments.
- Shell commands and AppleScript need approval, except a short list of read-only commands (`src/tools.js`).
- Voice recordings are temporary files, deleted after transcription.
