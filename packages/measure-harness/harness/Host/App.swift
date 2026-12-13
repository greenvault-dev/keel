import SwiftUI

@main
struct MeasureApp: App {
  var body: some Scene { WindowGroup { ProbeView() } }
}

struct ProbeView: View {
  @State var on = false
  @State var seg = 0
  @State var seg4 = 0
  @State var sheet = false
  var body: some View {
    NavigationStack {
      List {
        Section("Press") {
          HStack(spacing: 12) {
            Button("Alpha") {}.buttonStyle(.glass).accessibilityIdentifier("pGlassA")
            Button("Beta") {}.buttonStyle(.glass).accessibilityIdentifier("pGlassB")
            Spacer()
          }
          HStack(spacing: 12) {
            Button("Gamma") {}.buttonStyle(.glassProminent).accessibilityIdentifier("pGlassPA")
            Button("Delta") {}.buttonStyle(.glassProminent).accessibilityIdentifier("pGlassPB")
            Spacer()
          }
          HStack(spacing: 12) {
            Button("Epsilon") {}.buttonStyle(.bordered).accessibilityIdentifier("pBordA")
            Button("Zeta") {}.buttonStyle(.bordered).accessibilityIdentifier("pBordB")
            Spacer()
          }
          HStack(spacing: 0) {
            Button {} label: { Image(systemName: "chevron.up").frame(width: 44, height: 44) }.accessibilityIdentifier("pairUp")
            Button {} label: { Image(systemName: "chevron.down").frame(width: 44, height: 44) }.accessibilityIdentifier("pairDown")
          }
          .buttonStyle(.plain)
          .glassEffect(.regular.interactive(), in: .capsule)
          .accessibilityIdentifier("pairPill")
          Picker("Seg4", selection: $seg4) { Text("All").tag(0); Text("Unread").tag(1); Text("Flagged").tag(2); Text("VIP").tag(3) }
            .pickerStyle(.segmented).accessibilityIdentifier("pSeg")
        }
        NavigationLink("Calib") { CalibView() }.accessibilityIdentifier("calib")
        PipHost().frame(width: 192, height: 108)
        Button("Start PiP") { PipClock.shared.start() }.accessibilityIdentifier("startPip")
        Button("Stop PiP") { PipClock.shared.stop() }.accessibilityIdentifier("stopPip")
        Section("Controls") {
          Toggle("Probe toggle", isOn: $on).accessibilityIdentifier("probeToggle")
          Picker("Seg", selection: $seg) { Text("One").tag(0); Text("Two").tag(1); Text("Three").tag(2) }
            .pickerStyle(.segmented).accessibilityIdentifier("probeSeg")
          Button("Present sheet") { sheet = true }.accessibilityIdentifier("probeSheetBtn")
          NavigationLink("Push detail") { Text("Detail").navigationTitle("Detail") }.accessibilityIdentifier("probePush")
        }
        Section("Buttons") {
          Button("Bordered") {}.buttonStyle(.bordered).accessibilityIdentifier("bBordered")
          Button("Prominent") {}.buttonStyle(.borderedProminent).accessibilityIdentifier("bProminent")
          Button("Glass") {}.buttonStyle(.glass).accessibilityIdentifier("bGlass")
          Button("GlassProm") {}.buttonStyle(.glassProminent).accessibilityIdentifier("bGlassProm")
          Button("Large") {}.buttonStyle(.borderedProminent).controlSize(.large).accessibilityIdentifier("bLarge")
          Button("Small") {}.buttonStyle(.bordered).controlSize(.small).accessibilityIdentifier("bSmall")
        }
      }
      .navigationTitle("Probe")
      .toolbar {
        ToolbarItemGroup(placement: .topBarTrailing) {
          Button { } label: { Image(systemName: "square.and.arrow.up") }.accessibilityIdentifier("tbShare")
          Button { } label: { Image(systemName: "plus") }.accessibilityIdentifier("tbPlus")
        }
      }
      .sheet(isPresented: $sheet) {
        Text("Sheet").presentationDetents([.medium, .large]).accessibilityIdentifier("probeSheet")
      }
    }
  }
}

import QuartzCore
struct CalibView: View {
  @State var samples: [(Double, Double)] = []
  @State var summary = "none"
  var body: some View {
    VStack(spacing: 0) {
      TimelineView(.animation) { ctx in
        let t = ctx.date.timeIntervalSinceReferenceDate
        let f = t - floor(t)
        GeometryReader { g in
          Rectangle().fill(Color.red).frame(width: 8, height: 40).position(x: 4 + f * (g.size.width - 8), y: 20)
        }.frame(height: 40)
      }
      Color.gray.opacity(0.3).frame(height: 400)
        .gesture(DragGesture(minimumDistance: 0, coordinateSpace: .global)
          .onChanged { v in samples.append((CACurrentMediaTime(), v.location.x)) }
          .onEnded { v in
            samples.append((CACurrentMediaTime(), v.location.x))
            let t0 = samples.first!.0
            summary = "n=\(samples.count) " + samples.map { String(format: "%.3f:%.1f", $0.0 - t0, $0.1) }.joined(separator: " ")
            samples = []
          })
      Text("log").accessibilityIdentifier("touchlog").accessibilityValue(summary)
      Spacer()
    }.navigationTitle("Calib")
  }
}

struct PipHost: UIViewRepresentable {
  func makeUIView(context: Context) -> PipLayerView {
    let v = PipLayerView(); v.backgroundColor = .black
    if PipClock.shared.pip == nil { PipClock.shared.setup() }
    v.layer.addSublayer(PipClock.shared.layer); return v
  }
  func updateUIView(_ v: PipLayerView, context: Context) {}
}
