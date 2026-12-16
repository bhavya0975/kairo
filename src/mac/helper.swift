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
//   wake on|off|pause|resume   "Hey Kairo": on-device, always-on listening for Kairo's name
//
// Wake word lines on stdout: wake (name heard) · wake-text <request> · wake-cancel · wake-error <message>
//
// It exits when stdin closes (that is, when Kairo quits).
import AVFoundation
import Carbon
import Cocoa
import Speech
import Vision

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
  var noSpeechLimit: Double = 7  // seconds of silence before giving up (hands-free)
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
      noSpeechLimit = 7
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
      if !heard && elapsed > noSpeechLimit { stop() }  // nothing said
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

// MARK: - Pill: a fluid glass bubble at the bottom of the screen, like Wispr Flow.
// Idle it is a tiny capsule with a soft shimmer. Hover or activate it and it springs open
// into a bubble with a liquid, Siri-like orb that breathes with your voice.
// All motion is Core Animation: spring morphs for the shape, 60 fps for the liquid.

/// Transparent everywhere except the pill, so clicks elsewhere pass through to the apps below.
final class PillView: NSView {
  var onClick: (() -> Void)?
  var onHover: ((Bool) -> Void)?
  var hitRect: NSRect = .zero {
    didSet { if hitRect != oldValue { updateTrackingAreas() } }
  }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? {
    hitRect.contains(convert(point, from: superview)) ? self : nil
  }
  override func mouseDown(with event: NSEvent) {
    if hitRect.contains(convert(event.locationInWindow, from: nil)) { onClick?() }
  }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for t in trackingAreas { removeTrackingArea(t) }
    var opts: NSTrackingArea.Options = [.mouseEnteredAndExited, .activeAlways]
    if let w = window, hitRect.contains(convert(w.mouseLocationOutsideOfEventStream, from: nil)) { opts.insert(.assumeInside) }
    addTrackingArea(NSTrackingArea(rect: hitRect, options: opts, owner: self))
  }
  override func mouseEntered(with event: NSEvent) { onHover?(true) }
  override func mouseExited(with event: NSEvent) { onHover?(false) }
  override func resetCursorRects() { addCursorRect(hitRect, cursor: .pointingHand) }
}

final class Orb {
  // Canvas: a fixed transparent panel; the pill moves and morphs inside it.
  static let canvas = NSSize(width: 620, height: 110)
  static let font = NSFont.systemFont(ofSize: 13, weight: .medium)
  static let orbSize: CGFloat = 26

  let panel: NSPanel
  let view = PillView()
  let pill = CALayer()  // the glass capsule
  let sheen = CAGradientLayer()  // top highlight, like light on glass
  let shimmer = CAGradientLayer()  // idle "I'm here" sweep
  let orbBox = CALayer()  // round window holding the liquid
  let ring = CALayer()  // listening ring that pulses with your voice
  var blobs: [CALayer] = []
  let label = CATextLayer()

  var mode = "idle"
  var text = ""
  var hover = false
  var alwaysOn = false
  var hint = "Click to talk"
  var timer: Timer?
  var t: CGFloat = 0
  var level: CGFloat = 0
  var scale: CGFloat = 2

  var collapsed: Bool { mode == "idle" && !hover }

  init() {
    panel = NSPanel(
      contentRect: NSRect(origin: .zero, size: Orb.canvas),
      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.level = .statusBar
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false  // the pill layer draws its own soft shadow
    panel.hidesOnDeactivate = false
    panel.becomesKeyOnlyIfNeeded = true
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    panel.appearance = NSAppearance(named: .darkAqua)

    view.frame = NSRect(origin: .zero, size: Orb.canvas)
    view.wantsLayer = true
    view.layerUsesCoreImageFilters = true
    panel.contentView = view
    scale = NSScreen.main?.backingScaleFactor ?? 2
    build()
    view.onClick = { emit("click") }
    view.onHover = { [weak self] inside in self?.setHover(inside) }
  }

  func build() {
    guard let root = view.layer else { return }

    pill.backgroundColor = NSColor(white: 0.07, alpha: 0.9).cgColor
    pill.borderColor = NSColor(white: 1, alpha: 0.16).cgColor
    pill.borderWidth = 0.75
    pill.shadowColor = NSColor.black.cgColor
    pill.shadowOpacity = 0.45
    pill.shadowRadius = 12
    pill.shadowOffset = CGSize(width: 0, height: -3)
    root.addSublayer(pill)

    sheen.colors = [NSColor(white: 1, alpha: 0.13).cgColor, NSColor(white: 1, alpha: 0).cgColor]
    sheen.startPoint = CGPoint(x: 0.5, y: 1)
    sheen.endPoint = CGPoint(x: 0.5, y: 0.45)
    sheen.masksToBounds = true
    pill.addSublayer(sheen)

    shimmer.colors = [NSColor(white: 1, alpha: 0).cgColor, NSColor(white: 1, alpha: 0.42).cgColor, NSColor(white: 1, alpha: 0).cgColor]
    shimmer.startPoint = CGPoint(x: 0, y: 0.5)
    shimmer.endPoint = CGPoint(x: 1, y: 0.5)
    shimmer.locations = [-0.6, -0.3, 0]
    shimmer.masksToBounds = true
    let sweep = CABasicAnimation(keyPath: "locations")
    sweep.fromValue = [-0.6, -0.3, 0]
    sweep.toValue = [1, 1.3, 1.6]
    sweep.duration = 3.2
    sweep.repeatCount = .infinity
    sweep.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
    shimmer.add(sweep, forKey: "sweep")
    pill.addSublayer(shimmer)

    let o = Orb.orbSize
    orbBox.bounds = CGRect(x: 0, y: 0, width: o, height: o)
    orbBox.cornerRadius = o / 2
    orbBox.masksToBounds = true
    orbBox.backgroundColor = NSColor(white: 0.02, alpha: 1).cgColor
    pill.addSublayer(orbBox)
    for _ in 0..<4 {
      let b = CALayer()
      b.bounds = CGRect(x: 0, y: 0, width: o * 0.78, height: o * 0.78)
      b.cornerRadius = o * 0.39
      b.position = CGPoint(x: o / 2, y: o / 2)
      if let blur = CIFilter(name: "CIGaussianBlur", parameters: [kCIInputRadiusKey: 3.2]) { b.filters = [blur] }
      orbBox.addSublayer(b)
      blobs.append(b)
    }
    let gloss = CAGradientLayer()  // tiny specular highlight: makes it read as a bubble
    gloss.frame = CGRect(x: o * 0.18, y: o * 0.52, width: o * 0.5, height: o * 0.32)
    gloss.cornerRadius = o * 0.16
    gloss.colors = [NSColor(white: 1, alpha: 0.55).cgColor, NSColor(white: 1, alpha: 0).cgColor]
    gloss.startPoint = CGPoint(x: 0.5, y: 1)
    gloss.endPoint = CGPoint(x: 0.5, y: 0)
    orbBox.addSublayer(gloss)

    ring.bounds = orbBox.bounds
    ring.cornerRadius = o / 2
    ring.borderWidth = 1.5
    ring.borderColor = NSColor(white: 1, alpha: 0.0).cgColor
    pill.addSublayer(ring)

    label.contentsScale = scale
    label.truncationMode = .end
    label.isWrapped = false
    label.alignmentMode = .left
    pill.addSublayer(label)

    for l in [pill, sheen, shimmer, orbBox, ring, label] as [CALayer] { l.contentsScale = scale }
    applyColors(animated: false)
    layout(animated: false)
  }

  // MARK: geometry

  func textWidth(_ s: String) -> CGFloat {
    s.isEmpty ? 0 : ceil((s as NSString).size(withAttributes: [.font: Orb.font]).width)
  }

  /// Pill frame inside the canvas for the current state.
  func pillFrame() -> CGRect {
    let W = Orb.canvas.width
    if collapsed { return CGRect(x: (W - 42) / 2, y: 9, width: 42, height: 10) }
    let h: CGFloat = 40
    let tw = min(textWidth(text), 440)
    let w: CGFloat = tw == 0 ? h + 4 : 7 + Orb.orbSize + 10 + tw + 16
    return CGRect(x: ((W - w) / 2).rounded(), y: mode == "idle" ? 9 : 20, width: w, height: h)
  }

  /// Smoothly moves a layer to new bounds/position (and corner radius) with a soft spring.
  func spring(_ l: CALayer, _ frame: CGRect, radius: CGFloat? = nil, animated: Bool) {
    let bounds = CGRect(origin: .zero, size: frame.size)
    let pos = CGPoint(x: frame.midX, y: frame.midY)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    if animated {
      var anims: [(String, Any, Any)] = [
        ("bounds", NSValue(rect: l.presentation()?.bounds ?? l.bounds), NSValue(rect: bounds)),
        ("position", NSValue(point: l.presentation()?.position ?? l.position), NSValue(point: pos)),
      ]
      if let r = radius { anims.append(("cornerRadius", l.presentation()?.cornerRadius ?? l.cornerRadius, r)) }
      for (key, from, to) in anims {
        let a = CASpringAnimation(keyPath: key)
        a.mass = 1
        a.stiffness = 260
        a.damping = 22
        a.fromValue = from
        a.toValue = to
        a.duration = a.settlingDuration
        l.add(a, forKey: key)
      }
    }
    l.bounds = bounds
    l.position = pos
    if let r = radius { l.cornerRadius = r }
    CATransaction.commit()
  }

  func fade(_ l: CALayer, to: Float, duration: CFTimeInterval = 0.22, delay: CFTimeInterval = 0) {
    let from = l.presentation()?.opacity ?? l.opacity
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let a = CABasicAnimation(keyPath: "opacity")
    a.fromValue = from
    a.toValue = to
    a.duration = duration
    a.beginTime = CACurrentMediaTime() + delay
    a.fillMode = .backwards
    a.timingFunction = CAMediaTimingFunction(name: .easeOut)
    l.add(a, forKey: "fade")
    l.opacity = to
    CATransaction.commit()
  }

  func layout(animated: Bool) {
    let f = pillFrame()
    spring(pill, f, radius: f.height / 2, animated: animated)
    let inner = CGRect(origin: .zero, size: f.size)
    spring(sheen, inner, radius: f.height / 2, animated: animated)
    spring(shimmer, inner, radius: f.height / 2, animated: animated)

    let o = Orb.orbSize
    let orbFrame = CGRect(x: f.width == f.height + 4 ? (f.width - o) / 2 : 7, y: (f.height - o) / 2, width: o, height: o)
    spring(orbBox, orbFrame, animated: animated)
    spring(ring, orbFrame, animated: animated)
    let lx = 7 + o + 10
    spring(label, CGRect(x: lx, y: (f.height - 17) / 2 - 0.5, width: max(0, f.width - lx - 14), height: 17), animated: animated)

    fade(shimmer, to: collapsed ? 1 : 0)
    fade(orbBox, to: collapsed ? 0 : 1, delay: collapsed ? 0 : 0.05)
    fade(label, to: collapsed || text.isEmpty ? 0 : 1, delay: collapsed ? 0 : 0.08)
    if !collapsed && animated {
      // A little "pop" as the bubble opens.
      let pop = CASpringAnimation(keyPath: "transform.scale")
      pop.fromValue = 0.55
      pop.toValue = 1
      pop.stiffness = 320
      pop.damping = 14
      pop.duration = pop.settlingDuration
      orbBox.add(pop, forKey: "pop")
    }

    let hit = f.insetBy(dx: -14, dy: -9)
    view.hitRect = hit
    panel.invalidateCursorRects(for: view)
  }

  // MARK: color and motion

  func palette() -> [NSColor] {
    func c(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat) -> NSColor { NSColor(red: r, green: g, blue: b, alpha: 1) }
    switch mode {
    case "listen": return [c(0.04, 0.52, 1), c(0.75, 0.35, 0.95), c(0.2, 0.85, 1), c(1, 0.22, 0.37)]
    case "think": return [c(0.37, 0.36, 0.9), c(0.75, 0.35, 0.95), c(0.04, 0.52, 1), c(0.39, 0.82, 1)]
    case "work": return [c(0.2, 0.85, 1), c(0.04, 0.52, 1), c(0.37, 0.36, 0.9), c(0.39, 0.82, 1)]
    case "done": return [c(0.19, 0.82, 0.35), c(0.4, 0.9, 0.6), c(0.1, 0.7, 0.5), c(0.6, 0.95, 0.4)]
    case "error": return [c(1, 0.62, 0.04), c(1, 0.27, 0.23), c(1, 0.8, 0.2), c(1, 0.45, 0.1)]
    default: return [c(0.37, 0.36, 0.9), c(0.04, 0.52, 1), c(0.75, 0.35, 0.95), c(0.39, 0.82, 1)]
    }
  }

  func applyColors(animated: Bool) {
    CATransaction.begin()
    CATransaction.setAnimationDuration(animated ? 0.45 : 0)
    CATransaction.setDisableActions(!animated)
    for (b, col) in zip(blobs, palette()) { b.backgroundColor = col.cgColor }
    CATransaction.commit()
    let attrs: [NSAttributedString.Key: Any] = [.font: Orb.font, .foregroundColor: NSColor(white: 1, alpha: 0.94)]
    label.string = NSAttributedString(string: text, attributes: attrs)
  }

  /// 60 fps: the liquid swirls; while listening it swells with your voice.
  func tick() {
    // Tracking areas can miss "mouse left" while the pill is resizing under the cursor.
    if hover {
      let hit = view.hitRect.offsetBy(dx: panel.frame.minX, dy: panel.frame.minY)
      if !NSMouseInRect(NSEvent.mouseLocation, hit, false) { setHover(false) }
    }
    let speed: CGFloat = ["think": 2.6, "work": 1.7, "listen": 1.2, "done": 0.6, "error": 0.9][mode] ?? 0.7
    t += speed / 60
    let target = mode == "listen" ? recorder.level : 0
    level = level * 0.7 + target * 0.3
    let o = Orb.orbSize
    let center = CGPoint(x: o / 2, y: o / 2)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for (i, b) in blobs.enumerated() {
      let fi = CGFloat(i)
      let ang = t * (1 + fi * 0.35) + fi * 1.7
      let r = o * (0.16 + 0.1 * sin(t * 0.8 + fi)) + level * o * 0.12
      b.position = CGPoint(x: center.x + cos(ang) * r, y: center.y + sin(ang * 1.2) * r)
      let s = 0.85 + 0.18 * sin(t * 1.4 + fi * 2) + level * 0.55
      b.transform = CATransform3DMakeScale(s, s, 1)
    }
    if mode == "listen" {
      let k = 1 + level * 0.5
      ring.transform = CATransform3DMakeScale(k, k, 1)
      ring.borderColor = NSColor(white: 1, alpha: 0.15 + level * 0.6).cgColor
    } else {
      ring.transform = CATransform3DIdentity
      ring.borderColor = NSColor(white: 1, alpha: 0).cgColor
    }
    CATransaction.commit()
  }

  // MARK: state

  func place() {
    // Bottom center of the screen the mouse is on, just above the Dock.
    let mouse = NSEvent.mouseLocation
    let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main
    let f = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    let origin = NSPoint(x: (f.midX - Orb.canvas.width / 2).rounded(), y: f.minY)
    if panel.frame.origin != origin { panel.setFrameOrigin(origin) }
  }

  func apply() {
    let appearing = !panel.isVisible || panel.alphaValue < 0.5
    if appearing || !collapsed { place() }
    applyColors(animated: !appearing)
    layout(animated: !appearing)
    if appearing {
      panel.alphaValue = 0
      panel.orderFrontRegardless()
      NSAnimationContext.runAnimationGroup { ctx in
        ctx.duration = 0.25
        panel.animator().alphaValue = 1
      }
    }
    if collapsed {
      timer?.invalidate()
      timer = nil
    } else if timer == nil {
      timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { [weak self] _ in self?.tick() }
      RunLoop.main.add(timer!, forMode: .common)
    }
  }

  func setHover(_ inside: Bool) {
    guard hover != inside else { return }
    hover = inside
    if mode == "idle" {
      text = inside ? hint : ""
      apply()
    }
  }

  func show(mode: String, text: String) {
    self.mode = mode
    self.text = text
    apply()
  }

  func idle() {
    mode = "idle"
    text = hover ? hint : ""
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
      self.mode = "idle"
    })
  }
}

let orb = Orb()

// MARK: - Seeing the screen: on-device text recognition (Apple Vision, no network)

func ocr(id: String, path: String) {
  DispatchQueue.global(qos: .userInitiated).async {
    var out: [[String: Any]] = []
    if let img = NSImage(contentsOfFile: path), let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) {
      let req = VNRecognizeTextRequest()
      req.recognitionLevel = .accurate
      req.usesLanguageCorrection = true
      try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
      for o in req.results ?? [] {
        guard let c = o.topCandidates(1).first else { continue }
        let b = o.boundingBox  // normalized, origin bottom-left
        out.append(["t": c.string, "x": b.minX, "y": 1 - b.maxY, "w": b.width, "h": b.height])
      }
    }
    let json = (try? JSONSerialization.data(withJSONObject: out)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
    DispatchQueue.main.async { emit("ocr-result \(id) \(json)") }
  }
}

// MARK: - Drawing on the screen: boxes, circles, arrows, highlights and notes that draw themselves

/// Top-left origin, same as click coordinates.
final class FlippedView: NSView {
  override var isFlipped: Bool { true }
}

final class Overlay {
  var panel: NSPanel?
  var root: CALayer?
  var clearTimer: Timer?
  let ink = NSColor(red: 1, green: 0.216, blue: 0.373, alpha: 1)  // vivid pink-red: readable on light and dark
  let marker = NSColor(red: 1, green: 0.84, blue: 0.04, alpha: 0.32)

  func ensure() -> CALayer {
    let screen = NSScreen.screens.first ?? NSScreen.main!
    if panel == nil {
      let p = NSPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
      p.level = .screenSaver
      p.isOpaque = false
      p.backgroundColor = .clear
      p.hasShadow = false
      p.ignoresMouseEvents = true
      p.hidesOnDeactivate = false
      p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
      let v = FlippedView(frame: NSRect(origin: .zero, size: screen.frame.size))
      v.wantsLayer = true
      p.contentView = v
      panel = p
      root = v.layer
    }
    panel!.setFrame(screen.frame, display: false)
    panel!.contentView!.frame = NSRect(origin: .zero, size: screen.frame.size)
    panel!.alphaValue = 1
    panel!.orderFrontRegardless()
    return root!
  }

  func num(_ d: [String: Any], _ k: String) -> CGFloat? {
    if let v = d[k] as? Double { return CGFloat(v) }
    if let v = d[k] as? Int { return CGFloat(v) }
    return nil
  }

  func stroke(_ path: CGPath, width: CGFloat = 3.5, delay: CFTimeInterval, duration: CFTimeInterval = 0.55) -> CAShapeLayer {
    let l = CAShapeLayer()
    l.path = path
    l.fillColor = nil
    l.strokeColor = ink.cgColor
    l.lineWidth = width
    l.lineCap = .round
    l.lineJoin = .round
    l.shadowColor = NSColor.black.cgColor
    l.shadowOpacity = 0.45
    l.shadowRadius = 3
    l.shadowOffset = .zero
    l.strokeEnd = 1
    let a = CABasicAnimation(keyPath: "strokeEnd")
    a.fromValue = 0
    a.toValue = 1
    a.duration = duration
    a.beginTime = CACurrentMediaTime() + delay
    a.fillMode = .backwards
    a.timingFunction = CAMediaTimingFunction(controlPoints: 0.4, 0, 0.2, 1)
    l.add(a, forKey: "draw")
    return l
  }

  /// A dark glass speech bubble with white text that pops in.
  func bubble(_ text: String, near p: CGPoint, above: Bool, delay: CFTimeInterval, in bounds: CGSize) -> CALayer {
    let font = NSFont.systemFont(ofSize: 14, weight: .semibold)
    let maxW: CGFloat = 320
    let size = (text as NSString).boundingRect(with: NSSize(width: maxW, height: 400), options: [.usesLineFragmentOrigin], attributes: [.font: font]).size
    let w = ceil(size.width) + 22, h = ceil(size.height) + 14
    var x = p.x, y = above ? p.y - h - 8 : p.y + 8
    x = max(8, min(x, bounds.width - w - 8))
    y = max(8, min(y, bounds.height - h - 8))
    let b = CALayer()
    b.frame = CGRect(x: x, y: y, width: w, height: h)
    b.backgroundColor = NSColor(white: 0.07, alpha: 0.92).cgColor
    b.cornerRadius = 10
    b.borderWidth = 0.75
    b.borderColor = NSColor(white: 1, alpha: 0.18).cgColor
    b.shadowColor = NSColor.black.cgColor
    b.shadowOpacity = 0.4
    b.shadowRadius = 10
    b.shadowOffset = CGSize(width: 0, height: 4)
    let accent = CALayer()
    accent.frame = CGRect(x: 0, y: 0, width: 3.5, height: h)
    accent.backgroundColor = ink.cgColor
    accent.cornerRadius = 1.75
    b.addSublayer(accent)
    let t = CATextLayer()
    t.frame = CGRect(x: 12, y: 7, width: w - 20, height: h - 14)
    t.string = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: NSColor.white])
    t.isWrapped = true
    t.contentsScale = NSScreen.main?.backingScaleFactor ?? 2
    b.addSublayer(t)
    let pop = CASpringAnimation(keyPath: "transform.scale")
    pop.fromValue = 0.6
    pop.toValue = 1
    pop.stiffness = 300
    pop.damping = 16
    pop.duration = pop.settlingDuration
    pop.beginTime = CACurrentMediaTime() + delay
    pop.fillMode = .backwards
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 0
    fade.toValue = 1
    fade.duration = 0.2
    fade.beginTime = CACurrentMediaTime() + delay
    fade.fillMode = .backwards
    b.add(pop, forKey: "pop")
    b.add(fade, forKey: "fade")
    return b
  }

  /// items: [{type: box|circle|arrow|highlight|underline|note, x, y, w, h, x2, y2, label}], seconds
  func draw(_ json: String) {
    guard let data = json.data(using: .utf8), let spec = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
    let items = spec["items"] as? [[String: Any]] ?? []
    let seconds = (spec["seconds"] as? Double) ?? 14
    let keep = (spec["keep"] as? Bool) ?? false
    let root = ensure()
    if !keep { root.sublayers?.forEach { $0.removeFromSuperlayer() } }
    let bounds = root.bounds.size
    CATransaction.begin()
    for (i, it) in items.prefix(12).enumerated() {
      let delay = Double(i) * 0.35
      let type = it["type"] as? String ?? "box"
      let x = num(it, "x") ?? 0, y = num(it, "y") ?? 0
      let w = num(it, "w") ?? 0, h = num(it, "h") ?? 0
      let label = (it["label"] as? String ?? it["text"] as? String ?? "").trimmingCharacters(in: .whitespaces)
      var anchor = CGPoint(x: x, y: y)
      var above = true
      switch type {
      case "circle":
        let r = CGRect(x: x, y: y, width: w, height: h).insetBy(dx: -10, dy: -8)
        root.addSublayer(stroke(CGPath(ellipseIn: r, transform: nil), delay: delay))
        anchor = CGPoint(x: r.minX, y: r.minY)
      case "arrow":
        let x2 = num(it, "x2") ?? x, y2 = num(it, "y2") ?? y
        let path = CGMutablePath()
        path.move(to: CGPoint(x: x, y: y))
        let mid = CGPoint(x: (x + x2) / 2, y: (y + y2) / 2)
        let dx = x2 - x, dy = y2 - y
        path.addQuadCurve(to: CGPoint(x: x2, y: y2), control: CGPoint(x: mid.x - dy * 0.15, y: mid.y + dx * 0.15))
        root.addSublayer(stroke(path, delay: delay))
        let ang = atan2(y2 - (mid.y + dx * 0.15), x2 - (mid.x - dy * 0.15))
        let head = CGMutablePath()
        let L: CGFloat = 16
        head.move(to: CGPoint(x: x2 - L * cos(ang - 0.45), y: y2 - L * sin(ang - 0.45)))
        head.addLine(to: CGPoint(x: x2, y: y2))
        head.addLine(to: CGPoint(x: x2 - L * cos(ang + 0.45), y: y2 - L * sin(ang + 0.45)))
        root.addSublayer(stroke(head, delay: delay + 0.45, duration: 0.18))
        anchor = CGPoint(x: x - 20, y: y)
        above = y2 >= y
      case "highlight":
        let hl = CALayer()
        hl.frame = CGRect(x: x - 4, y: y - 2, width: w + 8, height: h + 4)
        hl.backgroundColor = marker.cgColor
        hl.cornerRadius = 4
        hl.anchorPoint = CGPoint(x: 0, y: 0.5)
        hl.position = CGPoint(x: x - 4, y: y + h / 2)
        let grow = CABasicAnimation(keyPath: "transform.scale.x")
        grow.fromValue = 0
        grow.toValue = 1
        grow.duration = 0.45
        grow.beginTime = CACurrentMediaTime() + delay
        grow.fillMode = .backwards
        grow.timingFunction = CAMediaTimingFunction(name: .easeOut)
        hl.add(grow, forKey: "grow")
        root.addSublayer(hl)
      case "underline":
        let path = CGMutablePath()
        path.move(to: CGPoint(x: x, y: y + h + 3))
        path.addLine(to: CGPoint(x: x + w, y: y + h + 3))
        root.addSublayer(stroke(path, delay: delay, duration: 0.4))
      case "note":
        break
      default:  // box
        let r = CGRect(x: x, y: y, width: w, height: h).insetBy(dx: -6, dy: -5)
        root.addSublayer(stroke(CGPath(roundedRect: r, cornerWidth: 9, cornerHeight: 9, transform: nil), delay: delay))
        anchor = CGPoint(x: r.minX, y: r.minY)
        if r.minY < 60 { anchor = CGPoint(x: r.minX, y: r.maxY); above = false }
      }
      if !label.isEmpty {
        root.addSublayer(bubble(label, near: anchor, above: type == "note" ? false : above, delay: delay + (type == "note" ? 0 : 0.4), in: bounds))
      }
    }
    CATransaction.commit()
    clearTimer?.invalidate()
    if seconds > 0 {
      clearTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in self?.clear() }
    }
  }

  func clear() {
    clearTimer?.invalidate()
    guard let p = panel, p.isVisible else { return }
    NSAnimationContext.runAnimationGroup({ ctx in
      ctx.duration = 0.35
      p.animator().alphaValue = 0
    }, completionHandler: { [weak self] in
      self?.root?.sublayers?.forEach { $0.removeFromSuperlayer() }
      p.orderOut(nil)
    })
  }
}

let overlay = Overlay()

// MARK: - "Hey Kairo": always-on wake word with Apple's on-device speech recognition
// Audio never leaves the Mac: if on-device recognition is unavailable, the feature stays off.
// Only the words after "Kairo" are sent to Kairo; everything else is discarded right away.

let debugOn = ProcessInfo.processInfo.environment["KAIRO_DEBUG"] != nil
func dbg(_ s: String) { if debugOn { fputs("[helper] \(s)\n", stderr) } }

final class WakeListener {
  let engine = AVAudioEngine()
  var recognizer: SFSpeechRecognizer?
  var request: SFSpeechAudioBufferRecognitionRequest?
  var task: SFSpeechRecognitionTask?
  var enabled = false
  var paused = false
  var tapInstalled = false
  var armed = false  // name heard, collecting the request
  var carried = false  // armed from the previous pass: everything heard now is the request
  var armedAt = Date()
  var command = ""
  var lastChange = Date()
  var startedAt = Date()
  var generation = 0
  var timer: Timer?
  // Audio of the current pass, so the request can go to Whisper for accuracy.
  // Only audio from the name onward is ever written out; the rest is dropped with the pass.
  let audioQ = DispatchQueue(label: "kairo.wake.audio")
  var buffers: [AVAudioPCMBuffer] = []
  var passSeconds: Double = 0
  var nameAt: Double = -1  // seconds into the pass where the name started
  // How on-device recognition tends to spell "Kairo".
  let names = ["kairo", "cairo", "kyro", "kiro", "kairos", "kyra", "kero", "cairo's", "kairo's", "chiro", "kyron", "gyro", "kairoh"]

  func enable() {
    enabled = true
    dbg("wake: enable, speech auth status \(SFSpeechRecognizer.authorizationStatus().rawValue)")
    SFSpeechRecognizer.requestAuthorization { status in
      dbg("wake: auth callback \(status.rawValue)")
      DispatchQueue.main.async {
        guard status == .authorized else {
          emit("wake-error Speech recognition is off for this app. Allow it in System Settings > Privacy & Security > Speech Recognition, then restart Kairo.")
          return
        }
        withMicrophone { self.startEngine() }
      }
    }
  }

  func pickRecognizer() -> SFSpeechRecognizer? {
    let forced = ProcessInfo.processInfo.environment["KAIRO_WAKE_LOCALE"].map { [$0] } ?? []
    // US English hears the name "Kairo" best (it honours contextual strings); Whisper handles the request itself.
    for id in forced + ["en-US", Locale.current.identifier, "en-GB", "en-IN"] {
      if let r = SFSpeechRecognizer(locale: Locale(identifier: id)), r.supportsOnDeviceRecognition { return r }
    }
    return nil
  }

  func startEngine() {
    guard enabled, !engine.isRunning else { return }
    recognizer = recognizer ?? pickRecognizer()
    dbg("wake: recognizer \(recognizer?.locale.identifier ?? "none")")
    guard recognizer != nil else {
      emit("wake-error On-device speech is not available. Turn on Dictation once in System Settings > Keyboard so macOS downloads it.")
      return
    }
    let input = engine.inputNode
    if !tapInstalled {
      input.installTap(onBus: 0, bufferSize: 2048, format: input.outputFormat(forBus: 0)) { [weak self] buf, _ in
        guard let self else { return }
        self.request?.append(buf)
        if let c = Self.copy(buf) {
          self.audioQ.async {
            self.buffers.append(c)
            self.passSeconds += Double(c.frameLength) / c.format.sampleRate
            if self.buffers.count > 1400 { self.buffers.removeFirst(200) }  // hard cap, about a minute
          }
        }
      }
      tapInstalled = true
    }
    engine.prepare()
    do { try engine.start() } catch {
      emit("wake-error Could not start the microphone for Hey Kairo: \(error.localizedDescription)")
      return
    }
    dbg("wake: engine running")
    begin()
    if timer == nil {
      timer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in self?.tick() }
    }
  }

  /// Starts a fresh recognition pass (forgets everything heard so far).
  /// keepArmed: the name was just said and the person paused: the next words are the request.
  func begin(keepArmed: Bool = false) {
    task?.cancel()
    generation += 1
    let gen = generation
    let req = SFSpeechAudioBufferRecognitionRequest()
    req.shouldReportPartialResults = true
    req.requiresOnDeviceRecognition = true
    req.contextualStrings = ["Kairo", "Hey Kairo", "Okay Kairo"]
    if #available(macOS 13, *) { req.addsPunctuation = true }
    // Pre-roll: carry the last 1.5 s into the new pass, so a sentence that starts while the
    // recognizer restarts ("Hey Kairo…") is not cut off.
    let preroll: [AVAudioPCMBuffer] = audioQ.sync {
      var keep: [AVAudioPCMBuffer] = []
      var secs: Double = 0
      for b in buffers.reversed() {
        secs += Double(b.frameLength) / b.format.sampleRate
        keep.insert(b, at: 0)
        if secs >= 1.5 { break }
      }
      buffers = keep
      passSeconds = secs
      return keep
    }
    for b in preroll { req.append(b) }
    request = req
    armed = keepArmed
    carried = keepArmed
    command = ""
    nameAt = keepArmed ? 0 : -1
    startedAt = Date()
    lastChange = Date()
    task = recognizer?.recognitionTask(with: req) { [weak self] result, error in
      DispatchQueue.main.async {
        guard let self, gen == self.generation, !self.paused else { return }
        if let r = result {
          dbg("wake: heard \"\(r.bestTranscription.formattedString.suffix(80))\"")
          self.heard(r.bestTranscription.formattedString, r.bestTranscription.segments)
          if r.isFinal { self.finish() }
        } else if let error {
          dbg("wake: pass ended \(error.localizedDescription)")
          // Recognition ends now and then (timeouts, silence): just start again.
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { if gen == self.generation { self.begin() } }
        }
      }
    }
  }

  /// Finds the name; returns the text after it.
  func afterName(_ text: String) -> String? {
    let lower = text.lowercased()
    var best: Range<String.Index>?
    for n in names {
      var from = lower.startIndex
      while let r = lower.range(of: n, range: from..<lower.endIndex) {
        let beforeOk = r.lowerBound == lower.startIndex || !lower[lower.index(before: r.lowerBound)].isLetter
        let afterOk = r.upperBound == lower.endIndex || !lower[r.upperBound].isLetter
        if beforeOk && afterOk, best == nil || r.lowerBound < best!.lowerBound { best = r }
        from = r.upperBound
      }
    }
    guard let b = best else { return nil }
    let offset = lower.distance(from: lower.startIndex, to: b.upperBound)
    let rest = String(text.dropFirst(offset))
    return rest.trimmingCharacters(in: CharacterSet(charactersIn: " ,.!?:;-").union(.whitespacesAndNewlines))
  }

  func heard(_ text: String, _ segments: [SFTranscriptionSegment]) {
    if carried && afterName(text) == nil {
      let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
      if t != command { command = t; lastChange = Date() }
      return
    }
    if let rest = afterName(text) {
      if !armed || carried {
        armed = true
        carried = false
        armedAt = Date()
        emit("wake")
        // Where the name starts: from word timings when given, else about 2 s before now.
        let seg = segments.first { names.contains($0.substring.lowercased().trimmingCharacters(in: .punctuationCharacters)) }
        let now = audioQ.sync { passSeconds }
        nameAt = (seg?.timestamp ?? 0) > 0 ? max(0, seg!.timestamp - 0.3) : max(0, now - 2.0)
      }
      if rest != command { command = rest; lastChange = Date() }
    }
  }

  func tick() {
    guard enabled, !paused, engine.isRunning else { return }
    let quiet = Date().timeIntervalSince(lastChange)
    if armed {
      if !command.isEmpty && quiet > 1.6 { finish() }
      else if command.isEmpty && Date().timeIntervalSince(armedAt) > 6 { emit("wake-cancel"); begin() }
    } else if Date().timeIntervalSince(startedAt) > 45 {
      begin()  // keep each pass short: lower memory, nothing kept for long
    }
  }

  func finish() {
    // Name said, then a pause: keep listening for the request in a new pass.
    if armed && command.isEmpty && Date().timeIntervalSince(armedAt) < 6 { return begin(keepArmed: true) }
    if armed {
      let c = command.trimmingCharacters(in: .whitespacesAndNewlines)
      if c.isEmpty {
        emit("wake-cancel")
      } else {
        if let path = writeRequestAudio() { emit("wake-audio \(path)") }
        emit("wake-text \(c)")
      }
    }
    begin()
  }

  static func copy(_ b: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
    guard let c = AVAudioPCMBuffer(pcmFormat: b.format, frameCapacity: b.frameLength), let src = b.floatChannelData, let dst = c.floatChannelData else { return nil }
    c.frameLength = b.frameLength
    for ch in 0..<Int(b.format.channelCount) { memcpy(dst[ch], src[ch], Int(b.frameLength) * MemoryLayout<Float>.size) }
    return c
  }

  /// Writes the audio from the name to now as a WAV (16-bit), for Whisper. Nothing before the name.
  func writeRequestAudio() -> String? {
    let t0 = max(0, nameAt)
    let path = NSTemporaryDirectory() + "kairo-wake-\(getpid())-\(Int(Date().timeIntervalSince1970 * 1000)).wav"
    return audioQ.sync { () -> String? in
      guard let fmt = buffers.first?.format else { return nil }
      let settings: [String: Any] = [
        AVFormatIDKey: Int(kAudioFormatLinearPCM), AVSampleRateKey: fmt.sampleRate,
        AVNumberOfChannelsKey: Int(fmt.channelCount), AVLinearPCMBitDepthKey: 16,
        AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
      ]
      guard let file = try? AVAudioFile(forWriting: URL(fileURLWithPath: path), settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false) else { return nil }
      var pos: Double = 0
      var wrote = false
      for b in buffers {
        let dur = Double(b.frameLength) / fmt.sampleRate
        if pos + dur >= t0 {
          try? file.write(from: b)
          wrote = true
        }
        pos += dur
      }
      return wrote ? path : nil
    }
  }

  func pause() {
    guard enabled, !paused else { return }
    paused = true
    generation += 1
    task?.cancel()
    task = nil
    request = nil
    engine.stop()
  }

  func resume() {
    guard enabled, paused else { return }
    paused = false
    startEngine()
  }

  func disable() {
    pause()
    enabled = false
    paused = false
    timer?.invalidate()
    timer = nil
  }
}

let wake = WakeListener()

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
    if parts.count >= 2, let sec = Double(parts[1]) { recorder.noSpeechLimit = max(2, min(15, sec)) }
  case "ocr" where parts.count >= 3:
    ocr(id: parts[1], path: parts[2])
  case "draw" where parts.count >= 2:
    overlay.draw(parts[1...].joined(separator: " "))
  case "clear-draw":
    overlay.clear()
  case "wake" where parts.count >= 2:
    switch parts[1] {
    case "on": wake.enable()
    case "off": wake.disable()
    case "pause": wake.pause()
    case "resume": wake.resume()
    default: break
    }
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
  // Left and right keys both count for "control", "option", "command" and "shift".
  let keys: [String: ([UInt16], NSEvent.ModifierFlags)] = [
    "fn": ([63], .function), "globe": ([63], .function),
    "control": ([59, 62], .control), "ctrl": ([59, 62], .control),
    "option": ([58, 61], .option), "alt": ([58, 61], .option),
    "command": ([55, 54], .command), "cmd": ([55, 54], .command),
    "shift": ([56, 60], .shift),
    "right_option": ([61], .option), "right_alt": ([61], .option),
    "right_command": ([54], .command), "right_cmd": ([54], .command),
    "right_control": ([62], .control), "right_ctrl": ([62], .control),
    "right_shift": ([60], .shift),
  ]
  guard let (codes, flag) = keys[name] else {
    fputs("Unknown key \"\(name)\". Use control, option, command, shift, fn or right_option.\n", stderr)
    exit(2)
  }
  if !AXIsProcessTrusted() {
    fputs("Accessibility permission is needed to watch the \(name) key. Turn it on for your terminal app in System Settings > Privacy & Security > Accessibility, then restart it.\n", stderr)
    exit(3)
  }
  var isDown = false
  var spoiled = false  // the key was used as a modifier (ctrl+C, ctrl+click…): not a voice press
  let spoil = {
    if isDown && !spoiled {
      spoiled = true
      emit("cancel")
    }
  }
  NSEvent.addGlobalMonitorForEvents(matching: [.flagsChanged, .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel]) { e in
    if e.type != .flagsChanged { return spoil() }
    if !codes.contains(e.keyCode) { return spoil() }  // another modifier joined in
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
