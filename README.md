<img src="assets/social-preview.png" alt="Kairo: talk to your Mac. It does the rest." width="100%" />

<br />

**Kairo** is open-source voice control for macOS.
Double-tap Control, say what you want. Your Mac does it.

Same idea as OpenAI's Skydive, without the subscription. You bring your own key, and it's **free with Groq**.

<br />

```
⌃ ⌃  →  "open Notes and write a packing list for Goa"  →  done.
```

<br />

## Why it exists

Computers should listen. Big tech is shipping that behind a monthly plan.

I think it belongs to everyone, so I built it in the open. Read every line, run it on your machine, fork it, make it better.

— Bhavya

<br />

## What you get

**One key.** Double-tap **Control** and talk, hands-free. Or hold Control and let go. Press again to stop. No clash with the emoji picker, and Control shortcuts (⌃C, ⌃-click) still work.

**It knows you.** A 30-second onboarding tells Kairo your name, what you do and the apps you use. It also learns as you talk (*"remember I prefer Arc"*). Everything stays in `~/.kairo/memory.json`, and you can see, edit or wipe it from the brain icon.

**Made to share.** Every finished task has a *Share this* button: *"I told my Mac '…' and Kairo did it in 4s."*

**Hey Kairo.** Turn on always-listening and just say *"Hey Kairo, open Notes and…"*. Apple's on-device speech listens for the name. Nothing leaves your Mac until you say "Kairo", and then only the words after it go out. *"Kairo, stop"* interrupts a task. You can switch it on in the onboarding or with the toggle under the input.

**Always there.** A tiny glass pill sits at the bottom of your screen, like Wispr Flow. Click it to talk. It springs open into a bubble with a liquid orb that moves with your voice, then shows each step: *Opening Safari*, *Typing*, *Done*.

**It sees your screen.** Every request carries what you're looking at: the front app, the window and any text you selected. So *"summarize this"* or *"reply to this nicely"* just works. When it needs more, Kairo reads the whole screen with Apple's on-device text recognition. That works for any app, web page, PDF or video frame, even with text-only models, and nothing leaves your Mac for it.

**It draws on your screen.** Ask *"where's the export button?"* or *"how do I turn on Focus?"* and Kairo draws on your screen: boxes, circles, arrows, marker highlights and little numbered notes that draw themselves, then fade away.

**A real conversation.** After it answers out loud, the pill says *Anything else?* and keeps listening for a few seconds, so you can just keep talking. Stay quiet and it goes back to sleep.

**It talks back.** Answers are spoken by [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M), a free open-source voice model that runs on your Mac. No key, nothing leaves your machine.

**Speed.** Kairo reads the screen's buttons and fields as text instead of screenshotting every click, and it takes shortcuts whenever it can.

**Your keys, your Mac.** Claude, OpenAI, Groq, OpenRouter, or fully local with Ollama. Keys live in your **macOS Keychain**, never in a file.

**Safe by default.** It asks before running scripts, ignores instructions hidden in web pages, and only listens on `127.0.0.1`.

**Zero dependencies.** Plain Node.js and macOS built-ins. Nothing to `npm install`. (The Kokoro voice downloads itself into `~/.kairo/tts` the first time Kairo speaks, about 500 MB. Until then the macOS voice answers.)

<br />

## Start in one minute

You need a Mac and Node.js 18+.

**1. Get a free key** at [console.groq.com/keys](https://console.groq.com/keys). No card needed.

**2. Install**

```bash
git clone https://github.com/bhavya0975/kairo.git
cd kairo
npm link
kairo setup
```

**3. Allow three permissions** for your terminal app (Terminal, iTerm, VS Code, Warp…) in System Settings → Privacy & Security:

| Permission | Why |
|---|---|
| Accessibility | Read the screen, click, type, watch the Control key |
| Screen Recording | Screenshots, when text isn't enough |
| Microphone | Your voice. macOS asks the first time |
| Speech Recognition | Only for "Hey Kairo" (on-device). macOS asks when you turn it on |

Restart the terminal afterwards.

**4. Go**

```bash
kairo doctor   # checks everything above
kairo          # starts Kairo
```

The first time, Kairo asks a few questions about you. Then double-tap **Control** and say *"turn on dark mode"*.

<br />

## How to use it

| Do this | What happens |
|---|---|
| **"Hey Kairo, …"** | With Hey Kairo on: just say it |
| **Double-tap Control**, talk | Hands-free. It runs when you go quiet |
| **Click the pill** | Same as the double-tap |
| **Hold Control**, talk, let go | Push-to-talk |
| **Press Control** while it works | Stops the task (and any speech) |
| Control + another key or a click | Ignored, so your shortcuts still work |
| *"Remember …"* | Kairo saves it to memory |
| *"What's this?"* / *"Where is …?"* | Reads the screen and draws on it to show you |
| Keep talking after an answer | Follow-up, same conversation |
| `kairo "…"` in a terminal | Runs a typed task |
| `http://127.0.0.1:4747` | Web app: type, watch each step, change settings, quit |

Things to try:

- *"Open Safari and search flights from Mumbai to Dubai next Friday"*
- *"Make a note called Ideas with three startup ideas"*
- *"Set volume to 30 percent and turn on dark mode"*
- *"What's in my Downloads folder?"*

<br />

## Pick your brain

| Provider | Cost | Notes |
|---|---|---|
| **Groq** | Free tier | Fastest. One key covers voice and the agent. Text-only by default |
| **Anthropic** | Paid | Best results. `claude-sonnet-5-5` |
| **OpenAI** | Paid | `gpt-5` |
| **OpenRouter** | Paid | Any model, one key |
| **Ollama** | Free, offline | Runs on your Mac. Needs a model that supports tools |

Voice always uses Groq's free Whisper when a Groq key exists, whatever brain you pick.

<br />

## Settings

Change them in `kairo setup`, in the web app, or with environment variables (a `.env` file works too, see [`.env.example`](.env.example)).

| Variable | What it does |
|---|---|
| `KAIRO_PROVIDER` | `groq` · `anthropic` · `openai` · `openrouter` · `ollama` · `custom` |
| `KAIRO_MODEL` | Override the model |
| `GROQ_API_KEY` · `ANTHROPIC_API_KEY` · `OPENAI_API_KEY` · `OPENROUTER_API_KEY` | Keys from the environment instead of the Keychain |
| `KAIRO_HOTKEY` | `control` (default) · `option` · `command` · `fn` · `right_option` · `ctrl+alt+k` · `off` |
| `KAIRO_TAPS` | Taps that start talking: `2` (default; `3` for fn) |
| `KAIRO_PILL` | `on` (default) · `off` hides the pill when Kairo is idle |
| `KAIRO_WAKE` | `true`: always listen for "Hey Kairo" (on-device). Default off, opt-in |
| `KAIRO_CONVERSE` | `true` (default): listen for a follow-up after a spoken answer · `false` |
| `KAIRO_SPEAK` | `kokoro` (default, open source, local) · `say` (macOS voice) · `off` |
| `KAIRO_TTS_VOICE` | Kokoro voice: `af_heart` (default), `af_bella`, `am_michael`, `bf_emma`, `bm_george`… |
| `KAIRO_STT_LANGUAGE` | Language hint for Whisper, e.g. `en`, `hi` |
| `KAIRO_VISION` | `true` / `false`: allow screenshots |
| `KAIRO_CONFIRM` | `false` to stop asking before scripts. Not recommended |
| `KAIRO_MAX_STEPS` | Max actions per task. Default 40 |

<br />

## Where your secrets live

- **API keys:** macOS Keychain, service `dev.kairo`. Open *Keychain Access* and search `dev.kairo` to see or delete them, or run `kairo forget`.
- **Settings:** `~/.kairo/config.json`. It never contains keys.
- **Voice:** recorded to a temporary file, sent to your speech provider, then deleted.
- **This repo:** `.env` is git-ignored. Never commit keys.

<br />

## How it works

```
 ⌃ ⌃ ───► Swift helper ─► mic ─► Whisper (Groq) ─► text
                                                    │
                                                    ▼
                         agent loop ◄──► your model (your key)
                             │                      │
                             ▼                      ▼ answer
     macOS: Accessibility tree · mouse & keys    Kokoro (local) ─► speaker
            AppleScript · screenshots
```

| Path | Role |
|---|---|
| `src/agent.js` | The loop: ask the model, run its tools, repeat |
| `src/tools.js` | What the model can do: `get_ui`, `click`, `type_text`, `press_keys`, `open_app`… |
| `src/mac/computer.js` | Every interaction with the Mac |
| `src/mac/helper.swift` | Voice key, microphone, the pill. Compiled once with `swiftc` |
| `src/memory.js` | What Kairo knows about you (local only) |
| `src/tts.js` | Spoken answers with Kokoro |
| `src/stt.js` | Speech-to-text |
| `src/secrets.js` | Keychain storage |
| `src/server.js` | Local web app and voice flow |
| `web/` | The web app |

<br />

## Safety

Kairo controls your real computer. Treat it that way.

- It asks before running AppleScript or shell commands. Read-only commands like `ls` or `date` skip the question.
- It's told never to buy things, send messages, delete files or type passwords unless you asked for exactly that.
- Web pages can try to trick AI agents (prompt injection). Kairo is told to ignore them, but no model is perfect. Don't leave it unattended on sensitive accounts.
- Press **Control**, **Esc** or **Stop** at any time.
- Memory never keeps passwords, keys or card numbers, and nothing read from the screen.

Found a security issue? See [SECURITY.md](SECURITY.md).

<br />

## Roadmap

- [ ] Signed menu-bar app (no terminal needed)
- [ ] Offline voice (whisper.cpp / Apple Speech)
- [ ] Windows and Linux
- [ ] Saved skills: reusable recipes

Pull requests welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

<br />

## License

[AGPL-3.0](LICENSE). Free to use, study, change and share. If you ship a modified Kairo, including as a hosted service, you share your source too. That keeps it open for everyone.

<br />

<sub>BHAVYA VAGHANI &nbsp;/&nbsp; VERON LAB</sub>
