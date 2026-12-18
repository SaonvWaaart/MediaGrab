// Offscreen Document: performs CORS-free chunked downloads + pure-JS fMP4 muxing
(function () {
  'use strict';

  const Muxer = window.MediaGrabMp4Muxer;
  const activeControllers = new Map();
  const GV_CHUNK_SIZE = 1024 * 1024;
  const HEADER_TIMEOUT_MS = 15000;
  const CHUNK_STALL_MS = 25000;
  const CHUNK_RETRIES = 3;

  function mergeSignals(signals) {
    const list = signals.filter(Boolean);
    if (list.length === 0) return undefined;
    if (typeof AbortSignal.any === 'function') return AbortSignal.any(list);
    const ctrl = new AbortController();
    for (const s of list) {
      if (s.aborted) {
        ctrl.abort();
        break;
      }
      s.addEventListener('abort', () => ctrl.abort(), { once: true });
    }
    return ctrl.signal;
  }

  function stripQueryParams(url, keys) {
    const qIndex = url.indexOf('?');
    if (qIndex < 0) return url;
    const keySet = new Set(keys);
    const kept = url
      .slice(qIndex + 1)
      .split('&')
      .filter((part) => {
        if (!part) return false;
        let key = part.split('=')[0];
        try {
          key = decodeURIComponent(key);
        } catch (_) {}
        return key && !keySet.has(key);
      });
    return `${url.slice(0, qIndex)}?${kept.join('&')}`;
  }

  function prepareGoogleVideoUrl(url) {
    const stripped = stripQueryParams(url, ['range', 'rn', 'rbuf', 'alr', 'keepalive']);
    const sep = stripped.includes('?') ? (stripped.endsWith('?') ? '' : '&') : '?';
    return `${stripped}${sep}keepalive=no`;
  }

  function googleVideoClen(url) {
    const m = url.match(/[?&]clen=(\d+)/);
    return m ? Number(m[1]) : 0;
  }

  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const timer = setTimeout(resolve, ms);
      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true }
        );
      }
    });
  }

  async function readChunkBytes(reader, dest, offset, expected, onBytes) {
    let got = 0;
    try {
      while (got < expected) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.byteLength) continue;
        const take = Math.min(value.byteLength, expected - got);
        dest.set(value.subarray(0, take), offset + got);
        got += take;
        onBytes(got);
      }
    } catch (err) {
      if (got > 0) return got;
      throw err;
    } finally {
      try {
        await reader.cancel();
      } catch (_) {}
    }
    return got;
  }

  async function fetchGoogleVideo(url, knownTotal, signal, onChunk) {
    const baseUrl = prepareGoogleVideoUrl(url);
    const total = knownTotal || googleVideoClen(url);
    if (!total) {
      return fetchWhole(baseUrl, 0, signal, onChunk);
    }

    const out = new Uint8Array(total);
    let loaded = 0;
    let rn = 0;

    while (loaded < total) {
      const end = Math.min(loaded + GV_CHUNK_SIZE - 1, total - 1);
      const expected = end - loaded + 1;
      let lastErr = null;

      for (let attempt = 1; attempt <= CHUNK_RETRIES; attempt++) {
        if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const stallCtrl = new AbortController();
        const headerTimer = setTimeout(() => stallCtrl.abort(), HEADER_TIMEOUT_MS);
        let watchdog = null;
        try {
          const res = await fetch(`${baseUrl}&range=${loaded}-${end}&rn=${rn}`, {
            credentials: 'omit',
            signal: mergeSignals([signal, stallCtrl.signal]),
          });
          clearTimeout(headerTimer);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          if (!res.body) throw new Error('Empty response body');

          let lastActivity = Date.now();
          watchdog = setInterval(() => {
            if (Date.now() - lastActivity > CHUNK_STALL_MS) stallCtrl.abort();
          }, 1000);

          const got = await readChunkBytes(res.body.getReader(), out, loaded, expected, (n) => {
            lastActivity = Date.now();
            onChunk(loaded + n, total);
          });

          if (got <= 0) throw new Error('Empty media chunk');
          loaded += got;
          rn += 1;
          onChunk(loaded, total);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (err && err.name === 'AbortError' && signal && signal.aborted) throw err;
          if (attempt < CHUNK_RETRIES) {
            await sleep(400 * attempt, signal);
          }
        } finally {
          clearTimeout(headerTimer);
          if (watchdog) clearInterval(watchdog);
        }
      }

      if (lastErr) {
        const msg = lastErr && lastErr.message ? lastErr.message : String(lastErr);
        throw new Error(msg === 'signal is aborted without reason' || (lastErr && lastErr.name === 'AbortError')
          ? 'YouTube 下载超时，请重试'
          : msg);
      }
    }

    return out;
  }

  async function fetchWhole(url, knownTotal, signal, onChunk) {
    const res = await fetch(url, { credentials: 'omit', signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || knownTotal || 0;
    const reader = res.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      onChunk(loaded, total);
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return merged;
  }

  async function fetchStream(url, knownTotal, signal, onChunk) {
    if (url.includes('googlevideo.com')) {
      return fetchGoogleVideo(url, knownTotal, signal, onChunk);
    }
    return fetchWhole(url, knownTotal, signal, onChunk);
  }

  async function runJob(job) {
    const { taskId, tabId, item, platform, title } = job;
    const controller = new AbortController();
    activeControllers.set(taskId, controller);

    let lastEmit = 0;
    const emitProgress = (phase, loaded, total, pct, force = false) => {
      const now = Date.now();
      if (!force && now - lastEmit < 120) return;
      lastEmit = now;
      chrome.runtime.sendMessage({
        type: 'OFFSCREEN_PROGRESS',
        payload: { taskId, tabId, phase, loaded, total, pct, filename: item.filename },
      }).catch(() => {});
    };

    try {
      let finalBytes;
      let mime = item.mime || 'video/mp4';

      if (item.requiresMux) {
        let vLoaded = 0, vTotal = item.videoSize || 0;
        let aLoaded = 0, aTotal = item.audioSize || 0;
        const report = () => {
          const loaded = vLoaded + aLoaded;
          const total = vTotal + aTotal;
          const raw = total > 0 ? Math.round((loaded / total) * 96) : 0;
          const pct = loaded > 0 ? Math.min(96, Math.max(3, raw)) : 2;
          emitProgress('downloading', loaded, total, pct);
        };

        emitProgress('downloading', 0, vTotal + aTotal, 2, true);
        const [videoBytes, audioBytes] = await Promise.all([
          fetchStream(item.videoUrl, vTotal, controller.signal, (l, t) => {
            vLoaded = l;
            vTotal = t;
            report();
          }),
          fetchStream(item.audioUrl, aTotal, controller.signal, (l, t) => {
            aLoaded = l;
            aTotal = t;
            report();
          }),
        ]);

        emitProgress('muxing', vLoaded + aLoaded, vTotal + aTotal, 98, true);
        await new Promise((r) => setTimeout(r, 20));
        finalBytes = Muxer.muxFragmentedMp4(videoBytes, audioBytes);
        mime = 'video/mp4';
      } else {
        emitProgress('downloading', 0, item.size || 0, 2, true);
        finalBytes = await fetchStream(item.url, item.size || 0, controller.signal, (l, t) => {
          const raw = t > 0 ? Math.round((l / t) * 98) : 0;
          const pct = l > 0 ? Math.min(98, Math.max(3, raw)) : 2;
          emitProgress('downloading', l, t, pct);
        });
      }

      const blob = new Blob([finalBytes], { type: mime });
      const blobUrl = URL.createObjectURL(blob);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 120000);

      chrome.runtime.sendMessage({
        type: 'OFFSCREEN_COMPLETE',
        payload: {
          taskId,
          tabId,
          blobUrl,
          filename: item.filename || 'media.mp4',
          platform,
          title,
        },
      }).catch(() => {});
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      chrome.runtime.sendMessage({
        type: 'OFFSCREEN_ERROR',
        payload: {
          taskId,
          tabId,
          error: err && err.message ? err.message : String(err),
        },
      }).catch(() => {});
    } finally {
      activeControllers.delete(taskId);
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== 'offscreen') return false;
    if (msg.type === 'PING') {
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'RUN_DOWNLOAD_JOB' && msg.job) {
      sendResponse({ ok: true });
      runJob(msg.job);
    } else if (msg.type === 'CANCEL_DOWNLOAD_JOB' && msg.taskId) {
      const ctrl = activeControllers.get(msg.taskId);
      if (ctrl) {
        ctrl.abort();
        activeControllers.delete(msg.taskId);
      }
      sendResponse({ ok: true });
    }
    return false;
  });
})();
