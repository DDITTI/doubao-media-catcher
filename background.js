// 邦布游侠豆包抓取器 - background service worker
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

function titleRank(src) {
  return src === 'dom' ? 3 : src === 'json' ? 2 : src === 'prompt' ? 1 : 0;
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

      // 标题：优先级 dom(关联到具体消息) > json(接口字段) > prompt(抓取时的最新提问)
      const r = titleRank(it.titleSrc);
      const ro = titleRank(old.titleSrc);
      if (it.title && (!old.title || r >= ro)) {
        old.title = it.title;
        old.titleSrc = it.titleSrc || '';
      }
      if (it.conv && (!old.conv || r >= ro)) old.conv = it.conv;
      // 接口里带真实创建时间时，以它为准（用于时间排序）
      if (it.dataTs && it.ts) old.ts = it.ts;
      if (it.domOrder != null && old.domOrder == null) old.domOrder = it.domOrder;
    } else {
      const fresh = Object.assign({}, it);
      if (!fresh.ts) fresh.ts = Date.now();
      map.set(it.url, fresh);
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

async function parseVideoPayload(payload, hint) {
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

  const item = {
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
    // 时间取首次发现 fallback_api 的时刻（对话发生时刻），而不是无水印地址解析完成的时刻，
    // 否则多个视频异步解析完成顺序不同，按时间排序会乱
    ts: (hint && hint.ts) || (hint && hint.seenAt) || Date.now(),
  };
  if (hint && hint.dataTs) item.dataTs = true;
  if (hint && hint.title) { item.title = hint.title; item.titleSrc = hint.titleSrc || 'json'; }
  if (hint && hint.conv) item.conv = hint.conv;
  if (hint && hint.seenAt) item.seenAt = hint.seenAt;
  return item;
}

async function resolveVideo(fallbackApi, hint) {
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
    const item = await parseVideoPayload(payload, hint || { seenAt: Date.now() });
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
// 2. 接收页面 hook 传来的数据（以及悬浮窗的打开弹窗请求）
// ============================================================
const POPUP_PAGE_URL = chrome.runtime.getURL('popup.html');

// 悬浮窗点击 → 打开插件弹窗：
//   1) 优先打开扩展工具栏弹窗（Chromium 127+ 允许扩展内调用 chrome.action.openPopup）
//   2) 已经开着独立弹窗窗口就聚焦它
//   3) 都不行就开一个 440×672 的独立小窗展示弹窗页面（贴着豆包窗口右上角弹出）
async function openCatcherPopup(sender) {
  try {
    if (chrome.action && typeof chrome.action.openPopup === 'function') {
      await chrome.action.openPopup();
      return { ok: true, via: 'action' };
    }
  } catch (e) {
    // 没有用户手势 / 浏览器不支持时走下面的兜底
  }
  try {
    const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['popup'] });
    for (const w of wins) {
      const hit = (w.tabs || []).some((t) => (t.url || '').startsWith(POPUP_PAGE_URL));
      if (hit) {
        await chrome.windows.update(w.id, { focused: true });
        return { ok: true, via: 'focus' };
      }
    }
  } catch (e) {
    // ignore
  }
  try {
    const opts = { url: POPUP_PAGE_URL, type: 'popup', width: 440, height: 672, focused: true };
    try {
      const tab = sender && sender.tab;
      if (tab && tab.windowId != null) {
        const w = await chrome.windows.get(tab.windowId);
        if (w && typeof w.left === 'number' && typeof w.top === 'number') {
          opts.left = Math.max(0, w.left + w.width - 456);
          opts.top = Math.max(0, w.top + 64);
        }
      }
    } catch (e) {
      // 定位失败就让浏览器自己决定位置
    }
    await chrome.windows.create(opts);
    return { ok: true, via: 'window' };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'db-open-popup') {
    openCatcherPopup(sender).then((r) => {
      try { sendResponse(r); } catch (e) {}
    });
    return true;
  }
  if (!msg || msg.type !== 'media') return;
  const pageUrl = sender && sender.tab ? sender.tab.url || '' : '';
  const now = Date.now();

  // 页面 hook 附带的对话上下文（标题 / 会话标题 / 创建时间）
  const ctxOf = (it) => {
    const o = {};
    if (it && typeof it === 'object') {
      if (it.title) { o.title = it.title; o.titleSrc = it.titleSrc || 'prompt'; }
      if (it.conv) o.conv = it.conv;
      if (it.ts) { o.ts = it.ts; o.dataTs = !!it.dataTs; }
      if (it.domOrder != null) o.domOrder = it.domOrder;
    }
    return o;
  };

  // 无水印原图（image_ori_raw / image_pre_watermark）
  if (Array.isArray(msg.unwatermarked)) {
    for (const raw of msg.unwatermarked) {
      const it = typeof raw === 'string' ? { url: raw } : raw;
      const url = it && it.url;
      if (!url || !/^https?:\/\//i.test(url)) continue;
      push(Object.assign({
        url,
        type: 'image',
        size: 0,
        ext: extFromUrl(url),
        mime: '',
        width: it.width || 0,
        height: it.height || 0,
        initiator: pageUrl,
        from: 'json',
        unwatermarked: true,
        ts: now,
      }, ctxOf(it)));
    }
  }

  // 明确带水印的版本（image_dld_watermark），标记后默认不展示
  if (Array.isArray(msg.watermarked)) {
    for (const raw of msg.watermarked) {
      const it = typeof raw === 'string' ? { url: raw } : raw;
      const url = it && it.url;
      if (!url || !/^https?:\/\//i.test(url)) continue;
      push(Object.assign({
        url,
        type: 'image',
        size: 0,
        ext: extFromUrl(url),
        mime: '',
        initiator: pageUrl,
        from: 'json',
        watermarked: true,
        ts: now,
      }, ctxOf(it)));
    }
  }

  // 普通媒体 URL（正则兜底 / DOM 扫描）
  if (Array.isArray(msg.urls)) {
    for (const raw of msg.urls) {
      const it = typeof raw === 'string' ? { url: raw } : raw;
      const url = it && it.url;
      if (!url || !/^https?:\/\//i.test(url)) continue;
      const ext = extFromUrl(url);
      const type = typeFromExt(ext);
      if (!type) continue;
      if (ext === 'svg' || ext === 'ico') continue;
      push(Object.assign({
        url,
        type,
        size: 0,
        ext,
        mime: '',
        initiator: pageUrl,
        from: 'hook',
        ts: now,
      }, ctxOf(it)));
    }
  }

  // 视频 fallback_api → 换无水印源（用发现时刻作为视频时间，标题优先取接口里的 prompt）
  if (Array.isArray(msg.fallbackApis)) {
    for (const raw of msg.fallbackApis) {
      const it = typeof raw === 'string' ? { api: raw } : raw;
      const api = it && it.api;
      if (!api) continue;
      const hint = Object.assign(ctxOf(it), { seenAt: now });
      resolveVideo(api, hint).then((item) => { if (item) push(item); }).catch(() => {});
    }
  }

  sendResponse({ ok: true });
  return true;
});
