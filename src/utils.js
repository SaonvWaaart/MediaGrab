// Shared utilities for MediaGrab Chrome Extension
(function (root) {
  'use strict';

  function sanitizeFilename(name, maxLen = 120) {
    if (!name || typeof name !== 'string') return 'media';
    let cleaned = name
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, '');
    if (!cleaned) cleaned = 'media';
    if (cleaned.length > maxLen) {
      cleaned = cleaned.slice(0, maxLen).trim();
    }
    return cleaned;
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!n || !Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function detectPlatform(urlStr) {
    try {
      const host = new URL(urlStr).hostname.toLowerCase();
      if (host === 'bilibili.com' || host.endsWith('.bilibili.com')) return 'bilibili';
      if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') return 'youtube';
      if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) return 'x';
    } catch (_) {
      // ignore
    }
    return null;
  }

  function upgradeImageUrl(urlStr, platform) {
    if (!urlStr) return null;
    try {
      const u = new URL(urlStr, 'https://example.com');
      const host = u.hostname.toLowerCase();

      // X / Twitter images: upgrade to name=orig
      if (host.includes('pbs.twimg.com')) {
        if (u.pathname.includes('/media/')) {
          const extMatch = u.pathname.match(/\.(jpg|jpeg|png|webp)(?::\w+)?$/i);
          if (extMatch) {
            u.pathname = u.pathname.replace(/:\w+$/, '');
            u.searchParams.set('name', 'orig');
          } else {
            if (!u.searchParams.get('format')) u.searchParams.set('format', 'jpg');
            u.searchParams.set('name', 'orig');
          }
          return u.toString();
        }
        // Profile / banner images
        if (u.pathname.includes('/profile_images/')) {
          u.pathname = u.pathname.replace(/_(normal|bigger|mini|200x200|400x400)(\.\w+)$/, '$2');
          return u.toString();
        }
        return u.toString();
      }

      // Bilibili images: strip @672w_378h_1c.webp resize suffix
      if (host.includes('hdslb.com')) {
        const cleanPath = u.pathname.replace(/@[^/]+$/, '');
        return `${u.protocol}//${u.host}${cleanPath}`;
      }

      // YouTube thumbnails: upgrade to maxresdefault
      if (host.includes('ytimg.com')) {
        const vidMatch = u.pathname.match(/\/vi(?:_webp)?\/([a-zA-Z0-9_-]{11})\//);
        if (vidMatch) {
          return `https://i.ytimg.com/vi/${vidMatch[1]}/maxresdefault.jpg`;
        }
        return u.toString();
      }

      return urlStr;
    } catch (_) {
      return urlStr;
    }
  }

  function inferImageExt(urlStr) {
    try {
      const u = new URL(urlStr);
      const fmt = (u.searchParams.get('format') || '').toLowerCase();
      if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'].includes(fmt)) {
        return fmt === 'jpeg' ? 'jpg' : fmt;
      }
      const m = u.pathname.match(/\.(jpg|jpeg|png|webp|gif|avif)$/i);
      if (m) return m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
    } catch (_) {}
    return 'jpg';
  }

  function extractYouTubeVideoId(urlStr) {
    if (!urlStr) return null;
    try {
      const u = new URL(urlStr);
      if (u.hostname.includes('youtu.be')) {
        const id = u.pathname.replace(/^\//, '').split('/')[0];
        return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
      }
      const v = u.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([a-zA-Z0-9_-]{11})/);
      if (m) return m[1];
    } catch (_) {}
    return null;
  }

  function extractBilibiliId(urlStr) {
    if (!urlStr) return null;
    const bv = urlStr.match(/(BV[1-9A-HJ-NP-Za-km-z]{10})/);
    if (bv) return { bvid: bv[1] };
    const av = urlStr.match(/\/video\/av(\d+)/i);
    if (av) return { aid: av[1] };
    const ep = urlStr.match(/\/bangumi\/play\/ep(\d+)/i);
    if (ep) return { ep_id: ep[1] };
    const ss = urlStr.match(/\/bangumi\/play\/ss(\d+)/i);
    if (ss) return { season_id: ss[1] };
    return null;
  }

  function extractTweetId(urlStr) {
    if (!urlStr) return null;
    const m = urlStr.match(/\/status(?:es)?\/(\d+)/);
    return m ? m[1] : null;
  }

  const api = {
    sanitizeFilename,
    formatBytes,
    detectPlatform,
    upgradeImageUrl,
    inferImageExt,
    extractYouTubeVideoId,
    extractBilibiliId,
    extractTweetId,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.MediaGrabUtils = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
