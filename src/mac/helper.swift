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
//   click                  the pill was clicked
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
//   hide                   hide the orb (or shrink it back to the idle pill when the pill is on)
//   pill on|off [hint]     keep a small pill on screen all the time; hint shows on hover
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

// MARK: - Orb: an always-there pill at the bottom of the screen, like Wispr Flow.
// Idle it is a tiny glass capsule. Hover it to see the hint, click it to talk.
// While Kairo listens or works it grows into a waveform with a short status line.

final class OrbView: NSView {
  var mode = "idle"  // idle | listen | think | work | done | error
  var text = ""
  var hover = false
  var phase: CGFloat = 0
  var bars = [CGFloat](repeating: 0, count: 9)
  var onClick: (() -> Void)?
  var onHover: ((Bool) -> Void)?

  static let barCount = 9
  static let barWidth: CGFloat = 3
  static let barGap: CGFloat = 2.5
  static let padX: CGFloat = 14
  static var barsWidth: CGFloat { CGFloat(barCount) * barWidth + CGFloat(barCount - 1) * barGap }
  static let font = NSFont.systemFont(ofSize: 12.5, weight: .medium)

  /// The idle pill is small; its window is a bit bigger so it is easy to hit.
  static let idleSize = NSSize(width: 46, height: 10)
  static let idleHit = NSSize(width: 74, height: 26)

  var collapsed: Bool { mode == "idle" && !hover }

  static func width(for text: String) -> CGFloat {
    let base = padX * 2 + barsWidth
    guard !text.isEmpty else { return base + 6 }
    let w = (text as NSString).size(withAttributes: [.font: font]).width
    return min(base + 10 + ceil(w) + 4, 460)
  }

  /// Where the capsule sits inside the view.
  var capsuleRect: NSRect {
    if collapsed {
      let s = OrbView.idleSize
      return NSRect(x: (bounds.width - s.width) / 2, y: 4, width: s.width, height: s.height)
    }
    return bounds
  }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) { onClick?() }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for t in trackingAreas { removeTrackingArea(t) }
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self))
  }
  override func mouseEntered(with event: NSEvent) { onHover?(true) }
  override func mouseExited(with event: NSEvent) { onHover?(false) }
  override func resetCursorRects() { addCursorRect(bounds, cursor: .pointingHand) }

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
      case "idle":
        target = 0.12 + 0.16 * shape[i] * (sin(phase * 0.9 - CGFloat(i) * 0.4) + 1) / 2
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
    default: return NSColor(white: 1, alpha: 0.6)
    }
  }

  func blend(_ a: NSColor, _ b: NSColor, _ t: CGFloat) -> NSColor {
    a.blended(withFraction: t, of: b) ?? a
  }

  override func draw(_ dirtyRect: NSRect) {
    // macOS sends mouse events through fully transparent pixels. A nearly invisible fill
    // makes the whole (bigger) hit area catch hover and clicks.
    NSColor(white: 0, alpha: 0.012).setFill()
    bounds.fill()
    let cap = capsuleRect.insetBy(dx: 0.5, dy: 0.5)
    let capsule = NSBezierPath(roundedRect: cap, xRadius: cap.height / 2, yRadius: cap.height / 2)
    // The glass (NSVisualEffectView) sits behind; darken it a little so white reads on any wallpaper.
    NSColor(white: 0.04, alpha: collapsed ? 0.55 : 0.62).setFill()
    capsule.fill()
    NSColor(white: 1, alpha: collapsed ? 0.22 : 0.14).setStroke()
    capsule.lineWidth = 1
    capsule.stroke()

    if collapsed {
      // Seven quiet dots: "I'm here".
      let n = 7
      let d: CGFloat = 2
      let gap: CGFloat = 3.2
      let total = CGFloat(n) * d + CGFloat(n - 1) * gap
      var x = cap.midX - total / 2
      NSColor(white: 1, alpha: 0.55).setFill()
      for _ in 0..<n {
        NSBezierPath(ovalIn: NSRect(x: x, y: cap.midY - d / 2, width: d, height: d)).fill()
        x += d + gap
      }
      return
    }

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
  let glass = NSVisualEffectView()
  let view = OrbView(frame: NSRect(x: 0, y: 0, width: 80, height: 34))
  var timer: Timer?
  let height: CGFloat = 34
  var alwaysOn = false
  var hint = "Click or triple-tap fn to talk"

  init() {
    panel = NSPanel(
      contentRect: NSRect(x: 0, y: 0, width: 80, height: height),
      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.level = .statusBar
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.ignoresMouseEvents = false
    panel.acceptsMouseMovedEvents = true
    panel.hidesOnDeactivate = false
    panel.becomesKeyOnlyIfNeeded = true
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    panel.appearance = NSAppearance(named: .darkAqua)

    let root = NSView(frame: panel.contentRect(forFrameRect: panel.frame))
    root.autoresizingMask = [.width, .height]
    glass.material = .hudWindow
    glass.blendingMode = .behindWindow
    glass.state = .active
    root.addSubview(glass)
    view.autoresizingMask = [.width, .height]
    view.frame = root.bounds
    root.addSubview(view)
    panel.contentView = root

    view.onClick = { emit("click") }
    view.onHover = { [weak self] inside in self?.setHover(inside) }
  }

  /// Keeps the frosted glass exactly under the drawn capsule.
  func layoutGlass() {
    let r = view.capsuleRect
    glass.frame = r
    let h = r.height
    let img = NSImage(size: NSSize(width: h + 1, height: h), flipped: false) { rect in
      NSColor.black.setFill()
      NSBezierPath(roundedRect: rect, xRadius: h / 2, yRadius: h / 2).fill()
      return true
    }
    img.capInsets = NSEdgeInsets(top: 0, left: h / 2, bottom: 0, right: h / 2)
    img.resizingMode = .stretch
    glass.maskImage = img
  }

  func screenFrame() -> NSRect {
    let mouse = NSEvent.mouseLocation
    let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main
    return screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
  }

  func targetFrame() -> NSRect {
    let f = screenFrame()
    if view.collapsed {
      let s = OrbView.idleHit
      return NSRect(x: (f.midX - s.width / 2).rounded(), y: f.minY + 6, width: s.width, height: s.height)
    }
    let w = OrbView.width(for: view.text)
    return NSRect(x: (f.midX - w / 2).rounded(), y: f.minY + (view.mode == "idle" ? 6 : 22), width: w, height: height)
  }

  func apply(animated: Bool = true) {
    let frame = targetFrame()
    let appearing = !panel.isVisible || panel.alphaValue < 0.5
    if appearing {
      panel.setFrame(frame.offsetBy(dx: 0, dy: -8), display: true)
      layoutGlass()
      panel.alphaValue = 0
      panel.orderFrontRegardless()
    }
    NSAnimationContext.runAnimationGroup { ctx in
      ctx.duration = appearing ? 0.2 : 0.24
      ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1)
      ctx.allowsImplicitAnimation = true
      panel.animator().alphaValue = 1
      panel.animator().setFrame(frame, display: true)
    }
    layoutGlass()
    view.needsDisplay = true
    // Animate only when something moves; the collapsed pill is still.
    if view.collapsed {
      timer?.invalidate()
      timer = nil
    } else if timer == nil {
      timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 40, repeats: true) { [weak self] _ in
        guard let self else { return }
        self.view.step(level: recorder.level)
        if self.glass.frame != self.view.capsuleRect { self.layoutGlass() }
      }
    }
  }

  func setHover(_ inside: Bool) {
    guard view.hover != inside else { return }
    view.hover = inside
    if view.mode == "idle" {
      view.text = inside ? hint : ""
      apply()
    }
  }

  func show(mode: String, text: String) {
    view.mode = mode
    view.text = text
    apply()
  }

  func idle() {
    view.mode = "idle"
    view.text = view.hover ? hint : ""
    apply()
  }

  func hide() {
    if alwaysOn { return idle() }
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
  case "pill" where parts.count >= 2:
    orb.alwaysOn = parts[1] == "on"
    if parts.count > 2 { orb.hint = parts[2] }
    orb.alwaysOn ? orb.idle() : orb.hide()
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
