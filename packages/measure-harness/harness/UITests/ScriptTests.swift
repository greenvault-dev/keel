import XCTest

/// Runs a command script from env MSCRIPT (commands separated by " ; ", words by single spaces).
/// The script is validated before it gets here (parseScript in the package entry); every case
/// below is one op of that parser, and a test holds the two lists equal.
final class ScriptTests: XCTestCase {
  static let springboard = "com.apple.springboard"
  var app: XCUIApplication = XCUIApplication(bundleIdentifier: ScriptTests.springboard)
  var appBundle = ScriptTests.springboard

  func log(_ s: String) { print(String(format: "MLOG %.3f ", Date().timeIntervalSince1970) + s) }

  func attachShot(_ name: String) {
    let s = XCUIScreen.main.screenshot()
    let a = XCTAttachment(screenshot: s); a.name = name; a.lifetime = .keepAlways; add(a)
    log("shot \(name)")
  }
  func attachTree(_ name: String) {
    let a = XCTAttachment(string: app.debugDescription); a.name = name; a.lifetime = .keepAlways; add(a)
    log("tree \(name)")
  }
  func coord(_ x: Double, _ y: Double) -> XCUICoordinate {
    app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
  }
  func nums(_ s: Substring) -> [Double] { s.split(separator: ",").map { Double($0)! } }

  var guardApp: XCUIApplication?
  func checkGuard() {
    if let g = guardApp, g.state != .runningForeground {
      log("GUARD FAIL: \(g) not foreground, aborting"); XCTFail("guard"); fatalError("guard")
    }
  }
  /// path x0,y0 m:x,y,dur h:dur ... [shots:t1,t2] [trees:t1]; marks are named after the
  /// command number, so two paths in one script never share an attachment name.
  func runPath(_ args: [Substring], command: Int) {
    checkGuard()
    let p0 = nums(args[0]); var x = p0[0], y = p0[1], t = 0.05
    var pts: [NSNumber] = [x, y, t].map { NSNumber(value: $0) }
    var shots: [Double] = [], trees: [Double] = []
    for a in args.dropFirst() {
      let parts = a.split(separator: ":", maxSplits: 1); let v = nums(parts[1])
      switch parts[0] {
      case "m", "e": // linear or ease-out move
        let (tx, ty, d) = (v[0], v[1], v[2]); let n = max(1, Int(d * 60))
        for i in 1...n {
          var f = Double(i) / Double(n); if parts[0] == "e" { f = 1 - pow(1 - f, 2) }
          pts += [x + (tx - x) * f, y + (ty - y) * f, t + d * Double(i) / Double(n)].map { NSNumber(value: $0) }
        }
        x = tx; y = ty; t += d
      case "M": // endpoint only (synthesizer interpolates)
        pts += [v[0], v[1], t + v[2]].map { NSNumber(value: $0) }; x = v[0]; y = v[1]; t += v[2]
      case "H":
        pts += [x, y, t + v[0]].map { NSNumber(value: $0) }; t += v[0]
      case "h":
        let n = max(1, Int(v[0] * 30))
        for i in 1...n { pts += [x, y, t + v[0] * Double(i) / Double(n)].map { NSNumber(value: $0) } }
        t += v[0]
      case "shots": shots = v
      case "trees": trees = v
      default: XCTFail("bad seg \(a)")
      }
    }
    let lift = t + 0.01
    log("path start dur=\(lift)")
    let start = Date()
    let done = expectation(description: "path")
    DispatchQueue.global().async {
      var err: NSError?
      let ok = MSynthesizeTouch(pts, lift, &err)
      self.log("path end ok=\(ok) err=\(String(describing: err))")
      done.fulfill()
    }
    // By time, shots before trees at the same time (pathMarks in the package entry names them alike).
    // The time is written in whole milliseconds: XCTest stores the part of a name after its last dot
    // as a file extension.
    var marks = shots.map { ($0, "s") } + trees.map { ($0, "t") }
    marks.sort { $0.0 != $1.0 ? $0.0 < $1.0 : $0.1 < $1.1 }
    for (i, m) in marks.enumerated() {
      let dt = m.0 - Date().timeIntervalSince(start); if dt > 0 { Thread.sleep(forTimeInterval: dt) }
      let ms = Int((m.0 * 1000).rounded())
      if m.1 == "s" { attachShot("path-\(command)-\(i)-at\(ms)ms") } else { attachTree("pathtree-\(command)-\(i)-at\(ms)ms") }
    }
    wait(for: [done], timeout: lift + 30)
  }

  func testScript() throws {
    let script = ProcessInfo.processInfo.environment["MSCRIPT"] ?? ""
    log("script: \(script)")
    for (n, cmd) in script.components(separatedBy: " ; ").enumerated() {
      let w = cmd.split(separator: " ")
      guard let c = w.first else { continue }
      log("cmd \(cmd)")
      switch c {
      case "app": appBundle = String(w[1]); app = XCUIApplication(bundleIdentifier: appBundle)
      case "activate": appBundle = String(w[1]); app = XCUIApplication(bundleIdentifier: appBundle); app.activate()
      case "launch": appBundle = String(w[1]); app = XCUIApplication(bundleIdentifier: appBundle); app.launch()
      case "home": XCUIDevice.shared.press(.home)
      case "wait": Thread.sleep(forTimeInterval: Double(w[1])!)
      case "shot": attachShot(String(w[1]))
      case "tree": attachTree(String(w[1]))
      case "guard": guardApp = XCUIApplication(bundleIdentifier: String(w[1])); checkGuard()
      case "tap": checkGuard(); coord(Double(w[1])!, Double(w[2])!).tap()
      case "press": checkGuard(); coord(Double(w[1])!, Double(w[2])!).press(forDuration: Double(w[3])!)
      case "drag": checkGuard() // drag x0 y0 x1 y1 pressDur velocity holdDur
        coord(Double(w[1])!, Double(w[2])!).press(forDuration: Double(w[5])!, thenDragTo: coord(Double(w[3])!, Double(w[4])!),
          withVelocity: XCUIGestureVelocity(rawValue: CGFloat(Double(w[6])!)), thenHoldForDuration: Double(w[7])!)
      case "path": runPath(Array(w.dropFirst()), command: n + 1)
      case "tapid": checkGuard(); app.descendants(matching: .any)[String(w[1])].firstMatch.tap()
      case "taplabel": checkGuard()
        let label = w.dropFirst().joined(separator: " ")
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch.tap()
      case "exists":
        let label = w.dropFirst().joined(separator: " ")
        log("exists \(label) = \(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch.waitForExistence(timeout: 3))")
      case "type": checkGuard(); app.typeText(w.dropFirst().joined(separator: " "))
      case "frame":
        let label = w.dropFirst().joined(separator: " ")
        let q = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", label))
        for i in 0..<min(q.count, 6) { let e = q.element(boundBy: i); log("frame \(label) #\(i) type=\(e.elementType.rawValue) \(e.frame)") }
      case "tapcontains": checkGuard()
        let label = w.dropFirst().joined(separator: " ")
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", label)).firstMatch.tap()
      case "value": log("value \(w[1]) = \(String(describing: app.descendants(matching: .any)[String(w[1])].firstMatch.value))")
      case "pinch": checkGuard() // pinch cx cy d0 d1 dur  (horizontal two-finger)
        let (cx, cy, d0, d1, d) = (Double(w[1])!, Double(w[2])!, Double(w[3])!, Double(w[4])!, Double(w[5])!)
        var a: [NSNumber] = [], b: [NSNumber] = []; let n = max(1, Int(d * 60))
        for i in 0...n { let f = Double(i) / Double(n); let h = (d0 + (d1 - d0) * f) / 2; let tt = 0.05 + d * f
          a += [cx - h, cy, tt].map { NSNumber(value: $0) }; b += [cx + h, cy, tt].map { NSNumber(value: $0) } }
        var err: NSError?; log("pinch ok=\(MSynthesizeMulti([a, b], 0.1 + d, &err)) \(String(describing: err))")
      case "state": log("state \(app.state.rawValue)")
      case "clock": // clock start|stop: the picture-in-picture clock of the host app, then back.
        // Exempt from the guard: it taps the host app's own buttons, then returns to the app in use.
        let host = XCUIApplication() // the test target: the host app
        host.activate()
        host.descendants(matching: .any)[w[1] == "stop" ? "stopPip" : "startPip"].firstMatch.tap()
        if appBundle == ScriptTests.springboard { XCUIDevice.shared.press(.home) } else { app.activate() }
        log("clock \(w[1])")
      default: XCTFail("unknown \(c)")
      }
    }
    log("script done")
  }
}
