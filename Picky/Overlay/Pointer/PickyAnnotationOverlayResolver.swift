//
//  PickyAnnotationOverlayResolver.swift
//  Picky
//
//  Converts agent-supplied screenshot-pixel annotation requests into global
//  AppKit geometry. It only resolves visual overlays and never synthesizes input.
//

import CoreGraphics
import Foundation

enum PickyAnnotationOverlayResolveError: LocalizedError, Equatable {
    case invalidDisplayBounds
    case invalidScreenshotSize
    case invalidGeometry(annotationID: String, field: String)

    var errorDescription: String? {
        switch self {
        case .invalidDisplayBounds:
            return "Annotation overlay request has invalid display bounds."
        case .invalidScreenshotSize:
            return "Annotation overlay request needs a positive screenshot size for screenshot-pixel coordinates."
        case .invalidGeometry(let annotationID, let field):
            return "Annotation \(annotationID) has invalid \(field) geometry."
        }
    }
}

enum PickyAnnotationOverlayResolver {
    static func resolve(
        _ request: PickyAnnotationOverlayRequest,
        sampleGrid: PickyScreenshotColorSampleGrid? = nil,
        preferredBasePalette: PickyAnnotationPaletteRole? = nil
    ) throws -> [PickyAgentAnnotation] {
        guard let screenBounds = request.screenBounds, screenBounds.width > 0, screenBounds.height > 0 else {
            throw PickyAnnotationOverlayResolveError.invalidDisplayBounds
        }
        guard let screenshotSize = request.screenshotSize, screenshotSize.width > 0, screenshotSize.height > 0 else {
            throw PickyAnnotationOverlayResolveError.invalidScreenshotSize
        }

        let displayFrame = CGRect(
            x: screenBounds.x,
            y: screenBounds.y,
            width: screenBounds.width,
            height: screenBounds.height
        )
        let visualStyles = PickyAnnotationPaletteResolver.styles(
            for: request.annotations,
            screenshotSize: CGSize(width: screenshotSize.width, height: screenshotSize.height),
            sampleGrid: sampleGrid,
            preferredBasePalette: preferredBasePalette
        )
        return try request.annotations.map { annotation in
            try resolve(
                annotation,
                displayFrame: displayFrame,
                screenshotSize: screenshotSize,
                visualStyle: visualStyles[annotation.id] ?? .fallback
            )
        }
    }

    private static func resolve(
        _ annotation: PickyAnnotationOverlayAnnotation,
        displayFrame: CGRect,
        screenshotSize: PickyPointerScreenshotSize,
        visualStyle: PickyAnnotationVisualStyle
    ) throws -> PickyAgentAnnotation {
        let xScale = displayFrame.width / screenshotSize.width
        let yScale = displayFrame.height / screenshotSize.height
        let point = { (x: Double?, y: Double?, xField: String, yField: String) throws -> CGPoint in
            let sourceX = try finite(x, annotationID: annotation.id, field: xField)
            let sourceY = try finite(y, annotationID: annotation.id, field: yField)
            return CGPoint(
                x: displayFrame.minX + sourceX * xScale,
                y: displayFrame.maxY - sourceY * yScale
            )
        }
        let text = normalizedLabel(annotation.text)
        if annotation.text != nil {
            guard annotation.shape == .rect, let text, text.utf16.count <= PickyAnnotationOverlayAnnotation.maximumTextUTF16Length else {
                throw PickyAnnotationOverlayResolveError.invalidGeometry(annotationID: annotation.id, field: "text")
            }
        }
        let replaceText = normalizedLabel(annotation.replaceText)
        if annotation.replaceText != nil {
            guard annotation.shape == .rect, let replaceText,
                  replaceText.utf16.count <= PickyAnnotationOverlayAnnotation.maximumTextUTF16Length else {
                throw PickyAnnotationOverlayResolveError.invalidGeometry(annotationID: annotation.id, field: "replaceText")
            }
        }
        let step = try guideStep(annotation)
        switch annotation.shape {
        case .step:
            // A step has no spot to point at. Like the TS schema, refuse any geometry or decoration.
            let fields: [(String, Bool)] = [
                ("x", annotation.x != nil), ("y", annotation.y != nil), ("w", annotation.w != nil), ("h", annotation.h != nil),
                ("x1", annotation.x1 != nil), ("y1", annotation.y1 != nil), ("x2", annotation.x2 != nil), ("y2", annotation.y2 != nil),
                ("commands", annotation.commands != nil), ("spotlight", annotation.spotlight != nil),
                ("text", annotation.text != nil), ("replaceText", annotation.replaceText != nil),
            ]
            if let present = fields.first(where: { $0.1 }) {
                throw PickyAnnotationOverlayResolveError.invalidGeometry(annotationID: annotation.id, field: present.0)
            }
            return PickyAgentAnnotation(
                id: annotation.id,
                shape: annotation.shape,
                displayFrame: displayFrame,
                label: normalizedLabel(annotation.label),
                step: step,
                visualStyle: visualStyle
            )
        case .target, .hover:
            // Same screenshot-pixel box as RECT. The TS schema allows neither spotlight nor
            // path commands on a guide shape, so this decoder refuses them too.
            guard annotation.spotlight == nil else {
                throw PickyAnnotationOverlayResolveError.invalidGeometry(annotationID: annotation.id, field: "spotlight")
            }
            guard annotation.commands == nil else {
                throw PickyAnnotationOverlayResolveError.invalidGeometry(annotationID: annotation.id, field: "commands")
            }
            return PickyAgentAnnotation(
                id: annotation.id,
                shape: annotation.shape,
                displayFrame: displayFrame,
                rect: try rect(annotation, displayFrame: displayFrame, xScale: xScale, yScale: yScale),
                label: normalizedLabel(annotation.label),
                step: step,
                visualStyle: visualStyle
            )
        case .rect:
            return PickyAgentAnnotation(
                id: annotation.id,
                shape: annotation.shape,
                displayFrame: displayFrame,
                rect: try rect(annotation, displayFrame: displayFrame, xScale: xScale, yScale: yScale),
                spotlight: annotation.spotlight ?? false,
                label: normalizedLabel(annotation.label),
                text: text,
                replaceText: replaceText,
                visualStyle: visualStyle
            )
        case .line:
            return PickyAgentAnnotation(
                id: annotation.id,
                shape: annotation.shape,
                displayFrame: displayFrame,
                point: try point(annotation.x1, annotation.y1, "x1", "y1"),
                endPoint: try point(annotation.x2, annotation.y2, "x2", "y2"),
                spotlight: annotation.spotlight ?? false,
                label: normalizedLabel(annotation.label),
                visualStyle: visualStyle
            )
        case .path:
            guard annotation.spotlight == nil else {
                throw PickyAnnotationOverlayResolveError.invalidGeometry(annotationID: annotation.id, field: "spotlight")
            }
            return PickyAgentAnnotation(
                id: annotation.id,
                shape: annotation.shape,
                displayFrame: displayFrame,
                pathCommands: try pathCommands(annotation, point: point),
                label: normalizedLabel(annotation.label),
                visualStyle: visualStyle
            )
        }
    }

    /// `step` ("2/3") belongs to guide shapes only and must match the TS pattern `^\d{1,2}/\d{1,2}$`.
    private static func guideStep(_ annotation: PickyAnnotationOverlayAnnotation) throws -> String? {
        guard let step = annotation.step else { return nil }
        let isWellFormed = step.range(of: #"^\d{1,2}/\d{1,2}$"#, options: .regularExpression) != nil
        guard annotation.shape.isGuide, isWellFormed else {
            throw PickyAnnotationOverlayResolveError.invalidGeometry(annotationID: annotation.id, field: "step")
        }
        return step
    }

    private static func pathCommands(
        _ annotation: PickyAnnotationOverlayAnnotation,
        point: (Double?, Double?, String, String) throws -> CGPoint
    ) throws -> [PickyAgentAnnotationPathCommand] {
        guard let commands = annotation.commands,
              (2...32).contains(commands.count),
              commands.first?.type == .move,
              !commands.dropFirst().contains(where: { $0.type == .move }) else {
            throw PickyAnnotationOverlayResolveError.invalidGeometry(annotationID: annotation.id, field: "commands")
        }
        return try commands.enumerated().map { index, command in
            let destination = try point(command.x, command.y, "commands[\(index)].x", "commands[\(index)].y")
            switch command.type {
            case .move:
                return .move(destination)
            case .line:
                return .line(destination)
            case .cubic:
                let control1 = try point(command.c1x, command.c1y, "commands[\(index)].c1x", "commands[\(index)].c1y")
                let control2 = try point(command.c2x, command.c2y, "commands[\(index)].c2x", "commands[\(index)].c2y")
                return .cubic(to: destination, control1: control1, control2: control2)
            }
        }
    }

    private static func rect(
        _ annotation: PickyAnnotationOverlayAnnotation,
        displayFrame: CGRect,
        xScale: CGFloat,
        yScale: CGFloat
    ) throws -> CGRect {
        let x = try finite(annotation.x, annotationID: annotation.id, field: "x")
        let y = try finite(annotation.y, annotationID: annotation.id, field: "y")
        let width = try finite(annotation.w, annotationID: annotation.id, field: "w")
        let height = try finite(annotation.h, annotationID: annotation.id, field: "h")
        guard width >= 0, height >= 0 else {
            throw PickyAnnotationOverlayResolveError.invalidGeometry(annotationID: annotation.id, field: "w/h")
        }
        return CGRect(
            x: displayFrame.minX + x * xScale,
            y: displayFrame.maxY - (y + height) * yScale,
            width: width * xScale,
            height: height * yScale
        )
    }

    private static func finite(_ value: Double?, annotationID: String, field: String) throws -> CGFloat {
        guard let value, value.isFinite else {
            throw PickyAnnotationOverlayResolveError.invalidGeometry(annotationID: annotationID, field: field)
        }
        return CGFloat(value)
    }

    private static func normalizedLabel(_ label: String?) -> String? {
        let trimmed = label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }
}
