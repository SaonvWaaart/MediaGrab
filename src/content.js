// MediaGrab Content Script (ISOLATED world)
// Handles right-click detection, YouTube/Bilibili player menu injection, quality picker popover, and persistent bottom-right progress dock
(function () {
  'use strict';
  if (window.__MEDIAGRAB_CONTENT_INSTALLED__) return;
  window.__MEDIAGRAB_CONTENT_INSTALLED__ = true;

  const U = window.MediaGrabUtils;
  const platform = U.detectPlatform(location.href);
  if (!platform) return;

  // ---- State caches populated by main-world-hook.js ----
  const xTweetCache = new Map();
  const xPosterCache = new Map();
  let bilibiliState = { bvid: '', aid: '', cid: '', title: '', pic: '', playinfo: null };
  let youtubeState = { videoId: '', title: '', streamingData: null };

  let lastRightClick = { target: null, x: 200, y: 200, time: 0 };

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== 'MEDIAGRAB_MAIN') return;
    const { type, payload } = ev.data;
    if (type === 'X_MEDIA' && Array.isArray(payload)) {
      for (const t of payload) {
        if (!t || !t.tweetId) continue;
        const existing = xTweetCache.get(String(t.tweetId));
        if (!existing || (t.media && t.media.some((m) => m.variants && m.variants.length > 0))) {
          xTweetCache.set(String(t.tweetId), t);
        }
        if (Array.isArray(t.media)) {
          for (const m of t.media) {
            if (m.posterUrl) xPosterCache.set(m.posterUrl.split('?')[0], t);
          }
        }
      }
    } else if (type === 'BILIBILI_SNAPSHOT' && payload) {
      bilibiliState = { ...bilibiliState, ...payload };
    } else if (type === 'BILIBILI_PLAYINFO' && payload && payload.data) {
      bilibiliState.playinfo = payload.data;
    } else if (type === 'YOUTUBE_PLAYER' && payload) {
      youtubeState = payload;
    }
  });

  function requestFreshPageData() {
    try {
      window.postMessage({ source: 'MEDIAGRAB_CONTENT', type: 'REQUEST_PAGE_DATA' }, '*');
    } catch (_) {}
  }

  // ---- Track every right-click in capture phase ----
  document.addEventListener(
    'contextmenu',
    (ev) => {
      lastRightClick = {
        target: ev.target,
        x: ev.clientX,
        y: ev.clientY,
        time: Date.now(),
      };
      requestFreshPageData();

      if (platform === 'youtube') {
        scheduleYouTubeMenuInject();
      } else if (platform === 'bilibili') {
        scheduleBilibiliMenuInject();
      }
    },
    true
  );

  // ---- YouTube Player Right-Click Menu Injection ----
  function injectYouTubeMenuItem() {
    const menus = document.querySelectorAll('.ytp-contextmenu .ytp-panel-menu');
    for (const menu of menus) {
      if (menu.querySelector('[data-mediagrab="1"]')) continue;
      const item = document.createElement('div');
      item.className = 'ytp-menuitem';
      item.setAttribute('role', 'menuitem');
      item.setAttribute('tabindex', '0');
      item.setAttribute('data-mediagrab', '1');
      item.innerHTML = `
        <div class="ytp-menuitem-icon">
          <svg height="22" viewBox="0 0 24 24" width="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 19h16"/>
          </svg>
        </div>
        <div class="ytp-menuitem-label">下载媒体</div>
        <div class="ytp-menuitem-content"></div>
      `;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const cm = menu.closest('.ytp-contextmenu');
        if (cm) cm.style.display = 'none';
        triggerDownloadFlow({ fromPlayerMenu: true });
      });
      menu.insertBefore(item, menu.firstChild);
    }
  }

  function scheduleYouTubeMenuInject() {
    setTimeout(injectYouTubeMenuItem, 20);
    setTimeout(injectYouTubeMenuItem, 100);
  }

  // ---- Bilibili Player Right-Click Menu Injection ----
  function injectBilibiliMenuItem() {
    const selectors = [
      '.bpx-player-contextmenu',
      '.bilibili-player-context-menu-container ul',
      '.bpx-player-context-menu',
    ];
    for (const sel of selectors) {
      const menu = document.querySelector(sel);
      if (!menu || menu.querySelector('[data-mediagrab="1"]')) continue;
      const li = document.createElement('li');
      li.className = 'bpx-player-contextmenu-item';
      li.setAttribute('data-mediagrab', '1');
      li.style.cssText =
        'cursor:pointer;display:flex;align-items:center;gap:7px;padding:7px 14px;color:#fff;font-weight:500;';
      li.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 19h16"/>
        </svg>
        <span>下载媒体</span>
      `;
      li.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        menu.style.display = 'none';
        triggerDownloadFlow({ fromPlayerMenu: true });
      });
      menu.insertBefore(li, menu.firstChild);
    }
  }

  function scheduleBilibiliMenuInject() {
    setTimeout(injectBilibiliMenuItem, 20);
    setTimeout(injectBilibiliMenuItem, 120);
  }

  // ---- Minimal Platform & Media SVG Icons ----
  const PLATFORM_SVGS = {
    bilibili: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#fb7299" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="3"/><path d="M8 3l3 4M16 3l-3 4M9 12v2M15 12v2"/></svg>`,
    youtube: `<svg width="15" height="15" viewBox="0 0 24 24" fill="#ff3b30"><path d="M21.6 7.2a2.7 2.7 0 0 0-1.9-1.9C18 4.8 12 4.8 12 4.8s-6 0-7.7.5a2.7 2.7 0 0 0-1.9 1.9C2 8.9 2 12 2 12s0 3.1.4 4.8a2.7 2.7 0 0 0 1.9 1.9c1.7.5 7.7.5 7.7.5s6 0 7.7-.5a2.7 2.7 0 0 0 1.9-1.9c.4-1.7.4-4.8.4-4.8s0-3.1-.4-4.8zM10 15.2V8.8l5.3 3.2-5.3 3.2z"/></svg>`,
    x: `<svg width="13" height="13" viewBox="0 0 24 24" fill="#e4e4e7"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>`,
  };

  const KIND_SVGS = {
    video: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
    audio: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
    image: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>`,
  };

  const DL_ARROW_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12m0 0l-4-4m4 4l4-4M5 20h14"/></svg>`;
  const CLOSE_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>`;

  // ---- Refined Shadow DOM UI Layer ----
  let shadowRoot = null;
  let popoverEl = null;
  let dockEl = null;
  const dockCards = new Map(); // taskId -> { el, timer }

  function ensureShadowUI() {
    if (shadowRoot) return shadowRoot;
    const host = document.createElement('div');
    host.id = 'mediagrab-shadow-host';
    host.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
    shadowRoot = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      * {
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        -webkit-font-smoothing: antialiased;
      }
      .mg-popover {
        position: fixed;
        pointer-events: auto;
        width: 296px;
        max-width: calc(100vw - 24px);
        background: rgba(17, 18, 20, 0.94);
        backdrop-filter: blur(22px) saturate(160%);
        -webkit-backdrop-filter: blur(22px) saturate(160%);
        border: 1px solid rgba(255, 255, 255, 0.09);
        border-radius: 13px;
        box-shadow:
          inset 0 1px 0 rgba(255, 255, 255, 0.06),
          0 20px 50px -10px rgba(0, 0, 0, 0.7),
          0 0 0 1px rgba(0, 0, 0, 0.45);
        color: #f4f4f5;
        overflow: hidden;
        animation: mg-in 0.14s cubic-bezier(0.2, 0.8, 0.2, 1);
      }
      @keyframes mg-in {
        from { opacity: 0; transform: translateY(-4px) scale(0.97); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      .mg-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 10px 10px 10px 13px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      }
      .mg-header-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .mg-plat-icon {
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 18px;
        height: 18px;
      }
      .mg-title {
        font-size: 12.5px;
        font-weight: 500;
        color: #e4e4e7;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        letter-spacing: -0.01em;
      }
      .mg-close {
        flex-shrink: 0;
        width: 22px;
        height: 22px;
        border: none;
        background: transparent;
        color: #71717a;
        border-radius: 6px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: background 0.12s, color 0.12s;
      }
      .mg-close:hover { background: rgba(255, 255, 255, 0.08); color: #f4f4f5; }

      .mg-body {
        padding: 6px;
        max-height: 310px;
        overflow-y: auto;
      }
      .mg-body::-webkit-scrollbar { width: 4px; }
      .mg-body::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.14); border-radius: 4px; }

      .mg-item {
        width: 100%;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 7px 8px;
        border: none;
        border-radius: 8px;
        background: transparent;
        color: #f4f4f5;
        cursor: pointer;
        text-align: left;
        transition: background 0.12s ease;
      }
      .mg-item:hover { background: rgba(255, 255, 255, 0.075); }
      .mg-item:active { background: rgba(255, 255, 255, 0.11); }
      .mg-item-icon {
        flex-shrink: 0;
        width: 28px;
        height: 28px;
        border-radius: 7px;
        background: rgba(255, 255, 255, 0.055);
        color: #a1a1aa;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: background 0.12s, color 0.12s;
      }
      .mg-item:hover .mg-item-icon { background: rgba(255, 255, 255, 0.11); color: #ffffff; }
      .mg-item-main {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 1px;
      }
      .mg-item-label-row {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .mg-item-label {
        font-size: 13px;
        font-weight: 500;
        color: #f4f4f5;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        letter-spacing: -0.01em;
      }
      .mg-rec-dot {
        flex-shrink: 0;
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: #34d399;
      }
      .mg-item-meta {
        font-size: 11px;
        color: #71717a;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .mg-item-right {
        flex-shrink: 0;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .mg-badge {
        font-size: 10px;
        font-weight: 600;
        letter-spacing: 0.02em;
        padding: 2px 6px;
        border-radius: 5px;
        background: rgba(255, 255, 255, 0.06);
        color: #a1a1aa;
        font-variant-numeric: tabular-nums;
      }
      .mg-dl-icon {
        color: #52525b;
        display: flex;
        align-items: center;
        transition: color 0.12s, transform 0.12s;
      }
      .mg-item:hover .mg-dl-icon { color: #f4f4f5; transform: translateY(1px); }

      /* ---- Persistent Bottom-Right Dock ---- */
      .mg-dock {
        position: fixed;
        right: 20px;
        bottom: 20px;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 8px;
        pointer-events: none;
      }
      .mg-card {
        pointer-events: auto;
        width: 296px;
        padding: 11px 12px;
        border-radius: 12px;
        background: rgba(17, 18, 20, 0.94);
        backdrop-filter: blur(20px) saturate(160%);
        -webkit-backdrop-filter: blur(20px) saturate(160%);
        border: 1px solid rgba(255, 255, 255, 0.09);
        box-shadow:
          inset 0 1px 0 rgba(255, 255, 255, 0.06),
          0 14px 36px rgba(0, 0, 0, 0.6);
        color: #f4f4f5;
        animation: mg-dock-in 0.18s cubic-bezier(0.2, 0.8, 0.2, 1);
      }
      @keyframes mg-dock-in {
        from { opacity: 0; transform: translateY(10px) scale(0.98); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      .mg-card-actions {
        flex-shrink: 0;
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .mg-stop-btn {
        border: 1px solid rgba(255, 255, 255, 0.1);
        background: rgba(255, 255, 255, 0.05);
        color: #d4d4d8;
        font-size: 11px;
        font-weight: 500;
        padding: 2px 8px;
        border-radius: 6px;
        cursor: pointer;
        line-height: 1.5;
        transition: background 0.12s, color 0.12s, border-color 0.12s;
      }
      .mg-stop-btn:hover {
        background: rgba(248, 113, 113, 0.16);
        border-color: rgba(248, 113, 113, 0.35);
        color: #fca5a5;
      }
      .mg-card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 8px;
      }
      .mg-card-title-wrap {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
      }
      .mg-card-title {
        font-size: 12.5px;
        font-weight: 500;
        color: #f4f4f5;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .mg-card-sub {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 11.5px;
        color: #a1a1aa;
        margin-bottom: 7px;
      }
      .mg-card-pct {
        font-variant-numeric: tabular-nums;
        font-weight: 500;
        color: #e4e4e7;
      }
      .mg-card-err .mg-card-status { color: #f87171; }
      .mg-card-ok .mg-card-status { color: #34d399; }

      .mg-progress-bar {
        width: 100%;
        height: 4px;
        background: rgba(255, 255, 255, 0.08);
        border-radius: 999px;
        overflow: hidden;
      }
      .mg-progress-fill {
        height: 100%;
        width: 0%;
        background: #f4f4f5;
        border-radius: 999px;
        transition: width 0.18s ease;
      }
      .mg-progress-fill.mg-shimmer {
        background: linear-gradient(90deg, rgba(244,244,245,0.55) 0%, #ffffff 50%, rgba(244,244,245,0.55) 100%);
        background-size: 200% 100%;
        animation: mg-shimmer 1.1s ease-in-out infinite;
      }
      .mg-card-ok .mg-progress-fill { background: #34d399; animation: none; }
      .mg-card-err .mg-progress-fill { background: #f87171; animation: none; }
      @keyframes mg-shimmer {
        0% { background-position: 100% 0; }
        100% { background-position: -100% 0; }
      }
    `;
    shadowRoot.appendChild(style);

    dockEl = document.createElement('div');
    dockEl.className = 'mg-dock';
    shadowRoot.appendChild(dockEl);

    (document.documentElement || document.body).appendChild(host);

    // Only close the quality-picker popover on outside click (NEVER close bottom-right progress dock!)
    document.addEventListener(
      'mousedown',
      (e) => {
        if (!popoverEl) return;
        const path = e.composedPath ? e.composedPath() : [];
        if (!path.includes(popoverEl)) {
          closePopover();
        }
      },
      true
    );
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closePopover();
    });

    return shadowRoot;
  }

  // ---- Bottom-Right Progress Card Helpers ----
  function removeDockCard(taskId) {
    const entry = dockCards.get(taskId);
    if (!entry) return;
    if (entry.timer) clearInterval(entry.timer);
    if (entry.autoClose) clearTimeout(entry.autoClose);
    entry.el.remove();
    dockCards.delete(taskId);
  }

  function upsertDockCard(taskId, { title, status, pct, shimmer = false, state = '', stopLabel = '', onCancel = null }) {
    ensureShadowUI();
    let entry = dockCards.get(taskId);
    if (!entry) {
      const el = document.createElement('div');
      el.className = 'mg-card';
      el.innerHTML = `
        <div class="mg-card-head">
          <div class="mg-card-title-wrap">
            <span class="mg-plat-icon">${PLATFORM_SVGS[platform] || ''}</span>
            <span class="mg-card-title"></span>
          </div>
          <div class="mg-card-actions">
            <button class="mg-stop-btn" style="display:none"></button>
            <button class="mg-close" title="关闭">${CLOSE_SVG}</button>
          </div>
        </div>
        <div class="mg-card-sub">
          <span class="mg-card-status"></span>
          <span class="mg-card-pct"></span>
        </div>
        <div class="mg-progress-bar"><div class="mg-progress-fill"></div></div>
      `;
      const doCancel = () => {
        if (entry.onCancel) entry.onCancel();
        removeDockCard(taskId);
      };
      el.querySelector('.mg-close').addEventListener('click', doCancel);
      el.querySelector('.mg-stop-btn').addEventListener('click', doCancel);
      dockEl.appendChild(el);
      entry = { el, timer: null, autoClose: null, onCancel };
      dockCards.set(taskId, entry);
    }
    if (onCancel !== null) entry.onCancel = onCancel;
    const { el } = entry;
    el.className = `mg-card${state === 'ok' ? ' mg-card-ok' : state === 'err' ? ' mg-card-err' : ''}`;
    if (title !== undefined) el.querySelector('.mg-card-title').textContent = title;
    if (status !== undefined) el.querySelector('.mg-card-status').textContent = status;
    const stopBtn = el.querySelector('.mg-stop-btn');
    if (stopBtn) {
      if (state === 'ok' || state === 'err') {
        stopBtn.style.display = 'none';
      } else if (stopLabel) {
        stopBtn.textContent = stopLabel;
        stopBtn.style.display = 'inline-block';
      }
    }
    if (pct !== undefined) {
      const p = Math.max(0, Math.min(100, Math.round(pct)));
      el.querySelector('.mg-card-pct').textContent = `${p}%`;
      const fill = el.querySelector('.mg-progress-fill');
      fill.style.width = `${p}%`;
      fill.className = `mg-progress-fill${shimmer ? ' mg-shimmer' : ''}`;
    }
    return entry;
  }

  let activeResolveTaskId = null;
  const cancelledResolveTasks = new Set();

  function cancelResolveTask(taskId) {
    if (!taskId) return;
    cancelledResolveTasks.add(taskId);
    if (activeResolveTaskId === taskId) activeResolveTaskId = null;
    removeDockCard(taskId);
    chrome.runtime.sendMessage({ type: 'CANCEL_RESOLVE', payload: { taskId } }).catch(() => {});
  }

  function startResolveDock(taskId) {
    if (activeResolveTaskId && activeResolveTaskId !== taskId) {
      cancelResolveTask(activeResolveTaskId);
    }
    activeResolveTaskId = taskId;
    let pct = 10;
    const entry = upsertDockCard(taskId, {
      title: '解析媒体中',
      status: '连接解析服务...',
      pct,
      shimmer: true,
      stopLabel: '停止',
      onCancel: () => {
        cancelledResolveTasks.add(taskId);
        if (activeResolveTaskId === taskId) activeResolveTaskId = null;
        chrome.runtime.sendMessage({ type: 'CANCEL_RESOLVE', payload: { taskId } }).catch(() => {});
      },
    });
    const stages = [
      { at: 25, text: '获取媒体流信息...' },
      { at: 55, text: '解析可用清晰度...' },
      { at: 78, text: '校验下载地址...' },
    ];
    entry.timer = setInterval(() => {
      if (!dockCards.has(taskId)) return;
      const step = pct < 50 ? 9 : pct < 75 ? 5 : pct < 90 ? 2 : 0.6;
      pct = Math.min(94, pct + step);
      let statusText = '连接解析服务...';
      for (let i = stages.length - 1; i >= 0; i--) {
        if (pct >= stages[i].at) {
          statusText = stages[i].text;
          break;
        }
      }
      upsertDockCard(taskId, { status: statusText, pct, shimmer: true });
    }, 180);
  }

  function finishDockCard(taskId, { title, status, state = 'ok', autoCloseMs = 3500 }) {
    const entry = dockCards.get(taskId);
    if (entry && entry.timer) {
      clearInterval(entry.timer);
      entry.timer = null;
    }
    const updated = upsertDockCard(taskId, {
      title,
      status,
      pct: state === 'ok' ? 100 : undefined,
      shimmer: false,
      state,
    });
    if (autoCloseMs > 0) {
      updated.autoClose = setTimeout(() => removeDockCard(taskId), autoCloseMs);
    }
  }

  // ---- Quality Picker Popover ----
  function closePopover() {
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
    }
  }

  function showOptionsPopover(result, x, y) {
    ensureShadowUI();
    closePopover();
    popoverEl = document.createElement('div');
    popoverEl.className = 'mg-popover';

    const width = 296;
    const estHeight = Math.min(340, 52 + result.items.length * 46);
    const left = Math.max(12, Math.min(x + 8, window.innerWidth - width - 12));
    const top = Math.max(12, Math.min(y + 8, window.innerHeight - estHeight - 12));
    popoverEl.style.left = `${left}px`;
    popoverEl.style.top = `${top}px`;

    popoverEl.innerHTML = `
      <div class="mg-header">
        <div class="mg-header-left">
          <span class="mg-plat-icon">${PLATFORM_SVGS[platform] || ''}</span>
          <span class="mg-title"></span>
        </div>
        <button class="mg-close" title="关闭">${CLOSE_SVG}</button>
      </div>
      <div class="mg-body"></div>
    `;
    popoverEl.querySelector('.mg-title').textContent = result.title || '选择媒体';
    popoverEl.querySelector('.mg-close').addEventListener('click', closePopover);

    const body = popoverEl.querySelector('.mg-body');
    for (const item of result.items) {
      const btn = document.createElement('button');
      btn.className = 'mg-item';
      const kind = item.kind || (item.badge === 'M4A' ? 'audio' : item.badge === 'JPG' || item.badge === 'ORIG' ? 'image' : 'video');
      const sizeStr = U.formatBytes(item.size);
      const metaText = [sizeStr, item.meta || (item.requiresMux ? '音视频合并' : '原生直下')].filter(Boolean).join(' · ');

      btn.innerHTML = `
        <span class="mg-item-icon">${KIND_SVGS[kind] || KIND_SVGS.video}</span>
        <span class="mg-item-main">
          <span class="mg-item-label-row">
            <span class="mg-item-label"></span>
            ${item.recommended ? '<span class="mg-rec-dot" title="推荐"></span>' : ''}
          </span>
          <span class="mg-item-meta"></span>
        </span>
        <span class="mg-item-right">
          <span class="mg-badge"></span>
          <span class="mg-dl-icon">${DL_ARROW_SVG}</span>
        </span>
      `;
      btn.querySelector('.mg-item-label').textContent = item.label;
      btn.querySelector('.mg-item-meta').textContent = metaText;
      btn.querySelector('.mg-badge').textContent = item.badge || 'MP4';
      btn.addEventListener('click', () => {
        closePopover();
        if (item.requiresMux || item.useRangeFetch) {
          startOffscreenDownload(item, result.title);
        } else {
          downloadDirectItem(item, result.title);
        }
      });
      body.appendChild(btn);
    }

    shadowRoot.appendChild(popoverEl);
  }

  // ---- Offscreen Download + Background Messages ----
  async function startOffscreenDownload(item, title) {
    const taskId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    upsertDockCard(taskId, {
      title: item.filename || title || '下载媒体',
      status: '准备下载...',
      pct: 2,
      shimmer: true,
      stopLabel: '取消',
      onCancel: () => {
        chrome.runtime.sendMessage({ type: 'CANCEL_OFFSCREEN_DOWNLOAD', payload: { taskId } }).catch(() => {});
      },
    });

    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'START_OFFSCREEN_DOWNLOAD',
        payload: { taskId, item, platform, title },
      });
      if (!resp || !resp.ok) {
        throw new Error((resp && resp.error) || '下载任务启动失败');
      }
    } catch (err) {
      finishDockCard(taskId, {
        status: `下载失败：${err.message || err}`,
        state: 'err',
        autoCloseMs: 6000,
      });
    }
  }

  async function downloadDirectItem(item, title) {
    const taskId = `direct_${Date.now()}`;
    upsertDockCard(taskId, {
      title: item.filename || title || '下载媒体',
      status: '正在启动下载...',
      pct: 40,
      shimmer: true,
    });
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'START_DOWNLOAD',
        payload: {
          url: item.url,
          filename: item.filename,
          platform,
          title,
        },
      });
      if (!resp || !resp.ok) {
        throw new Error((resp && resp.error) || '下载启动失败');
      }
      finishDockCard(taskId, {
        title: resp.data.filename,
        status: '已开始下载',
        state: 'ok',
        autoCloseMs: 3200,
      });
    } catch (err) {
      finishDockCard(taskId, {
        status: `下载失败：${err.message || err}`,
        state: 'err',
        autoCloseMs: 6000,
      });
    }
  }

  // Listen for context menu + offscreen progress/done/error updates
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    if (msg.type === 'CONTEXT_MENU_DOWNLOAD') {
      triggerDownloadFlow({ fromNativeMenu: true, info: msg.info || {} });
      sendResponse({ ok: true });
    } else if (msg.type === 'DOWNLOAD_PROGRESS' && msg.payload) {
      const { taskId, phase, loaded, total, pct, filename } = msg.payload;
      const statusText =
        phase === 'muxing'
          ? '无损合并 MP4...'
          : total > 0
          ? `${U.formatBytes(loaded)} / ${U.formatBytes(total)}`
          : `已下载 ${U.formatBytes(loaded)}`;
      upsertDockCard(taskId, {
        title: filename,
        status: statusText,
        pct,
        shimmer: phase === 'muxing',
      });
    } else if (msg.type === 'DOWNLOAD_DONE' && msg.payload) {
      const { taskId, filename } = msg.payload;
      finishDockCard(taskId, {
        title: filename,
        status: `已保存 ${filename}`,
        state: 'ok',
        autoCloseMs: 4000,
      });
    } else if (msg.type === 'DOWNLOAD_ERROR' && msg.payload) {
      const { taskId, error } = msg.payload;
      finishDockCard(taskId, {
        status: `下载失败：${error}`,
        state: 'err',
        autoCloseMs: 6000,
      });
    }
    return false;
  });

  // ---- Media Target Detection ----
  function findClickedImage(target, info) {
    if (info && info.mediaType === 'image' && info.srcUrl) return info.srcUrl;
    if (target && target.tagName === 'IMG' && target.src) return target.src;
    if (target && target.closest) {
      const img = target.closest('img');
      if (img && img.src) return img.src;
    }
    return null;
  }

  function isXVideoThumbUrl(url) {
    if (!url) return false;
    return (
      url.includes('ext_tw_video_thumb') ||
      url.includes('amplify_video_thumb') ||
      url.includes('tweet_video_thumb')
    );
  }

  function findNearbyVideoEl(target) {
    if (!target) return null;
    if (target.tagName === 'VIDEO') return target;
    if (target.closest) {
      const playerBox = target.closest(
        '[data-testid="videoPlayer"], [data-testid="videoComponent"], [data-testid="previewInterstitial"], [data-testid="card.layoutLarge.media"], article'
      );
      if (playerBox) {
        const v = playerBox.querySelector('video');
        if (v) return v;
      }
    }
    return null;
  }

  function isXVideoClick(target, info, imgUrl) {
    if (info && info.mediaType === 'video') return true;
    if (imgUrl && isXVideoThumbUrl(imgUrl)) return true;
    if (target && target.tagName === 'VIDEO') return true;
    if (
      target &&
      target.closest &&
      target.closest(
        '[data-testid="videoPlayer"], [data-testid="videoComponent"], [data-testid="previewInterstitial"], [data-testid="playButton"]'
      )
    ) {
      return true;
    }
    if (findNearbyVideoEl(target)) return true;
    return false;
  }

  function findNearbyTweetId(target, info) {
    if (info && info.linkUrl) {
      const id = U.extractTweetId(info.linkUrl);
      if (id) return id;
    }
    if (target && target.closest) {
      const quoteBox = target.closest('[data-testid="quoteTweet"], [role="link"]');
      if (quoteBox) {
        const qLinks = quoteBox.querySelectorAll('a[href*="/status/"]');
        for (const a of qLinks) {
          const id = U.extractTweetId(a.href);
          if (id) return id;
        }
      }
      const article = target.closest('article');
      if (article) {
        const timeEl = article.querySelector('a[href*="/status/"] time');
        if (timeEl && timeEl.parentElement) {
          const id = U.extractTweetId(timeEl.parentElement.href);
          if (id) return id;
        }
        const statusLinks = article.querySelectorAll('a[href*="/status/"]');
        for (const a of statusLinks) {
          const id = U.extractTweetId(a.href);
          if (id) return id;
        }
      }
    }
    return U.extractTweetId(location.href);
  }

  // ---- Main Download Trigger Flow ----
  async function triggerDownloadFlow({ fromPlayerMenu = false, info = {} } = {}) {
    const target = lastRightClick.target;
    const x = lastRightClick.x || window.innerWidth / 2;
    const y = lastRightClick.y || window.innerHeight / 2;

    if (!fromPlayerMenu) {
      const imgUrl = findClickedImage(target, info);
      const linkUrl = (info && info.linkUrl) || (target && target.closest && target.closest('a') && target.closest('a').href) || '';

      if (imgUrl && platform === 'x' && imgUrl.includes('pbs.twimg.com') && !isXVideoClick(target, info, imgUrl)) {
        const origUrl = U.upgradeImageUrl(imgUrl, 'x');
        const ext = U.inferImageExt(origUrl);
        const tweetId = findNearbyTweetId(target, info);
        const filename = `${U.sanitizeFilename(tweetId ? `X_${tweetId}` : 'X_image')}.${ext}`;
        await downloadDirectItem({ url: origUrl, filename }, filename);
        return;
      }

      if (imgUrl && platform === 'bilibili' && !U.extractBilibiliId(linkUrl) && !U.extractBilibiliId(location.href)) {
        const origUrl = U.upgradeImageUrl(imgUrl, 'bilibili');
        const ext = U.inferImageExt(origUrl);
        const filename = `${U.sanitizeFilename(document.title || 'bilibili_image')}.${ext}`;
        await downloadDirectItem({ url: origUrl, filename }, filename);
        return;
      }
    }

    // Show parsing progress bar pinned in the bottom-right dock!
    const resolveTaskId = `resolve_${Date.now()}`;
    closePopover();
    startResolveDock(resolveTaskId);

    try {
      let resp;
      if (platform === 'youtube') {
        const linkUrl = (info && info.linkUrl) || (target && target.closest && target.closest('a') && target.closest('a').href) || '';
        const videoId = U.extractYouTubeVideoId(linkUrl) || U.extractYouTubeVideoId(location.href) || youtubeState.videoId;
        if (!videoId) {
          const imgUrl = findClickedImage(target, info);
          if (imgUrl) {
            removeDockCard(resolveTaskId);
            const origUrl = U.upgradeImageUrl(imgUrl, 'youtube');
            await downloadDirectItem({ url: origUrl, filename: `youtube_image.${U.inferImageExt(origUrl)}` }, 'YouTube 图片');
            return;
          }
          throw new Error('未检测到 YouTube 视频，请在视频播放器或缩略图上右键');
        }
        resp = await chrome.runtime.sendMessage({
          type: 'RESOLVE_YOUTUBE',
          payload: {
            taskId: resolveTaskId,
            videoId,
            fallbackTitle: youtubeState.videoId === videoId ? youtubeState.title : document.title.replace(/ - YouTube$/, ''),
            fallbackStreamingData: youtubeState.videoId === videoId ? youtubeState.streamingData : null,
          },
        });
      } else if (platform === 'bilibili') {
        const linkUrl = (info && info.linkUrl) || (target && target.closest && target.closest('a') && target.closest('a').href) || '';
        const idObj = U.extractBilibiliId(linkUrl) || U.extractBilibiliId(location.href) || {};
        const samePage = !U.extractBilibiliId(linkUrl) || (idObj.bvid && idObj.bvid === bilibiliState.bvid);
        resp = await chrome.runtime.sendMessage({
          type: 'RESOLVE_BILIBILI',
          payload: {
            taskId: resolveTaskId,
            bvid: idObj.bvid || (samePage ? bilibiliState.bvid : ''),
            aid: idObj.aid || (samePage ? bilibiliState.aid : ''),
            cid: samePage ? bilibiliState.cid : '',
            ep_id: idObj.ep_id || '',
            title: samePage ? bilibiliState.title : '',
            pic: samePage ? bilibiliState.pic : '',
            pagePlayinfo: samePage ? bilibiliState.playinfo : null,
          },
        });
      } else if (platform === 'x') {
        const tweetId = findNearbyTweetId(target, info);
        const videoEl = findNearbyVideoEl(target);
        const directVideoSrc = (videoEl && (videoEl.currentSrc || videoEl.src)) || (info && info.mediaType === 'video' ? info.srcUrl : '');
        const posterUrl = (videoEl && videoEl.poster) || findClickedImage(target, info) || '';
        const cachedTweet =
          (tweetId && xTweetCache.get(String(tweetId))) ||
          (posterUrl && xPosterCache.get(posterUrl.split('?')[0])) ||
          null;
        resp = await chrome.runtime.sendMessage({
          type: 'RESOLVE_X',
          payload: {
            taskId: resolveTaskId,
            tweetId,
            cachedTweet,
            directVideoSrc,
            posterUrl,
          },
        });
      }

      if (cancelledResolveTasks.has(resolveTaskId)) {
        cancelledResolveTasks.delete(resolveTaskId);
        return;
      }
      if (activeResolveTaskId === resolveTaskId) activeResolveTaskId = null;

      if (!resp || !resp.ok) {
        throw new Error((resp && resp.error) || '解析失败');
      }
      finishDockCard(resolveTaskId, {
        title: resp.data.title || '解析完成',
        status: '解析完成，请选择清晰度',
        state: 'ok',
        autoCloseMs: 1400,
      });
      showOptionsPopover(resp.data, x, y);
    } catch (err) {
      if (cancelledResolveTasks.has(resolveTaskId)) {
        cancelledResolveTasks.delete(resolveTaskId);
        return;
      }
      if (activeResolveTaskId === resolveTaskId) activeResolveTaskId = null;
      finishDockCard(resolveTaskId, {
        title: '解析失败',
        status: err.message || String(err),
        state: 'err',
        autoCloseMs: 5500,
      });
    }
  }
})();
