; Picky-owned. Appended after the upstream Lua query, which captures the
; braces of a table constructor as a constructor. Picky draws constructors in
; the type color, so the braces would look like type names; `@picky.plain`
; wins for the same range and keeps them in the text color.
(table_constructor
  [
    "{"
    "}"
  ] @picky.plain)
