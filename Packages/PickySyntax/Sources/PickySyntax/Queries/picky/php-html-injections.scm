; Picky-owned. Replaces the upstream PHP `injections-text.scm`, which marks
; the HTML around PHP blocks with a bare `(#set! injection.combined)`.
; SwiftTreeSitter drops a `#set!` without a value, so this one gives it a
; value. The HTML pieces are then parsed as one document, and a closing tag
; after a PHP block still matches its opening tag.
((text) @injection.content
  (#set! injection.language "html")
  (#set! injection.combined "true"))
