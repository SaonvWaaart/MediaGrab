// MediaGrab MV3 Service Worker
'use strict';

const CONTEXT_MENU_ID = 'mediagrab-download';
const SUPPORTED_PATTERNS = [
  '*://*.bilibili.com/*',
  '*://*.youtube.com/*',
  '*://x.com/*',
  '*://*.x.com/*',
  '*://twitter.com/*',
  '*://*.twitter.com/*',
];

// Keep a small per-tab cache of observed X video.twimg.com MP4 URLs as fallback
const tabXVideoUrls = new Map();
// Track active resolve AbortControllers so user can cancel parsing cleanly
const resolveControllers = new Map();

function sanitizeFilename(name, maxLen = 110) {
  if (!name || typeof name !== 'string') return 'media';
  let cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '');
  if (!cleaned) cleaned = 'media';
  if (cleaned.length > maxLen) cleaned = cleaned.slice(0, maxLen).trim();
  return cleaned;
}

// ---- Install / Startup: Context Menu + DNR Referer Rules ----
async function setupExtension() {
  try {
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: '下载媒体',
      contexts: ['image', 'video', 'audio', 'page', 'link'],
      documentUrlPatterns: SUPPORTED_PATTERNS,
    });
  } catch (e) {
    console.warn('[MediaGrab] contextMenus setup error:', e);
  }

  // Ensure Bilibili CDN requests always carry valid Referer so chrome.downloads never gets 403
  try {
    const rules = [
      {
        id: 1001,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'Referer', operation: 'set', value: 'https://www.bilibili.com/' },
            { header: 'Origin', operation: 'set', value: 'https://www.bilibili.com' },
          ],
        },
        condition: {
          urlFilter: 'bilivideo.',
          resourceTypes: ['xmlhttprequest', 'media', 'other', 'main_frame', 'sub_frame'],
        },
      },
      {
        id: 1002,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'Referer', operation: 'set', value: 'https://www.bilibili.com/' },
          ],
        },
        condition: {
          urlFilter: 'hdslb.com',
          resourceTypes: ['xmlhttprequest', 'image', 'other', 'main_frame', 'sub_frame'],
        },
      },
      {
        id: 1003,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'Cookie', operation: 'remove' },
            { header: 'Origin', operation: 'remove' },
            { header: 'Referer', operation: 'remove' },
          ],
        },
        condition: {
          urlFilter: 'youtube.com/youtubei/v1/player',
          initiatorDomains: [chrome.runtime.id],
          resourceTypes: ['xmlhttprequest', 'other'],
        },
      },
      {
        id: 1004,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'Cookie', operation: 'remove' },
            { header: 'Origin', operation: 'remove' },
            { header: 'Referer', operation: 'remove' },
          ],
        },
        condition: {
          urlFilter: 'googlevideo.com/videoplayback',
          requestDomains: ['googlevideo.com'],
          resourceTypes: ['xmlhttprequest', 'other', 'media'],
        },
      },
      {
        id: 1005,
        priority: 2,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'User-Agent', operation: 'set', value: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)' },
          ],
        },
        condition: {
          urlFilter: 'c=IOS',
          requestDomains: ['googlevideo.com'],
          resourceTypes: ['xmlhttprequest', 'other', 'media'],
        },
      },
      {
        id: 1006,
        priority: 2,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'User-Agent', operation: 'set', value: 'com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip' },
          ],
        },
        condition: {
          urlFilter: 'c=ANDROID',
          requestDomains: ['googlevideo.com'],
          resourceTypes: ['xmlhttprequest', 'other', 'media'],
        },
      },
      {
        id: 1007,
        priority: 3,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'User-Agent', operation: 'set', value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15' },
          ],
        },
        condition: {
          urlFilter: 'c=VISIONOS',
          requestDomains: ['googlevideo.com'],
          resourceTypes: ['xmlhttprequest', 'other', 'media'],
        },
      },
      {
        id: 1008,
        priority: 3,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'User-Agent', operation: 'set', value: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip' },
          ],
        },
        condition: {
          urlFilter: 'c=ANDROID_VR',
          requestDomains: ['googlevideo.com'],
          resourceTypes: ['xmlhttprequest', 'other', 'media'],
        },
      },
    ];
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008],
      addRules: rules,
    });
  } catch (e) {
    console.warn('[MediaGrab] DNR rules setup error:', e);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  setupExtension();
});

chrome.runtime.onStartup.addListener(() => {
  setupExtension();
});

setupExtension();

// ---- Context Menu Click Handler ----
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !tab || !tab.id) return;
  chrome.tabs.sendMessage(tab.id, {
    type: 'CONTEXT_MENU_DOWNLOAD',
    info: {
      mediaType: info.mediaType || '',
      srcUrl: info.srcUrl || '',
      linkUrl: info.linkUrl || '',
      pageUrl: info.pageUrl || tab.url || '',
    },
  }).catch((err) => {
    console.warn('[MediaGrab] Failed to send context menu message to tab:', err);
  });
});

// ---- Passive webRequest observer for X video fallback ----
if (chrome.webRequest && chrome.webRequest.onBeforeRequest) {
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId < 0) return;
      const url = details.url;
      if (url.includes('.mp4')) {
        let list = tabXVideoUrls.get(details.tabId);
        if (!list) {
          list = [];
          tabXVideoUrls.set(details.tabId, list);
        }
        if (!list.includes(url)) {
          list.unshift(url);
          if (list.length > 20) list.pop();
        }
      }
    },
    { urls: ['*://video.twimg.com/*'] }
  );
}

chrome.tabs.onRemoved.addListener((tabId) => {
  tabXVideoUrls.delete(tabId);
});

// ---- Bilibili Resolver ----
const BILIBILI_QN_LABELS = {
  127: '8K 超高清',
  126: '杜比视界',
  125: 'HDR 真彩',
  120: '4K 超清',
  116: '1080P 60帧',
  112: '1080P+ 高码率',
  80: '1080P 高清',
  74: '720P 60帧',
  64: '720P 高清',
  32: '480P 清晰',
  16: '360P 流畅',
};

async function resolveBilibili({ bvid, aid, cid, ep_id, title, pic, pagePlayinfo, signal }) {
  let finalTitle = title || 'bilibili_video';
  let finalPic = pic || '';
  let finalCid = cid || '';
  let finalBvid = bvid || '';
  let finalAid = aid || '';

  // Step 1: Ensure we have cid & metadata
  if (!finalCid && (finalBvid || finalAid)) {
    const q = finalBvid ? `bvid=${encodeURIComponent(finalBvid)}` : `aid=${encodeURIComponent(finalAid)}`;
    const viewRes = await fetch(`https://api.bilibili.com/x/web-interface/view?${q}`, {
      credentials: 'include',
      signal,
    });
    const viewJson = await viewRes.json();
    if (viewJson.code === 0 && viewJson.data) {
      finalCid = viewJson.data.cid;
      finalBvid = viewJson.data.bvid || finalBvid;
      finalAid = viewJson.data.aid || finalAid;
      finalTitle = viewJson.data.title || finalTitle;
      finalPic = viewJson.data.pic || finalPic;
    }
  }

  const baseName = sanitizeFilename(finalTitle);
  const items = [];

  // Step 2: Fetch direct muxed MP4 (single file with video + audio, works without login up to 720p/1080p)
  if (finalCid && (finalBvid || finalAid)) {
    try {
      const idParam = finalBvid ? `bvid=${encodeURIComponent(finalBvid)}` : `avid=${encodeURIComponent(finalAid)}`;
      const html5Url = `https://api.bilibili.com/x/player/playurl?${idParam}&cid=${finalCid}&qn=80&fnval=1&platform=html5&high_quality=1`;
      const playRes = await fetch(html5Url, { credentials: 'include', signal });
      const playJson = await playRes.json();
      if (playJson.code === 0 && playJson.data && Array.isArray(playJson.data.durl) && playJson.data.durl[0]) {
        const durl = playJson.data.durl[0];
        const qn = playJson.data.quality || 64;
        const qLabel = BILIBILI_QN_LABELS[qn] || `${qn}P`;
        items.push({
          id: `bili-mp4-${qn}`,
          kind: 'video',
          label: `${qLabel} MP4`,
          meta: '含音频 · 原生直下',
          badge: 'MP4',
          recommended: true,
          url: durl.url,
          size: durl.size || 0,
          filename: `${baseName}_${qLabel.replace(/\s+/g, '')}.mp4`,
          requiresMux: false,
        });
      }
    } catch (e) {
      console.warn('[MediaGrab] Bilibili html5 playurl failed:', e);
    }
  }

  // Step 3: Check DASH streams (from page __playinfo__ or API) for higher quality (1080P/4K) + Audio-only
  let dash = pagePlayinfo && pagePlayinfo.dash ? pagePlayinfo.dash : null;
  if (!dash && finalCid && (finalBvid || finalAid)) {
    try {
      const idParam = finalBvid ? `bvid=${encodeURIComponent(finalBvid)}` : `avid=${encodeURIComponent(finalAid)}`;
      const dashRes = await fetch(
        `https://api.bilibili.com/x/player/playurl?${idParam}&cid=${finalCid}&qn=120&fnval=16&fourk=1`,
        { credentials: 'include', signal }
      );
      const dashJson = await dashRes.json();
      if (dashJson.code === 0 && dashJson.data && dashJson.data.dash) {
        dash = dashJson.data.dash;
      }
    } catch (e) {
      console.warn('[MediaGrab] Bilibili DASH playurl failed:', e);
    }
  }

  if (dash && Array.isArray(dash.video) && dash.video.length > 0) {
    const bestAudio =
      Array.isArray(dash.audio) && dash.audio.length > 0
        ? [...dash.audio].sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0]
        : null;
    const audioUrl = bestAudio ? bestAudio.baseUrl || bestAudio.base_url : '';

    // Pick best AVC (H.264, codecid=7) per quality ID for universal MP4 playback
    const byQuality = new Map();
    for (const v of dash.video) {
      const url = v.baseUrl || v.base_url;
      if (!url) continue;
      const existing = byQuality.get(v.id);
      const isAvc = v.codecid === 7 || (v.codecs && v.codecs.startsWith('avc'));
      if (!existing || (isAvc && !existing.isAvc)) {
        byQuality.set(v.id, { ...v, url, isAvc });
      }
    }

    const sortedVideos = [...byQuality.values()].sort((a, b) => b.id - a.id);
    for (const v of sortedVideos.slice(0, 3)) {
      const qLabel = BILIBILI_QN_LABELS[v.id] || `${v.height || v.id}P`;
      if (audioUrl) {
        items.push({
          id: `bili-dash-mux-${v.id}`,
          kind: 'video',
          label: `${qLabel} MP4`,
          meta: '无损音视频合并',
          badge: 'HD',
          recommended: items.length === 0,
          videoUrl: v.url,
          audioUrl,
          filename: `${baseName}_${qLabel.replace(/\s+/g, '')}.mp4`,
          requiresMux: true,
        });
      }
    }

    if (audioUrl) {
      items.push({
        id: 'bili-audio',
        kind: 'audio',
        label: '仅音频 M4A',
        meta: '高码率音轨',
        badge: 'M4A',
        url: audioUrl,
        filename: `${baseName}.m4a`,
        requiresMux: false,
      });
    }
  }

  // Step 4: Cover image
  if (finalPic) {
    const coverUrl = finalPic.startsWith('//') ? `https:${finalPic}` : finalPic.replace(/^http:/, 'https:');
    const cleanCover = coverUrl.replace(/@[^/]+$/, '');
    const ext = (cleanCover.match(/\.(jpg|jpeg|png|webp)$/i) || ['', 'jpg'])[1].toLowerCase();
    items.push({
      id: 'bili-cover',
      kind: 'image',
      label: '视频封面原图',
      meta: '原始分辨率',
      badge: ext.toUpperCase(),
      url: cleanCover,
      filename: `${baseName}_cover.${ext}`,
      requiresMux: false,
    });
  }

  if (items.length === 0) {
    throw new Error('未能解析该 Bilibili 视频的媒体地址（可能需要登录或为付费/番剧受限内容）');
  }

  return {
    platform: 'bilibili',
    title: finalTitle,
    items,
  };
}

// ---- YouTube Resolver ----
async function fetchYouTubePlayer(videoId, clientConfig, signal) {
  const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    credentials: 'omit',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      context: { client: clientConfig },
      videoId,
      contentCheckOk: true,
      racyCheckOk: true,
    }),
  });
  if (!res.ok) return null;
  return res.json();
}

function youtubeStreamSize(fmt) {
  const fromField = Number(fmt && fmt.contentLength) || 0;
  if (fromField > 0) return fromField;
  const url = fmt && fmt.url;
  if (!url) return 0;
  const m = url.match(/[?&]clen=(\d+)/);
  return m ? Number(m[1]) : 0;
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

function prepareYouTubeProbeUrl(url) {
  const stripped = stripQueryParams(url, ['range', 'rn', 'rbuf', 'alr', 'keepalive']);
  const sep = stripped.includes('?') ? (stripped.endsWith('?') ? '' : '&') : '?';
  return `${stripped}${sep}keepalive=no&range=0-1023&rn=0`;
}

async function probeYouTubeStreamUrl(url, signal) {
  try {
    const res = await fetch(prepareYouTubeProbeUrl(url), { credentials: 'omit', signal });
    if (!(res.status === 200 || res.status === 206)) return false;
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength > 8;
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    return false;
  }
}

async function resolveYouTube({ videoId, fallbackTitle, fallbackStreamingData, signal }) {
  if (!videoId) throw new Error('未能识别 YouTube 视频 ID');

  let playerData = null;
  const clients = [
    {
      clientName: 'VISIONOS',
      clientVersion: '1.02',
      deviceMake: 'Apple',
      deviceModel: 'RealityDevice17,1',
      osName: 'visionOS',
      osVersion: '26.5.23O471',
      hl: 'zh-CN',
      gl: 'US',
    },
    { clientName: 'IOS', clientVersion: '20.10.4', deviceMake: 'Apple', deviceModel: 'iPhone16,2', hl: 'zh-CN', gl: 'US' },
    { clientName: 'ANDROID', clientVersion: '20.10.38', androidSdkVersion: 30, hl: 'zh-CN', gl: 'US' },
  ];

  for (const client of clients) {
    if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      const data = await fetchYouTubePlayer(videoId, client, signal);
      if (!data || !data.playabilityStatus || data.playabilityStatus.status !== 'OK' || !data.streamingData) {
        continue;
      }
      const sd = data.streamingData;
      const sampleStream =
        (sd.adaptiveFormats || []).find((f) => f.url && f.mimeType && f.mimeType.startsWith('video/mp4')) ||
        (sd.formats || []).find((f) => f.url);
      if (!sampleStream || !sampleStream.url) continue;

      // Live-probe 1KB to guarantee this client does NOT 403 on the user's network/IP!
      const ok = await probeYouTubeStreamUrl(sampleStream.url, signal);
      if (ok) {
        playerData = data;
        break;
      }
      console.warn('[MediaGrab] YT client stream returned 403 on probe, trying next:', client.clientName);
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      console.warn('[MediaGrab] YT client failed:', client.clientName, e);
    }
  }

  const title = (playerData && playerData.videoDetails && playerData.videoDetails.title) || fallbackTitle || `youtube_${videoId}`;
  const streamingData = (playerData && playerData.streamingData) || fallbackStreamingData;
  const baseName = sanitizeFilename(title);
  const items = [];

  if (streamingData) {
    const formats = (streamingData.formats || []).filter((f) => f.url);
    const adaptive = (streamingData.adaptiveFormats || []).filter((f) => f.url);

    // Best M4A audio (mp4a) for muxing and audio-only download
    const m4aAudios = adaptive
      .filter((f) => f.mimeType && f.mimeType.startsWith('audio/mp4'))
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    const bestAudio = m4aAudios[0] || null;

    // Best H.264 / MP4 adaptive video streams (deduplicated by height)
    const mp4Videos = adaptive
      .filter((f) => f.mimeType && f.mimeType.startsWith('video/mp4') && (f.mimeType.includes('avc1') || f.mimeType.includes('av01')))
      .sort((a, b) => {
        const hDiff = (b.height || 0) - (a.height || 0);
        if (hDiff !== 0) return hDiff;
        const aAvc = a.mimeType.includes('avc1') ? 1 : 0;
        const bAvc = b.mimeType.includes('avc1') ? 1 : 0;
        if (aAvc !== bAvc) return bAvc - aAvc;
        return (b.bitrate || 0) - (a.bitrate || 0);
      });

    const seenHeights = new Set();
    const topVideos = [];
    for (const v of mp4Videos) {
      const h = v.height || 0;
      if (seenHeights.has(h)) continue;
      if (h < 480 && topVideos.length > 0) continue;
      seenHeights.add(h);
      topVideos.push(v);
      if (topVideos.length >= 3) break;
    }

    // 1. High-res merged MP4 (Video + Audio)
    if (bestAudio) {
      for (let i = 0; i < topVideos.length; i++) {
        const v = topVideos[i];
        const qLabel = v.qualityLabel || `${v.height}p`;
        const videoSize = youtubeStreamSize(v);
        const audioSize = youtubeStreamSize(bestAudio);
        items.push({
          id: `yt-mux-${v.itag}`,
          kind: 'video',
          label: `${qLabel} MP4`,
          meta: '无损音视频合并',
          badge: qLabel.toUpperCase(),
          recommended: i === 0,
          videoUrl: v.url,
          audioUrl: bestAudio.url,
          videoSize,
          audioSize,
          size: videoSize + audioSize,
          filename: `${baseName}_${qLabel}.mp4`,
          requiresMux: true,
        });
      }
    }

    // 2. Direct progressive muxed MP4 (instant download, e.g., 360p)
    const bestProg = formats
      .filter((f) => f.mimeType && f.mimeType.includes('video/mp4'))
      .sort((a, b) => (b.height || 0) - (a.height || 0))[0];
    if (bestProg) {
      const qLabel = bestProg.qualityLabel || `${bestProg.height || 360}p`;
      items.push({
        id: `yt-direct-${bestProg.itag}`,
        kind: 'video',
        label: `${qLabel} MP4`,
        meta: '原生快速直下',
        badge: 'MP4',
        recommended: items.length === 0,
        url: bestProg.url,
        size: youtubeStreamSize(bestProg),
        filename: `${baseName}_${qLabel}.mp4`,
        requiresMux: false,
        useRangeFetch: true,
        mime: 'video/mp4',
      });
    }

    // 3. Audio-only M4A
    if (bestAudio) {
      items.push({
        id: `yt-audio-${bestAudio.itag}`,
        kind: 'audio',
        label: '仅音频 M4A',
        meta: '原声提取',
        badge: 'M4A',
        url: bestAudio.url,
        size: youtubeStreamSize(bestAudio),
        filename: `${baseName}.m4a`,
        requiresMux: false,
        useRangeFetch: true,
        mime: 'audio/mp4',
      });
    }
  }

  // 4. Thumbnail cover
  items.push({
    id: 'yt-thumb',
    kind: 'image',
    label: '视频封面原图',
    meta: 'HD 缩略图',
    badge: 'JPG',
    url: `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
    filename: `${baseName}_cover.jpg`,
    requiresMux: false,
  });

  return {
    platform: 'youtube',
    title,
    items,
  };
}

// ---- X / Twitter Resolver ----
function computeSyndicationToken(tweetId) {
  return ((Number(tweetId) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

function parseResolutionFromTwimgUrl(url) {
  const m = url.match(/\/(\d{2,4})x(\d{2,4})\//);
  if (m) return `${m[1]}x${m[2]}`;
  return '';
}

async function resolveX({ tweetId, cachedTweet, directVideoSrc, posterUrl, tabId, signal }) {
  let title = tweetId ? `X_${tweetId}` : 'X_media';
  const items = [];
  const seenUrls = new Set();

  function addVideoVariants(variants, prefix, isGif = false) {
    const sorted = [...variants]
      .filter((v) => v && v.url && (v.contentType === 'video/mp4' || v.content_type === 'video/mp4' || v.url.includes('.mp4')))
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

    for (let i = 0; i < sorted.length; i++) {
      const v = sorted[i];
      if (seenUrls.has(v.url)) continue;
      seenUrls.add(v.url);
      const res = parseResolutionFromTwimgUrl(v.url);
      const heightMatch = res.match(/x(\d+)$/);
      const badge = isGif ? 'GIF' : heightMatch ? `${heightMatch[1]}P` : 'MP4';
      const kbps = v.bitrate ? `${Math.round(v.bitrate / 1000)} kbps` : '';
      const label = isGif
        ? 'GIF 动图 MP4'
        : res
        ? `${res} MP4`
        : `视频 MP4 #${i + 1}`;
      items.push({
        id: `x-vid-${items.length}`,
        kind: 'video',
        label,
        meta: kbps || '原生直下',
        badge,
        recommended: items.length === 0,
        url: v.url,
        filename: `${sanitizeFilename(prefix)}${res ? '_' + res : ''}.mp4`,
        requiresMux: false,
      });
    }
  }

  function addPhotoItem(url, prefix, labelText) {
    if (!url) return;
    const origUrl = url.includes('name=')
      ? url.replace(/name=\w+/, 'name=orig')
      : url.includes('?')
      ? `${url}&name=orig`
      : `${url}?format=jpg&name=orig`;
    if (seenUrls.has(origUrl)) return;
    seenUrls.add(origUrl);
    items.push({
      id: `x-img-${items.length}`,
      kind: 'image',
      label: labelText || `原图 #${items.length + 1}`,
      meta: '最高分辨率',
      badge: 'ORIG',
      url: origUrl,
      filename: `${sanitizeFilename(prefix)}_${items.length + 1}.jpg`,
      requiresMux: false,
    });
  }

  // 1. Direct video src (e.g. X GIF <video src="https://video.twimg.com/tweet_video/...">)
  if (directVideoSrc && !directVideoSrc.startsWith('blob:')) {
    addVideoVariants(
      [{ url: directVideoSrc, bitrate: 0, contentType: 'video/mp4' }],
      title,
      directVideoSrc.includes('tweet_video')
    );
  }

  // 2. GraphQL intercepted cache from main-world-hook.js (works for logged-in / protected tweets!)
  if (cachedTweet && Array.isArray(cachedTweet.media)) {
    if (cachedTweet.text) title = cachedTweet.text;
    for (const m of cachedTweet.media) {
      if (m.variants && m.variants.length > 0) {
        addVideoVariants(m.variants, title, m.type === 'animated_gif');
      } else if (m.mediaUrl) {
        addPhotoItem(m.mediaUrl, title);
      }
    }
  }

  // 3. FxTwitter API (fast, reliable, supports 1080p/720p/360p MP4 variants & quoted tweets!)
  if (items.length === 0 && tweetId) {
    try {
      const res = await fetch(`https://api.fxtwitter.com/i/status/${encodeURIComponent(tweetId)}`, { signal });
      if (res.ok) {
        const data = await res.json();
        const tw = data && data.tweet;
        if (tw) {
          if (tw.text) title = tw.text.replace(/https?:\/\/t\.co\/\S+/g, '').trim().slice(0, 80) || title;
          const collectFromTweet = (t) => {
            if (!t || !t.media) return;
            const vids = Array.isArray(t.media.videos) ? t.media.videos : [];
            for (const v of vids) {
              const isGif = v.type === 'gif';
              if (Array.isArray(v.variants) && v.variants.length > 0) {
                addVideoVariants(v.variants, title, isGif);
              } else if (v.url) {
                addVideoVariants([{ url: v.url, bitrate: 0, contentType: 'video/mp4' }], title, isGif);
              }
              if (v.thumbnail_url) {
                addPhotoItem(v.thumbnail_url, title, '视频封面原图');
              }
            }
            const photos = Array.isArray(t.media.photos) ? t.media.photos : [];
            for (const p of photos) {
              if (p.url) addPhotoItem(p.url, title);
            }
          };
          collectFromTweet(tw);
          // If main tweet had no media, check quoted tweet!
          if (items.length === 0 && tw.quote) {
            if (tw.quote.text) title = tw.quote.text.replace(/https?:\/\/t\.co\/\S+/g, '').trim().slice(0, 80) || title;
            collectFromTweet(tw.quote);
          }
        }
      }
    } catch (e) {
      console.warn('[MediaGrab] FxTwitter API failed:', e);
    }
  }

  // 4. Fallback: X Syndication API
  if (items.length === 0 && tweetId) {
    try {
      const token = computeSyndicationToken(tweetId);
      const res = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&lang=en&token=${token}`, { signal });
      if (res.ok) {
        const data = await res.json();
        if (data.text) title = data.text.replace(/https?:\/\/t\.co\/\S+/g, '').trim().slice(0, 80) || title;
        const details = data.mediaDetails || [];
        for (const m of details) {
          if (m.video_info && Array.isArray(m.video_info.variants)) {
            addVideoVariants(m.video_info.variants, title, m.type === 'animated_gif');
          } else if (m.media_url_https) {
            addPhotoItem(m.media_url_https, title);
          }
        }
        if (items.length === 0 && data.video && Array.isArray(data.video.variants)) {
          addVideoVariants(
            data.video.variants.map((v) => ({ url: v.src, contentType: v.type, bitrate: 0 })),
            title
          );
        }
      }
    } catch (e) {
      console.warn('[MediaGrab] X syndication fallback failed:', e);
    }
  }

  // 5. Fallback: webRequest observed video.twimg.com MP4 URLs in this tab
  if (items.length === 0 && tabId && tabXVideoUrls.has(tabId)) {
    const observed = tabXVideoUrls.get(tabId);
    addVideoVariants(
      observed.map((u) => ({ url: u, contentType: 'video/mp4', bitrate: 0 })),
      title
    );
  }

  if (items.length === 0) {
    throw new Error('未能获取到该推文的视频地址，请刷新页面或点开推文详情后再右键尝试');
  }

  return {
    platform: 'x',
    title,
    items,
  };
}

// ---- Download & History ----
async function recordDownloadHistory(entry) {
  try {
    const { recentDownloads = [] } = await chrome.storage.local.get('recentDownloads');
    recentDownloads.unshift({
      ...entry,
      timestamp: Date.now(),
    });
    if (recentDownloads.length > 20) recentDownloads.length = 20;
    await chrome.storage.local.set({ recentDownloads });
  } catch (_) {}
}

async function startDownload({ url, filename, platform, title }) {
  const safeName = filename ? filename.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') : 'media';
  const downloadId = await chrome.downloads.download({
    url,
    filename: `MediaGrab/${safeName}`,
    conflictAction: 'uniquify',
    saveAs: false,
  });
  await recordDownloadHistory({
    downloadId,
    filename: safeName,
    platform: platform || 'web',
    title: title || safeName,
  });
  return { downloadId, filename: safeName };
}

// ---- Offscreen Document Manager (CORS-free downloads & fMP4 muxing) ----
let offscreenCreating = null;

async function pingOffscreen() {
  try {
    const res = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'PING' });
    return !!(res && res.ok);
  } catch (_) {
    return false;
  }
}

async function ensureOffscreen() {
  if (await pingOffscreen()) return;

  const url = chrome.runtime.getURL('offscreen/offscreen.html');
  if (chrome.runtime.getContexts) {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [url],
    });
    if (existing.length === 0) {
      if (!offscreenCreating) {
        offscreenCreating = chrome.offscreen
          .createDocument({
            url,
            reasons: ['BLOBS'],
            justification: 'Download and mux media streams into playable MP4 files without page CORS issues',
          })
          .finally(() => {
            offscreenCreating = null;
          });
      }
      await offscreenCreating;
    }
  } else if (!offscreenCreating) {
    offscreenCreating = chrome.offscreen
      .createDocument({
        url,
        reasons: ['BLOBS'],
        justification: 'Download and mux media streams into playable MP4 files without page CORS issues',
      })
      .finally(() => {
        offscreenCreating = null;
      });
    await offscreenCreating;
  } else {
    await offscreenCreating;
  }

  for (let i = 0; i < 25; i++) {
    if (await pingOffscreen()) return;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('下载组件启动失败，请重试');
}

// ---- Message Router ----
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  if (msg.target === 'offscreen') return false;

  // Messages emitted by offscreen.js -> forward to originating tab
  if (msg.type === 'OFFSCREEN_PROGRESS' && msg.payload && msg.payload.tabId) {
    chrome.tabs.sendMessage(msg.payload.tabId, {
      type: 'DOWNLOAD_PROGRESS',
      payload: msg.payload,
    }).catch(() => {});
    return false;
  }
  if (msg.type === 'OFFSCREEN_COMPLETE' && msg.payload) {
    const { taskId, tabId, blobUrl, filename, platform, title } = msg.payload;
    startDownload({ url: blobUrl, filename, platform, title })
      .then((res) => {
        if (tabId) {
          chrome.tabs.sendMessage(tabId, {
            type: 'DOWNLOAD_DONE',
            payload: { taskId, filename: res.filename },
          }).catch(() => {});
        }
      })
      .catch((err) => {
        if (tabId) {
          chrome.tabs.sendMessage(tabId, {
            type: 'DOWNLOAD_ERROR',
            payload: { taskId, error: err && err.message ? err.message : String(err) },
          }).catch(() => {});
        }
      });
    return false;
  }
  if (msg.type === 'OFFSCREEN_ERROR' && msg.payload && msg.payload.tabId) {
    chrome.tabs.sendMessage(msg.payload.tabId, {
      type: 'DOWNLOAD_ERROR',
      payload: msg.payload,
    }).catch(() => {});
    return false;
  }

  const runWithAbort = async (taskId, fn) => {
    const controller = new AbortController();
    if (taskId) resolveControllers.set(taskId, controller);
    try {
      return await fn(controller.signal);
    } finally {
      if (taskId) resolveControllers.delete(taskId);
    }
  };

  const handle = async () => {
    switch (msg.type) {
      case 'RESOLVE_BILIBILI':
        return runWithAbort(msg.payload && msg.payload.taskId, (signal) =>
          resolveBilibili({ ...(msg.payload || {}), signal })
        );
      case 'RESOLVE_YOUTUBE':
        return runWithAbort(msg.payload && msg.payload.taskId, (signal) =>
          resolveYouTube({ ...(msg.payload || {}), signal })
        );
      case 'RESOLVE_X':
        return runWithAbort(msg.payload && msg.payload.taskId, (signal) =>
          resolveX({ ...(msg.payload || {}), tabId: sender.tab ? sender.tab.id : null, signal })
        );
      case 'CANCEL_RESOLVE': {
        const tid = msg.payload && msg.payload.taskId;
        const ctrl = tid && resolveControllers.get(tid);
        if (ctrl) {
          ctrl.abort();
          resolveControllers.delete(tid);
        }
        return { cancelled: true };
      }
      case 'START_DOWNLOAD':
        return startDownload(msg.payload || {});
      case 'START_OFFSCREEN_DOWNLOAD': {
        await ensureOffscreen();
        const taskId = msg.payload.taskId || `job_${Date.now()}`;
        const accepted = await chrome.runtime.sendMessage({
          target: 'offscreen',
          type: 'RUN_DOWNLOAD_JOB',
          job: {
            taskId,
            tabId: sender.tab ? sender.tab.id : null,
            item: msg.payload.item,
            platform: msg.payload.platform,
            title: msg.payload.title,
          },
        });
        if (!accepted || !accepted.ok) {
          throw new Error('无法开始下载，请重试');
        }
        return { taskId };
      }
      case 'CANCEL_OFFSCREEN_DOWNLOAD': {
        chrome.runtime.sendMessage({
          target: 'offscreen',
          type: 'CANCEL_DOWNLOAD_JOB',
          taskId: msg.payload && msg.payload.taskId,
        }).catch(() => {});
        return { ok: true };
      }
      case 'RECORD_MUX_DOWNLOAD':
        await recordDownloadHistory(msg.payload || {});
        return { ok: true };
      default:
        return { error: 'Unknown message type' };
    }
  };

  handle()
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));

  return true; // keep channel open for async response
});
