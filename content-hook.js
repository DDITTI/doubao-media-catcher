// 运行在页面主环境(MAIN world)：hook fetch / XHR，从接口数据和页面脚本里提取
//   1) 普通媒体 URL（兜底正则）
//   2) image_ori_raw / image_pre_watermark（无水印原图）
//   3) image_dld_watermark（带水印版，标记出来以便隐藏）
//   4) fallback_api（视频接口地址，交给 background 换无水印视频源）
// 同时读取页面 DOM 里的对话上下文（会话标题 + 触发该媒体的用户提问），作为媒体标题
// 通过 window.postMessage 交给 content-bridge.js 转发给 background
(function () {
  'use strict';

  var MEDIA_RE = /https?:\/\/[^\s"'<>\\]+?\.(?:webp|png|jpe?g|gif|bmp|avif|mp4|webm|mov|m4v|m3u8)(?:\?[^\s"'<>\\]*)?/gi;

  // url -> 已上报的标题可信度（0 无 / 1 当时提问 / 2 接口字段 / 3 DOM 关联）
  var seenUrls = new Map();
  var seenUnwm = new Map();
  var seenWm = new Map();
  var seenFallback = new Map();

  function post(payload) {
    payload.__dbMedia = true;
    try { window.postMessage(payload, '*'); } catch (e) {}
  }

  function rankOf(src) {
    return src === 'dom' ? 3 : src === 'json' ? 2 : src === 'prompt' ? 1 : 0;
  }

  // 同一 URL 只在标题可信度提升时重复上报，让 background 可以补全 / 纠正标题
  function shouldPost(map, key, rank) {
    var prev = map.get(key);
    if (prev !== undefined && prev >= rank) return false;
    map.set(key, rank);
    if (map.size > 5000) map.clear();
    return true;
  }

  function cleanText(s, max) {
    s = String(s == null ? '' : s)
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (max && s.length > max) s = s.slice(0, max - 1) + '…';
    return s;
  }

  function ctxFields(c) {
    if (!c) return {};
    var o = {};
    if (c.title) { o.title = c.title; o.titleSrc = c.titleSrc || 'prompt'; }
    if (c.conv) o.conv = c.conv;
    if (c.ts) { o.ts = c.ts; o.dataTs = true; }
    return o;
  }

  function reportUrls(urls, baseCtx) {
    var fresh = [];
    for (var i = 0; i < urls.length; i++) {
      var raw = urls[i];
      var url = typeof raw === 'string' ? raw : (raw && raw.url);
      if (!url) continue;
      var clean = String(url).replace(/[),;]+$/, '');
      if (!clean) continue;
      var ctx = typeof raw === 'string' ? baseCtx : raw;
      var rank = rankOf(ctx && ctx.titleSrc);
      if (!shouldPost(seenUrls, clean, rank)) continue;
      var item = { url: clean };
      var cf = ctxFields(ctx);
      for (var k in cf) item[k] = cf[k];
      if (raw && typeof raw === 'object' && raw.domOrder != null) item.domOrder = raw.domOrder;
      fresh.push(item);
    }
    if (fresh.length) post({ urls: fresh });
  }

  function pushUnwatermarked(url, meta, kind, ctx) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    var rank = rankOf(ctx && ctx.titleSrc);
    if (!shouldPost(seenUnwm, url, rank)) return;
    var item = {
      url: url,
      width: (meta && typeof meta === 'object' && (meta.width || meta.w)) || 0,
      height: (meta && typeof meta === 'object' && (meta.height || meta.h)) || 0,
      kind: kind || 'origin'
    };
    var cf = ctxFields(ctx);
    for (var k in cf) item[k] = cf[k];
    post({ unwatermarked: [item] });
  }

  function pushWatermarked(url, ctx) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    var rank = rankOf(ctx && ctx.titleSrc);
    if (!shouldPost(seenWm, url, rank)) return;
    var item = { url: url };
    var cf = ctxFields(ctx);
    for (var k in cf) item[k] = cf[k];
    post({ watermarked: [item] });
  }

  function cleanApiUrl(s) {
    return String(s || '')
      .replace(/\\u0026/g, '&')
      .replace(/\\\//g, '/')
      .replace(/&amp;/g, '&')
      .trim();
  }

  function pushFallback(api, ctx) {
    api = cleanApiUrl(api);
    if (!/^https:\/\/[^\s"'<>]+\/video\/fplay\//.test(api)) return;
    var rank = rankOf(ctx && ctx.titleSrc);
    if (!shouldPost(seenFallback, api, rank)) return;
    var item = { api: api };
    var cf = ctxFields(ctx);
    for (var k in cf) item[k] = cf[k];
    post({ fallbackApis: [item] });
  }

  function urlOf(v) {
    if (!v) return '';
    if (typeof v === 'string') return /^https?:\/\//i.test(v) ? v : '';
    if (typeof v === 'object') {
      if (typeof v.url === 'string') return v.url;
      if (typeof v.uri === 'string') return v.uri;
    }
    return '';
  }

  // ============================================================
  // 对话上下文：会话标题 / 用户提问
  // ============================================================

  // 豆包网页版会话标题
  function convTitle() {
    try {
      var el = document.querySelector('[data-conversation-active="true"] span[class*="whitespace-nowrap"]:not([aria-hidden="true"])');
      var t = el && cleanText(el.textContent, 40);
      if (t) return t;
      var sels = ['[data-testid="conversation_title"]', '[class*="conversation-title"]', '[class*="conversationTitle"]'];
      for (var i = 0; i < sels.length; i++) {
        var n = document.querySelector(sels[i]);
        if (n) { t = cleanText(n.textContent, 40); if (t) return t; }
      }
      // document.title 兜底：去掉 "豆包" 字样
      var dt = cleanText(document.title, 60)
        .replace(/\s*[-–—|]\s*豆包.*$/, '')
        .replace(/^豆包\s*[-–—|]?\s*/, '');
      if (dt && dt !== '豆包' && dt.length >= 2) return dt;
    } catch (e) {}
    return '';
  }

  function messageRoots() {
    var nodes = document.querySelectorAll('[data-message-id]');
    if (nodes.length) return nodes;
    return document.querySelectorAll('[data-testid="send_message"], [data-testid="receive_message"]');
  }

  function isUserMsg(node) {
    try {
      if (!node || !node.classList) return false;
      if (node.classList.contains('justify-end')) return true;
      if (node.getAttribute && node.getAttribute('data-testid') === 'send_message') return true;
      if (node.closest && node.closest('[data-testid="send_message"]')) return true;
      if (node.querySelector && node.querySelector('.justify-end')) return true;
    } catch (e) {}
    return false;
  }

  function isAssistantMsg(node) {
    try {
      if (!node) return false;
      if (node.getAttribute && node.getAttribute('data-testid') === 'receive_message') return true;
      if (node.closest && node.closest('[data-reply-message="true"]')) return true;
      if (node.querySelector && node.querySelector('[data-reply-message="true"]')) return true;
    } catch (e) {}
    return false;
  }

  // 取消息文本：克隆后剔除按钮 / 图标 / 媒体等噪声
  function msgText(node) {
    try {
      var clone = node.cloneNode(true);
      var junk = clone.querySelectorAll('button, [role="button"], svg, img, video, canvas, script, style, [class*="icon"], [class*="toolbar"], [class*="toolBar"]');
      for (var i = 0; i < junk.length; i++) {
        if (junk[i].parentNode) junk[i].parentNode.removeChild(junk[i]);
      }
      return cleanText(clone.textContent, 80);
    } catch (e) {
      return '';
    }
  }

  // 扫描当前 DOM 里的消息列表，给每条 assistant 消息配对前面最近的用户提问
  function buildDomContext() {
    var nodes = messageRoots();
    var list = [];
    var last = '';
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var user = isUserMsg(n);
      var text = user ? msgText(n) : '';
      if (user && text) last = text;
      list.push({
        node: n,
        user: user,
        text: text,
        prompt: user ? text : last
      });
    }
    return { list: list, conv: convTitle(), lastUser: last };
  }

  function msgRootOf(el) {
    try {
      var n = el.closest && el.closest('[data-message-id], [data-testid="receive_message"], [data-testid="send_message"]');
      if (!n) return null;
      var root = n.closest && n.closest('[data-message-id]');
      return root || n;
    } catch (e) {
      return null;
    }
  }

  function promptForRoot(root, domCtx) {
    if (!root || !domCtx) return '';
    var list = domCtx.list;
    for (var i = 0; i < list.length; i++) {
      var node = list[i].node;
      if (node === root || (node.contains && node.contains(root)) || (root.contains && root.contains(node))) {
        return list[i].prompt || '';
      }
    }
    return '';
  }

  function lastUserPrompt() {
    var nodes = messageRoots();
    for (var i = nodes.length - 1; i >= 0; i--) {
      if (isUserMsg(nodes[i])) {
        var t = msgText(nodes[i]);
        if (t) return t;
      }
    }
    return '';
  }

  // 网络响应到达时的实时上下文（缓存 400ms，避免频繁扫 DOM）
  var liveCache = { t: 0, ctx: null };
  function liveCtx() {
    var now = Date.now();
    if (liveCache.ctx && now - liveCache.t < 400) return liveCache.ctx;
    var conv = convTitle();
    var prompt = lastUserPrompt();
    liveCache = {
      t: now,
      ctx: { title: prompt, titleSrc: 'prompt', conv: conv }
    };
    return liveCache.ctx;
  }

  // ============================================================
  // JSON 结构化解析
  // ============================================================
  var TS_KEYS = ['create_time', 'createTime', 'created_at', 'createdAt', 'create_at', 'createAt', 'gen_time', 'genTime', 'send_time', 'sendTime', 'message_time', 'messageTime'];
  var PROMPT_KEYS = ['prompt', 'user_prompt', 'userPrompt', 'question', 'query', 'input_text', 'inputText', 'text_prompt', 'gen_prompt'];
  var CONV_KEYS = ['conversation_title', 'conversationTitle', 'conv_title', 'convTitle', 'chat_title', 'session_title'];

  function normTs(v) {
    var n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d{10,13}$/.test(v.trim()) ? Number(v) : NaN);
    if (!isFinite(n)) return 0;
    if (n >= 1e9 && n < 1e10) return n * 1000;
    if (n >= 1e12 && n < 2e12) return n;
    return 0;
  }

  function hintOfObj(cur, base) {
    var out = null;
    for (var k in cur) {
      if (!Object.prototype.hasOwnProperty.call(cur, k)) continue;
      var v = cur[k];
      if (TS_KEYS.indexOf(k) >= 0) {
        var t = normTs(v);
        if (t) { out = out || {}; out.ts = t; out.dataTs = true; }
      } else if (PROMPT_KEYS.indexOf(k) >= 0 && typeof v === 'string') {
        var p = cleanText(v, 80);
        if (p && p.length >= 1) { out = out || {}; out.title = p; out.titleSrc = 'json'; }
      } else if (CONV_KEYS.indexOf(k) >= 0 && typeof v === 'string') {
        var c = cleanText(v, 40);
        if (c) { out = out || {}; out.conv = c; }
      }
    }
    if (!out) return base;
    var merged = {};
    var key;
    if (base) for (key in base) merged[key] = base[key];
    for (key in out) merged[key] = out[key];
    return merged;
  }

  // 递归遍历 JSON 对象，找结构化字段
  function tryStructured(text, baseCtx) {
    var root;
    try { root = JSON.parse(text); } catch (e) { return false; }
    var stack = [{ node: root, ctx: baseCtx || null }];
    var visited = 0;
    var KEY_ORI = 'image_ori_raw';
    var KEY_PRE = 'image_pre_watermark';
    var KEY_DLD = 'image_dld_watermark';

    while (stack.length) {
      var entry = stack.pop();
      var cur = entry.node;
      if (!cur || typeof cur !== 'object') continue;
      if (++visited > 80000) break;

      if (Array.isArray(cur)) {
        for (var i = 0; i < cur.length; i++) stack.push({ node: cur[i], ctx: entry.ctx });
        continue;
      }

      var ctx = hintOfObj(cur, entry.ctx);

      for (var k in cur) {
        if (!Object.prototype.hasOwnProperty.call(cur, k)) continue;
        var v = cur[k];

        if (k === KEY_ORI) {
          var u1 = urlOf(v);
          if (u1) pushUnwatermarked(u1, v, 'origin', ctx);
        } else if (k === KEY_PRE) {
          var u2 = urlOf(v);
          if (u2) pushUnwatermarked(u2, v, 'preview', ctx);
        } else if (k === KEY_DLD) {
          var u3 = urlOf(v);
          if (u3) pushWatermarked(u3, ctx);
        } else if (k === 'fallback_api' && typeof v === 'string') {
          pushFallback(v, ctx);
        }

        if (v && typeof v === 'object') {
          stack.push({ node: v, ctx: ctx });
        } else if (typeof v === 'string' && v.length > 60 && (v.charAt(0) === '{' || v.charAt(0) === '[')) {
          if (v.indexOf(KEY_ORI) >= 0 || v.indexOf(KEY_DLD) >= 0 || v.indexOf(KEY_PRE) >= 0 || v.indexOf('fallback_api') >= 0) {
            try { stack.push({ node: JSON.parse(v), ctx: ctx }); } catch (e2) {}
          }
        }
      }
    }
    return true;
  }

  function scanFallbackLoose(text, ctx) {
    var re = /["']?fallback_api["']?\s*[:=]\s*["']([^"']+)["']/g;
    var m;
    var n = 0;
    while ((m = re.exec(text)) !== null && n < 50) {
      pushFallback(m[1], ctx);
      n++;
    }
  }

  function scanText(text, baseCtx) {
    if (!text || typeof text !== 'string') return;
    if (text.length > 8000000) text = text.slice(0, 8000000);

    // 1) 结构化解析
    var needStructured =
      text.indexOf('image_ori_raw') >= 0 ||
      text.indexOf('fallback_api') >= 0 ||
      text.indexOf('image_dld_watermark') >= 0 ||
      text.indexOf('image_pre_watermark') >= 0;
    if (needStructured) {
      var ok = tryStructured(text, baseCtx);
      if (!ok && text.indexOf('fallback_api') >= 0) scanFallbackLoose(text, baseCtx);
    }

    // 2) 兜底正则提取
    var urls = new Set();
    var m;
    MEDIA_RE.lastIndex = 0;
    while ((m = MEDIA_RE.exec(text)) !== null) {
      urls.add(m[0]);
      if (urls.size > 500) break;
    }
    if (urls.size) reportUrls(Array.from(urls), baseCtx);
  }

  // ---- hook fetch ----
  var origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function () {
      var promise = origFetch.apply(this, arguments);
      try {
        promise.then(function (res) {
          try {
            var ct = (res.headers.get('content-type') || '').toLowerCase();
            if (ct.indexOf('json') >= 0 || ct.indexOf('text') >= 0 || ct.indexOf('javascript') >= 0) {
              res.clone().text().then(function (t) { scanText(t, liveCtx()); }).catch(function () {});
            }
          } catch (e) {}
        }).catch(function () {});
      } catch (e) {}
      return promise;
    };
  }

  // ---- hook XMLHttpRequest ----
  var origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function () {
    this.addEventListener('load', function () {
      try {
        var rt = this.responseType;
        if (rt === '' || rt === 'text') {
          scanText(this.responseText, liveCtx());
        } else if (rt === 'json' && this.response) {
          scanText(JSON.stringify(this.response), liveCtx());
        }
      } catch (e) {}
    });
    return origOpen.apply(this, arguments);
  };

  // ---- DOM / script 补扫 ----
  function scanDom() {
    try {
      var ctx = buildDomContext();
      var conv = ctx.conv || convTitle();
      var els = document.querySelectorAll('img, video, video source');
      var items = [];
      var order = 0;
      for (var i = 0; i < els.length; i++) {
        var el2 = els[i];
        var src = el2.currentSrc || el2.src || '';
        if (!src || !/^https?:/i.test(src)) continue;
        var root = msgRootOf(el2);
        var prompt = root ? promptForRoot(root, ctx) : '';
        items.push({
          url: src,
          title: prompt || '',
          titleSrc: prompt ? 'dom' : '',
          conv: root ? conv : '',
          domOrder: order++
        });
        if (items.length >= 300) break;
      }
      if (items.length) reportUrls(items, null);
    } catch (e) {}
    scanScripts();
  }

  var scannedScripts = typeof WeakSet === 'function' ? new WeakSet() : null;

  function scanScripts() {
    try {
      var scripts = document.querySelectorAll('script');
      for (var i = 0; i < scripts.length; i++) {
        var sc = scripts[i];
        if (scannedScripts && scannedScripts.has(sc)) continue;
        var args = sc.getAttribute && sc.getAttribute('data-fn-args');
        if (args && args.indexOf('fallback_api') >= 0) {
          if (scannedScripts) scannedScripts.add(sc);
          if (!tryStructured(args, { title: liveCtx().title, titleSrc: 'prompt', conv: liveCtx().conv })) scanFallbackLoose(args, liveCtx());
          continue;
        }
        var txt = sc.textContent || '';
        if (txt.length && txt.length < 3000000 && txt.indexOf('fallback_api') >= 0) {
          if (scannedScripts) scannedScripts.add(sc);
          scanFallbackLoose(txt, liveCtx());
        }
      }
    } catch (e) {}
  }

  setTimeout(scanDom, 1200);
  setTimeout(scanDom, 3500);
  setInterval(scanDom, 8000);
})();
