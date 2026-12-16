//
//  PickyReadingTextTests.swift
//  PickyTests
//
//  A markdown text in the Hub, the report viewer, and the meeting card is one selectable text: selecting all
//  of it gives every block's words in reading order without markdown markup, and the report can still find
//  where each block sits to scroll its outline and search there.
//

import AppKit
import Testing
@testable import Picky

@MainActor
struct PickyReadingTextTests {
    private func view(_ blocks: [PickyReadingBlock], style: PickyReadingStyle) -> PickyReadingTextView {
        let view = PickyReadingTextView.make()
        let output = PickyReadingDocumentBuilder.build(blocks, style: style, scale: 1)
        view.textStorage?.setAttributedString(output.text)
        view.blockRanges = output.ranges
        view.setFrameSize(NSSize(width: 600, height: view.height(forWidth: 600)))
        return view
    }

    @Test func copyingTheWholeBodyKeepsEveryBlockInReadingOrder() throws {
        let markdown = """
        **판정: 우회 시도 의심**

        `graph.orbitlab.example`의 요청이 막혔습니다.

        | 시각 | 메서드 |
        |---|---|
        | 19:19:26 | GET |

        ```
        let answer = 42
        ```

        - 현재 피해는 없습니다.
        """
        var blocks = PickyReadingBlock.blocks(markdown: markdown)
        blocks += [.sectionLabel("결정"), .bullet("16일부터 합류한다."), .plainLines(["/Users/me/work"], monospaced: true)]
        let view = view(blocks, style: .hubReading)

        // The test host keeps the pasteboard off, so read what ⌘C would copy: the selected plain text.
        view.selectAll(nil)
        let selected = view.selectedRange()
        #expect(selected.location == 0 && selected.length == (view.string as NSString).length)
        let copied = (view.string as NSString).substring(with: selected)

        let expectedOrder = ["판정: 우회 시도 의심", "graph.orbitlab.example의 요청이 막혔습니다.", "시각", "메서드", "19:19:26", "GET",
                             "let answer = 42", "현재 피해는 없습니다.", "결정", "16일부터 합류한다.", "/Users/me/work"]
        var cursor = copied.startIndex
        for piece in expectedOrder {
            let found = try #require(copied.range(of: piece, range: cursor..<copied.endIndex), "\(piece) missing or out of order in \(copied)")
            cursor = found.upperBound
        }
        #expect(!copied.contains("**"))
        #expect(!copied.contains("|"))
        #expect(!copied.contains("`"))
    }

    @Test func reportBlocksKeepAPlaceInsideTheTextForTheOutlineAndSearch() throws {
        let presentations = PickyReportBlockPresentation.blocks(from: """
        # 영향 조사

        결론부터: 환경변수 패치만으로는 안 됩니다.

        ## 지금 구조

        | 구분 | 위치 |
        |---|---|
        | 필수 | url-util.ts |

        ## 외부 연동
        - 알림톡 템플릿 재검수
        """)
        let view = view(presentations.map { .markdown($0.block, id: $0.id) }, style: .report)

        let frames = view.blockFrames()
        let tops = try presentations.map { try #require(frames[$0.id], "no place for \($0.id)").minY }
        #expect(tops == tops.sorted())
        #expect(Set(tops).count == tops.count)
        #expect(try #require(tops.last) < view.height(forWidth: 600))
    }

    /// 2026-12: the Hub's documents and the Messages panel read tighter and flatter than the Pickle bubble,
    /// which users found easiest to read. Each long-form preset draws the bubble's rhythm at its own size:
    /// the same line pitch against the type, the same heading ladder, a gap that sets headings and lists apart,
    /// and bold and inline code that stand out from the running text.
    @Test(arguments: ["hub", "compact"])
    func longFormDocumentsReadInTheBubblesRhythm(preset: String) throws {
        let style: PickyReadingStyle = preset == "hub" ? .hubReading : .compact(hubTypography: false)
        let markdown = """
        ## 바뀐 것

        결론은 **배포 가능**이고 `payments-webhook`만 지켜보면 됩니다.

        다음 문단입니다.

        - 첫째
        - 둘째
        """
        let text = PickyReadingDocumentBuilder.build(PickyReadingBlock.blocks(markdown: markdown), style: style, scale: 1).text
        let string = text.string as NSString
        func attributes(of piece: String) -> [NSAttributedString.Key: Any] {
            text.attributes(at: string.range(of: piece).location, effectiveRange: nil)
        }
        func paragraph(_ piece: String) throws -> NSParagraphStyle { try #require(attributes(of: piece)[.paragraphStyle] as? NSParagraphStyle) }
        func font(_ piece: String) throws -> NSFont { try #require(attributes(of: piece)[.font] as? NSFont) }
        func color(_ piece: String) throws -> NSColor { try #require(attributes(of: piece)[.foregroundColor] as? NSColor) }

        // Line pitch: the bubble's multiple of the natural line height, not a fixed number of points.
        for piece in ["바뀐 것", "결론은", "첫째"] {
            #expect(try paragraph(piece).lineHeightMultiple == PickyMarkdownInlineTextView.bubbleLineHeightMultiple, "\(piece)")
            #expect(try paragraph(piece).lineSpacing == 0, "\(piece)")
        }

        // Heading ladder: a level-2 heading stands as far above the body as the bubble's does.
        let bubbleRatio = PickyHUDTypography.Size.heading2 / PickyHUDTypography.Size.body
        let ratio = try font("바뀐 것").pointSize / font("결론은").pointSize
        #expect(abs(ratio - bubbleRatio) < 0.05, "heading/body \(ratio) against the bubble's \(bubbleRatio)")

        // Rhythm: list items pack tighter than paragraphs.
        #expect(try paragraph("둘째").paragraphSpacingBefore < paragraph("다음 문단").paragraphSpacingBefore)
        #expect(try paragraph("첫째").paragraphSpacingBefore < paragraph("다음 문단").paragraphSpacingBefore)

        // Bold and inline code are told apart from the running text by color, not only by weight or face.
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            // RGBA: Hub prose is the Hub text color at 89% opacity (`hub.textBody` follows `hub.textPrimary`).
            func resolved(_ piece: String) throws -> [CGFloat] {
                let color = try color(piece)
                var components: [CGFloat] = []
                try #require(NSAppearance(named: appearance)).performAsCurrentDrawingAppearance {
                    let rgb = color.usingColorSpace(.sRGB)
                    components = [rgb?.redComponent ?? -1, rgb?.greenComponent ?? -1, rgb?.blueComponent ?? -1, rgb?.alphaComponent ?? -1]
                }
                return components
            }
            let body = try resolved("결론은")
            #expect(try resolved("배포 가능") != body, "bold reads as body text in \(appearance.rawValue)")
            #expect(try resolved("payments-webhook") != body, "inline code reads as body text in \(appearance.rawValue)")
        }
        #expect(try font("payments-webhook").fontDescriptor.symbolicTraits.contains(.monoSpace))
        #expect(try NSFontManager.shared.weight(of: font("배포 가능")) > NSFontManager.shared.weight(of: font("결론은")), "bold draws at the body weight")
    }

    /// Bold inside a report's rounded level-1 heading stays in the heading's rounded face and reads heavier.
    @Test func boldInARoundedReportHeadingKeepsTheRoundedFace() throws {
        let markdown = """
        # **굵은 제목**

        # 보통 제목
        """
        let text = PickyReadingDocumentBuilder.build(PickyReadingBlock.blocks(markdown: markdown), style: .report, scale: 1).text
        let string = text.string as NSString
        func font(_ piece: String) throws -> NSFont {
            try #require(text.attributes(at: string.range(of: piece).location, effectiveRange: nil)[.font] as? NSFont)
        }
        let bold = try font("굵은 제목"), plain = try font("보통 제목")
        #expect(plain.fontName.localizedCaseInsensitiveContains("Rounded"), "plain heading \(plain.fontName)")
        #expect(bold.fontName.localizedCaseInsensitiveContains("Rounded"), "bold heading \(bold.fontName)")
        #expect(NSFontManager.shared.weight(of: bold) > NSFontManager.shared.weight(of: plain))
    }

    /// 2026-12: scrolling a report redraws the text in strips. A strip near a table's row edge drew nothing,
    /// so a cell's last line was cut and the band between rows lost its fill and borders. Drawing the text
    /// strip by strip must give the same picture as drawing it at once.
    @Test(arguments: [7, 13, 29])
    func aTableDrawnStripByStripMatchesOneWholeDraw(strip: Int) throws {
        let presentations = PickyReportBlockPresentation.blocks(from: """
        | # | 제안 | 효과 | 난이도 | 리스크 |
        |---|---|---|---|---|
        | 7 | **2단 구조.** 계획과 판단은 메인(Opus)이 하고, 화면 조작의 짧은 반복은 빠른 모델이 맡습니다. Skydive가 최상위 모델 대신 Terra를 고른 것과 같은 방향입니다. | 조작 루프 단계당 2.4초 → 1초 미만 가능 | 중상 | 정확도와 역할 경계 설계가 걸립니다. |
        | 8 | **조작 중 관찰 강화.** 실행 결과에 바뀐 부분과 저해상도 프레임을 붙여도 되는지 확인합니다. | 다시 보기 위한 모델 왕복이 줄어듭니다. | 중간 | 엔진(Cua)이 지원하는지 확인이 필요합니다. |
        | 9 | **부분 전사로 선행 실행.** PTT 중 중간 결과로 프롬프트 앞부분을 미리 처리합니다. | 0.5~2초 | 상 | 잘못 짚으면 오동작합니다. |

        ```
        let answer = 42
        ```
        """)
        let view = view(presentations.map { .markdown($0.block, id: $0.id) }, style: .report)
        let bounds = view.bounds
        let width = Int(bounds.width), height = Int(ceil(bounds.height))
        func draw(_ rects: [NSRect]) throws -> Data {
            let rep = try #require(NSBitmapImageRep(
                bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4,
                hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
            NSGraphicsContext.saveGraphicsState()
            defer { NSGraphicsContext.restoreGraphicsState() }
            NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
            // The view is flipped like the scroll view that hosts it.
            let flip = NSAffineTransform()
            flip.translateX(by: 0, yBy: CGFloat(height))
            flip.scaleX(by: 1, yBy: -1)
            flip.concat()
            for rect in rects {
                NSGraphicsContext.saveGraphicsState()
                NSBezierPath(rect: rect).setClip()
                view.draw(rect)
                NSGraphicsContext.restoreGraphicsState()
            }
            NSGraphicsContext.current?.flushGraphics()
            return Data(bytes: try #require(rep.bitmapData), count: rep.bytesPerRow * height)
        }
        let whole = try draw([bounds])
        let strips = try draw(stride(from: 0, to: height, by: strip).map {
            NSRect(x: 0, y: CGFloat($0), width: bounds.width, height: CGFloat(min(strip, height - $0)))
        })
        let differing = zip(whole, strips).reduce(0) { $0 + ($1.0 == $1.1 ? 0 : 1) }
        #expect(differing == 0, "\(differing) bytes differ when drawn in \(strip) pt strips")
    }

    /// Lines drawn at the bubble's pitch must not collapse the code boxes and tables that share the text.
    @Test func hubDocumentBlocksKeepTheirOwnPlaces() throws {
        let presentations = PickyReportBlockPresentation.blocks(from: """
        ## 지금 구조

        결론부터: 환경변수 패치만으로는 안 됩니다.

        | 구분 | 위치 |
        |---|---|
        | 필수 | url-util.ts |

        ```
        let answer = 42
        ```

        - 알림톡 템플릿 재검수
        """)
        let view = view(presentations.map { .markdown($0.block, id: $0.id) }, style: .hubReading)
        let frames = view.blockFrames()
        let placed = try presentations.map { try #require(frames[$0.id], "no place for \($0.id)") }
        let tops = placed.map(\.minY)
        #expect(tops == tops.sorted())
        #expect(Set(tops).count == tops.count)
        #expect(placed.allSatisfy { $0.height > 0 })
        #expect(try #require(tops.last) < view.height(forWidth: 600))
    }
}
