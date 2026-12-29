/* ============================================================
   shabd. — WebGL portrait scene
   Many copies of the typed words fly out of the dark and tile
   together into a colour portrait of the uploaded photo.
   ============================================================ */

(() => {
  'use strict';

  if (!window.THREE) {
    window.ShabdScene = null;
    return;
  }

  const FONT_FAMILY = '"Barlow Condensed", "Arial Narrow", "Segoe UI", Arial, sans-serif';
  const FONT_PX = 176;
  const FONT_WEIGHT = 800;
  const CAMERA_Z = 10;
  const FOV = 38;
  const FORMED_AT = 4.0; // seconds after start when the last token has landed
  const TARGET_ASPECT = 3.05; // preferred tile aspect; wider text is condensed
  const MIN_SQUEEZE = 0.4;
  const MAX_TOKENS = { desktop: 35000, small: 15000 };
  const MIN_ZOOM = 1;
  const MAX_ZOOM = 9;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /* ----------------------------------------------------------
     Shaders
     ---------------------------------------------------------- */

  const VERTEX_SHADER = /* glsl */ `
    uniform float uTime;
    uniform float uStill;

    attribute vec3 aFinal;
    attribute vec2 aSize;
    attribute vec3 aColor;
    attribute vec4 aSeed;  // x delay, y spin seed, z duration seed, w arc seed
    attribute vec4 aStart; // x, y, z, starting scale

    varying vec2 vUv;
    varying vec3 vColor;
    varying float vShine;

    float easeOutCubic(float x) {
      float inv = 1.0 - x;
      return 1.0 - inv * inv * inv;
    }

    void main() {
      float delay = aSeed.x;
      float dur = 1.15 + 0.5 * aSeed.z;
      float raw = clamp((uTime - delay) / dur, 0.0, 1.0);
      raw = mix(raw, 1.0, uStill);

      // Thrown in fast, then slowing down as each block settles.
      float e = easeOutCubic(raw);

      // Outside the screen edge, on a nearer depth layer, shrinking to place.
      vec2 xy = mix(aStart.xy, aFinal.xy, e);
      vec2 travel = aFinal.xy - aStart.xy;
      vec2 side = vec2(-travel.y, travel.x);
      side /= max(length(side), 0.0001);
      xy += side * sin(e * 3.14159265) * (aSeed.w - 0.5) * 0.85;

      float z = mix(aStart.z, 0.0, e);
      float scale = mix(aStart.w, 1.0, e);

      // Once landed, the portrait breathes very gently in depth.
      float landed = smoothstep(0.86, 1.0, raw) * (1.0 - uStill);
      z += landed * 0.045 * sin(uTime * 1.05 + aFinal.x * 1.35 + aFinal.y * 0.95 + aSeed.y * 5.0);

      // Each block tumbles while it flies, then squares up on landing.
      float spin = (1.0 - e) * (aSeed.y - 0.5) * 3.4;
      vec2 local = position.xy * aSize * scale;
      float cs = cos(spin);
      float sn = sin(spin);
      vec2 rotated = vec2(local.x * cs - local.y * sn, local.x * sn + local.y * cs);

      vec3 worldPos = vec3(xy + rotated, z);

      gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
      vUv = uv;

      // Warm-hot while flying, exact photo colour once settled.
      vec3 hot = mix(aColor, vec3(1.0, 0.58, 0.75), 0.25) * 1.35 + 0.04;
      vColor = mix(hot, aColor, smoothstep(0.62, 1.0, e));

      // A soft diagonal shimmer passes over the finished portrait.
      float band = sin((aFinal.x * 0.85 + aFinal.y * 0.55) * 2.6 - (uTime - FORMED_TIME) * 1.7);
      float formedMask = smoothstep(FORMED_TIME, FORMED_TIME + 1.1, uTime) * (1.0 - uStill);
      vShine = smoothstep(0.9, 1.0, band) * formedMask;
    }
  `;

  const FRAGMENT_SHADER = /* glsl */ `
    uniform sampler2D uMap;

    varying vec2 vUv;
    varying vec3 vColor;
    varying float vShine;

    void main() {
      vec4 tex = texture2D(uMap, vUv);
      float alpha = tex.a;
      if (alpha < 0.008) discard;
      vec3 col = vColor * (1.0 + 0.6 * vShine) + vShine * 0.14;
      gl_FragColor = vec4(col, alpha);
    }
  `;

  // FORMED_TIME is injected as a #define so the GLSL stays simple.
  const VERTEX_READY = VERTEX_SHADER.replace(/FORMED_TIME/g, FORMED_AT.toFixed(2));

  /* ----------------------------------------------------------
     State
     ---------------------------------------------------------- */

  let renderer = null;
  let scene = null;
  let camera = null;
  let canvasEl = null;
  let group = null;
  let mesh = null;
  let material = null;
  let baseQuad = null;
  let uniforms = null;

  let atlas = null;        // { text, canvas, aspect, texture }
  let currentImg = null;
  let currentWords = '';
  let layout = null;       // { planeW, planeH, cols, rows, cellW, cellH }
  let tokenCount = 0;

  let running = false;
  let rafId = 0;
  let animStart = 0;
  let formed = false;
  let reducedMode = false;
  let onFormedCb = null;

  let targetTiltX = 0;
  let targetTiltY = 0;
  let tiltX = 0;
  let tiltY = 0;

  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let zoomCb = null;
  let dragPointer = null;
  const pointers = new Map();

  /* ----------------------------------------------------------
     Init / resize
     ---------------------------------------------------------- */

  function init(canvas) {
    if (renderer) return;
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance'
    });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(FOV, window.innerWidth / window.innerHeight, 0.1, 500);
    camera.position.set(0, 0, CAMERA_Z);
    camera.lookAt(0, 0, 0);

    group = new THREE.Group();
    scene.add(group);

    baseQuad = new THREE.PlaneGeometry(1, 1);

    uniforms = {
      uTime: { value: 0 },
      uStill: { value: 0 },
      uMap: { value: null }
    };

    material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: VERTEX_READY,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.FrontSide
    });

    canvasEl = canvas;
    window.addEventListener('pointermove', handlePointer, { passive: true });
    window.addEventListener('pointerleave', resetPointer, { passive: true });
    window.addEventListener('blur', () => {
      resetPointer();
      clearPointers();
    });

    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerdown', onCanvasPointerDown);
    canvas.addEventListener('pointermove', onCanvasPointerMove);
    canvas.addEventListener('pointerup', releasePointer);
    canvas.addEventListener('pointercancel', releasePointer);
    canvas.addEventListener('lostpointercapture', releasePointer);
    canvas.addEventListener('dblclick', onDblClick);
  }

  function handlePointer(e) {
    if (!renderer) return;
    if (pointers.size > 0) return;
    const nx = (e.clientX / window.innerWidth) * 2 - 1;
    const ny = (e.clientY / window.innerHeight) * 2 - 1;
    targetTiltY = nx * 0.15;
    targetTiltX = ny * 0.1;
  }

  function resetPointer() {
    targetTiltX = 0;
    targetTiltY = 0;
  }

  /* ----------------------------------------------------------
     Zoom + pan (camera zoom, independent of the portrait grid)
     ---------------------------------------------------------- */

  function halfHeightAt(z) {
    return Math.tan(THREE.MathUtils.degToRad(FOV * 0.5)) * CAMERA_Z / z;
  }

  function viewAspect() {
    return camera ? (camera.aspect || 1) : 1;
  }

  function maxPanX() {
    if (!layout) return 0;
    return Math.max(0, layout.planeW * 0.5 - halfHeightAt(zoom) * viewAspect());
  }

  function maxPanY() {
    if (!layout) return 0;
    return Math.max(0, layout.planeH * 0.5 - halfHeightAt(zoom));
  }

  function clampPan() {
    if (zoom <= 1.001) {
      panX = 0;
      panY = 0;
      return;
    }
    panX = clamp(panX, -maxPanX(), maxPanX());
    panY = clamp(panY, -maxPanY(), maxPanY());
  }

  function syncCamera() {
    if (!camera) return;
    clampPan();
    camera.zoom = zoom;
    camera.position.x = panX;
    camera.position.y = panY;
    camera.position.z = CAMERA_Z;
    camera.updateProjectionMatrix();
  }

  function notifyZoom() {
    if (canvasEl) canvasEl.classList.toggle('is-zoomed', zoom > 1.04);
    if (typeof zoomCb === 'function') zoomCb({ zoom, zoomed: zoom > 1.04 });
  }

  function requestRender() {
    if (!renderer) return;
    if (!running) renderer.render(scene, camera);
  }

  function applyZoomAt(nextZoom, nx, ny) {
    const nz = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
    if (nz <= 1.001) {
      zoom = 1;
      panX = 0;
      panY = 0;
    } else {
      const halfOld = halfHeightAt(zoom);
      const aspect = viewAspect();
      const wx = panX + nx * halfOld * aspect;
      const wy = panY + ny * halfOld;
      zoom = nz;
      const halfNew = halfHeightAt(zoom);
      panX = wx - nx * halfNew * aspect;
      panY = wy - ny * halfNew;
    }
    syncCamera();
    notifyZoom();
    requestRender();
    return zoom;
  }

  function setZoom(value, opts) {
    if (!mesh) return zoom;
    const nx = opts && Number.isFinite(opts.nx) ? opts.nx : 0;
    const ny = opts && Number.isFinite(opts.ny) ? opts.ny : 0;
    return applyZoomAt(Number(value) || 1, nx, ny);
  }

  function normFromClient(clientX, clientY) {
    const rect = canvasEl.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    return {
      nx: ((clientX - rect.left) / w) * 2 - 1,
      ny: 1 - ((clientY - rect.top) / h) * 2
    };
  }

  function onWheel(e) {
    if (!mesh || !formed) return;
    e.preventDefault();
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 16;
    else if (e.deltaMode === 2) dy *= 800;
    dy = clamp(dy, -320, 320);
    const k = e.ctrlKey ? 0.011 : 0.0017;
    const factor = clamp(Math.exp(-dy * k), 0.65, 1.55);
    const n = normFromClient(e.clientX, e.clientY);
    applyZoomAt(zoom * factor, n.nx, n.ny);
  }

  function onCanvasPointerDown(e) {
    if (!mesh || !formed) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (canvasEl.setPointerCapture) {
      try { canvasEl.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      dragPointer = e.pointerId;
      if (zoom > 1.001) canvasEl.classList.add('is-dragging');
    } else {
      dragPointer = null;
    }
  }

  function pairState() {
    const it = pointers.values();
    const a = it.next().value;
    const b = it.next().value;
    if (!a || !b) return null;
    return {
      dist: Math.hypot(a.x - b.x, a.y - b.y),
      mx: (a.x + b.x) * 0.5,
      my: (a.y + b.y) * 0.5
    };
  }

  function onCanvasPointerMove(e) {
    const p = pointers.get(e.pointerId);
    if (!p || !mesh) return;

    if (pointers.size === 1 && dragPointer === e.pointerId) {
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      if (zoom > 1.001) {
        const rect = canvasEl.getBoundingClientRect();
        const wpp = (2 * halfHeightAt(zoom)) / Math.max(1, rect.height);
        panX -= dx * wpp;
        panY += dy * wpp;
        syncCamera();
        requestRender();
      }
      return;
    }

    if (pointers.size >= 2) {
      const oldPair = pairState();
      p.x = e.clientX;
      p.y = e.clientY;
      const newPair = pairState();
      if (!oldPair || !newPair) return;

      const oldN = normFromClient(oldPair.mx, oldPair.my);
      const newN = normFromClient(newPair.mx, newPair.my);
      const halfOld = halfHeightAt(zoom);
      const aspect = viewAspect();
      const wx = panX + oldN.nx * halfOld * aspect;
      const wy = panY + oldN.ny * halfOld;

      const ratio = oldPair.dist > 0.5 ? newPair.dist / oldPair.dist : 1;
      zoom = clamp(zoom * ratio, MIN_ZOOM, MAX_ZOOM);
      const halfNew = halfHeightAt(zoom);
      panX = wx - newN.nx * halfNew * aspect;
      panY = wy - newN.ny * halfNew;

      syncCamera();
      notifyZoom();
      requestRender();
      return;
    }

    p.x = e.clientX;
    p.y = e.clientY;
  }

  function releasePointer(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (canvasEl && canvasEl.hasPointerCapture && canvasEl.hasPointerCapture(e.pointerId)) {
      try { canvasEl.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }
    if (pointers.size === 0) {
      dragPointer = null;
      if (canvasEl) canvasEl.classList.remove('is-dragging');
    } else if (pointers.size === 1) {
      dragPointer = pointers.keys().next().value;
    }
  }

  function clearPointers() {
    pointers.clear();
    dragPointer = null;
    if (canvasEl) canvasEl.classList.remove('is-dragging');
  }

  function onDblClick() {
    if (!mesh || !formed) return;
    if (zoom > 1.001) applyZoomAt(1, 0, 0);
  }

  function resizeRenderer() {
    if (!renderer) return;
    const W = window.innerWidth;
    const H = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
  }

  /* ----------------------------------------------------------
     Atlas — the typed words rendered once into a sprite
     ---------------------------------------------------------- */

  function createAtlas(text) {
    const font = `${FONT_WEIGHT} ${FONT_PX}px ${FONT_FAMILY}`;

    // 1. Draw large on a scratch canvas, then trim to the real ink bounds.
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = font;
    const metrics = probe.measureText(text);

    const tmpW = Math.ceil(Math.max(160, metrics.width + 200));
    const tmpH = Math.ceil(FONT_PX * 2.1);
    const tmp = document.createElement('canvas');
    tmp.width = tmpW;
    tmp.height = tmpH;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.font = font;
    tctx.textAlign = 'left';
    tctx.textBaseline = 'alphabetic';
    tctx.fillStyle = '#ffffff';
    const baseline = Math.round(FONT_PX * 1.32);
    tctx.fillText(text, 100, baseline);

    const pixels = tctx.getImageData(0, 0, tmpW, tmpH).data;
    let minX = tmpW, minY = tmpH, maxX = -1, maxY = -1;
    for (let y = 0; y < tmpH; y++) {
      const row = y * tmpW * 4;
      for (let x = 0; x < tmpW; x++) {
        if (pixels[row + x * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) throw new Error('Could not render text sprite');

    const inkW = maxX - minX + 1;
    const inkH = maxY - minY + 1;
    const naturalAspect = inkW / inkH;

    // Squeeze wide phrases so more copies fit across the portrait.
    let squeeze = 1;
    if (naturalAspect > TARGET_ASPECT) {
      squeeze = Math.max(MIN_SQUEEZE, TARGET_ASPECT / naturalAspect);
    }

    const padX = 16;
    const padY = 14;
    const drawW = Math.max(1, Math.round(inkW * squeeze));
    const outW = drawW + padX * 2;
    const outH = inkH + padY * 2;

    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const octx = out.getContext('2d');
    octx.clearRect(0, 0, outW, outH);

    // Soft baked glow pass.
    octx.save();
    octx.shadowColor = 'rgba(255,255,255,0.7)';
    octx.shadowBlur = 2;
    octx.shadowOffsetX = 0;
    octx.shadowOffsetY = 0;
    octx.globalAlpha = 0.35;
    octx.drawImage(tmp, minX, minY, inkW, inkH, padX, padY, drawW, inkH);
    octx.restore();

    // Crisp pass.
    octx.drawImage(tmp, minX, minY, inkW, inkH, padX, padY, drawW, inkH);

    return { canvas: out, aspect: outW / outH };
  }

  function ensureAtlas(text) {
    if (atlas && atlas.text === text) return atlas;
    if (atlas && atlas.texture) atlas.texture.dispose();

    const sprite = createAtlas(text);
    const texture = new THREE.CanvasTexture(sprite.canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy() || 1);
    texture.needsUpdate = true;

    atlas = { text, canvas: sprite.canvas, aspect: sprite.aspect, texture };
    return atlas;
  }

  /* ----------------------------------------------------------
     Layout — fit the photo on screen and pick a text grid
     ---------------------------------------------------------- */

  function computeStageFit(img, aspectAtlas) {
    const W = window.innerWidth;
    const H = window.innerHeight;

    const vhWorld = 2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * CAMERA_Z;
    const pxPerWorld = H / vhWorld;

    const topMargin = clamp(H * 0.088, 64, 88);
    const bottomMargin = clamp(H * 0.12, 88, 112);
    const sideMargin = clamp(W * 0.055, 16, 72);

    const availW = Math.max(120, W - sideMargin * 2);
    const availH = Math.max(120, H - topMargin - bottomMargin);

    const imgAspect = img.naturalWidth / img.naturalHeight || 1;
    let dispW = availW;
    let dispH = dispW / imgAspect;
    if (dispH > availH) {
      dispH = availH;
      dispW = dispH * imgAspect;
    }

    const planeW = dispW / pxPerWorld;
    const planeH = dispH / pxPerWorld;

    const isSmall = Math.min(W, H) < 600;
    // Denser grid -> clearer portrait at arm's length, while tiles still carry
    // the words when you zoom in.
    const target = isSmall ? 9000 : 18000;
    let g = Math.sqrt((dispW * dispH) / (target * aspectAtlas));
    const minG = isSmall ? 1.6 : 2.0;
    const maxG = 14;
    g = clamp(g, minG, maxG);

    let cols = Math.max(1, Math.round(dispW / (g * aspectAtlas)));
    let cellWpx = dispW / cols;
    let cellHpx = cellWpx / aspectAtlas;
    let rows = Math.max(1, Math.round(dispH / cellHpx));

    // Keep token counts sane even for very narrow words like "I" or "hi".
    const maxTokens = isSmall ? MAX_TOKENS.small : MAX_TOKENS.desktop;
    let guard = 0;
    while (cols * rows > maxTokens && guard++ < 12) {
      g *= 1.08;
      cols = Math.max(1, Math.round(dispW / (g * aspectAtlas)));
      cellWpx = dispW / cols;
      cellHpx = cellWpx / aspectAtlas;
      rows = Math.max(1, Math.round(dispH / cellHpx));
    }

    return { W, H, dispW, dispH, planeW, planeH, cols, rows };
  }

  /* ----------------------------------------------------------
     Image sampling — average colour per text cell
     ---------------------------------------------------------- */

  function samplePortrait(img, cols, rows) {
    const sw = Math.min(1400, Math.max(cols * 10, 64));
    const sh = Math.min(1400, Math.max(rows * 10, 64));

    const src = document.createElement('canvas');
    src.width = sw;
    src.height = sh;
    const sctx = src.getContext('2d', { willReadFrequently: true });
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(img, 0, 0, sw, sh);

    const data = sctx.getImageData(0, 0, sw, sh).data;
    const count = cols * rows;
    const raw = new Float32Array(count * 3);
    const cw = sw / cols;
    const ch = sh / rows;
    let lumSum = 0;

    for (let r = 0; r < rows; r++) {
      const y0 = Math.floor(r * ch);
      const y1 = Math.min(sh, Math.max(y0 + 1, Math.floor((r + 1) * ch)));
      const stepY = Math.max(1, Math.floor((y1 - y0) / 5));

      for (let c = 0; c < cols; c++) {
        const x0 = Math.floor(c * cw);
        const x1 = Math.min(sw, Math.max(x0 + 1, Math.floor((c + 1) * cw)));
        const stepX = Math.max(1, Math.floor((x1 - x0) / 5));

        let sr = 0, sg = 0, sb = 0, n = 0;
        for (let y = y0; y < y1; y += stepY) {
          for (let x = x0; x < x1; x += stepX) {
            const i = (y * sw + x) * 4;
            sr += data[i];
            sg += data[i + 1];
            sb += data[i + 2];
            n++;
          }
        }
        const o = (r * cols + c) * 3;
        const inv = 1 / (n * 255);
        raw[o] = sr * inv;
        raw[o + 1] = sg * inv;
        raw[o + 2] = sb * inv;
        lumSum += 0.2126 * raw[o] + 0.7152 * raw[o + 1] + 0.0722 * raw[o + 2];
      }
    }

    // Lift dark photos so the text mosaic stays readable; tame blown ones.
    const avgLum = lumSum / count;
    const gain = clamp(0.55 / Math.max(avgLum, 0.055), 0.95, 2.4);
    const SAT = 1.25;
    const CONTRAST = 1.18;

    const cells = [];
    const visible = [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const o = (r * cols + c) * 3;
        let cr = clamp(raw[o] * gain, 0, 1);
        let cg = clamp(raw[o + 1] * gain, 0, 1);
        let cb = clamp(raw[o + 2] * gain, 0, 1);

        const lum = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
        cr = clamp(lum + (cr - lum) * SAT, 0, 1);
        cg = clamp(lum + (cg - lum) * SAT, 0, 1);
        cb = clamp(lum + (cb - lum) * SAT, 0, 1);

        // Gentle S-curve so eyes, hair and expressions read clearly in text.
        cr = clamp((cr - 0.45) * CONTRAST + 0.45, 0, 1);
        cg = clamp((cg - 0.45) * CONTRAST + 0.45, 0, 1);
        cb = clamp((cb - 0.45) * CONTRAST + 0.45, 0, 1);

        const cell = { r, c, cr, cg, cb, lum };
        cells.push(cell);
        if (lum > 0.045) visible.push(cell);
      }
    }

    // A nearly black photo: show every cell rather than an empty stage.
    return visible.length >= 24 ? visible : cells;
  }

  /* ----------------------------------------------------------
     Build one portrait mesh
     ---------------------------------------------------------- */

  function applySeeds(geo, fit, cellW, cellH) {
    const n = geo.instanceCount;
    const aFinal = geo.attributes.aFinal.array;
    const aSeed = geo.attributes.aSeed.array;
    const aStart = geo.attributes.aStart.array;
    const halfW = fit.planeW * 0.5;
    const halfH = fit.planeH * 0.5;
    const aspect = fit.W / Math.max(1, fit.H);
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(FOV * 0.5));

    for (let i = 0; i < n; i++) {
      const x = aFinal[i * 3];
      const y = aFinal[i * 3 + 1];
      const nx = x / (halfW || 1);
      const ny = y / (halfH || 1);
      const radial = clamp(Math.hypot(nx, ny) / Math.SQRT2, 0, 1);

      // Start nearer the camera, so each block enters big from the screen edge.
      const startZ = 2.2 + Math.random() * 2.0;
      const dist = Math.max(1, CAMERA_Z - startZ);
      const viewHalfH = tanHalfFov * dist;
      const viewHalfW = viewHalfH * aspect;

      // Roughly 5.5%–10% of the viewport height once projected, capped in
      // width so a very long phrase does not swallow the whole screen.
      const wantH = (0.055 + Math.random() * 0.045) * viewHalfH * 2;
      const wantW = (0.24 + Math.random() * 0.16) * viewHalfW * 2;
      const startScale = clamp(Math.min(wantH / cellH, wantW / cellW), 4, 90);

      // Leave from the same side as the tile's final place, with some jitter.
      const baseAng = Math.atan2(ny, nx);
      const ang = baseAng + (Math.random() - 0.5) * 0.9;
      const ux = Math.cos(ang);
      const uy = Math.sin(ang);

      const halfTileW = cellW * startScale * 0.5;
      const halfTileH = cellH * startScale * 0.5;
      const outX = viewHalfW + halfTileW + 0.12 + Math.random() * 0.35;
      const outY = viewHalfH + halfTileH + 0.12 + Math.random() * 0.35;
      const t = Math.min(
        outX / Math.max(Math.abs(ux), 0.0001),
        outY / Math.max(Math.abs(uy), 0.0001)
      );

      const s = i * 4;
      aStart[s] = ux * t;
      aStart[s + 1] = uy * t;
      aStart[s + 2] = startZ;
      aStart[s + 3] = startScale;

      aSeed[s] = 0.04 + radial * 1.35 + Math.random() * 0.5;
      aSeed[s + 1] = Math.random();
      aSeed[s + 2] = Math.random();
      aSeed[s + 3] = Math.random();
    }
    geo.attributes.aSeed.needsUpdate = true;
    geo.attributes.aStart.needsUpdate = true;
  }

  function build(img, words) {
    if (!renderer) throw new Error('Scene not initialised');
    resizeRenderer();

    const sprite = ensureAtlas(words);
    const fit = computeStageFit(img, sprite.aspect);
    const { cols, rows, planeW, planeH } = fit;

    const tokens = samplePortrait(img, cols, rows);
    const n = tokens.length;
    if (!n) throw new Error('No tokens generated');

    const cellW = planeW / cols;
    const cellH = planeH / rows;

    const aFinal = new Float32Array(n * 3);
    const aSize = new Float32Array(n * 2);
    const aColor = new Float32Array(n * 3);
    const aSeed = new Float32Array(n * 4);
    const aStart = new Float32Array(n * 4);
    const halfW = planeW * 0.5;
    const halfH = planeH * 0.5;

    for (let i = 0; i < n; i++) {
      const t = tokens[i];
      const x = -halfW + (t.c + 0.5) * cellW;
      const y = halfH - (t.r + 0.5) * cellH;

      aFinal[i * 3] = x;
      aFinal[i * 3 + 1] = y;
      aFinal[i * 3 + 2] = 0;

      aSize[i * 2] = cellW;
      aSize[i * 2 + 1] = cellH;

      aColor[i * 3] = t.cr;
      aColor[i * 3 + 1] = t.cg;
      aColor[i * 3 + 2] = t.cb;
    }

    if (mesh) {
      group.remove(mesh);
      mesh.geometry.dispose();
      mesh = null;
    }

    const geo = new THREE.InstancedBufferGeometry();
    geo.index = baseQuad.index;
    geo.setAttribute('position', baseQuad.attributes.position);
    geo.setAttribute('uv', baseQuad.attributes.uv);
    geo.setAttribute('aFinal', new THREE.InstancedBufferAttribute(aFinal, 3));
    geo.setAttribute('aSize', new THREE.InstancedBufferAttribute(aSize, 2));
    geo.setAttribute('aColor', new THREE.InstancedBufferAttribute(aColor, 3));
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aSeed, 4));
    geo.setAttribute('aStart', new THREE.InstancedBufferAttribute(aStart, 4));
    geo.instanceCount = n;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 200);

    applySeeds(geo, fit, cellW, cellH);

    material.uniforms.uMap.value = atlas.texture;

    mesh = new THREE.Mesh(geo, material);
    mesh.frustumCulled = false;
    group.add(mesh);

    // Let the material pick up the current texture.
    material.needsUpdate = true;

    currentImg = img;
    currentWords = words;
    layout = { ...fit, cellW, cellH };
    tokenCount = n;
    syncCamera();

    return { count: n, cols, rows, planeW, planeH };
  }

  /* ----------------------------------------------------------
     Playback
     ---------------------------------------------------------- */

  function start(opts) {
    if (!mesh) return false;
    opts = opts || {};
    reducedMode = !!opts.reduced;
    onFormedCb = typeof opts.onFormed === 'function' ? opts.onFormed : null;

    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    running = false;
    formed = false;
    resetPointer();
    clearPointers();
    tiltX = 0;
    tiltY = 0;
    group.rotation.set(0, 0, 0);
    group.position.set(0, 0, 0);

    // Fresh flight and a clean 1× view every time the portrait starts.
    zoom = 1;
    panX = 0;
    panY = 0;
    syncCamera();
    notifyZoom();
    applySeeds(mesh.geometry, layout, layout.cellW, layout.cellH);

    if (reducedMode) {
      material.uniforms.uStill.value = 1;
      material.uniforms.uTime.value = FORMED_AT + 2;
      formed = true;
      renderer.render(scene, camera);
      if (onFormedCb) {
        const cb = onFormedCb;
        onFormedCb = null;
        window.setTimeout(() => cb(), 0);
      }
      return true;
    }

    material.uniforms.uStill.value = 0;
    material.uniforms.uTime.value = 0;
    formed = false;
    running = true;
    animStart = performance.now();
    renderer.render(scene, camera);
    rafId = requestAnimationFrame(tick);
    return true;
  }

  function tick(now) {
    if (!running) return;
    rafId = requestAnimationFrame(tick);

    const t = (now - animStart) / 1000;
    material.uniforms.uTime.value = t;

    tiltX += (targetTiltX - tiltX) * 0.06;
    tiltY += (targetTiltY - tiltY) * 0.06;
    group.rotation.y = tiltY + Math.sin(t * 0.42) * 0.014;
    group.rotation.x = tiltX + Math.sin(t * 0.33 + 1.2) * 0.008;
    group.position.y = Math.sin(t * 0.6) * 0.02;

    renderer.render(scene, camera);

    if (!formed && t >= FORMED_AT) {
      formed = true;
      const cb = onFormedCb;
      onFormedCb = null;
      if (cb) cb();
    }
  }

  function stop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  function resize() {
    if (!renderer) return null;
    resizeRenderer();
    if (!currentImg || !atlas || !mesh) {
      renderer.render(scene, camera);
      return { count: tokenCount };
    }

    const wasFormed = formed;
    const elapsed = (performance.now() - animStart) / 1000;
    const wasRunning = running;

    const result = build(currentImg, currentWords);

    if (reducedMode) {
      material.uniforms.uStill.value = 1;
      material.uniforms.uTime.value = FORMED_AT + 2;
      formed = true;
      renderer.render(scene, camera);
      return result;
    }

    if (wasFormed || (wasRunning && elapsed >= FORMED_AT)) {
      // Keep the portrait settled — no replay on rotation/resize.
      material.uniforms.uStill.value = 0;
      material.uniforms.uTime.value = FORMED_AT + 6;
      animStart = performance.now() - (FORMED_AT + 6) * 1000;
      formed = true;
      if (!running) {
        running = true;
        rafId = requestAnimationFrame(tick);
      }
      renderer.render(scene, camera);
      return result;
    }

    if (wasRunning) {
      // Resized mid-flight: restart the fly-in at the new size.
      start({ reduced: false, onFormed: onFormedCb });
    }
    return result;
  }

  /* ----------------------------------------------------------
     PNG export
     ---------------------------------------------------------- */

  function paintBackdrop(ctx, w, h) {
    ctx.fillStyle = '#07040b';
    ctx.fillRect(0, 0, w, h);

    const g1 = ctx.createRadialGradient(w * 0.16, h * 0.12, 0, w * 0.16, h * 0.12, Math.max(w, h) * 0.58);
    g1.addColorStop(0, 'rgba(255, 77, 141, 0.18)');
    g1.addColorStop(1, 'rgba(255, 77, 141, 0)');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, w, h);

    const g2 = ctx.createRadialGradient(w * 0.86, h * 0.9, 0, w * 0.86, h * 0.9, Math.max(w, h) * 0.6);
    g2.addColorStop(0, 'rgba(124, 77, 255, 0.17)');
    g2.addColorStop(1, 'rgba(124, 77, 255, 0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, w, h);

    const g3 = ctx.createRadialGradient(w * 0.52, h * -0.08, 0, w * 0.52, h * -0.08, Math.max(w, h) * 0.6);
    g3.addColorStop(0, 'rgba(27, 12, 34, 0.9)');
    g3.addColorStop(1, 'rgba(7, 4, 11, 0)');
    ctx.fillStyle = g3;
    ctx.fillRect(0, 0, w, h);
  }

  function exportPNG(maxDim) {
    if (!renderer || !mesh || !uniforms) return null;

    const W = window.innerWidth;
    const H = window.innerHeight;
    const limit = maxDim || 2160;

    let outW, outH;
    if (W >= H) {
      outW = limit;
      outH = Math.round((limit * H) / W);
    } else {
      outH = limit;
      outW = Math.round((limit * W) / H);
    }

    const prevPixelRatio = renderer.getPixelRatio();
    const prevSize = renderer.getSize(new THREE.Vector2());
    const savedTime = uniforms.uTime.value;
    const savedStill = uniforms.uStill.value;
    const savedRot = group.rotation.clone();
    const savedPos = group.position.clone();
    const savedZoom = camera.zoom;
    const savedCamX = camera.position.x;
    const savedCamY = camera.position.y;

    // Freeze the finished portrait, straight on, without shimmer or zoom.
    uniforms.uStill.value = 1;
    uniforms.uTime.value = FORMED_AT + 8;
    group.rotation.set(0, 0, 0);
    group.position.set(0, 0, 0);

    renderer.setPixelRatio(1);
    renderer.setSize(outW, outH, false);
    camera.aspect = outW / outH;
    camera.zoom = 1;
    camera.position.set(0, 0, CAMERA_Z);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);

    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const ctx = out.getContext('2d');
    paintBackdrop(ctx, outW, outH);
    ctx.drawImage(renderer.domElement, 0, 0, outW, outH);

    // Restore live state.
    renderer.setPixelRatio(prevPixelRatio);
    renderer.setSize(prevSize.x, prevSize.y, false);
    camera.aspect = W / H;
    camera.zoom = savedZoom;
    camera.position.set(savedCamX, savedCamY, CAMERA_Z);
    camera.updateProjectionMatrix();
    uniforms.uTime.value = savedTime;
    uniforms.uStill.value = savedStill;
    group.rotation.copy(savedRot);
    group.position.copy(savedPos);

    // setSize() cleared the live buffer, so always repaint the current view.
    renderer.render(scene, camera);

    let url = '';
    try {
      url = out.toDataURL('image/png');
    } catch (err) {
      return null;
    }
    return { dataUrl: url, width: outW, height: outH };
  }

  window.ShabdScene = {
    init,
    build,
    start,
    stop,
    resize,
    exportPNG,
    setZoom,
    getZoom: () => zoom,
    onZoomChange: (fn) => { zoomCb = typeof fn === 'function' ? fn : null; },
    isFormed: () => formed
  };
})();
placeholder