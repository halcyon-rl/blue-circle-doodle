const DEFAULT_CONFIG = {
  enabled: true,
  color: '#1684FF',
  lineWidth: 4.8,
  mode: 'classic',
  fadeOnRelease: false,
  trailDuration: 550,
  disabledHosts: [],
  presetVersion: 2
};

let state = { ...DEFAULT_CONFIG };
let activeHost = '';

const enabledToggle = document.getElementById('enabledToggle');
const currentHostEl = document.getElementById('currentHost');
const toggleSiteBtn = document.getElementById('toggleSiteBtn');
const colorHexEl = document.getElementById('colorHex');
const swatches = document.querySelectorAll('.swatch[data-color]');
const customColorInput = document.getElementById('customColor');
const lineWidthInput = document.getElementById('lineWidth');
const widthValueEl = document.getElementById('widthValue');
const modeButtons = document.querySelectorAll('.seg-btn');
const fadeRow = document.getElementById('fadeRow');
const fadeToggle = document.getElementById('fadeToggle');
const dotEl = document.querySelector('.dot');

function save(partial) {
  state = { ...state, ...partial };
  chrome.storage.sync.set(partial);
  renderUI();
}

function renderUI() {
  enabledToggle.checked = !!state.enabled;
  colorHexEl.textContent = (state.color || '#1684FF').toUpperCase();
  customColorInput.value = state.color || '#1684FF';
  dotEl.style.borderColor = state.color || '#1684FF';

  swatches.forEach((btn) => {
    const match = btn.dataset.color.toUpperCase() === (state.color || '').toUpperCase();
    btn.classList.toggle('active', match);
  });

  const lw = Number(state.lineWidth) || 4.8;
  lineWidthInput.value = lw;
  widthValueEl.textContent = `${lw.toFixed(1)} px`;

  modeButtons.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === state.mode);
  });

  fadeRow.classList.toggle('hidden', state.mode === 'trail');
  fadeToggle.checked = !!state.fadeOnRelease;

  if (!activeHost) {
    currentHostEl.textContent = '系统页面（不支持扩展）';
    toggleSiteBtn.disabled = true;
    toggleSiteBtn.textContent = '不可用';
    toggleSiteBtn.classList.remove('is-paused');
  } else {
    currentHostEl.textContent = activeHost;
    toggleSiteBtn.disabled = false;
    const paused = Array.isArray(state.disabledHosts) && state.disabledHosts.includes(activeHost);
    toggleSiteBtn.textContent = paused ? '恢复此网站' : '在此暂停';
    toggleSiteBtn.classList.toggle('is-paused', paused);
  }
}

// 读取当前标签页域名与配置
chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const urlStr = tabs?.[0]?.url || '';
  try {
    const u = new URL(urlStr);
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'file:') {
      activeHost = u.hostname || '本地文件';
    }
  } catch {
    activeHost = '';
  }

  chrome.storage.sync.get(null, (stored) => {
    const merged = { ...DEFAULT_CONFIG, ...stored };
    if ((stored.presetVersion || 1) < 2) {
      if (stored.lineWidth === undefined || stored.lineWidth === 3) {
        merged.lineWidth = DEFAULT_CONFIG.lineWidth;
      }
      merged.presetVersion = 2;
      chrome.storage.sync.set({ lineWidth: merged.lineWidth, presetVersion: 2 });
    }
    state = merged;
    renderUI();
  });
});

// 控件事件
enabledToggle.addEventListener('change', () => {
  save({ enabled: enabledToggle.checked });
});

toggleSiteBtn.addEventListener('click', () => {
  if (!activeHost) return;
  const list = Array.isArray(state.disabledHosts) ? [...state.disabledHosts] : [];
  const idx = list.indexOf(activeHost);
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    list.push(activeHost);
  }
  save({ disabledHosts: list });
});

swatches.forEach((btn) => {
  btn.addEventListener('click', () => {
    save({ color: btn.dataset.color });
  });
});

customColorInput.addEventListener('input', () => {
  save({ color: customColorInput.value });
});

lineWidthInput.addEventListener('input', () => {
  save({ lineWidth: parseFloat(lineWidthInput.value) });
});

modeButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    save({ mode: btn.dataset.mode });
  });
});

fadeToggle.addEventListener('change', () => {
  save({ fadeOnRelease: fadeToggle.checked });
});

// 试画区逻辑：直接在弹窗内体验右键画蓝圈手感
(() => {
  const canvas = document.getElementById('sandboxCanvas');
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const cssW = 288;
  const cssH = 84;
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  let drawing = false;
  let prev = null;
  let lastMid = null;
  let trail = [];
  let rafId = null;

  function getPos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function renderTrail() {
    const now = performance.now();
    const duration = state.trailDuration || 550;
    trail = trail.filter((p) => now - p.t <= duration);
    ctx.clearRect(0, 0, cssW, cssH);

    if (trail.length >= 2) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 1; i < trail.length; i++) {
        const p0 = trail[i - 1];
        const p1 = trail[i];
        const life = Math.max(0, 1 - (now - p1.t) / duration);
        if (life <= 0.01) continue;
        ctx.globalAlpha = life * life;
        ctx.strokeStyle = state.color || '#1684FF';
        ctx.lineWidth = Math.max(1, (state.lineWidth || 4.8) * (0.45 + 0.55 * life));
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    if (drawing || trail.length > 0) {
      rafId = requestAnimationFrame(renderTrail);
    } else {
      rafId = null;
    }
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 2) return;
    drawing = true;
    const p = getPos(e);
    prev = p;
    lastMid = p;
    if (state.mode === 'trail') {
      trail = [{ ...p, t: performance.now() }];
      if (!rafId) rafId = requestAnimationFrame(renderTrail);
    } else {
      ctx.clearRect(0, 0, cssW, cssH);
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (!drawing) return;
    const p = getPos(e);
    if (state.mode === 'trail') {
      trail.push({ ...p, t: performance.now() });
    } else {
      const mid = { x: (prev.x + p.x) / 2, y: (prev.y + p.y) / 2 };
      ctx.strokeStyle = state.color || '#1684FF';
      ctx.lineWidth = state.lineWidth || 4.8;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(lastMid.x, lastMid.y);
      ctx.quadraticCurveTo(prev.x, prev.y, mid.x, mid.y);
      ctx.stroke();
      prev = p;
      lastMid = mid;
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (!drawing || e.button !== 2) return;
    drawing = false;
    prev = null;
    lastMid = null;
    if (state.mode !== 'trail') {
      ctx.clearRect(0, 0, cssW, cssH);
    }
  });
})();
