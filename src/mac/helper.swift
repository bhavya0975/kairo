// Kairo's native helper: push-to-talk key, microphone recording, animated voice orb.
// Kairo compiles it on first launch with `swiftc` and caches it in ~/.kairo/bin.
//
// Usage:
//   kairo-helper mod <fn|right_option|right_command|right_control|right_shift>
//       Watch one key on its own (hold to talk, like Wispr Flow). Needs Accessibility.
//   kairo-helper combo <virtual-keycode> <carbon-modifier-mask>
//       Register a classic shortcut such as ctrl+alt+k. Needs no permission.
//
// It prints these lines on stdout:
//   ready                  listening for the key
//   down / up              key pressed / released (mod mode)
//   cancel                 another key was pressed while holding (e.g. Fn+F1): not a voice press
//   hotkey                 combo pressed (combo mode)
//   recorded <path>        recording finished and speech was heard
//   recorded-empty         recording finished with no speech
//   recorded-cancel        recording was cancelled and discarded
//   error <message>
//
// It reads these commands on stdin, one per line:
//   record <path>          start recording 16 kHz mono WAV (keeps going until stopped)
//   autostop               from now on, stop by itself after the user stops talking
//   stop-record            stop and keep the audio
//   cancel-record          stop and throw the audio away
//   show <mode> [text]     show the orb; mode = listen | think | work | done | error
//   hide                   hide the orb
//   sound <name>           play a system sound quietly (Tink, Pop, Glass…)
//
// It exits when stdin closes (that is, when Kairo quits).
import AVFoundation
import Carbon
import Cocoa

setvbuf(stdout, nil, _IOLBF, 0)
func emit(_ s: String) {
  print(s)
  fflush(stdout)
}

// MARK: - Recorder with level metering and optional silence auto-stop

final class Recorder {
  var rec: AVAudioRecorder?
  var timer: Timer?
  var heard = false
  var autoStop = false
  var started = Date()
  var lastLoud = Date()
  var path = ""
  /// Smoothed input level, 0...1. The orb reads it to draw the bars.
  var level: CGFloat = 0

  var isRecording: Bool { rec != nil }

  func start(_ p: String) {
    if rec != nil { return }
    path = p
    let settings: [String: Any] = [
      AVFormatIDKey: Int(kAudioFormatLinearPCM), AVSampleRateKey: 16000.0,
      AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16,
      AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
    ]
    do {
      let r = try AVAudioRecorder(url: URL(fileURLWithPath: p), settings: settings)
      r.isMeteringEnabled = true
      guard r.record() else {
        emit("error Could not start the microphone.")
        return
      }
      rec = r
      heard = false
      autoStop = false
      level = 0
      started = Date()
      lastLoud = Date()
      timer = Timer.scheduledTimer(withTimeInterval: 0.03, repeats: true) { [weak self] _ in self?.tick() }
    } catch {
      emit("error \(error.localizedDescription)")
    }
  }

  func tick() {
    guard let r = rec else { return }
    r.updateMeters()
    let db = CGFloat(r.averagePower(forChannel: 0))
    let target = max(0, min(1, (db + 50) / 42))  // -50 dB -> 0, -8 dB -> 1
    level = level * 0.55 + target * 0.45
    let now = Date()
    if db > -38 {
      lastLoud = now
      if now.timeIntervalSince(started) > 0.15 { heard = true }
    }
    let elapsed = now.timeIntervalSince(started)
    if autoStop {
      if !heard && elapsed > 7 { stop() }  // nothing said
      else if heard && now.timeIntervalSince(lastLoud) > 1.4 { stop() }  // finished talking
    }
    if elapsed > 120 { stop() }  // hard cap
  }

  func stop(discard: Bool = false) {
    guard let r = rec else { return }
    timer?.invalidate()
    timer = nil
    r.stop()
    rec = nil
    level = 0
    if discard {
      try? FileManager.default.removeItem(atPath: path)
      emit("recorded-cancel")
    } else {
      emit(heard ? "recorded \(path)" : "recorded-empty")
    }
  }
}

let recorder = Recorder()

// MARK: - Orb: a tiny dark capsule with animated bars, like a voice-memo waveform

final class OrbView: NSView {
  var mode = "listen"
  var text = ""
  var phase: CGFloat = 0
  var bars = [CGFloat](repeating: 0, count: 9)

  static let barCount = 9
  static let barWidth: CGFloat = 3
  static let barGap: CGFloat = 2.5
  static let padX: CGFloat = 14
  static var barsWidth: CGFloat { CGFloat(barCount) * barWidth + CGFloat(barCount - 1) * barGap }

  static let font = NSFont.systemFont(ofSize: 12.5, weight: .medium)

  static func width(for text: String) -> CGFloat {
    let base = padX * 2 + barsWidth
    guard !text.isEmpty else { return base + 6 }
    let w = (text as NSString).size(withAttributes: [.font: font]).width
    return min(base + 10 + ceil(w) + 4, 460)
  }

  func step(level: CGFloat) {
    phase += 0.09
    let shape: [CGFloat] = [0.45, 0.62, 0.8, 0.94, 1, 0.94, 0.8, 0.62, 0.45]
    for i in 0..<bars.count {
      var target: CGFloat
      switch mode {
      case "listen":
        let jitter = 0.7 + 0.6 * CGFloat.random(in: 0...1)
        target = max(0.08, level * shape[i] * jitter)
      case "think":
        target = 0.18 + 0.5 * (sin(phase * 1.6 - CGFloat(i) * 0.65) + 1) / 2
      case "work":
        target = 0.15 + 0.4 * (sin(phase * 1.1 - CGFloat(i) * 0.5) + 1) / 2
      case "done":
        target = 0.1 + 0.12 * shape[i]
      default:
        target = 0.1
      }
      bars[i] = bars[i] * 0.6 + target * 0.4
    }
    needsDisplay = true
  }

  func color(_ i: Int) -> NSColor {
    let t = CGFloat(i) / CGFloat(bars.count - 1)
    switch mode {
    case "listen": return NSColor(white: 1, alpha: 0.95)
    case "think": return blend(NSColor(red: 0.55, green: 0.42, blue: 1, alpha: 1), NSColor(red: 0.2, green: 0.8, blue: 0.95, alpha: 1), t)
    case "work": return blend(NSColor(red: 0.2, green: 0.8, blue: 0.95, alpha: 1), NSColor(red: 0.45, green: 0.55, blue: 1, alpha: 1), t)
    case "done": return NSColor.systemGreen
    case "error": return NSColor.systemOrange
    default: return .white
    }
  }

  func blend(_ a: NSColor, _ b: NSColor, _ t: CGFloat) -> NSColor {
    a.blended(withFraction: t, of: b) ?? a
  }

  override func draw(_ dirtyRect: NSRect) {
    let b = bounds.insetBy(dx: 0.5, dy: 0.5)
    let capsule = NSBezierPath(roundedRect: b, xRadius: b.height / 2, yRadius: b.height / 2)
    NSColor(white: 0.05, alpha: 0.9).setFill()
    capsule.fill()
    NSColor(white: 1, alpha: 0.13).setStroke()
    capsule.lineWidth = 1
    capsule.stroke()

    let midY = bounds.midY
    let maxH = bounds.height - 14
    for i in 0..<bars.count {
      let h = max(3, maxH * min(1, bars[i]))
      let x = OrbView.padX + CGFloat(i) * (OrbView.barWidth + OrbView.barGap)
      let r = NSRect(x: x, y: midY - h / 2, width: OrbView.barWidth, height: h)
      color(i).setFill()
      NSBezierPath(roundedRect: r, xRadius: OrbView.barWidth / 2, yRadius: OrbView.barWidth / 2).fill()
    }

    if !text.isEmpty {
      let para = NSMutableParagraphStyle()
      para.lineBreakMode = .byTruncatingTail
      let attrs: [NSAttributedString.Key: Any] = [
        .font: OrbView.font, .foregroundColor: NSColor(white: 1, alpha: 0.92), .paragraphStyle: para,
      ]
      let x = OrbView.padX + OrbView.barsWidth + 10
      let rect = NSRect(x: x, y: midY - 8.5, width: bounds.width - x - OrbView.padX + 4, height: 17)
      (text as NSString).draw(in: rect, withAttributes: attrs)
    }
  }
}

final class Orb {
  let panel: NSPanel
  let view = OrbView(frame: NSRect(x: 0, y: 0, width: 80, height: 34))
  var timer: Timer?
  let height: CGFloat = 34

  init() {
    panel = NSPanel(
      contentRect: NSRect(x: 0, y: 0, width: 80, height: height),
      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.level = .statusBar
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.ignoresMouseEvents = true
    panel.hidesOnDeactivate = false
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
    view.autoresizingMask = [.width, .height]
    panel.contentView = view
  }

  func targetFrame(width: CGFloat) -> NSRect {
    let mouse = NSEvent.mouseLocation
    let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main
    let f = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    return NSRect(x: (f.midX - width / 2).rounded(), y: f.minY + 22, width: width, height: height)
  }

  func show(mode: String, text: String) {
    view.mode = mode
    view.text = text
    let frame = targetFrame(width: OrbView.width(for: text))
    if !panel.isVisible || panel.alphaValue < 0.5 {
      panel.setFrame(frame.offsetBy(dx: 0, dy: -8), display: true)
      panel.alphaValue = 0
      panel.orderFrontRegardless()
      NSAnimationContext.runAnimationGroup { ctx in
        ctx.duration = 0.18
        ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
        panel.animator().alphaValue = 1
        panel.animator().setFrame(frame, display: true)
      }
    } else {
      NSAnimationContext.runAnimationGroup { ctx in
        ctx.duration = 0.22
        ctx.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        panel.animator().setFrame(frame, display: true)
      }
    }
    if timer == nil {
      timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 40, repeats: true) { [weak self] _ in
        self?.view.step(level: recorder.level)
      }
    }
  }

  func hide() {
    guard panel.isVisible else { return }
    NSAnimationContext.runAnimationGroup({ ctx in
      ctx.duration = 0.2
      panel.animator().alphaValue = 0
    }, completionHandler: { [weak self] in
      guard let self, self.panel.alphaValue < 0.05 else { return }
      self.panel.orderOut(nil)
      self.timer?.invalidate()
      self.timer = nil
    })
  }
}

let orb = Orb()

// MARK: - Microphone permission

func withMicrophone(_ go: @escaping () -> Void) {
  switch AVCaptureDevice.authorizationStatus(for: .audio) {
  case .authorized:
    go()
  case .notDetermined:
    AVCaptureDevice.requestAccess(for: .audio) { ok in
      DispatchQueue.main.async { ok ? go() : emit("error mic-denied") }
    }
  default:
    emit("error mic-denied")
  }
}

func handle(_ line: String) {
  let parts = line.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: false).map(String.init)
  switch parts.first ?? "" {
  case "record" where parts.count >= 2:
    let path = parts[1...].joined(separator: " ")
    withMicrophone { recorder.start(path) }
  case "autostop":
    recorder.autoStop = true
  case "stop-record":
    recorder.stop()
  case "cancel-record":
    recorder.stop(discard: true)
  case "show" where parts.count >= 2:
    orb.show(mode: parts[1], text: parts.count > 2 ? parts[2] : "")
  case "hide":
    orb.hide()
  case "sound" where parts.count >= 2:
    if let s = NSSound(named: NSSound.Name(parts[1])) {
      s.volume = 0.35
      s.play()
    }
  default:
    break
  }
}

// MARK: - Key watching

let args = CommandLine.arguments

func startModMode(_ name: String) {
  let keys: [String: (UInt16, NSEvent.ModifierFlags)] = [
    "fn": (63, .function), "globe": (63, .function),
    "right_option": (61, .option), "right_alt": (61, .option),
    "right_command": (54, .command), "right_cmd": (54, .command),
    "right_control": (62, .control), "right_ctrl": (62, .control),
    "right_shift": (60, .shift),
  ]
  guard let (code, flag) = keys[name] else {
    fputs("Unknown key \"\(name)\". Use fn, right_option, right_command, right_control or right_shift.\n", stderr)
    exit(2)
  }
  if !AXIsProcessTrusted() {
    fputs("Accessibility permission is needed to watch the \(name) key. Turn it on for your terminal app in System Settings > Privacy & Security > Accessibility, then restart it.\n", stderr)
    exit(3)
  }
  var isDown = false
  var spoiled = false  // another key was used while holding
  NSEvent.addGlobalMonitorForEvents(matching: [.flagsChanged, .keyDown]) { e in
    if e.type == .keyDown {
      if isDown && !spoiled {
        spoiled = true
        emit("cancel")
      }
      return
    }
    if e.keyCode != code {
      if isDown && !spoiled {
        spoiled = true
        emit("cancel")
      }
      return
    }
    let pressed = e.modifierFlags.contains(flag)
    if pressed && !isDown {
      isDown = true
      spoiled = false
      emit("down")
    } else if !pressed && isDown {
      isDown = false
      if !spoiled { emit("up") }
    }
  }
}

var hotKeyRef: EventHotKeyRef?
func startComboMode(_ keyCode: UInt32, _ mods: UInt32) {
  var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
  InstallEventHandler(
    GetApplicationEventTarget(),
    { _, _, _ in
      emit("hotkey")
      return noErr
    }, 1, &spec, nil, nil)
  let id = EventHotKeyID(signature: OSType(0x4B41_524F), id: 1)  // "KARO"
  let status = RegisterEventHotKey(keyCode, mods, id, GetApplicationEventTarget(), 0, &hotKeyRef)
  if status != noErr {
    fputs("Could not register the shortcut (status \(status)). Another app may already use it.\n", stderr)
    exit(1)
  }
}

if args.count == 3 && args[1] == "mod" {
  startModMode(args[2].lowercased())
} else if args.count == 4 && args[1] == "combo", let k = UInt32(args[2]), let m = UInt32(args[3]) {
  startComboMode(k, m)
} else {
  fputs("usage: kairo-helper mod <key> | kairo-helper combo <keycode> <carbon-modifiers>\n", stderr)
  exit(2)
}

// MARK: - stdin commands

var pendingInput = ""
FileHandle.standardInput.readabilityHandler = { fh in
  let data = fh.availableData
  if data.isEmpty { exit(0) }
  pendingInput += String(decoding: data, as: UTF8.self)
  while let nl = pendingInput.firstIndex(of: "\n") {
    let line = String(pendingInput[..<nl])
    pendingInput = String(pendingInput[pendingInput.index(after: nl)...])
    DispatchQueue.main.async { handle(line) }
  }
}

emit("ready")
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
app.run()
