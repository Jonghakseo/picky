; Picky-owned. Appended after the upstream Kotlin query, which captures the
; whole return/throw expression as a keyword and the whole primary
; constructor as a constructor. `@picky.plain` wins for the same range and
; draws nothing, so only the keyword and the types inside keep a color.
(primary_constructor) @picky.plain

(jump_expression) @picky.plain

(jump_expression
  ["return" "return@" "throw" "break" "break@" "continue" "continue@"] @keyword)
