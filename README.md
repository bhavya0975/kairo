<img src="assets/social-preview.png" alt="Kairo: talk to your Mac. It does the rest." width="100%" />

<br />

**Kairo** is free, open-source voice control for your Mac.
Say what you want. Your Mac does it.

Same idea as OpenAI's Skydive, without the subscription. Free with a Groq key.

<br />

<p align="center">
  <img src="assets/demo.gif" alt="Kairo demo: say Hey Kairo, it opens apps, types, points at things on screen and answers out loud" width="100%" />
</p>
<p align="center"><a href="assets/kairo-demo.mp4"><b>▶ Watch the full demo</b></a></p>

<br />

## What it does

**Talk, and it's done.** Say *"Hey Kairo"* or double-tap **Control**, then ask: *"open Notes and write a packing list for Goa"*. Kairo opens the app, types and finishes the job.

**It sees what you see.** *"Summarize this"*, *"reply to this nicely"*, *"what does this error mean?"* Kairo knows which app, window and text you mean.

**It shows you.** Ask *"where's the export button?"* and Kairo draws on your screen: a box, an arrow, a highlight, a note. Then it fades away.

**It talks back.** Answers come out loud in a natural voice, and it keeps listening for your follow-up. A real conversation with your Mac.

**It knows you.** Tell it your name, your work and your apps once. Say *"remember I prefer Arc"* and it does.

**Always there.** A small glass pill at the bottom of your screen. Click it, double-tap Control or just say its name.

**Private by design.** Runs on your Mac. Keys stay in your macOS Keychain. "Hey Kairo" listens on your Mac only, and nothing leaves it until you say the name.

**Free.** Open source, no account, no subscription. Use a free Groq key, or Claude, OpenAI, OpenRouter, or Ollama fully offline.

> **Don't want to set up keys?** A ready-to-go version where we handle everything is coming soon. ⭐ Star the repo to hear first.

<br />

## Install

You need a Mac and Node.js 18+.

**1. Get a free key** at [console.groq.com/keys](https://console.groq.com/keys). No card needed.

**2. Install**

```bash
git clone https://github.com/bhavya0975/kairo.git
cd kairo
npm link
kairo setup
```

**3. Allow permissions** for your terminal app (Terminal, iTerm, VS Code, Warp…) in **System Settings → Privacy & Security**:

- **Accessibility**: so Kairo can click and type for you
- **Screen Recording**: so it can see your screen
- **Microphone**: your voice (macOS asks the first time)
- **Speech Recognition**: only for "Hey Kairo" (macOS asks when you turn it on)

Restart the terminal afterwards.

**4. Go**

```bash
kairo doctor   # checks everything is ready
kairo          # starts Kairo
```

The first time, Kairo asks a few questions about you. Then double-tap **Control** and say *"turn on dark mode"*.

<br />

## Use it

| Do this | What happens |
|---|---|
| **"Hey Kairo, …"** | Just say it (turn on *Hey Kairo* in the app) |
| **Double-tap Control**, talk | Hands-free. It runs when you stop talking |
| **Click the pill** | Same as the double-tap |
| **Hold Control**, talk, let go | Push-to-talk |
| **Press Control** while it works | Stops it |
| *"Remember …"* | Kairo remembers it |
| *"Where is …?"* / *"What's this?"* | Kairo points at it on your screen |
| `http://127.0.0.1:4747` | The app: type, watch each step, change settings |

Things to try:

- *"Open Safari and search flights from Mumbai to Dubai next Friday"*
- *"Make a note called Ideas with three startup ideas"*
- *"Set volume to 30 percent and turn on dark mode"*
- *"Where's the share button?"*

<br />

## Choose your AI

| Provider | Cost |
|---|---|
| **Groq** | Free tier. Fastest. One key covers voice too |
| **Anthropic (Claude)** | Paid. Best results |
| **OpenAI** | Paid |
| **OpenRouter** | Paid. Any model, one key |
| **Ollama** | Free, offline, on your Mac |

Pick one in `kairo setup` or in the app's settings. More options are in [`.env.example`](.env.example).

<br />

## Safety

Kairo controls your real computer. Treat it that way.

- It asks before running scripts or commands.
- It won't buy things, send messages, delete files or type passwords unless you asked for exactly that.
- Press **Control** or **Esc** to stop it at any time.
- Don't leave it unattended on sensitive accounts.

Found a security issue? See [SECURITY.md](SECURITY.md).

<br />

## License

[AGPL-3.0](LICENSE). Free to use and share. If you ship a modified Kairo, including as a hosted service, you share your source too.

<br />

<sub>BHAVYA VAGHANI &nbsp;/&nbsp; VERON LAB</sub>
