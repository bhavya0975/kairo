#!/usr/bin/env bash
# Publishes Kairo to GitHub under your username.
# Usage: ./scripts/publish.sh <your-github-username>
set -euo pipefail

USER_NAME="${1:-}"
if [[ -z "$USER_NAME" ]]; then
  echo "Usage: ./scripts/publish.sh <your-github-username>"
  exit 1
fi
if [[ "$USER_NAME" == "your-github-username" || "$USER_NAME" == "YOUR_USERNAME" ]]; then
  echo "Replace 'your-github-username' with your real GitHub username, e.g. ./scripts/publish.sh bhavya-dev"
  exit 1
fi
if [[ ! "$USER_NAME" =~ ^[A-Za-z0-9-]+$ ]]; then
  echo "That doesn't look like a GitHub username."
  exit 1
fi

cd "$(dirname "$0")/.."

# 1. Put your username everywhere the placeholder is.
FILES=$(grep -rl "YOUR_USERNAME" --exclude-dir=.git --exclude=publish.sh . || true)
if [[ -n "$FILES" ]]; then
  echo "$FILES" | while read -r f; do sed -i '' "s/YOUR_USERNAME/$USER_NAME/g" "$f"; echo "updated $f"; done
  git add -A
  git commit -m "chore: point links to github.com/$USER_NAME/kairo"
fi

# 2. Safety check: never publish API keys.
if git grep -nE "gsk_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}" >/dev/null; then
  echo "Found something that looks like an API key in the repo. Remove it before publishing."
  exit 1
fi

# 3. Create the public repo (GitHub CLI) or use one you made on github.com.
REMOTE="https://github.com/$USER_NAME/kairo.git"
if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  gh repo create "$USER_NAME/kairo" --public \
    --description "Talk to your Mac. It does the rest. Open-source voice control for macOS: hold Fn, speak, done. Your keys, free with Groq." \
    --source . --remote origin --push
  gh repo edit "$USER_NAME/kairo" --homepage "https://$USER_NAME.github.io/kairo" \
    --add-topic macos --add-topic voice --add-topic ai-agent --add-topic computer-use \
    --add-topic open-source --add-topic groq --add-topic whisper --add-topic automation
  gh api -X POST "repos/$USER_NAME/kairo/pages" -f "source[branch]=main" -f "source[path]=/docs" >/dev/null 2>&1 || true
else
  echo "GitHub CLI not signed in. Create an EMPTY public repo named 'kairo' at https://github.com/new, then press Enter."
  read -r
  git remote remove origin 2>/dev/null || true
  git remote add origin "$REMOTE"
  git push -u origin main
fi

echo
echo "Published: https://github.com/$USER_NAME/kairo"
echo "Next on GitHub: Settings > Social preview > upload assets/social-preview.png"
echo "               Settings > Pages > Source: main /docs (if not already on)"
echo "               Settings > Security > enable Private vulnerability reporting"
