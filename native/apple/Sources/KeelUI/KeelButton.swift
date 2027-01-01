import SwiftUI

/// A labelled action. The whole shape takes the tap, and the height grows with the label.
public struct KeelButton: View {
    public enum Variant: Sendable { case primary, secondary, quiet, danger }

    private let label: String
    private let variant: Variant
    private let busy: Bool
    private let fillsWidth: Bool
    private let action: () -> Void

    public init(_ label: String, variant: Variant = .secondary, busy: Bool = false, fillsWidth: Bool = true,
                action: @escaping () -> Void) {
        self.label = label
        self.variant = variant
        self.busy = busy
        self.fillsWidth = fillsWidth
        self.action = action
    }

    public var body: some View {
        Button(label, action: action)
            .buttonStyle(KeelButtonStyle(variant: variant, busy: busy, fillsWidth: fillsWidth))
            .disabled(busy)
            .accessibilityLabel(label)
    }
}

private struct KeelButtonStyle: ButtonStyle {
    let variant: KeelButton.Variant
    let busy, fillsWidth: Bool
    @Environment(\.keelTokens) private var tokens
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: tokens.radius.control, style: .circular)
        // The label keeps its place while busy, so the button keeps its size.
        configuration.label
            .opacity(busy ? 0 : 1)
            .overlay { if busy { ProgressView().tint(ink) } }
            .font(.headline)
            .multilineTextAlignment(.center)
            .foregroundStyle(ink)
            .padding(.horizontal, tokens.gap(4))
            .padding(.vertical, tokens.gap(2))
            .frame(maxWidth: fillsWidth ? .infinity : nil, minHeight: max(tokens.size.controlLg, 44))
            .background(fill, in: shape)
            .contentShape(shape)
            .opacity(configuration.isPressed ? 0.75 : enabled || busy ? 1 : 0.45)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }

    // Each ink and fill is a pair whose contrast the theme checks.
    private var ink: Color {
        switch variant {
        case .primary: tokens.colors.accentInk
        case .secondary: tokens.colors.fg
        case .quiet: tokens.colors.accent
        case .danger: tokens.status.danger.fg
        }
    }

    private var fill: Color {
        switch variant {
        case .primary: tokens.colors.accentFill
        case .secondary: tokens.colors.inset
        case .quiet: .clear
        case .danger: tokens.status.danger.soft
        }
    }
}
