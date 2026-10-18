; Picky-owned. Appended after the upstream TOML query, which captures each
; whole `key = value` pair as a property and keys as types. Keys take the key
; color instead, as JSON and YAML keys do.
(pair
  (bare_key)) @picky.plain

(bare_key) @property

(quoted_key) @property
