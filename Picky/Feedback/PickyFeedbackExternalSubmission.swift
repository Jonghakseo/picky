//
//  PickyFeedbackExternalSubmission.swift
//  Picky
//
//  `picky feedback` (the CLI, usually run by the main agent when the user asks
//  it to report a problem) reaches the app as `feedbackSubmissionRequested`.
//  This turns the request into the same outbox draft the feedback form makes,
//  so delivery, retries, and the outbox list in the form are shared. The answer
//  goes back to the CLI, which is why its messages are plain English.
//

import Foundation

/// Limits on files attached to one report, shared by the form and the CLI path.
enum PickyFeedbackMediaAttachmentLimits {
    static let maxCount = 5
    static let maxFileBytes = 100 * 1_024 * 1_024
    static let maxTotalBytes = 250 * 1_024 * 1_024
}

struct PickyFeedbackExternalSubmissionError: LocalizedError, Equatable {
    let code: String
    let message: String

    var errorDescription: String? { message }

    static let notConfigured = Self(
        code: "FEEDBACK_NOT_CONFIGURED",
        message: "Feedback is not set up in this Picky build, so it cannot be sent."
    )
    static let emptyMessage = Self(code: "FEEDBACK_EMPTY", message: "The report is empty.")
}

@MainActor
struct PickyFeedbackExternalSubmitter {
    var isConfigured: () -> Bool = { PickyFeedbackConfiguration.isConfigured }
    var enqueue: (PickyFeedbackOutboxDraft) async throws -> PickyFeedbackOutboxItem
    var appVersion: String = AppBundleConfiguration.stringValue(forKey: "CFBundleShortVersionString") ?? "dev"
    var appBuild: String = AppBundleConfiguration.stringValue(forKey: "CFBundleVersion") ?? "0"
    var osVersion: String = {
        let version = ProcessInfo.processInfo.operatingSystemVersion
        return "\(version.majorVersion).\(version.minorVersion).\(version.patchVersion)"
    }()
    var now: () -> Date = Date.init

    /// Stores the report in the outbox and returns its job id. A throw means
    /// nothing was stored.
    func submit(_ request: PickyFeedbackSubmissionRequest) async throws -> String {
        guard isConfigured() else { throw PickyFeedbackExternalSubmissionError.notConfigured }
        let message = request.message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !message.isEmpty else { throw PickyFeedbackExternalSubmissionError.emptyMessage }
        let attachments = try Self.validatedAttachments(request.attachmentPaths)

        let draft = PickyFeedbackOutboxDraft(
            source: .cli,
            category: request.category,
            message: message,
            appVersion: appVersion,
            appBuild: appBuild,
            osVersion: osVersion,
            requestedAt: now(),
            diagnosticsScope: request.diagnostics.bundleScope,
            attachmentSources: attachments
        )
        do {
            return try await enqueue(draft).id.uuidString
        } catch {
            NSLog("Picky CLI feedback enqueue failed: \(PickyFeedbackSendErrorDescription.technicalDescription(error))")
            throw PickyFeedbackExternalSubmissionError(
                code: "FEEDBACK_STORE_FAILED",
                message: "Picky could not store the feedback: \(PickyFeedbackSendErrorDescription.technicalDescription(error))"
            )
        }
    }

    private static func validatedAttachments(_ paths: [String]) throws -> [URL] {
        var urls: [URL] = []
        for path in paths {
            let url = URL(fileURLWithPath: path).standardizedFileURL
            if !urls.contains(url) { urls.append(url) }
        }
        guard urls.count <= PickyFeedbackMediaAttachmentLimits.maxCount else {
            throw PickyFeedbackExternalSubmissionError(
                code: "FEEDBACK_ATTACHMENT_INVALID",
                message: "Attach at most \(PickyFeedbackMediaAttachmentLimits.maxCount) files."
            )
        }
        var total = 0
        for url in urls {
            let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
            guard let values, values.isRegularFile == true, let size = values.fileSize else {
                throw PickyFeedbackExternalSubmissionError(
                    code: "FEEDBACK_ATTACHMENT_INVALID",
                    message: "Cannot read the attachment \(url.path)."
                )
            }
            guard size <= PickyFeedbackMediaAttachmentLimits.maxFileBytes else {
                throw PickyFeedbackExternalSubmissionError(
                    code: "FEEDBACK_ATTACHMENT_INVALID",
                    message: "\(url.lastPathComponent) is larger than \(Self.megabytes(PickyFeedbackMediaAttachmentLimits.maxFileBytes))."
                )
            }
            total += size
        }
        guard total <= PickyFeedbackMediaAttachmentLimits.maxTotalBytes else {
            throw PickyFeedbackExternalSubmissionError(
                code: "FEEDBACK_ATTACHMENT_INVALID",
                message: "The attachments add up to more than \(Self.megabytes(PickyFeedbackMediaAttachmentLimits.maxTotalBytes))."
            )
        }
        return urls
    }

    private static func megabytes(_ bytes: Int) -> String {
        "\(bytes / (1_024 * 1_024)) MB"
    }
}

/// Answers `feedbackSubmissionRequested` with `completeFeedbackSubmission`:
/// the outbox job id, or the reason nothing was stored.
@MainActor
final class PickyFeedbackCLIResponder {
    private let submitter: PickyFeedbackExternalSubmitter
    private let send: (PickyCommandEnvelope) async throws -> Void

    init(submitter: PickyFeedbackExternalSubmitter, send: @escaping (PickyCommandEnvelope) async throws -> Void) {
        self.submitter = submitter
        self.send = send
    }

    func answer(_ request: PickyFeedbackSubmissionRequest) {
        Task { @MainActor in
            var reply = PickyCommandEnvelope(type: .completeFeedbackSubmission, requestId: request.requestId)
            do {
                reply.feedbackId = try await submitter.submit(request)
            } catch {
                reply.errorMessage = error.localizedDescription
                reply.errorCode = (error as? PickyFeedbackExternalSubmissionError)?.code ?? "FEEDBACK_FAILED"
            }
            try? await send(reply)
        }
    }
}
