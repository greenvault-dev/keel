import SwiftUI

extension View {
    /// The system alert before an action that is hard to undo. It always offers the cancel button.
    public func keelConfirm(_ title: String, isPresented: Binding<Bool>, message: String, confirm: String,
                            cancel: String, destructive: Bool = true, action: @escaping () -> Void) -> some View {
        alert(title, isPresented: isPresented) {
            Button(confirm, role: destructive ? .destructive : nil, action: action)
            Button(cancel, role: .cancel) {}
        } message: {
            Text(message)
        }
    }
}
