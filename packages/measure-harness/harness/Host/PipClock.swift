import AVFoundation
import AVKit
import CoreMedia
import UIKit

/// Picture-in-Picture clock: a 192x108 frame whose bars encode host time, so every screen-recording frame carries true time.
/// Top band: bar at x = fract(t) (1 s period). Bottom band: bar at x = fract(t / 10) (10 s period).
final class PipClock: NSObject, AVPictureInPictureSampleBufferPlaybackDelegate {
  static let shared = PipClock()
  let layer = AVSampleBufferDisplayLayer()
  var pip: AVPictureInPictureController?
  var timer: DispatchSourceTimer?
  var player: AVAudioPlayer?
  let W = 192, H = 108
  var pool: CVPixelBufferPool?
  var fmt: CMVideoFormatDescription?

  func setup() {
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback, options: [.mixWithOthers])
    try? AVAudioSession.sharedInstance().setActive(true)
    // silent looping audio keeps the app alive in the background
    let sr = 8000.0, n = 8000
    var data = Data()
    func le32(_ v: UInt32) { var x = v.littleEndian; data.append(Data(bytes: &x, count: 4)) }
    func le16(_ v: UInt16) { var x = v.littleEndian; data.append(Data(bytes: &x, count: 2)) }
    data.append("RIFF".data(using: .ascii)!); le32(UInt32(36 + n * 2)); data.append("WAVEfmt ".data(using: .ascii)!)
    le32(16); le16(1); le16(1); le32(UInt32(sr)); le32(UInt32(sr) * 2); le16(2); le16(16)
    data.append("data".data(using: .ascii)!); le32(UInt32(n * 2)); data.append(Data(count: n * 2))
    player = try? AVAudioPlayer(data: data); player?.numberOfLoops = -1; player?.volume = 0; player?.play()

    let attrs: [String: Any] = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                                kCVPixelBufferWidthKey as String: W, kCVPixelBufferHeightKey as String: H,
                                kCVPixelBufferIOSurfacePropertiesKey as String: [:]]
    CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &pool)
    var tb: CMTimebase?
    CMTimebaseCreateWithSourceClock(allocator: nil, sourceClock: CMClockGetHostTimeClock(), timebaseOut: &tb)
    CMTimebaseSetTime(tb!, time: CMClockGetTime(CMClockGetHostTimeClock()))
    CMTimebaseSetRate(tb!, rate: 1)
    layer.controlTimebase = tb
    layer.videoGravity = .resizeAspect
    let t = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "pipclock", qos: .userInteractive))
    t.schedule(deadline: .now(), repeating: .milliseconds(8))
    t.setEventHandler { [weak self] in self?.tick() }
    t.resume(); timer = t
    let src = AVPictureInPictureController.ContentSource(sampleBufferDisplayLayer: layer, playbackDelegate: self)
    pip = AVPictureInPictureController(contentSource: src)
    pip?.canStartPictureInPictureAutomaticallyFromInline = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { self.start() }
  }

  func tick() {
    let now = CMClockGetTime(CMClockGetHostTimeClock())
    let ts = CMTimeGetSeconds(now) + 0.016 // present slightly ahead
    guard let pool else { return }
    var pbOut: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pbOut)
    guard let pb = pbOut else { return }
    CVPixelBufferLockBaseAddress(pb, [])
    let base = CVPixelBufferGetBaseAddress(pb)!.assumingMemoryBound(to: UInt8.self)
    let bpr = CVPixelBufferGetBytesPerRow(pb)
    memset(base, 0, bpr * H)
    let f1 = ts - floor(ts), f10 = ts / 10 - floor(ts / 10)
    let x1 = Int(f1 * Double(W - 6)), x10 = Int(f10 * Double(W - 6))
    for y in 0..<H {
      let row = base + y * bpr
      let x = y < H / 2 ? x1 : x10
      let (b, g, r): (UInt8, UInt8, UInt8) = y < H / 2 ? (0, 255, 0) : (255, 0, 255) // green top, magenta bottom
      for xx in x..<(x + 6) { row[xx * 4] = b; row[xx * 4 + 1] = g; row[xx * 4 + 2] = r; row[xx * 4 + 3] = 255 }
    }
    CVPixelBufferUnlockBaseAddress(pb, [])
    if fmt == nil { CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: pb, formatDescriptionOut: &fmt) }
    var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: 120), presentationTimeStamp: CMTime(seconds: ts, preferredTimescale: 1_000_000_000), decodeTimeStamp: .invalid)
    var sb: CMSampleBuffer?
    CMSampleBufferCreateReadyWithImageBuffer(allocator: nil, imageBuffer: pb, formatDescription: fmt!, sampleTiming: &timing, sampleBufferOut: &sb)
    if let sb {
      DispatchQueue.main.async {
        let renderer = self.layer.sampleBufferRenderer
        if renderer.status == .failed { renderer.flush() }
        renderer.enqueue(sb)
      }
    }
  }

  func start() { pip?.startPictureInPicture() }
  func stop() { pip?.stopPictureInPicture() }

  // MARK: playback delegate
  func pictureInPictureController(_ c: AVPictureInPictureController, setPlaying playing: Bool) {}
  func pictureInPictureControllerTimeRangeForPlayback(_ c: AVPictureInPictureController) -> CMTimeRange {
    CMTimeRange(start: .negativeInfinity, duration: .positiveInfinity)
  }
  func pictureInPictureControllerIsPlaybackPaused(_ c: AVPictureInPictureController) -> Bool { false }
  func pictureInPictureController(_ c: AVPictureInPictureController, didTransitionToRenderSize newRenderSize: CMVideoDimensions) {}
  func pictureInPictureController(_ c: AVPictureInPictureController, skipByInterval skipInterval: CMTime) async {}
}

final class PipLayerView: UIView {
  override func layoutSubviews() { super.layoutSubviews(); PipClock.shared.layer.frame = bounds }
}
