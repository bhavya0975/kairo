# Contributing to Kairo

Thanks for helping. Kairo is small on purpose, so keep it that way.

## Ground rules

- **No runtime dependencies.** Use Node built-ins and macOS tools. If you really need a package, open an issue first.
- **Plain JavaScript (ESM).** There's no build step: `node bin/kairo.js` must just work.
- **Safety stays on by default.** Anything that runs code or acts outside the UI must go through the confirm flow (`RISKY_TOOLS` in `src/tools.js`).

## Dev loop

```bash
node bin/kairo.js doctor
node bin/kairo.js              # web UI
node bin/kairo.js "open Notes" # CLI
npm test                       # unit tests (no Mac control, no API calls)
```

## Good first issues

- Add a provider adapter in `src/providers/` (it must return `{ text, toolCalls }`).
- Add a tool in `src/tools.js`: add a schema to `TOOLS` and a handler in `createToolbox`.
- Speed up the `uiTree` walk in `src/mac/computer.js`.

## Secrets

Never commit API keys. Kairo stores keys in the macOS Keychain, and `.env` is git-ignored. If you add a provider, read its key with `getSecret()` from `src/secrets.js`.

## License

Kairo is AGPL-3.0. By contributing, you agree your work is released under the same license.

## Reporting security issues

Don't open a public issue. See [SECURITY.md](SECURITY.md).
