# ARJO Shot Guide

Free screenshot capture and annotation for Linux. This guide is also built
into the app (Guide tab).

## Capture a screenshot

Press **Capture**, then pick a screen or a window from the list. With
"Hide window while capturing" on (Settings), ARJO Shot hides itself first so
it never appears in its own screenshot. On Wayland your desktop may show a
screen-share approval prompt; approve it to continue.

## Import or paste an image

Press **Import** to open a PNG, JPEG, WebP, GIF or BMP file, or press
**Paste** (Ctrl+V) to bring in an image from the clipboard. Images larger
than 50 megapixels or 32 MB are rejected with a clear message, and a corrupt
file never replaces the image you are editing.

## Annotate

Pick a tool on the left: **Pen** draws freehand, **Line**, **Rectangle** and
**Ellipse** draw shapes, **Arrow** points at things, **Text** places a label
(click, type, press Enter; Shift+Enter adds a line), **Number** drops
numbered step badges that count up automatically, and **Blur** or
**Pixelate** hides a dragged region so private details never leave your
computer. Colour, line width, text size, pixel block size and shape fill are
in the top bar.

## Crop

Choose **Crop**, drag the area to keep, then press **Apply crop**.
Annotations inside the area move with it; annotations fully outside are
removed. Cancel leaves everything untouched. Undo restores the full image.

## Undo and redo

Ctrl+Z undoes and Ctrl+Shift+Z (or Ctrl+Y) redoes, including crops. Drawing
something new after undoing starts a fresh branch, as in other editors.
History depth is capped so memory stays bounded on large images.
**Remove last** deletes the newest annotation; **Clear all** removes every
annotation (with confirmation, if enabled) and is undoable.

## Zoom

**Fit** shows the whole image, **100%** shows true pixels, and **+ / −**
step the zoom. The canvas scrolls when the image is larger than the window.
Zoom never changes the saved image, which is always exported at full
resolution.

## Save and copy

**Save PNG** (Ctrl+S) writes a full-resolution PNG through the system save
dialog. **Copy** (Ctrl+C when not typing) puts the annotated image on the
clipboard, ready to paste into chat, mail or documents. Success is only
reported after the write or copy actually completes; cancelling the save
dialog claims nothing.

## History

Recent captures, imports, saves and copies appear in the History panel with
thumbnails. Click **Load** to restore one and keep annotating when the full
image was small enough to keep; very large images keep a thumbnail only and
say so. **Clear** removes every entry. History can be switched off or
limited in Settings.

## Settings

Starting tool, capture delay, hide-on-capture, confirm-before-clear,
history on/off and its limit, and the filename prefix. Colour, line width,
text size and pixel block in the top bar are saved as defaults too. Settings
are stored locally in your user profile and survive restarts.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y | Undo / redo |
| Ctrl+S | Save PNG |
| Ctrl+O | Import image |
| Ctrl+V | Paste image |
| Ctrl+C | Copy image |
| Delete | Remove last annotation |
| Esc | Cancel crop, text entry or dialog |
| P L R E A T B X N C | Pen, line, rectangle, ellipse, arrow, text, blur, pixelate, number, crop |

## Privacy

Everything happens on your computer. ARJO Shot has no account, no tracking
and no network features of its own; the only links are the three A.R.J
icons, which open in your browser. Blur and pixelate are applied before
saving or copying, so hidden regions are not recoverable from the exported
PNG.

## Limits

Maximum image size is 50 megapixels and 32 MB per file, annotations are
capped at 2000 per image, and pen strokes are simplified and capped so a
long session cannot exhaust memory. Capture quality depends on your
desktop: some Wayland compositors only provide the resolution they choose
to share.

## Support

ARJO Shot is free. You can support A.R.J voluntarily through the coffee
icon, which opens https://arj-donate.pages.dev. No feature is locked
behind a donation. All apps: https://arj-apps.pages.dev — source:
https://github.com/ARJ-CODEX/arjo-shot

© A.R.J
