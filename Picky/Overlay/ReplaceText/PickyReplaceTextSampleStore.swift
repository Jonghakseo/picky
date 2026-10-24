//
//  PickyReplaceTextSampleStore.swift
//  Picky
//
//  Owns the pixel samples for replaceText boxes. Samples arrive after the
//  annotations resolve and only change how a box is drawn, so they live here
//  and are joined into the reducer's annotations by id when published,
//  leaving visual narration ordering untouched.
//

import Foundation

@MainActor
final class PickyReplaceTextSampleStore {
    /// Tests replace it; unit-test runs reject screen capture, which leaves boxes as callouts.
    var sampler: PickyReplaceTextSampler.Sample = PickyReplaceTextSampler.styles
    private var appearances: [String: PickyReplaceTextAppearance] = [:]
    private var tokens: [String: UUID] = [:]

    /// Marks the boxes pending and samples them. A newer request for the same
    /// id wins over an older sample still in flight. `onChange` runs after the
    /// pending mark and again when the sample lands.
    func start(for annotations: [PickyAgentAnnotation], onChange: @escaping @MainActor () -> Void) {
        let targets = annotations.filter { $0.shape == .rect && $0.replaceText != nil }
        guard !targets.isEmpty else { return }
        let token = UUID()
        for annotation in targets {
            appearances[annotation.id] = .pending
            tokens[annotation.id] = token
        }
        onChange()
        let sampler = sampler
        Task { @MainActor [weak self] in
            let styles = await sampler(targets)
            guard let self else { return }
            for annotation in targets where self.tokens[annotation.id] == token {
                self.appearances[annotation.id] = styles[annotation.id].map { .sampled($0) } ?? .unavailable
                self.tokens[annotation.id] = nil
            }
            onChange()
        }
    }

    func reset() {
        appearances.removeAll()
        tokens.removeAll()
    }

    func applying(to annotations: [PickyAgentAnnotation]) -> [PickyAgentAnnotation] {
        annotations.map { annotation in
            guard annotation.replaceText != nil else { return annotation }
            var annotation = annotation
            annotation.replaceAppearance = appearances[annotation.id]
            return annotation
        }
    }
}
