// Runs in MAIN world at document_start to passively capture media metadata from X, Bilibili, and YouTube
(function () {
  'use strict';
  if (window.__MEDIAGRAB_MAIN_INSTALLED__) return;
  window.__MEDIAGRAB_MAIN_INSTALLED__ = true;

  const host = location.hostname.toLowerCase();
  const isX = host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com');
  const isBilibili = host === 'bilibili.com' || host.endsWith('.bilibili.com');
  const isYouTube = host === 'youtube.com' || host.endsWith('.youtube.com');

  function emit(type, payload) {
    try {
      window.postMessage({ source: 'MEDIAGRAB_MAIN', type, payload }, '*');
    } catch (_) {}
  }

  function isXApiUrl(url) {
    return (
      url.includes('/i/api/') ||
      url.includes('/graphql/') ||
      url.includes('/1.1/') ||
      url.includes('/2/')
    );
  }

  function normalizeVariants(variants) {
    if (!Array.isArray(variants)) return [];
    return variants
      .filter((v) => v && v.url && (v.content_type === 'video/mp4' || v.url.includes('.mp4')))
      .map((v) => ({
        url: v.url,
        bitrate: v.bitrate || 0,
        contentType: v.content_type || 'video/mp4',
      }))
      .sort((a, b) => b.bitrate - a.bitrate);
  }

  // ---- X / Twitter JSON walker ----
  function extractXMediaFromObject(root) {
    const found = [];
    const seen = new Set();

    function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 28) return;
      if (seen.has(node)) return;
      seen.add(node);

      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walk(node[i], depth + 1);
        return;
      }

      // Unwrap TweetWithVisibilityResults or standard tweet result
      const legacy = node.legacy && typeof node.legacy === 'object' ? node.legacy : node;
      const tweetId = legacy.id_str || node.rest_id;
      const extMedia =
        (legacy.extended_entities && Array.isArray(legacy.extended_entities.media) && legacy.extended_entities.media) ||
        (legacy.entities && Array.isArray(legacy.entities.media) && legacy.entities.media);

      if (tweetId && extMedia && extMedia.length > 0) {
        const mediaItems = [];
        for (const m of extMedia) {
          if (!m || typeof m !== 'object') continue;
          const variants = m.video_info ? normalizeVariants(m.video_info.variants) : [];
          const mediaUrl = m.media_url_https || m.media_url || '';
          if (variants.length > 0 || mediaUrl) {
            mediaItems.push({
              type: m.type || (variants.length > 0 ? 'video' : 'photo'),
              mediaUrl,
              posterUrl: mediaUrl,
              variants,
            });
          }
        }
        if (mediaItems.length > 0) {
          const text = (legacy.full_text || legacy.text || '').replace(/https?:\/\/t\.co\/\S+/g, '').trim();
          found.push({
            tweetId: String(tweetId),
            text: text.slice(0, 80),
            media: mediaItems,
          });
        }
      }

      // Also catch standalone media_entities (e.g. unified_card videos)
      if (node.media_entities && typeof node.media_entities === 'object' && !Array.isArray(node.media_entities)) {
        const cardItems = [];
        for (const key of Object.keys(node.media_entities)) {
          const m = node.media_entities[key];
          if (m && m.video_info) {
            const variants = normalizeVariants(m.video_info.variants);
            if (variants.length > 0) {
              cardItems.push({
                type: m.type || 'video',
                mediaUrl: m.media_url_https || '',
                posterUrl: m.media_url_https || '',
                variants,
              });
            }
          }
        }
        if (cardItems.length > 0 && tweetId) {
          found.push({ tweetId: String(tweetId), text: '', media: cardItems });
        }
      }

      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        const val = node[keys[i]];
        if (val && typeof val === 'object') walk(val, depth + 1);
      }
    }

    walk(root, 0);
    return found;
  }

  function handleInterceptedPayload(url, dataOrText) {
    if (!url || !dataOrText) return;
    try {
      if (isX && isXApiUrl(url)) {
        let json;
        if (typeof dataOrText === 'string') {
          if (dataOrText.length < 20 || (!dataOrText.includes('video_info') && !dataOrText.includes('media_url_https'))) {
            return;
          }
          json = JSON.parse(dataOrText);
        } else {
          json = dataOrText;
        }
        const tweets = extractXMediaFromObject(json);
        if (tweets.length > 0) {
          emit('X_MEDIA', tweets);
        }
      } else if (
        isBilibili &&
        (url.includes('/player/wbi/playurl') ||
          url.includes('/player/playurl') ||
          url.includes('/pgc/player/web/playurl') ||
          url.includes('/pgc/player/web/v2/playurl'))
      ) {
        const json = typeof dataOrText === 'string' ? JSON.parse(dataOrText) : dataOrText;
        if (json && (json.data || json.result)) {
          emit('BILIBILI_PLAYINFO', { url, data: json.data || json.result });
        }
      } else if (isYouTube && url.includes('/youtubei/v1/player')) {
        const json = typeof dataOrText === 'string' ? JSON.parse(dataOrText) : dataOrText;
        if (json && json.videoDetails) {
          emit('YOUTUBE_PLAYER', {
            videoId: json.videoDetails.videoId,
            title: json.videoDetails.title,
            streamingData: json.streamingData || null,
          });
        }
      }
    } catch (_) {}
  }

  // Patch fetch passively
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const promise = origFetch.apply(this, args);
      try {
        const reqUrl = typeof args[0] === 'string' ? args[0] : args[0] && args[0].url;
        if (
          reqUrl &&
          ((isX && isXApiUrl(reqUrl)) ||
            (isBilibili && reqUrl.includes('playurl')) ||
            (isYouTube && reqUrl.includes('/youtubei/v1/player')))
        ) {
          promise
            .then((res) => {
              if (res && res.ok) {
                res
                  .clone()
                  .text()
                  .then((txt) => handleInterceptedPayload(reqUrl, txt))
                  .catch(() => {});
              }
            })
            .catch(() => {});
        }
      } catch (_) {}
      return promise;
    };
  }

  // Patch XMLHttpRequest passively (supports both text and json responseType)
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__mediagrab_url = typeof url === 'string' ? url : String(url || '');
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    try {
      const reqUrl = this.__mediagrab_url || '';
      if (
        (isX && isXApiUrl(reqUrl)) ||
        (isBilibili && reqUrl.includes('playurl')) ||
        (isYouTube && reqUrl.includes('/youtubei/v1/player'))
      ) {
        this.addEventListener('load', function () {
          try {
            if (this.status >= 200 && this.status < 300) {
              if (this.responseType === 'json' && this.response) {
                handleInterceptedPayload(reqUrl, this.response);
              } else if (this.responseType === '' || this.responseType === 'text') {
                handleInterceptedPayload(reqUrl, this.responseText);
              }
            }
          } catch (_) {}
        });
      }
    } catch (_) {}
    return origSend.apply(this, args);
  };

  function emitPageSnapshot() {
    try {
      if (isBilibili) {
        const state = window.__INITIAL_STATE__;
        const playinfo = window.__playinfo__;
        const videoData = state && state.videoData;
        const epInfo = state && state.epInfo;
        emit('BILIBILI_SNAPSHOT', {
          bvid: (videoData && videoData.bvid) || (epInfo && epInfo.bvid) || '',
          aid: (videoData && videoData.aid) || (epInfo && epInfo.aid) || '',
          cid:
            (videoData && videoData.cid) ||
            (epInfo && epInfo.cid) ||
            (state && state.p && videoData && videoData.pages && videoData.pages[state.p - 1] && videoData.pages[state.p - 1].cid) ||
            '',
          title: (videoData && videoData.title) || (epInfo && (epInfo.share_copy || epInfo.long_title)) || document.title,
          pic: (videoData && videoData.pic) || (epInfo && epInfo.cover) || '',
          playinfo: playinfo && (playinfo.data || playinfo.result) ? playinfo.data || playinfo.result : null,
        });
      } else if (isYouTube) {
        const pr = window.ytInitialPlayerResponse;
        if (pr && pr.videoDetails) {
          emit('YOUTUBE_PLAYER', {
            videoId: pr.videoDetails.videoId,
            title: pr.videoDetails.title,
            streamingData: pr.streamingData || null,
          });
        }
      }
    } catch (_) {}
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== 'MEDIAGRAB_CONTENT') return;
    if (ev.data.type === 'REQUEST_PAGE_DATA') {
      emitPageSnapshot();
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(emitPageSnapshot, 300));
  } else {
    setTimeout(emitPageSnapshot, 300);
  }
})();
