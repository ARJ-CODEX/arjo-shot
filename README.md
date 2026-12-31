# ARJO Shot

Free screenshot capture and annotation for Linux, from A.R.J.

Capture a screen or a window, mark it up, and share it — without accounts,
tracking, uploads, or paywalled tools. The features other screenshot tools
charge for are free here: blur and pixelate redaction, numbered step badges,
arrows, text, crop, history, full-resolution PNG export and clipboard copy.

## Features

- **Capture** any screen or open window through Electron `desktopCapturer`,
  with a visual source picker, optional hide-window-while-capturing and a
  configurable capture delay.
- **Import** PNG, JPEG, WebP, GIF or BMP images, or **paste** an image from
  the clipboard.
- **Annotate** on canvas: pen, line, rectangle, ellipse, arrow, text,
  numbered step badges that count up automatically, and blur / pixelate
  redaction regions. Colour, line width, text size, pixel block and shape
  fill are adjustable.
- **Crop** with a live overlay; annotations move with the crop and the crop
  itself is undoable.
- **Undo / redo** for every annotation and crop, with a bounded history.
- **Zoom** fit, 100%, and stepped zoom; export is always full resolution.
- **Save PNG** through the system dialog and **copy** the annotated image to
  the clipboard.
- **History** of recent captures, imports, saves and copies with thumbnails;
  load one back to keep annotating.
- **Settings** for defaults, capture behaviour, history and filename prefix,
  stored locally.
- **Guide** built into the app and in [GUIDE.md](GUIDE.md).
- Keyboard shortcuts for tools, undo/redo, save, import, paste and copy.

## Privacy

Everything happens on your computer. ARJO Shot has no account, no tracking
and no network features of its own. Blur and pixelate are applied before
saving or copying, so redacted regions are not recoverable from the
exported PNG. The only links are the three A.R.J icons, which open in your
browser.

## Limits

Images up to 50 megapixels and 32 MB per file, up to 2000 annotations per
image, and bounded undo/history storage so long sessions cannot exhaust
memory. On Wayland, the desktop may show a screen-share approval prompt and
decides the resolution it shares.

## Run from source

```sh
npm install
npm start
```

## Test

```sh
npm test              # core logic, static checks, icon checks
npm run test:overflow # Electron overflow check under a display / Xvfb
```

## Package for Linux

```sh
npm run dist:linux    # AppImage and deb (x64)
```

## Links

- All A.R.J apps: https://arj-apps.pages.dev
- Support A.R.J: https://arj-donate.pages.dev
- Source: https://github.com/ARJ-CODEX/arjo-shot

## License

Proprietary. See [LICENSE](LICENSE). Copyright © A.R.J.
