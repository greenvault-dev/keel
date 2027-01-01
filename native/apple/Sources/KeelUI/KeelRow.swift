import SwiftUI

/// A card of related rows. Put a `KeelRowDivider` between them.
public struct KeelSection<Content: View>: View {
    private let fill: Color?
    private let content: Content
    @Environment(\.keelTokens) private var tokens

    /// Pass a fill when the card lies on artwork instead of the theme's background.
    public init(fill: Color? = nil, @ViewBuilder content: () -> Content) {
        self.fill = fill
        self.content = content()
    }

    public var body: some View {
        VStack(spacing: 0) { content }
            .background(fill ?? tokens.colors.raised)
            .clipShape(RoundedRectangle(cornerRadius: tokens.radius.card, style: .continuous))
    }
}

public struct KeelRowDivider: View {
    @Environment(\.keelTokens) private var tokens

    public init() {}

    public var body: some View {
        tokens.colors.line.frame(height: 1).padding(.leading, tokens.gap(4)).accessibilityHidden(true)
    }
}

/// A title with an optional lead and trail. The trail moves below the title when both no longer fit on one line.
public struct KeelRow<Lead: View, Trail: View>: View {
    private let title: String
    private let danger: Bool
    private let action: (() -> Void)?
    private let lead: Lead
    private let trail: Trail
    @Environment(\.keelTokens) private var tokens
    @Environment(\.isEnabled) private var enabled

    /// With an action the whole row takes the tap. Without one it is plain content.
    /// An action row without a trail shows the arrow of a row that opens something, unless it is a danger row.
    public init(_ title: String, danger: Bool = false, action: (() -> Void)? = nil,
                @ViewBuilder lead: () -> Lead = { EmptyView() },
                @ViewBuilder trail: () -> Trail = { EmptyView() }) {
        self.title = title
        self.danger = danger
        self.action = action
        self.lead = lead()
        self.trail = trail()
    }

    public var body: some View {
        if let action {
            Button(action: action) { content }.buttonStyle(KeelRowStyle())
        } else {
            content.accessibilityElement(children: .combine)
        }
    }

    private var content: some View {
        HStack(spacing: tokens.gap(3)) {
            lead.foregroundStyle(tokens.colors.muted)
            if Trail.self == EmptyView.self {
                label.frame(maxWidth: .infinity, alignment: .leading)
                if action != nil && !danger {
                    Image(systemName: "chevron.forward")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(tokens.colors.subtle)
                        .accessibilityHidden(true)
                }
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: tokens.gap(3)) {
                        label
                        Spacer(minLength: 0)
                        styledTrail
                    }
                    VStack(alignment: .leading, spacing: tokens.gap(1)) {
                        label
                        styledTrail
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .padding(.horizontal, tokens.gap(4))
        .padding(.vertical, tokens.gap(2))
        .frame(maxWidth: .infinity, minHeight: max(tokens.size.row, 44), alignment: .leading)
        .opacity(enabled ? 1 : 0.45)
    }

    private var label: some View {
        Text(title)
            .foregroundStyle(danger ? tokens.status.danger.fg : tokens.colors.fg)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var styledTrail: some View {
        trail.foregroundStyle(tokens.colors.muted).multilineTextAlignment(.leading)
    }
}

private struct KeelRowStyle: ButtonStyle {
    @Environment(\.keelTokens) private var tokens

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(tokens.colors.fg.opacity(configuration.isPressed ? 0.08 : 0))
            .contentShape(Rectangle())
    }
}
