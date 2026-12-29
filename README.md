# shabd. — text portrait studio

made by arvi k papa for arvi ki mummy — type anything, add a photo, and press Enter.
The words fly in from the screen edges and form the portrait.

## Run

No build step. From the **project root** (`analusse/`):

```powershell
python -m http.server 8010
```

Open <http://localhost:8010/love-text/>.

Or serve this folder directly:

```powershell
cd love-text
python -m http.server 8010
```

Open <http://localhost:8010/>. A local server is recommended (opening via
`file://` can block reading uploaded image pixels in some browsers).

## How to use

1. Type your words in **YOUR WORDS** (default `I love you`, up to 40 characters).
2. Add a photo — click the dropzone, drag & drop, or paste with `Ctrl+V`.
3. Press **Enter** (or **Make the portrait**).
4. Watch the fly-in: huge word blocks launch in from all four screen edges,
   spin, shrink and snap into the coloured portrait.
5. On the stage:
   - Just watch — no buttons left. Text on screen says **"zoom karke dekh betu"**.
   - Press `Esc` or the Edit flow to go back and change words / photo.

## Files

```
love-text/
  index.html
  assets/
    css/style.css      # landing, glass card, stage overlays, responsive
    js/scene.js        # Three.js instanced text, image sampling, flight, PNG export
    js/app.js          # upload, drag/paste, stage, keyboard, resize, download
    vendor/three.min.js
    img/favicon.svg
```

## How it works

- **Atlas** — the typed phrase is rendered once at high resolution (`FONT_PX =
  176`, Barlow Condensed, squeezed if wide so tiles stay compact), trimmed to
  its ink and given a subtle glow. One texture with mipmaps + 16× anisotropy is
  reused by every token, so tiles stay sharp when zoomed in.
- **Grid** — the photo is fitted into the viewport, then divided into columns ×
  rows based on the phrase aspect and a density target (~9,000 tiles on desktop,
  ~5,200 on small screens, fewer in practice because near-black tiles are
  skipped). Tiles are only a few pixels tall at 1×, which makes the portrait
  read clearly; zoom reveals the words.
- **Colour** — each grid cell is the average colour of that region of the photo
  (adaptive brightness for dark photos, gentle saturation + contrast lift).
  Dark cells are skipped so the silhouette emerges cleanly.
- **Scene** — every tile is one instance in a single `THREE.InstancedBufferGeometry`.
  A custom vertex shader throws each tile in from outside the viewport edge on
  a nearer depth layer (`z = 2.2 … 4.2`), large and tumbling, with an
  ease-out-cubic flight and a slight arc, shrinking to its final grid slot,
  then adds a tiny depth "breathing" wave; the fragment shader tints the text
  and sweeps a shimmer highlight after the reveal. Normal alpha blending, no
  depth writes.
- **Zoom / pan** — camera zoom (1×–9×) around the cursor or pinch midpoint,
  with clamped pan so the portrait cannot be lost. Zoom and pan are view-only
  state: clicking the zoom chip, replaying or resizing resets/clamps cleanly.
- **PNG export** — the exact same WebGL scene is re-rendered at up to 2160px
  with the animation frozen, straight on at 1× (ignoring current zoom/pan),
  composited over the gradient backdrop and encoded as PNG.

## Notes

- **100% local** — photos are read via `URL.createObjectURL` and canvas only;
  nothing is uploaded or sent anywhere.
- **Works offline after fonts fail** — Three.js is vendored locally. Google
  Fonts (Barlow Condensed / Manrope / Instrument Serif) are optional: if they
  can't load, the page falls back to system fonts and still works.
- **Reduced motion** — with `prefers-reduced-motion: reduce` the first run skips
  the fly-in and shows the finished portrait immediately (explicit **Replay**
  still animates).
- **Tuning** — density lives in `computeStageFit()` in `scene.js`
  (`target`, `minG`, `maxG`, `MAX_TOKENS`); tile shape in `TARGET_ASPECT` /
  `MIN_SQUEEZE`; throw-in size, depth and timing in `applySeeds()` and
  `VERTEX_SHADER`; zoom limits in `MIN_ZOOM` / `MAX_ZOOM`; atlas sharpness in
  `FONT_PX`.
- **Best photos** — a clear, well-lit face shot with some background separation
  reads best; the uploaded photo is used whole (not cropped).
- **Browser support** — any modern browser with WebGL (Chrome, Edge, Safari,
  Firefox). If WebGL can't start, an inline message is shown.
