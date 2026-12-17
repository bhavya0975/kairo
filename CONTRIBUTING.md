# Contributing to Kairo

Thanks for helping. Kairo is small on purpose, so keep it that way.

## Ground rules

- **No runtime dependencies.** Use Node built-ins and macOS tools. If you really need a package, open an issue first.
- **Plain JavaScript (ESM).** There's no build step: `node bin/kairo.js` must just work.
- **Safety stays on by default.** Anything that runs code must ask the user first.

## Dev loop

```bash
node bin/kairo.js doctor
node bin/kairo.js              # web UI
node bin/kairo.js "open Notes" # CLI
npm test                       # unit tests (no Mac control, no API calls)
```

## Secrets

Never commit API keys. Kairo stores keys in the macOS Keychain, and `.env` is git-ignored.

## License

Kairo is AGPL-3.0. By contributing, you agree your work is released under the same license.

## Reporting security issues

Don't open a public issue. See [SECURITY.md](SECURITY.md).
