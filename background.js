// 邦布游戏豆包抓取器 - background service worker
// 负责：
//   1) webRequest 监听，识别图片 / 视频响应
//   2) 接收页面 hook 传来的无水印原图、带水印 URL、fallback_api
//   3) 调官方视频接口换无水印视频源，并对 qAAB 令牌做 AES 解密
//   4) 统一去重后存入 chrome.storage.local

importScripts('video-crypto.js');

const STORAGE_KEY = 'db_media_items';
const MAX_ITEMS = 800;

let buffer = [];
let flushTimer = null;

const VIDEO_EXTS = ['mp4', 'webm', 'mov', 'm4v', 'm3u8'];
const IMAGE_EXTS = ['webp', 'png', 'jpg', 'jpeg', 'gif', 'bmp', 'avif'];

function extFromUrl(url) {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/\.([a-zA-Z0-9]{2,5})$/);
    return m ? m[1].toLowerCase() : '';
  } catch (e) {
    return '';
  }
}

function typeFromMime(ct) {
  if (!ct) return '';
  ct = ct.toLowerCase();
  if (ct.startsWith('video/')) return 'video';
  if (ct.startsWith('image/')) return 'image';
  if (ct.includes('mpegurl')) return 'video';
  return '';
}

function isMediaExt(ext) {
  return VIDEO_EXTS.includes(ext) || IMAGE_EXTS.includes(ext);
}

function typeFromExt(ext) {
  if (VIDEO_EXTS.includes(ext)) return 'video';
  if (IMAGE_EXTS.includes(ext)) return 'image';
  return '';
}

function push(item) {
  if (!item || !item.url) return;
  buffer.push(item);
  if (!flushTimer) {
    flushTimer = setTimeout(flush, 400);
  }
}

async function flush() {
  flushTimer = null;
  const batch = buffer;
  buffer = [];
  if (!batch.length) return;

  let data;
  try {
    data = await chrome.storage.local.get(STORAGE_KEY);
  } catch (e) {
    return;
  }
  const arr = Array.isArray(data[STORAGE_KEY]) ? data[STORAGE_KEY] : [];
  const map = new Map(arr.map(i => [i.url, i]));

  for (const it of batch) {
    const old = map.get(it.url);
    if (old) {
      for (const k of ['type', 'size', 'ext', 'mime', 'initiator', 'width', 'height', 'definition']) {
        if (!old[k] && it[k]) old[k] = it[k];
      }
      if (it.unwatermarked === true) old.unwatermarked = true;
      if (it.unwatermarked === true) old.watermarked = false;
      else if (it.watermarked === true && old.unwatermarked !== true) old.watermarked = true;
      if (it.from === 'video-api') old.from = 'video-api';
    } else {
      map.set(it.url, it);
    }
  }

  let list = Array.from(map.values()).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  if (list.length > MAX_ITEMS) list = list.slice(0, MAX_ITEMS);

  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: list });
  } catch (e) {
    // ignore
  }
}

// ============================================================
// 无水印视频：把 fallback_api 改写为 logo_type=unwatermarked 再请求
// ============================================================
const inflightVideos = new Set();
const resolvedVideoKeys = new Set();

function videoApiKey(fallbackApi) {
  try {
    const u = new URL(fallbackApi);
    return (u.hostname + u.pathname).toLowerCase();
  } catch (e) {
    return fallbackApi;
  }
}

async function parseVideoPayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const videoInfo = payload.video_info || (payload.data && payload.data.video_info) || payload;
  const data = (videoInfo && videoInfo.data) || videoInfo || {};
  if (!data || typeof data !== 'object') return null;

  let candidates = data.video_list;
  if (candidates && !Array.isArray(candidates) && typeof candidates === 'object') {
    candidates = Object.values(candidates);
  }
  if (!Array.isArray(candidates)) candidates = [data];

  const num = (v) => {
    const n = parseFloat(v);
    return isNaN(n) ? 0 : n;
  };
  const entries = candidates.filter(
    (e) => e && typeof e === 'object' && typeof (e.main_url || e.play_url) === 'string'
  );
  if (!entries.length) return null;

  let best = entries[0];
  for (let i = 1; i < entries.length; i++) {
    const e = entries[i];
    const kb = num(e.vwidth || e.width) * num(e.vheight || e.height);
    const ka = num(best.vwidth || best.width) * num(best.vheight || best.height);
    if (kb > ka) { best = e; continue; }
    if (kb === ka && num(e.bitrate || e.real_bitrate) > num(best.bitrate || best.real_bitrate)) best = e;
  }

  const token = String(best.main_url || best.play_url).trim();
  const keySeed = String(data.key_seed || videoInfo.key_seed || payload.key_seed || '');
  let videoUrl = '';
  try {
    videoUrl = await DoubaoVideoCrypto.decodeMainUrl(token, keySeed);
  } catch (e) {
    videoUrl = '';
  }
  if (!videoUrl) return null;

  const width = num(best.vwidth || best.width || data.vwidth || data.width);
  const height = num(best.vheight || best.height || data.vheight || data.height);

  return {
    url: videoUrl,
    type: 'video',
    size: 0,
    ext: extFromUrl(videoUrl) || 'mp4',
    mime: 'video/mp4',
    width,
    height,
    definition: best.definition || data.definition || '',
    initiator: 'https://www.doubao.com/',
    from: 'video-api',
    unwatermarked: true,
    ts: Date.now(),
  };
}

async function resolveVideo(fallbackApi) {
  if (!fallbackApi || typeof fallbackApi !== 'string') return null;
  fallbackApi = fallbackApi
    .replace(/\\u0026/g, '&')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .trim();

  let u;
  try {
    u = new URL(fallbackApi);
  } catch (e) {
    return null;
  }

  const host = u.hostname.toLowerCase();
  const trusted = ['.snssdk.com', '.douyinvod.com', '.dola.com', '.byteintlapi.com'].some(
    (s) => host === s.slice(1) || host.endsWith(s)
  );
  if (u.protocol !== 'https:' || !trusted || !u.pathname.startsWith('/video/fplay/')) return null;

  const key = videoApiKey(fallbackApi);
  if (inflightVideos.has(key) || resolvedVideoKeys.has(key)) return null;
  inflightVideos.add(key);

  try {
    const params = [];
    u.searchParams.forEach((v, k) => {
      if (k !== 'codec_type' && k !== 'logo_type') params.push([k, v]);
    });
    params.push(['codec_type', '8']);
    params.push(['logo_type', 'unwatermarked']);
    const apiUrl =
      u.origin + u.pathname + '?' +
      params.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');

    const res = await fetch(apiUrl, { credentials: 'omit' });
    if (!res.ok) return null;
    const payload = await res.json();
    const item = await parseVideoPayload(payload);
    if (item) {
      resolvedVideoKeys.add(key);
      return item;
    }
    return null;
  } catch (e) {
    return null;
  } finally {
    inflightVideos.delete(key);
  }
}

// ============================================================
// 1. 网络请求监听
// ============================================================
chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const url = details.url || '';
    if (!/^https?:/i.test(url)) return;

    // 页面自身的视频播放接口请求 → 换无水印源
    if (/\/video\/fplay\//.test(url)) {
      resolveVideo(url).then((item) => { if (item) push(item); }).catch(() => {});
      return;
    }

    const headers = details.responseHeaders || [];
    let ct = '';
    let cl = '';
    for (const h of headers) {
      const name = (h.name || '').toLowerCase();
      if (name === 'content-type') ct = h.value || '';
      else if (name === 'content-length') cl = h.value || '';
    }
    ct = ct.toLowerCase();

    const ext = extFromUrl(url);
    const byExt = isMediaExt(ext);
    const byMime = !!typeFromMime(ct);

    if (!byExt && !byMime) return;
    if (ct.includes('svg') || ct.includes('icon') || /\.(svg|ico)(\?|$)/i.test(url)) return;
    if (!byExt && ct.includes('octet-stream')) return;

    const size = parseInt(cl, 10) || 0;
    if (size && size < 1500) return;

    const type = typeFromMime(ct) || typeFromExt(ext);
    if (!type) return;

    push({
      url,
      type,
      size,
      ext: ext || '',
      mime: ct.split(';')[0],
      initiator: [details.initiator, details.originUrl, details.documentUrl].filter(Boolean).join(' '),
      from: 'network',
      ts: Date.now(),
    });
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

// ============================================================
// 2. 接收页面 hook 传来的数据
// ============================================================
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'media') return;
  const pageUrl = sender && sender.tab ? sender.tab.url || '' : '';

  // 无水印原图（image_ori_raw / image_pre_watermark）
  if (Array.isArray(msg.unwatermarked)) {
    for (const it of msg.unwatermarked) {
      const url = typeof it === 'string' ? it : (it && it.url);
      if (!url || !/^https?:\/\//i.test(url)) continue;
      push({
        url,
        type: 'image',
        size: 0,
        ext: extFromUrl(url),
        mime: '',
        width: (it && it.width) || 0,
        height: (it && it.height) || 0,
        initiator: pageUrl,
        from: 'json',
        unwatermarked: true,
        ts: Date.now(),
      });
    }
  }

  // 明确带水印的版本（image_dld_watermark），标记后默认不展示
  if (Array.isArray(msg.watermarked)) {
    for (const url of msg.watermarked) {
      if (!url || !/^https?:\/\//i.test(url)) continue;
      push({
        url,
        type: 'image',
        size: 0,
        ext: extFromUrl(url),
        mime: '',
        initiator: pageUrl,
        from: 'json',
        watermarked: true,
        ts: Date.now(),
      });
    }
  }

  // 普通媒体 URL（正则兜底）
  if (Array.isArray(msg.urls)) {
    for (const url of msg.urls) {
      if (!/^https?:\/\//i.test(url)) continue;
      const ext = extFromUrl(url);
      const type = typeFromExt(ext);
      if (!type) continue;
      if (ext === 'svg' || ext === 'ico') continue;
      push({
        url,
        type,
        size: 0,
        ext,
        mime: '',
        initiator: pageUrl,
        from: 'hook',
        ts: Date.now(),
      });
    }
  }

  // 视频 fallback_api → 换无水印源
  if (Array.isArray(msg.fallbackApis)) {
    for (const api of msg.fallbackApis) {
      resolveVideo(api).then((item) => { if (item) push(item); }).catch(() => {});
    }
  }

  sendResponse({ ok: true });
  return true;
});
