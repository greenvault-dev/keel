import SwiftUI
import UIKit
import XCTest
@testable import KeelUI

final class KeelThemeTests: XCTestCase {
    /// The Android tests read the same file and compare it the same way.
    private func sharedTheme() throws -> [String: Any] {
        let file = URL(fileURLWithPath: #filePath)
            .appendingPathComponent("../../../../../examples/native-comparison/shared/passage.json").standardized
        let passage = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any]
        return try XCTUnwrap(passage?["themes"] as? [String: Any])
    }

    private func decode(_ source: [String: Any]) throws -> KeelTheme {
        try JSONDecoder().decode(KeelTheme.self, from: JSONSerialization.data(withJSONObject: source))
    }

    private func hex(_ color: Color) -> String {
        var (r, g, b, a) = (CGFloat.zero, CGFloat.zero, CGFloat.zero, CGFloat.zero)
        UIColor(color).getRed(&r, green: &g, blue: &b, alpha: &a)
        return String(format: "#%02x%02x%02x", Int((r * 255).rounded()), Int((g * 255).rounded()), Int((b * 255).rounded()))
    }

    func testReadsEveryValueOfTheSharedTheme() throws {
        let source = try sharedTheme()
        let theme = try decode(source)
        for (mode, tokens) in [("light", theme.light), ("dark", theme.dark)] {
            let raw = try XCTUnwrap(source[mode] as? [String: Any])
            var colors = try XCTUnwrap(raw["colors"] as? [String: String])
            let c = tokens.colors
            let read = ["bg": c.bg, "bg-raised": c.raised, "bg-elevated": c.elevated, "bg-inset": c.inset, "fg": c.fg,
                        "fg-muted": c.muted, "fg-subtle": c.subtle, "line": c.line, "line-strong": c.lineStrong,
                        "accent": c.accent, "accent-fill": c.accentFill, "accent-ink": c.accentInk,
                        "accent-soft": c.accentSoft, "focus": c.focus, "selection": c.selection]
            // System sheets and alerts draw their own scrim.
            colors["scrim"] = nil
            XCTAssertEqual(read.mapValues(hex), colors, mode)

            let s = tokens.status
            for (name, tone) in ["neutral": s.neutral, "success": s.success, "warning": s.warning, "danger": s.danger, "info": s.info] {
                let expected = try XCTUnwrap((raw["status"] as? [String: [String: String]])?[name])
                XCTAssertEqual(["fg": tone.fg, "fill": tone.fill, "ink": tone.ink, "soft": tone.soft].mapValues(hex), expected, name)
            }
            let space = try XCTUnwrap(raw["space"] as? [String: Double])
            for (step, value) in space { XCTAssertEqual(tokens.gap(try XCTUnwrap(Int(step))), value) }
            XCTAssertEqual(tokens.radius.card, (raw["radius"] as? [String: Double])?["card"].map { CGFloat($0) })
            XCTAssertEqual(tokens.size.controlLg, (raw["size"] as? [String: Double])?["controlLg"].map { CGFloat($0) })
        }
    }

    /// Applying the theme must not run into the check that reports a missing one.
    @MainActor func testControlsDrawInsideATheme() throws {
        let content = VStack { KeelSection { KeelRow("Row", action: {}) }; KeelButton("Button") {} }
        let host = UIHostingController(rootView: content.keelTheme(try decode(sharedTheme())))
        XCTAssertGreaterThan(host.sizeThatFits(in: CGSize(width: 390, height: 800)).height, 88)
    }

    func testRejectsAnUnknownVersionAndABrokenColor() throws {
        var source = try sharedTheme()
        source["version"] = 2
        XCTAssertThrowsError(try decode(source))
        XCTAssertNil(KeelColor.parse("#12345"))
        XCTAssertNil(KeelColor.parse("#+12345"))
    }
}
