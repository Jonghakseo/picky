; Picky-owned. Appended after the upstream C# injection query and wins over
; its XML doc comment pattern, which claims the same range. Upstream relies on
; tree-sitter leaving the `///` markers (the node's only children) out of the
; XML; `picky.exclude-children` asks Picky's highlighter for the same. The XML
; colors are drawn over the comment color (`picky.layered`), so tags and
; attributes stand out while the prose and the `///` markers keep the comment
; color.
((documentation_comment) @injection.content
  (#set! injection.language "xml")
  (#set! picky.exclude-children "true")
  (#set! picky.layered "true"))
