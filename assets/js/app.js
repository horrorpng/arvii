/* ============================================================
   shabd. — interface + composer logic
   ============================================================ */

(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  const app = $('#app');
  const composer = $('#composer');
  const form = $('#composerForm');
  const wordsInput = $('#wordsInput');
  const charCount = $('#charCount');
  const formError = $('#formError');
  const createBtn = $('#createBtn');
  const createLabel = $('#createLabel');
  const stageUi = $('#stageUi');
  const stageHint = $('#stageHint');
  const replayBtn = $('#replayBtn');
  const downloadBtn = $('#downloadBtn');
  const downloadLabel = downloadBtn ? downloadBtn.querySelector('span') : null;
  const glCanvas = $('#gl');
  const srStatus = $('#srStatus');
  const brandLink = $('#brandLink');

  const FIXED_TEXT = 'i love you moongluu';
  const MURAL_TEXT = 'Vaishnavi❤️Atharv';
  const FIXED_IMAGE_URL = 'assets/img/portrait.jpg';
  const MAX_CHARS = 40;

  const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const coarsePointer = window.matchMedia('(hover: none)').matches;

  let photo = null;      // { img, width, height } loaded once
  let building = false;
  let fontsPromise = null;
  let resizeTimer = 0;
  let downloadTimer = 0;

  /* ----------------------------------------------------------
     Helpers
     ---------------------------------------------------------- */

  const normalizeWords = (value) =>
    String(value || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);

  const wordsMatch = (value) => normalizeWords(value).toLowerCase() === FIXED_TEXT;

  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

  const once = (fn, ms) => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      fn();
    };
  };

  function showError(message) {
    formError.textContent = message;
    form.classList.remove('is-shaking');
    void form.offsetWidth;
    if (message) form.classList.add('is-shaking');
  }

  function clearError() {
    if (formError.textContent) formError.textContent = '';
  }

  function pulse(el) {
    el.classList.remove('is-pulsing');
    void el.offsetWidth;
    el.classList.add('is-pulsing');
    window.setTimeout(() => el.classList.remove('is-pulsing'), 520);
  }

  function updateCharCount() {
    const len = Array.from(wordsInput.value || '').length;
    charCount.textContent = `${len} / ${MAX_CHARS}`;
  }

  function announce(message) {
    if (srStatus) srStatus.textContent = message;
  }

  function composeHint() {
    return 'zoom karke dekh betu';
  }

  /* ----------------------------------------------------------
     Fixed photo — loaded once from local file
     ---------------------------------------------------------- */

  async function loadFixedPhoto() {
    clearError();
    const img = new Image();
    img.decoding = 'async';
    img.crossOrigin = 'anonymous';
    img.src = FIXED_IMAGE_URL;

    try {
      if (img.decode) {
        await img.decode();
      } else {
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = reject;
        });
      }
      if (!img.naturalWidth || !img.naturalHeight) throw new Error('empty image');
    } catch (err) {
      showError('Apni photo load nahi ho payi. Browser refresh kar ke try karo.');
      throw err;
    }

    photo = {
      img,
      width: img.naturalWidth,
      height: img.naturalHeight
    };

    announce('Photo set: ' + photo.width + ' × ' + photo.height);
  }

  /* ----------------------------------------------------------
     Start / stage
     ---------------------------------------------------------- */

  async function ensureFonts() {
    if (fontsPromise) return fontsPromise;
    fontsPromise = (async () => {
      if (!document.fonts || !document.fonts.load) return;
      const timeout = new Promise((resolve) => window.setTimeout(resolve, 1400));
      try {
        await Promise.race([
          document.fonts.load('800 96px "Barlow Condensed"', FIXED_TEXT),
          timeout
        ]);
      } catch (err) {
        // Offline / blocked font: fallback fonts still work.
      }
    })();
    return fontsPromise;
  }

  async function requestPortrait() {
    if (building) return;
    if (app.classList.contains('is-stage')) return;

    clearError();
    const words = normalizeWords(wordsInput.value);

    if (!wordsMatch(words)) {
      showError('error hai sahi wala likh bhondu bauni');
      pulse(wordsInput);
      wordsInput.focus();
      return;
    }

    if (!photo) {
      showError('Photo load ho rahi hai, thoda ruko.');
      return;
    }

    wordsInput.value = words;
    updateCharCount();
    await startPortrait(words);
  }

  async function startPortrait(words) {
    if (building) return;

    if (!window.ShabdScene) {
      showError("3D isn't available here. Try Chrome, Edge or Safari.");
      return;
    }

    building = true;
    createBtn.classList.add('is-busy');
    createBtn.disabled = true;
    createLabel.textContent = 'Weaving your words…';
    clearError();
    announce('Weaving your portrait.');

    await nextFrame();

    try {
      await ensureFonts();

      try {
        ShabdScene.init(glCanvas);
      } catch (err) {
        showError("This browser couldn't start WebGL. Try Chrome, Edge or Safari.");
        return;
      }

      let info;
      try {
        // Unlock key is FIXED_TEXT; the portrait is always built from MURAL_TEXT.
        info = ShabdScene.build(photo.img, MURAL_TEXT);
      } catch (err) {
        console.error(err);
        showError("Portrait banane mein dikkat hui. Dobara try karo.");
        return;
      }

      stageHint.textContent = composeHint();

      enterStage();
      announce(`Portrait forming from ${info.count} copies of “${MURAL_TEXT}”.`);

      ShabdScene.start({
        reduced: reducedQuery.matches,
        onFormed: handleFormed
      });
    } finally {
      building = false;
      createBtn.classList.remove('is-busy');
      createBtn.disabled = false;
      createLabel.textContent = 'Make the portrait';
    }
  }

  function handleFormed() {
    if (!app.classList.contains('is-stage')) return;
    stageHint.textContent = composeHint();
  }

  function enterStage() {
    app.classList.add('is-stage');
    composer.inert = true;
    composer.setAttribute('aria-hidden', 'true');
    stageUi.inert = false;
    stageUi.setAttribute('aria-hidden', 'false');
    glCanvas.setAttribute('aria-hidden', 'false');
    glCanvas.setAttribute('aria-label', `A portrait made from repeated copies of “${normalizeWords(wordsInput.value)}”`);

    window.setTimeout(() => {
      if (!app.classList.contains('is-stage')) return;
      replayBtn.focus({ preventScroll: true });
    }, 550);
  }

  function exitStage() {
    if (!app.classList.contains('is-stage')) return;

    ShabdScene.stop();
    app.classList.remove('is-stage');
    composer.inert = false;
    composer.removeAttribute('aria-hidden');
    stageUi.inert = true;
    stageUi.setAttribute('aria-hidden', 'true');
    glCanvas.setAttribute('aria-hidden', 'true');

    if (downloadBtn) downloadBtn.classList.remove('is-success');
    if (downloadLabel) downloadLabel.textContent = 'Save PNG';

    clearError();
    window.setTimeout(() => {
      if (app.classList.contains('is-stage')) return;
      wordsInput.focus({ preventScroll: true });
    }, 120);
  }

  function replay() {
    if (!app.classList.contains('is-stage') || !photo) return;
    stageHint.textContent = composeHint();
    announce('Replaying the animation.');

    if (downloadBtn) downloadBtn.classList.remove('is-success');
    if (downloadLabel) downloadLabel.textContent = 'Save PNG';

    ShabdScene.start({ reduced: false, onFormed: handleFormed });
  }

  function safeFileStem(words) {
    const stem = String(words)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28);
    return stem || 'portrait';
  }

  function showDownloadState(labelText, holdMs) {
    if (downloadBtn) downloadBtn.classList.add('is-success');
    if (downloadLabel) downloadLabel.textContent = labelText;
    window.clearTimeout(downloadTimer);
    downloadTimer = window.setTimeout(() => {
      if (downloadBtn) downloadBtn.classList.remove('is-success');
      if (downloadLabel) downloadLabel.textContent = 'Save PNG';
    }, holdMs || 1800);
  }

  function downloadPortrait() {
    if (!app.classList.contains('is-stage') || !ShabdScene) return;

    const result = ShabdScene.exportPNG(2160);
    if (!result || !result.dataUrl) {
      showDownloadState('Try again', 1500);
      return;
    }

    const words = normalizeWords(wordsInput.value) || 'portrait';
    const link = document.createElement('a');
    link.href = result.dataUrl;
    link.download = `shabd-${safeFileStem(words)}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();

    showDownloadState('Saved!', 1800);
  }

  /* ----------------------------------------------------------
     Composer events
     ---------------------------------------------------------- */

  wordsInput.addEventListener('input', () => {
    updateCharCount();
    clearError();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    requestPortrait();
  });

  // Stage controls
  replayBtn.addEventListener('click', replay);
  if (downloadBtn) downloadBtn.addEventListener('click', downloadPortrait);

  brandLink.addEventListener('click', (event) => {
    event.preventDefault();
    if (app.classList.contains('is-stage')) return;
    composer.scrollTo({ top: 0, behavior: 'smooth' });
    wordsInput.focus({ preventScroll: true });
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && app.classList.contains('is-stage')) {
      event.preventDefault();
      exitStage();
      return;
    }
    if (event.key === 'Enter' && app.classList.contains('is-stage')) {
      const tag = (event.target && event.target.tagName) || '';
      if (tag !== 'BUTTON') {
        event.preventDefault();
        replay();
      }
    }
  });

  /* ----------------------------------------------------------
     Responsive resizing
     ---------------------------------------------------------- */

  window.addEventListener('resize', () => {
    if (!app.classList.contains('is-stage')) return;
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (!app.classList.contains('is-stage') || !ShabdScene) return;
      let info = null;
      try {
        info = ShabdScene.resize();
      } catch (err) {
        return;
      }
      if (!reducedQuery.matches && !ShabdScene.isFormed()) {
        stageHint.textContent = composeHint();
      }
    }, 180);
  });

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => {
      if (!app.classList.contains('is-stage')) return;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (app.classList.contains('is-stage') && ShabdScene) ShabdScene.resize();
      }, 180);
    });
  }

  /* ----------------------------------------------------------
     Init
     ---------------------------------------------------------- */

  wordsInput.value = '';
  wordsInput.placeholder = 'Type something...';
  updateCharCount();
  stageUi.inert = true;
  stageUi.setAttribute('aria-hidden', 'true');

  loadFixedPhoto().catch(() => { /* error shown by loadFixedPhoto */ });

  window.addEventListener('beforeunload', () => {
    // no object URLs to revoke; the fixed photo uses a plain <img> src
  });
})();
