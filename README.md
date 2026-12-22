# loop[delirium]

Website for the loop[delirium] art collective — [www.loopdelirium.com](https://www.loopdelirium.com).

Built with SvelteKit and prerendered to a static site hosted on GitHub Pages.

## Developing

```bash
pnpm install
pnpm dev          # https://localhost:5173 (self-signed cert)
pnpm dev --host   # also on your network, for testing on a phone
```

Motion sensors on iOS only work over HTTPS, hence the self-signed certificate —
accept the browser warning the first time.

```bash
pnpm check   # type check
pnpm lint    # Prettier check (pnpm format to fix)
pnpm build   # static site into build/
```

## Deploying

```bash
pnpm release
```

Builds the site and pushes `build/` to the `gh-pages` branch, which GitHub Pages
serves at the domain in `static/CNAME`. It doesn't push `main`, so `git push` too.

### Media

The home page promo video and the 360° interactive tour's images and data are too big for the
repo. They live in `media/` (git-ignored, so not in a fresh clone) and are served from
`https://media.loopdelirium.com` (set in `src/lib/media.ts`), a Cloudflare Pages project in
the loop[delirium] Cloudflare account. The tour page itself is
`static/staying-with-the-friction/tour/` on the main site, so its artwork popups can reach the artwork pages. After changing the media:

```bash
pnpm deploy-media
```

## Pages

- `/` — home, with the animated logo (tilt on phones, mouse on desktop)
- `/shows` — index of all exhibitions
- `/staying-with-the-friction` — the 2026 exhibition
- `/staying-with-the-friction/<id>` — a minimal page per artwork, in place of wall text,
  linked from QR codes. Addressed by the sheet's id so the codes survive renames.
- `/staying-with-the-friction/qr-codes` — printable QR codes for those pages
- `/staying-with-the-friction/tour/` — 360° interactive tour of the show (`static/`, data on the
  media site)
- `/tour` — redirects to the current show's tour; repoint `static/tour/index.html` for the next show
- `/not-yet-but-soon` — the 2024 exhibition; artworks come from
  `src/lib/data/not-yet-but-soon-artworks.csv`
- `/not-yet-but-soon/cards` — printable wall labels with QR codes linking to each artwork
- `/screensaver` — full-screen, audio-reactive logo for exhibitions. Press **H** for
  controls, **F** for fullscreen. The cursor hides when idle and the screen is kept awake.
- `/debug/twist` — design tool for the logo's shape and motion. Settings are saved in
  the browser and shared with `/screensaver`.

## Artwork data

Staying with the Friction artworks come from the artists' Google Sheet:

```bash
pnpm fetch-artworks                 # download the sheet
pnpm fetch-artworks path/to/sheet.csv  # or use a local export
```

This writes `src/lib/data/staying-with-the-friction-artworks.csv`, keeping only the
id, artist, title and label text. The sheet's install logistics stay out of the repo.

Artwork images come from a shared Google Drive folder, with files named `<id>-<n>.jpg`
(e.g. `7-1.jpg`, `7-2.jpg`):

```bash
pnpm fetch-images
```

This saves them, upright, at most 2400px and without metadata, in
`src/lib/images/staying-with-the-friction/`. At build time `@sveltejs/enhanced-img`
makes the responsive AVIF/WebP/JPEG sizes. The folder must be shared as "Anyone with
the link".

## Fonts

The logo is drawn from glyph outlines in `static/fonts/google-sans-light.json`,
generated from the source font with:

```bash
pnpm convert-font scripts/fonts/GoogleSansFlex_36pt-Light.ttf static/fonts/google-sans-light.json
```

Page text uses `static/fonts/google-sans-flex-light.woff2`, a Latin subset of the same font.
