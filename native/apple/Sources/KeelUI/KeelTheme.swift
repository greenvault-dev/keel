import SwiftUI

/// The light and dark values of one theme, decoded from the file `keel-studio native` writes.
public struct KeelTheme: Decodable, Equatable, Sendable {
    public let id: String
    public let light, dark: KeelTokens

    private enum Key: String, CodingKey { case version, id, light, dark }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Key.self)
        let version = try values.decode(Int.self, forKey: .version)
        guard version == 1 else {
            throw DecodingError.dataCorruptedError(forKey: .version, in: values, debugDescription: "Unknown theme version \(version)")
        }
        id = try values.decode(String.self, forKey: .id)
        light = try values.decode(KeelTokens.self, forKey: .light)
        dark = try values.decode(KeelTokens.self, forKey: .dark)
    }

    public func tokens(_ scheme: ColorScheme) -> KeelTokens { scheme == .dark ? dark : light }

    public static func load(_ name: String, in bundle: Bundle = .main) throws -> KeelTheme {
        guard let url = bundle.url(forResource: name, withExtension: "json") else { throw CocoaError(.fileNoSuchFile) }
        return try JSONDecoder().decode(KeelTheme.self, from: Data(contentsOf: url))
    }
}

/// Theme values of one mode. Text styles are absent because system styles follow Dynamic Type.
public struct KeelTokens: Decodable, Equatable, Sendable {
    public struct Colors: Decodable, Equatable, Sendable {
        @KeelColor public var bg: Color
        @KeelColor public var raised: Color
        @KeelColor public var elevated: Color
        @KeelColor public var inset: Color
        @KeelColor public var fg: Color
        @KeelColor public var muted: Color
        @KeelColor public var subtle: Color
        @KeelColor public var line: Color
        @KeelColor public var lineStrong: Color
        @KeelColor public var accent: Color
        @KeelColor public var accentFill: Color
        @KeelColor public var accentInk: Color
        @KeelColor public var accentSoft: Color
        @KeelColor public var focus: Color
        @KeelColor public var selection: Color

        enum CodingKeys: String, CodingKey, CaseIterable {
            case bg, fg, line, accent, focus, selection
            case raised = "bg-raised", elevated = "bg-elevated", inset = "bg-inset"
            case muted = "fg-muted", subtle = "fg-subtle", lineStrong = "line-strong"
            case accentFill = "accent-fill", accentInk = "accent-ink", accentSoft = "accent-soft"
        }
    }

    public struct Status: Decodable, Equatable, Sendable {
        public struct Tone: Decodable, Equatable, Sendable {
            @KeelColor public var fg: Color
            @KeelColor public var fill: Color
            @KeelColor public var ink: Color
            @KeelColor public var soft: Color
        }
        public let neutral, success, warning, danger, info: Tone
    }

    public struct Radius: Decodable, Equatable, Sendable {
        public let inline, control, field, row, card, surface, pill: CGFloat
    }

    public struct Size: Decodable, Equatable, Sendable {
        public let controlSm, controlMd, controlLg, row: CGFloat
    }

    public let colors: Colors
    public let status: Status
    public let radius: Radius
    public let size: Size
    let space: [Int: CGFloat]

    /// A step of the spacing scale. Use the steps the theme defines: 0 to 6, 8, 10, 12 and 16.
    public func gap(_ step: Int) -> CGFloat {
        guard let value = space[step] else { preconditionFailure("The spacing scale has no step \(step)") }
        return value
    }
}

@propertyWrapper
public struct KeelColor: Decodable, Equatable, Sendable {
    public let wrappedValue: Color

    public init(from decoder: Decoder) throws {
        let values = try decoder.singleValueContainer()
        let hex = try values.decode(String.self)
        guard let rgb = Self.parse(hex) else {
            throw DecodingError.dataCorruptedError(in: values, debugDescription: "Expected #rrggbb, found \(hex)")
        }
        func channel(_ shift: UInt32) -> Double { Double(rgb >> shift & 255) / 255 }
        wrappedValue = Color(.sRGB, red: channel(16), green: channel(8), blue: channel(0))
    }

    static func parse(_ hex: String) -> UInt32? {
        guard hex.utf8.count == 7, hex.first == "#", hex.dropFirst().allSatisfy(\.isHexDigit) else { return nil }
        return UInt32(hex.dropFirst(), radix: 16)
    }
}

private struct TokensKey: EnvironmentKey { static let defaultValue: KeelTokens? = nil }

extension EnvironmentValues {
    // SwiftUI may read a value before it writes it, so the theme is set here and never through the guarded getter.
    fileprivate var storedTokens: KeelTokens? {
        get { self[TokensKey.self] }
        set { self[TokensKey.self] = newValue }
    }

    /// The values of the nearest `keelTheme(_:)` for the current colour scheme.
    public var keelTokens: KeelTokens {
        guard let tokens = storedTokens else { preconditionFailure("Apply keelTheme(_:) above Keel controls") }
        return tokens
    }
}

private struct Themed: ViewModifier {
    let theme: KeelTheme
    @Environment(\.colorScheme) private var scheme

    func body(content: Content) -> some View {
        let tokens = theme.tokens(scheme)
        content.environment(\.storedTokens, tokens).tint(tokens.colors.accent)
    }
}

extension View {
    /// Supplies the theme to Keel controls and tints system controls. Apply it once at the root.
    public func keelTheme(_ theme: KeelTheme) -> some View { modifier(Themed(theme: theme)) }
}
