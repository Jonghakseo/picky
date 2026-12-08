//
//  PickyHubModal.swift
//  Picky
//
//  Window-level modal presentation for the hub (guide viewer, plugin detail,
//  confirmations). One host per window: pages call `present`, the root view
//  draws the backdrop + dialog above everything, and the page beneath is
//  disabled so keyboard focus cannot escape the dialog. `Esc`, backdrop click,
//  and the dialog's own buttons all funnel through `dismiss()` (Esc and the
//  backdrop through `requestDismiss()`, which a dialog shown in another's
//  place can turn into going back) so the
//  `onDismiss` restores focus after SwiftUI re-enables the trigger. Replacing
//  a dialog suppresses prior restoration, while `onWillDismiss` still cleans up.
//

import AppKit
import Combine
import SwiftUI

@MainActor
final class PickyHubModalHost: ObservableObject {
    struct Presentation: Identifiable {
        let id = UUID()
        let width: CGFloat
        let accessibilityLabel: String
        let content: AnyView
        let canDismiss: () -> Bool
        let onWillDismiss: () -> Void
        let onDismiss: () -> Void
        /// What Esc and a click outside the dialog do. Nil closes it; a dialog shown in another's place (상대 관리 over the virtual
        /// meeting sheet) goes back to that one instead, so what was written there is not lost.
        let onRequestDismiss: (() -> Void)?
    }

    /// Logical ownership clears immediately; SwiftUI observes the render phase.
    private(set) var presentation: Presentation?
    @Published private(set) var renderedPresentation: Presentation?
    /// The rendered presentation whose insertion transition has finished.
    /// macOS 26 drops a focus request made while the dialog is still being
    /// inserted, so dialog controls request focus again once this matches.
    @Published private(set) var settledPresentationID: UUID?
    /// The hub window; key events from other Picky windows are left alone.
    weak var window: NSWindow?
    private var escapeMonitor: Any?
    private var pendingDismissal: Presentation?

    var isPresenting: Bool { presentation != nil }
    var presentationID: UUID? { presentation?.id }

    @discardableResult
    func present<Content: View>(
        width: CGFloat = 540,
        accessibilityLabel: String,
        canDismiss: @escaping () -> Bool = { true },
        onWillDismiss: @escaping () -> Void = {},
        onDismiss: @escaping () -> Void = {},
        onRequestDismiss: (() -> Void)? = nil,
        @ViewBuilder content: () -> Content
    ) -> UUID {
        if let current = presentation {
            guard current.canDismiss() else { return current.id }
            dismiss()
        }
        pendingDismissal = nil
        let next = Presentation(
            width: width,
            accessibilityLabel: accessibilityLabel,
            content: AnyView(content()),
            canDismiss: canDismiss,
            onWillDismiss: onWillDismiss,
            onDismiss: onDismiss,
            onRequestDismiss: onRequestDismiss
        )
        presentation = next
        // The overlay supplies the insertion animation, including Reduce Motion;
        // the completion waits for it like the removal path below.
        withAnimation(nil, completionCriteria: .logicallyComplete) {
            renderedPresentation = next
        } completion: { [weak self] in
            guard let self, self.renderedPresentation?.id == next.id else { return }
            self.settledPresentationID = next.id
        }
        installEscapeMonitor()
        return next.id
    }

    /// Esc or a click on the backdrop: the dialog's own way back when it has one, else `dismiss()`.
    func requestDismiss() {
        guard let current = presentation else { return }
        if let back = current.onRequestDismiss { back() } else { dismiss() }
    }

    func dismiss(ifPresenting presentationID: UUID?) {
        guard let presentationID, presentation?.id == presentationID else { return }
        dismiss()
    }

    func dismiss() {
        guard let current = presentation, current.canDismiss() else { return }
        presentation = nil
        removeEscapeMonitor()
        pendingDismissal = current
        current.onWillDismiss()

        // A SwiftUI button action can arrive during a view update. Do not
        // publish removal from that transaction: @Published sends before storing.
        let id = current.id
        DispatchQueue.main.async { [weak self] in
            guard let self, self.presentation == nil,
                  self.pendingDismissal?.id == id,
                  self.renderedPresentation?.id == id else { return }
            // The overlay supplies its animation, including Reduce Motion.
            // Completion waits for exit transitions, unlike onDisappear.
            withAnimation(nil, completionCriteria: .removed) {
                self.renderedPresentation = nil
            } completion: { [weak self] in
                self?.restoreFocusAfterRemoval(id: id)
            }
        }
    }

    private func restoreFocusAfterRemoval(id: UUID) {
        // With no animation, SwiftUI may complete synchronously. Leave that
        // transaction before changing the caller's focus binding.
        DispatchQueue.main.async { [weak self] in
            guard let self, self.presentation == nil,
                  let pending = self.pendingDismissal, pending.id == id else { return }
            self.pendingDismissal = nil
            pending.onDismiss()
        }
    }

    /// `onExitCommand` only fires while a SwiftUI view inside the dialog owns
    /// focus. The local monitor covers the moment right after presentation
    /// (before the dialog's first responder is set) and any focus-less state.
    private func installEscapeMonitor() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        removeEscapeMonitor()
        escapeMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self, self.presentation != nil else { return event }
            guard event.keyCode == 53 else { return event }
            if let window = self.window, let eventWindow = event.window, eventWindow !== window { return event }
            self.requestDismiss()
            return nil
        }
    }

    private func removeEscapeMonitor() {
        if let escapeMonitor {
            NSEvent.removeMonitor(escapeMonitor)
            self.escapeMonitor = nil
        }
    }
}

/// Draws the current modal above `content`. Mount once at the window root.
struct PickyHubModalOverlay<Content: View>: View {
    @ObservedObject var host: PickyHubModalHost
    @ViewBuilder var content: () -> Content
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        content()
            .disabled(host.renderedPresentation != nil)
            .accessibilityHidden(host.renderedPresentation != nil)
            // Over the window, not beside its content in a stack: after every change the window asks its root for its smallest,
            // ideal, and largest size, and a stack would measure the dialog for each. At the smallest size a tall dialog does not
            // fit, so the `ViewThatFits` this used then built its scrolling copy, text boxes included, and threw it away again on
            // every keystroke.
            .overlay { dialog }
    }

    private var dialog: some View {
        ZStack {
            if let presentation = host.renderedPresentation {
                PickyHubTheme.Colors.modalBackdrop
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture { host.requestDismiss() }
                    .accessibilityHidden(true)
                    .transition(.opacity)

                PickyHubModalBody { presentation.content }
                    .environment(\.pickyHubModalIsSettled, host.settledPresentationID == presentation.id)
                    .frame(maxWidth: presentation.width)
                    .background(
                        RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous)
                            .fill(PickyHubTheme.Colors.modal)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous)
                            .stroke(PickyHubTheme.Colors.border, lineWidth: 1)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous))
                    .shadow(
                        color: PickyHubTheme.Shadow.modalColor,
                        radius: PickyHubTheme.Shadow.modalRadius,
                        x: 0,
                        y: PickyHubTheme.Shadow.modalY
                    )
                    .padding(PickyHubTheme.Spacing.group)
                    .onExitCommand { host.requestDismiss() }
                    .accessibilityElement(children: .contain)
                    .accessibilityAddTraits(.isModal)
                    .accessibilityLabel(presentation.accessibilityLabel)
                    .id(presentation.id)
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.98)))
            }
        }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.modal, value: host.renderedPresentation?.id)
    }
}

/// A dialog at its own height while the window has room for it, scrolling when it does not.
///
/// One copy of the dialog, inside one scroll view. `ViewThatFits` with a plain and a scrolling copy kept two dialogs, each with its
/// own state, and showed whichever fit: after the Vault detail dialog's tall view had put the scrolling copy on screen, opening its
/// shorter edit form changed only that copy, so the window-high scroll view stayed with the form at its top and empty space below,
/// and a dialog that grew past the window would have switched to the copy that had not seen the user's input.
struct PickyHubModalBody<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        PickyHubModalFitLayout {
            ScrollView(.vertical) { content }
                .scrollBounceBehavior(.basedOnSize)
        }
    }
}

/// Gives its one subview the height it asks for with no limit (a scroll view's content height), or the offered height when that
/// is less.
private struct PickyHubModalFitLayout: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let subview = subviews.first else { return .zero }
        let natural = subview.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
        let height = proposal.height.map { min(natural.height, $0) } ?? natural.height
        return CGSize(width: proposal.width ?? natural.width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

extension EnvironmentValues {
    /// True once the enclosing Hub modal finished its insertion transition.
    @Entry var pickyHubModalIsSettled = false
}

extension View {
    /// Requests initial focus when a Hub dialog control appears, and again when
    /// its modal settles: macOS 26 ignores the first request during insertion.
    func pickyHubModalInitialFocus(_ focus: FocusState<Bool>.Binding) -> some View {
        modifier(PickyHubModalInitialFocus(focus: focus, value: true))
    }

    /// Same for a field enum: focuses `value` on appear and once the modal settles.
    func pickyHubModalInitialFocus<Value: Hashable>(_ focus: FocusState<Value?>.Binding, _ value: Value) -> some View {
        modifier(PickyHubModalInitialFocus<Value?>(focus: focus, value: value))
    }
}

private struct PickyHubModalInitialFocus<Value: Hashable>: ViewModifier {
    var focus: FocusState<Value>.Binding
    let value: Value
    @Environment(\.pickyHubModalIsSettled) private var isSettled

    func body(content: Content) -> some View {
        content
            .onAppear { focus.wrappedValue = value }
            .onChange(of: isSettled) { _, settled in
                if settled { focus.wrappedValue = value }
            }
    }
}

/// Header row shared by Hub dialogs: title, optional supporting metadata, and close glyph.
struct PickyHubModalHeader: View {
    var meta: String?
    let title: String
    var onClose: (() -> Void)?

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text(title)
                    .pickyFont(size: PickyHubTheme.Typography.modalTitle, weight: .semibold)
                    .tracking(-0.6)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                if let meta, !meta.isEmpty {
                    Text(meta)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
            }
            Spacer(minLength: 8)
            if let onClose {
                PickyHubModalCloseButton(action: onClose)
            }
        }
    }
}

struct PickyHubModalCloseButton: View {
    let action: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .pickyFont(size: 12, weight: .semibold)
                .foregroundColor(isHovering ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textTertiary)
                .frame(width: PickyHubTheme.Control.minimumHeight, height: PickyHubTheme.Control.minimumHeight)
                .background(Circle().fill(isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Control.minimumHeight / 2)
        .onHover { isHovering = $0 }
        .help(Text("common.close"))
        .accessibilityLabel(Text("common.close"))
        .pickyHubModalInitialFocus($isFocused)
    }
}

/// Two-button confirmation dialog body (mockup `.plugin-confirm-dialog`).
struct PickyHubConfirmDialog<Accessory: View>: View {
    let title: String
    let message: String
    var confirmTitle: String
    /// True when `confirmTitle` is already the words on the button (it names a count), not a localization key.
    var confirmTitleIsLiteral: Bool
    var confirmRole: PickyHubButtonRole
    /// The key of the button that declines. "Cancel" promises nothing happened; a dialog that follows a change already made says "Later".
    var cancelTitle: String
    var isBusy: Bool
    let onCancel: () -> Void
    let onConfirm: () -> Void
    /// A choice the confirmation runs with, between the message and the buttons.
    let accessory: Accessory
    @FocusState private var cancelFocused: Bool

    init(
        title: String, message: String, confirmTitle: String, confirmTitleIsLiteral: Bool = false, confirmRole: PickyHubButtonRole = .danger,
        cancelTitle: String = "common.cancel",
        isBusy: Bool = false, onCancel: @escaping () -> Void, onConfirm: @escaping () -> Void, @ViewBuilder accessory: () -> Accessory
    ) {
        self.title = title
        self.message = message
        self.confirmTitle = confirmTitle
        self.confirmTitleIsLiteral = confirmTitleIsLiteral
        self.confirmRole = confirmRole
        self.cancelTitle = cancelTitle
        self.isBusy = isBusy
        self.onCancel = onCancel
        self.onConfirm = onConfirm
        self.accessory = accessory()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title)
                .pickyFont(size: 18, weight: .semibold)
                .tracking(-0.5)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            Text(message)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
                .padding(.top, 8)
            accessory
                .padding(.top, PickyHubTheme.Spacing.field)
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                PickyHubButton(title: cancelTitle, role: .secondary, isEnabled: !isBusy, action: onCancel)
                    .focused($cancelFocused)
                PickyHubButton(title: confirmTitle, role: confirmRole, isBusy: isBusy, titleIsLiteral: confirmTitleIsLiteral, action: onConfirm)
            }
            .padding(.top, PickyHubTheme.Spacing.field)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .pickyHubModalInitialFocus($cancelFocused)
    }
}

extension PickyHubConfirmDialog where Accessory == EmptyView {
    init(
        title: String, message: String, confirmTitle: String, confirmTitleIsLiteral: Bool = false, confirmRole: PickyHubButtonRole = .danger,
        cancelTitle: String = "common.cancel",
        isBusy: Bool = false, onCancel: @escaping () -> Void, onConfirm: @escaping () -> Void
    ) {
        self.init(
            title: title, message: message, confirmTitle: confirmTitle, confirmTitleIsLiteral: confirmTitleIsLiteral, confirmRole: confirmRole, cancelTitle: cancelTitle, isBusy: isBusy,
            onCancel: onCancel, onConfirm: onConfirm, accessory: { EmptyView() }
        )
    }
}
