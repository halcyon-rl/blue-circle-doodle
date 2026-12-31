(() => {
  'use strict';

  const DEFAULT_CONFIG = {
    enabled: true,
    color: '#1684FF',       // QQ 浏览器同款清透亮蓝
    lineWidth: 4.8,         // 线条粗细 (px)，默认较初始 3px 加粗 60%
    mode: 'classic',        // 'classic' (留痕至松手) | 'trail' (流星渐隐拖尾)
    fadeOnRelease: false,   // false: 瞬间消失(QQ同款) | true: 丝滑淡出
    trailDuration: 550,     // 流星拖尾时长 (ms)
    disabledHosts: [],      // 禁用域名列表（如地图、Figma、在线游戏）
    presetVersion: 2
  };

  const DRAG_THRESHOLD = 5; // 移动超过 5px 才视为画线，避免影响正常右键点击

  let config = { ...DEFAULT_CONFIG };
  const currentHost = (() => {
    try {
      if (window.location.protocol === 'file:') return '本地文件';
      return window.location.hostname || '';
    } catch {
      return '';
    }
  })();

  function isActiveOnThisSite() {
    if (!config.enabled) return false;
    if (currentHost && Array.isArray(config.disabledHosts)) {
      return !config.disabledHosts.includes(currentHost);
    }
    return true;
  }

  // 加载与监听配置更新
  function loadConfig() {
    if (!chrome?.storage?.sync) return;
    chrome.storage.sync.get(null, (stored) => {
      if (chrome.runtime.lastError) return;
      const merged = { ...DEFAULT_CONFIG, ...stored };
      // 若之前未升级到 v2 预设且仍为旧默认值 3px，则自动升级至 4.8px
      if ((stored.presetVersion || 1) < 2) {
        if (stored.lineWidth === undefined || stored.lineWidth === 3) {
          merged.lineWidth = DEFAULT_CONFIG.lineWidth;
        }
        merged.presetVersion = 2;
        chrome.storage.sync.set({ lineWidth: merged.lineWidth, presetVersion: 2 });
      }
      config = merged;
    });
  }

  if (chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'sync') return;
      for (const [key, change] of Object.entries(changes)) {
        config[key] = change.newValue;
      }
      if (!isActiveOnThisSite()) {
        forceCleanup();
      }
    });
  }

  loadConfig();

  // 使用 Shadow DOM 完全隔离画布，防止网页全局 CSS 影响线条显示
  let hostEl = null;
  let canvas = null;
  let ctx = null;
  let dpr = 1;
  let fadeTimer = null;

  function ensureCanvas() {
    if (hostEl && canvas && ctx) return true;
    const root = document.documentElement || document.body;
    if (!root) return false;

    hostEl = document.createElement('div');
    hostEl.setAttribute('data-blue-circle-doodle', 'true');
    hostEl.style.cssText = [
      'position: fixed !important;',
      'inset: 0 !important;',
      'width: 100vw !important;',
      'height: 100vh !important;',
      'pointer-events: none !important;',
      'z-index: 2147483647 !important;',
      'margin: 0 !important;',
      'padding: 0 !important;',
      'border: 0 !important;',
      'background: transparent !important;',
      'overflow: hidden !important;'
    ].join(' ');

    const shadow = hostEl.attachShadow({ mode: 'closed' });
    canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100%;height:100%;opacity:1;transition:none;';
    shadow.appendChild(canvas);
    root.appendChild(hostEl);

    ctx = canvas.getContext('2d');
    resizeCanvas();
    return true;
  }

  function resizeCanvas() {
    if (!canvas || !ctx) return;
    dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = Math.max(1, Math.floor(w * dpr));
    canvas.height = Math.max(1, Math.floor(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function removeCanvas() {
    if (fadeTimer) {
      clearTimeout(fadeTimer);
      fadeTimer = null;
    }
    if (hostEl && hostEl.parentNode) {
      hostEl.parentNode.removeChild(hostEl);
    }
    hostEl = null;
    canvas = null;
    ctx = null;
  }

  // 绘制状态
  let isRightDown = false;
  let isDrawing = false;
  let startX = 0;
  let startY = 0;

  // 经典模式：增量二次贝塞尔点缓存（画几百圈也稳稳 120fps，零卡顿）
  let prevPoint = null;
  let lastMidPoint = null;

  // 流星拖尾模式：带时间戳的点队列
  let trailPoints = [];
  let trailRafId = null;

  // 精准屏蔽本次画线后紧跟的右键菜单
  let suppressContextMenu = false;
  let suppressResetTimer = null;

  function armContextMenuSuppress() {
    suppressContextMenu = true;
    if (suppressResetTimer) clearTimeout(suppressResetTimer);
    suppressResetTimer = setTimeout(() => {
      suppressContextMenu = false;
      suppressResetTimer = null;
    }, 200);
  }

  function applyStrokeStyle() {
    if (!ctx) return;
    ctx.strokeStyle = config.color || DEFAULT_CONFIG.color;
    ctx.lineWidth = Number(config.lineWidth) || DEFAULT_CONFIG.lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  function drawClassicSegment(x, y) {
    if (!ctx) return;
    applyStrokeStyle();
    const curr = { x, y };

    if (!prevPoint) {
      prevPoint = curr;
      lastMidPoint = curr;
      return;
    }

    const mid = {
      x: (prevPoint.x + curr.x) / 2,
      y: (prevPoint.y + curr.y) / 2
    };

    ctx.beginPath();
    ctx.moveTo(lastMidPoint.x, lastMidPoint.y);
    ctx.quadraticCurveTo(prevPoint.x, prevPoint.y, mid.x, mid.y);
    ctx.stroke();

    prevPoint = curr;
    lastMidPoint = mid;
  }

  function startTrailLoop() {
    if (trailRafId !== null) return;
    const render = () => {
      if (!ctx || !canvas) {
        trailRafId = null;
        return;
      }

      const now = performance.now();
      const duration = Math.max(150, Number(config.trailDuration) || 550);
      trailPoints = trailPoints.filter((p) => now - p.t <= duration);

      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

      if (trailPoints.length >= 2) {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const baseColor = config.color || DEFAULT_CONFIG.color;
        const baseWidth = Number(config.lineWidth) || DEFAULT_CONFIG.lineWidth;

        for (let i = 1; i < trailPoints.length; i++) {
          const p0 = trailPoints[i - 1];
          const p1 = trailPoints[i];
          const age = now - p1.t;
          const life = Math.max(0, 1 - age / duration);
          if (life <= 0.01) continue;

          ctx.globalAlpha = life * life;
          ctx.strokeStyle = baseColor;
          ctx.lineWidth = Math.max(1, baseWidth * (0.45 + 0.55 * life));

          ctx.beginPath();
          if (i >= 2) {
            const pm1 = {
              x: (trailPoints[i - 2].x + p0.x) / 2,
              y: (trailPoints[i - 2].y + p0.y) / 2
            };
            const pm2 = {
              x: (p0.x + p1.x) / 2,
              y: (p0.y + p1.y) / 2
            };
            ctx.moveTo(pm1.x, pm1.y);
            ctx.quadraticCurveTo(p0.x, p0.y, pm2.x, pm2.y);
          } else {
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
          }
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }

      if (isDrawing || trailPoints.length > 0) {
        trailRafId = requestAnimationFrame(render);
      } else {
        trailRafId = null;
        removeCanvas();
      }
    };
    trailRafId = requestAnimationFrame(render);
  }

  function finishDrawing(immediate = false) {
    const wasDrawing = isDrawing;
    isRightDown = false;
    isDrawing = false;
    prevPoint = null;
    lastMidPoint = null;

    if (!wasDrawing) return;

    armContextMenuSuppress();

    if (config.mode === 'trail') {
      if (immediate) {
        if (trailRafId !== null) {
          cancelAnimationFrame(trailRafId);
          trailRafId = null;
        }
        trailPoints = [];
        removeCanvas();
      }
      // 非 immediate 时让尾迹自然淡出后自动 removeCanvas
      return;
    }

    if (!immediate && config.fadeOnRelease && canvas) {
      canvas.style.transition = 'opacity 180ms ease-out';
      // 强制触发重排以保证过渡生效
      void canvas.offsetWidth;
      canvas.style.opacity = '0';
      fadeTimer = setTimeout(() => {
        removeCanvas();
      }, 190);
    } else {
      removeCanvas();
    }
  }

  function forceCleanup() {
    isRightDown = false;
    isDrawing = false;
    prevPoint = null;
    lastMidPoint = null;
    trailPoints = [];
    if (trailRafId !== null) {
      cancelAnimationFrame(trailRafId);
      trailRafId = null;
    }
    removeCanvas();
  }

  // 事件监听（使用捕获阶段确保稳定可靠）
  window.addEventListener('mousedown', (e) => {
    if (e.button !== 2) return;
    if (!isActiveOnThisSite()) return;

    // 如果上次在淡出中，立刻清掉旧画布准备新画线
    if (fadeTimer) {
      removeCanvas();
    }

    isRightDown = true;
    isDrawing = false;
    startX = e.clientX;
    startY = e.clientY;
    prevPoint = null;
    lastMidPoint = null;
  }, true);

  window.addEventListener('mousemove', (e) => {
    if (!isRightDown) return;

    // 兜底检查：若右键实际上已经松开（例如在窗口外松开），及时结束
    if ((e.buttons & 2) === 0) {
      finishDrawing(false);
      return;
    }

    const x = e.clientX;
    const y = e.clientY;

    if (!isDrawing) {
      const dx = x - startX;
      const dy = y - startY;
      if (dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) {
        return;
      }
      if (!ensureCanvas()) return;
      isDrawing = true;

      if (config.mode === 'trail') {
        const now = performance.now();
        trailPoints = [{ x: startX, y: startY, t: now }, { x, y, t: now }];
        startTrailLoop();
      } else {
        drawClassicSegment(startX, startY);
        drawClassicSegment(x, y);
      }
      return;
    }

    if (config.mode === 'trail') {
      trailPoints.push({ x, y, t: performance.now() });
    } else {
      drawClassicSegment(x, y);
    }
  }, true);

  window.addEventListener('mouseup', (e) => {
    if (e.button !== 2 && !isRightDown) return;
    if (e.button === 2) {
      finishDrawing(false);
    }
  }, true);

  // 仅当本次确实画了线，才拦截随后的右键菜单
  window.addEventListener('contextmenu', (e) => {
    if (isDrawing || suppressContextMenu) {
      e.preventDefault();
      e.stopImmediatePropagation();
      suppressContextMenu = false;
      if (suppressResetTimer) {
        clearTimeout(suppressResetTimer);
        suppressResetTimer = null;
      }
    }
  }, true);

  // 切窗口、失焦或调整尺寸时的兜底清理
  window.addEventListener('blur', () => forceCleanup());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) forceCleanup();
  });
  window.addEventListener('resize', () => {
    if (canvas) resizeCanvas();
  });
})();
