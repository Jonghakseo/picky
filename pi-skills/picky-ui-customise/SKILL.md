---
name: picky-ui-customise
description: Use when the user asks you to change how Picky itself looks (its colors, icons, a theme, the tone of the dock, the conversation, or the Hub) from the Picky main agent, a Pickle, or a Pi terminal, through the `picky ui-theme-*` CLI of the running Picky.app. The change shows in every open Picky window at once, without restarting Picky. Not for other apps, web pages, or the phone web app.
---

# Picky UI customisation

`picky ui-theme-*` changes colors and icons in the running Picky.app. You write a theme (a JSON object), Picky checks it, saves it, and redraws every open window with it. Nothing is restarted, and the theme is still there after the next launch.

Use it only when the user asked to change Picky's look. Never restyle Picky on your own, and never restart Picky for it.

## What a theme can change

Named colors (`picky ui-theme-tokens` lists them, about 100) and 12 image slots for the pointer mascot, Pickle glyphs, menu bar icon, and Hub marks. Fonts, sizes, spacing, corner radius, and layout are not themable yet. The terminal view, the on-screen cursor and its chips, and the phone web app keep their own colors. If the user asks for one of those, say that it cannot be changed yet instead of approximating it.

Two sets of names exist, and a request like "make Picky warmer" needs both:

- No prefix (`surface1`, `textPrimary`, `accent`, ...): the dock, conversations, popovers, the review window.
- `hub.` prefix (`hub.canvas`, `hub.action`, `hub.danger`, ...): the Hub window. The Hub draws with these only, so the two windows can be styled apart.

`groupAccent.*` are the dock group colors and `syntax.*` the code colors of the review window.

Some colors belong to one part and follow a general color until you set them, such as `composer.background` (the message field), `composer.text` (what the user types), and `link`. `picky ui-theme-tokens` says what each follows ("Follows surface2 at 55% opacity unless set"). Set the general color to restyle everything that uses it; set the part's key to restyle that part alone.

## How to run it

1. Read what is there. The list is the source of truth for names; do not guess a name.

   ```bash
   picky ui-theme-show            # the theme in use, or Picky's own look
   picky ui-theme-tokens          # colors and image slots, with where they show
   picky ui-theme-tokens --group hub      # one group of colors; --group images lists the image slots
   ```

2. Write the theme to a file and apply it.

   ```bash
   cat > /tmp/picky-theme.json <<'EOF'
   {
     "name": "Paper",
     "colors": {
       "background": { "light": "#F4EEDC", "dark": "#14110D" },
       "surface1":   { "light": "#FDF6E3", "dark": "#1F1B16" },
       "accent": "#B45309",
       "accentHover": "#92400E",
       "accentText": { "light": "#92400E", "dark": "#F6AD55" },
       "accentSubtle": { "light": "#B4530930", "dark": "#F6AD5524" }
     }
   }
   EOF
   picky ui-theme-apply /tmp/picky-theme.json
   ```

   A color is `"#RRGGBB"` or `"#RRGGBBAA"`. One string is used in both appearances; `{ "light": ..., "dark": ... }` gives each its own, and an appearance you leave out keeps Picky's value.

   Light values stay light and dark values stay dark. Native controls, hints in text fields, and some labels are colored by macOS, dark in light appearance and light in dark, so Picky refuses a theme whose surfaces in the dock or the Hub are dark in light appearance or bright in dark. For a dark look, put the colors in the `dark` values and switch Picky to dark appearance with `picky settings-set appearance dark` (or ask the user to choose Dark in Settings > General > Appearance).

3. Read the answer. Picky writes it after it checked the theme, saved it, and started redrawing, so you do not need the user to confirm that it was applied. It is not a picture of the screen: Picky does not look at its own windows, and whether the result looks good is for the user to say. A clean answer is its first and last line. One with problems, here from an earlier draft of this theme that set only `background`, `surface1`, and `accent`, looks like this:

   ```text
   Applied "Paper": 3 of 104 colors changed. Picky saved it and is redrawing its open windows; no restart needed.
   Hard to read (applied anyway):
     textSecondary on surface1, dark: contrast 3.9 (recommended 4.5)
   Look alike: destructive and warning are nearly the same color in dark appearance, so a status is hard to tell from the other.
   Changed in part: accent changed while accentHover, accentText, accentSubtle keep Picky's colors.
   Undo: picky ui-theme-reset
   ```

   - `Hard to read`: fix the pair and apply again. Do not leave it for the user to find.
   - `Look alike`: two status colors the user can no longer tell apart. Move one of them.
   - `Changed in part`: a control whose states no longer match. Set the rest of the family.
   - A refusal (`The theme was not applied.`) lists every problem by path, such as `colors.sufrace1: Unknown color. Did you mean surface1?` or `colors.textPrimary: textPrimary on accentSubtle has a contrast of 1.00 in dark appearance; it needs 3.0.`. Fix all of them and apply again. Nothing of a refused theme is drawn.

4. Tell the user what you changed in a sentence, and how to get Picky's own look back: ask you, or use **Settings > General > Theme > Reset to Picky's Look** in the Hub (the row is there while a theme is applied). A reset removes the theme; it cannot be restored, only made again.

## Images

Add `images` to the same theme document:

```json
{
  "name": "Cat",
  "images": {
    "cursor.normal": "./cat.svg",
    "pickle": { "file": "./pickle.png", "rendering": "original" },
    "logo.menuBar": { "symbol": "pawprint.fill" }
  }
}
```

You can write an SVG yourself and reference it. A file is a PNG, JPEG, HEIC, TIFF, GIF, or SVG of at most 4 MB and 4096 pixels on a side. File paths are relative to the theme file's folder (the working directory for standard input); `~/` expands to the home folder. Picky draws each file once into its own small PNG (512 pixels on the longer side), so removing the source does not break the theme, an animated image shows its first frame, and `picky ui-theme-show` prints the paths of Picky's copies. Those paths can be applied again as they are.

An SVG may only use its own elements, and Picky checks that on the parsed file before it draws it. Write plain, well-formed SVG: no `<!DOCTYPE>`, no `<?...?>` instruction other than the XML declaration, no `<script>` or `<foreignObject>`, no `on...` event attributes, no `xml:base`, no `@import` or backslash escapes in CSS, and every `href`, `src`, and `url()` an `"#id"` of the same file. Embed nothing and link to nothing (a `data:` image is refused too). Give the root a `width` and `height` or a `viewBox`, and keep the drawing simple: these icons are shown at 13 to 128 points. An SVG exported by a drawing app usually only needs its DOCTYPE line removed.

- `template` is the default. The image's alpha becomes its shape, tinted with Picky's current status or foreground color. `original` keeps the image's own colors. Glow, highlight, and pulse layers still use tinted silhouettes.
- `logo.menuBar` only accepts `template`, because macOS tints menu bar icons.
- Missing `cursor.blink`, `.happy`, `.wink`, and `.startled` use the theme's `cursor.normal`. Missing `pickle.waiting`, `.blocked`, and `.failed` use its `pickle`. Without either override, Picky uses its bundled drawing.
- `logo.hub` and `logo.hubSymbol` replace the Hub's wordmark and dashboard symbol. `picky ui-theme-tokens` lists every slot and its fallback.
- Applying replaces all color and image overrides. Keep existing entries when adjusting a theme. Reset restores the bundled images and removes unused imported copies.

## Rules that keep a theme usable

- `ui-theme-apply` replaces the whole theme. A color you leave out goes back to Picky's value. To adjust an applied theme, take the `theme` object of `picky ui-theme-show --json`, change it, and apply the full object again.
- Give surfaces and text a light and a dark value unless the user asked for one appearance. A light surface given as one string makes dark appearance unreadable, and Picky refuses it.
- Text needs a contrast of 4.5 with the surface it is drawn on. Picky refuses a theme whose text falls under 3 on any surface of its place, because a color alone can hide what a question, an approval, or a dialog says. Every text color of a place is checked against every surface of that place (the dock and conversations, the review window's code, the message field, the Hub, labels on fills); quiet text and labels on fills are refused under 2. `picky ui-theme-tokens --json` lists, for each color, the surfaces it is read on (`readOn`) and the texts a surface carries (`carries`).

  So when you change a surface, check all the text on it, and when you change a text color, check it on all surfaces. A refusal that names a color with "(follows ...)" means the part takes its color from the general one; change either.
- Keep `dockShellScrim` mostly opaque. The dock sits over the desktop, so its text is judged against a backdrop of any brightness; with Picky's own text colors the shell needs to stay above roughly 55% opacity.
- Change families together: `accent`, `accentHover`, `accentText`, `accentSubtle`; and `hub.action`, `hub.actionHover`, `hub.actionTint`.
- Keep the surface steps in order. `surface1` to `surface4` go from resting to pressed; hover and pressed states disappear when two of them are the same color.
- Keep status colors apart. `destructive`, `warning`, `success`, and `info` tell the user what happened; do not make two of them look alike, and do not give `accent` a status color.
- A color that follows another (`diff*`, `dockShellScrim`, `composer.*`, `link`, ...) changes with it. Set it only to break that link.

## When it does not work

- `unknown command 'ui-theme-apply'`: the installed Picky is older than themes. Ask the user to update Picky.
- `Picky app settings control unavailable`: Picky.app is not running. Ask the user to open it; do not start or restart it yourself.
- Do not edit Picky's settings file by hand. A theme written there is not checked and is not drawn until the next launch.
