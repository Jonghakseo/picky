//
//  PickyHubRemotePairingSheet.swift
//  Picky
//
//  The "기기 연결" sheet: a code and its QR, then, once a phone typed it, the device asking to connect in the same place
//  (docs/remote-pwa-plan.md decision 24). Connect is one click and never the default: Return does nothing here, so a
//  key pressed by habit cannot let a device in. A declined, unanswered, or withdrawn request is followed by a new code
//  in the same sheet with the reason above it, so trying again needs nothing on the Mac.
//

import SwiftUI

struct PickyHubRemotePairingSheet: View {
    @ObservedObject var controller: PickyRemoteAccessController
    let onClose: () -> Void

    /// With the trusted network switch on, a device from the tailnet or this Mac connects without the question.
    private var waitingKey: String {
        let settings = controller.settings
        return settings.offersTrustedNetworkPairing && settings.trustedNetworkPairing
            ? "settings.remote.pair.waiting.trusted"
            : "settings.remote.pair.waiting"
    }

    private var address: String {
        PickyHubRemotePairingPayload.address(
            entrance: controller.settings.entrance,
            publicURL: controller.publicURL,
            localURL: controller.localURL
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(title: L10n.t("settings.remote.pair.title"), onClose: onClose)
            switch controller.pairing {
            case .idle:
                notice
                PickyHubLoadingRow(message: "settings.remote.pair.creating")
            case .waiting(let session):
                notice
                waiting(session)
            case .approval(let request):
                PickyHubRemotePairingApprovalView(
                    request: request,
                    trustedNetworkHint: PickyHubRemotePairingApprovalView.trustedNetworkHint(
                        ingress: request.ingress, settings: controller.settings
                    ),
                    decide: { controller.decidePairing(approve: $0) }
                )
            case .connecting:
                PickyHubLoadingRow(message: "settings.remote.pair.approval.connecting")
                Text(l10n: "settings.remote.pair.approval.connectingHint")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            case .ended(let reason, let deviceName):
                ended(reason: reason, deviceName: deviceName)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    /// Why this code replaced a device's request.
    @ViewBuilder
    private var notice: some View {
        if let reason = controller.pairingNotice {
            PickyHubInlineStatus(tone: reason == .rejected ? .neutral : .warning, message: Self.message(for: reason))
        }
    }

    @ViewBuilder
    private func waiting(_ session: PickyRemotePairingSession) -> some View {
        // The check finished after the sheet opened: the code still works, the address does not.
        if controller.isQuickTunnelUnreachable {
            PickyHubInlineStatus(tone: .warning, message: L10n.t("settings.remote.pair.unreachable"))
        } else {
            pairingInstructions(session)
        }
        HStack {
            Spacer(minLength: 0)
            PickyHubButton(title: "settings.remote.pair.cancel", role: .secondary, action: onClose)
        }
    }

    @ViewBuilder
    private func pairingInstructions(_ session: PickyRemotePairingSession) -> some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.cardInset) {
            qrCode(session)
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text(l10n: "settings.remote.pair.code")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                Text(PickyRemotePairingSession.formatted(code: session.code))
                    .pickyFont(size: PickyHubTheme.Typography.modalTitle, weight: .semibold)
                    .monospaced()
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .pickyHubSelectableText()
                countdown(session)
            }
        }
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            step(1, L10n.t("settings.remote.pair.step1", address))
            step(2, L10n.t("settings.remote.pair.step2"))
            step(3, L10n.t("settings.remote.pair.step3"))
        }
        PickyHubInlineStatus(tone: .neutral, message: L10n.t(waitingKey))
    }

    @ViewBuilder
    private func qrCode(_ session: PickyRemotePairingSession) -> some View {
        let payload = PickyHubRemotePairingPayload.resolve(
            session: session,
            entrance: controller.settings.entrance,
            publicURL: controller.publicURL,
            localURL: controller.localURL
        )
        if let payload, let image = PickyRemoteQRCode.image(for: payload, sideLength: PickyHubRemoteLayout.qrSide) {
            Image(nsImage: image)
                .interpolation(.none)
                .resizable()
                .frame(width: PickyHubRemoteLayout.qrSide, height: PickyHubRemoteLayout.qrSide)
                .background(Color.white)
                .pickyHubCard(radius: PickyHubTheme.Radius.cardCompact, fill: Color.white)
                .accessibilityLabel(Text(l10n: "settings.remote.pair.qr.accessibility"))
        } else {
            PickyHubInlineStatus(tone: .warning, message: L10n.t("settings.remote.pair.qrUnavailable"))
                .frame(width: PickyHubRemoteLayout.qrSide)
        }
    }

    @ViewBuilder
    private func countdown(_ session: PickyRemotePairingSession) -> some View {
        let now = Date()
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Text(l10n: "settings.remote.pair.expiresIn")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            Text(timerInterval: now...max(session.expiresAt, now), countsDown: true)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .monospacedDigit()
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
        }
    }

    private func step(_ number: Int, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
            Text("\(number).")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .monospacedDigit()
                .foregroundColor(PickyHubTheme.Colors.action)
            Text(text)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder
    private func ended(reason: PickyRemotePairingEndReason, deviceName: String?) -> some View {
        switch reason {
        case .paired:
            PickyHubInlineStatus(
                tone: .success,
                message: deviceName.map { L10n.t("settings.remote.pair.paired", $0) }
                    ?? L10n.t("settings.remote.pair.pairedUnnamed")
            )
            HStack {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.close", action: onClose)
            }
        case .expired, .exhausted, .cancelled, .rejected, .approvalExpired, .withdrawn, .unclaimed:
            PickyHubInlineStatus(tone: .warning, message: Self.message(for: reason))
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.close", role: .secondary, action: onClose)
                PickyHubButton(
                    title: "settings.remote.pair.retry",
                    action: { controller.startPairing() }
                )
            }
        }
    }

    static func message(for reason: PickyRemotePairingEndReason) -> String {
        switch reason {
        case .paired: L10n.t("settings.remote.pair.pairedUnnamed")
        case .expired: L10n.t("settings.remote.pair.expired")
        case .exhausted: L10n.t("settings.remote.pair.exhausted")
        case .cancelled: L10n.t("settings.remote.pair.cancelled")
        case .rejected: L10n.t("settings.remote.pair.approval.rejected")
        case .approvalExpired: L10n.t("settings.remote.pair.approval.expired")
        case .withdrawn: L10n.t("settings.remote.pair.approval.withdrawn")
        case .unclaimed: L10n.t("settings.remote.pair.approval.unclaimed")
        }
    }
}

/// "이 기기를 연결할까요?": who is asking, from where, and the number to compare with the phone.
struct PickyHubRemotePairingApprovalView: View {
    let request: PickyRemotePairingApprovalRequest
    /// Points at the switch that would let this kind of device in without asking, when it could.
    let trustedNetworkHint: String?
    let decide: (Bool) -> Void

    /// Only for a device that came the way the switch covers (the tailnet or this Mac's browser), while the entrance
    /// lets the switch work and it is still off.
    static func trustedNetworkHint(ingress: PickyRemotePairingIngress?, settings: PickyRemoteAccessSettings) -> String? {
        guard settings.offersTrustedNetworkPairing, !settings.trustedNetworkPairing else { return nil }
        switch ingress {
        case .tailscale where settings.entrance == .tailscale: return L10n.t("settings.remote.pair.approval.trustHint.tailscale")
        case .local: return L10n.t("settings.remote.pair.approval.trustHint.local")
        default: return nil
        }
    }

    private var origin: String {
        let entrance: String = switch request.ingress {
        case .local: L10n.t("settings.remote.pair.approval.ingress.local")
        case .tailscale: L10n.t("settings.remote.entrance.tailscale")
        case .cloudflare: L10n.t("settings.remote.entrance.cloudflare")
        case nil: L10n.t("settings.remote.pair.approval.ingress.unknown")
        }
        return "\(entrance) · \(request.clientIp)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            if request.contested {
                // The person this feature protects against may be the one asking: say so before the details.
                PickyHubInlineStatus(tone: .warning, message: L10n.t("settings.remote.pair.approval.contested"))
            }
            Text(l10n: "settings.remote.pair.approval.title")
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            HStack(alignment: .center, spacing: PickyHubTheme.Spacing.cardInset) {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    Text(verbatim: request.deviceName)
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(2)
                        .truncationMode(.middle)
                    detail(request.browser)
                    detail(origin)
                }
                Spacer(minLength: PickyHubTheme.Spacing.related)
                confirmCode
            }
            .padding(PickyHubTheme.Spacing.cardInset)
            .pickyHubCard(radius: PickyHubTheme.Radius.cardCompact)
            Text(l10n: "settings.remote.pair.approval.compare")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            if let trustedNetworkHint {
                Text(verbatim: trustedNetworkHint)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                // Neither button is the default action: Return connects nothing.
                PickyHubButton(title: "settings.remote.pair.approval.decline", role: .secondary, action: { decide(false) })
                PickyHubButton(title: "settings.remote.pair.approval.connect", role: .primary, action: { decide(true) })
            }
        }
        .accessibilityElement(children: .contain)
    }

    private var confirmCode: some View {
        VStack(alignment: .trailing, spacing: 2) {
            Text(l10n: "settings.remote.pair.approval.number")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            Text(verbatim: request.confirmCode)
                .pickyFont(size: PickyHubTheme.Typography.pageTitle, weight: .semibold)
                .monospacedDigit()
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
        }
        .accessibilityElement(children: .combine)
    }

    private func detail(_ text: String) -> some View {
        Text(verbatim: text)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .lineLimit(1)
            .truncationMode(.middle)
    }
}
