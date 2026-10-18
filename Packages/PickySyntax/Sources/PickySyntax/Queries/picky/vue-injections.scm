; Picky-owned. Embedded code in Vue single-file components. Upstream ships
; only Neovim queries, whose predicates (#lua-match?, #gsub!, #offset!) do
; not run here. When two patterns claim the same range the later one wins,
; so a `lang` attribute overrides the default language.

; <script> and <style> default to JavaScript and CSS.
((script_element
  (raw_text) @injection.content)
  (#set! injection.language "javascript"))

((style_element
  (raw_text) @injection.content)
  (#set! injection.language "css"))

; <script lang="ts">, <style lang="scss">, and so on.
((script_element
  (start_tag
    (attribute
      (attribute_name) @_lang
      (quoted_attribute_value
        (attribute_value) @injection.language)))
  (raw_text) @injection.content)
  (#eq? @_lang "lang"))

((style_element
  (start_tag
    (attribute
      (attribute_name) @_lang
      (quoted_attribute_value
        (attribute_value) @injection.language)))
  (raw_text) @injection.content)
  (#eq? @_lang "lang"))

; {{ expression }} and directive values such as v-if="ready" or :value="a + b".
((interpolation
  (raw_text) @injection.content)
  (#set! injection.language "typescript"))

((directive_attribute
  (quoted_attribute_value
    (attribute_value) @injection.content))
  (#set! injection.language "typescript"))
