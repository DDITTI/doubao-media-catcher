// 运行在页面主环境(MAIN world)：hook fetch / XHR，从接口数据和页面脚本里提取
//   1) 普通媒体 URL（兜底正则）
//   2) image_ori_raw / image_pre_watermark（无水印原图）
//   3) image_dld_watermark（带水印版，标记出来以便隐藏）
//   4) fallback_api（视频接口地址，交给 background 换无水印视频源）
// 通过 window.postMessage 交给 content-bridge.js 转发给 background
(function () {
  'use strict';

  var MEDIA_RE = /https?:\/\/[^\s"'<>\\]+?\.(?:webp|png|jpe?g|gif|bmp|avif|mp4|webm|mov|m4v|m3u8)(?:\?[^\s"'<>\\]*)?/gi;

  var seenUrls = new Set();
  var seenUnwm = new Set();
  var seenWm = new Set();
  var seenFallback = new Set();

  function post(payload) {
    payload.__dbMedia = true;
    try { window.postMessage(payload, '*'); } catch (e) {}
  }

  function reportUrls(urls) {
    var fresh = [];
    for (var i = 0; i < urls.length; i++) {
      var clean = String(urls[i] || '').replace(/[),;]+$/, '');
      if (!clean || seenUrls.has(clean)) continue;
      seenUrls.add(clean);
      fresh.push(clean);
    }
    if (seenUrls.size > 5000) seenUrls.clear();
    if (fresh.length) post({ urls: fresh });
  }

  function pushUnwatermarked(url, meta, kind) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    if (seenUnwm.has(url)) return;
    seenUnwm.add(url);
    post({
      unwatermarked: [{
        url: url,
        width: (meta && typeof meta === 'object' && (meta.width || meta.w)) || 0,
        height: (meta && typeof meta === 'object' && (meta.height || meta.h)) || 0,
        kind: kind || 'origin'
      }]
    });
  }

  function pushWatermarked(url) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    if (seenWm.has(url)) return;
    seenWm.add(url);
    post({ watermarked: [url] });
  }

  function cleanApiUrl(s) {
    return String(s || '')
      .replace(/\\u0026/g, '&')
      .replace(/\\\//g, '/')
      .replace(/&amp;/g, '&')
      .trim();
  }

  function pushFallback(api) {
    api = cleanApiUrl(api);
    if (!/^https:\/\/[^\s"'<>]+\/video\/fplay\//.test(api)) return;
    if (seenFallback.has(api)) return;
    seenFallback.add(api);
    post({ fallbackApis: [api] });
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

  // 递归遍历 JSON 对象，找结构化字段
  function tryStructured(text) {
    var root;
    try { root = JSON.parse(text); } catch (e) { return false; }
    var stack = [root];
    var visited = 0;
    var KEY_ORI = 'image_ori_raw';
    var KEY_PRE = 'image_pre_watermark';
    var KEY_DLD = 'image_dld_watermark';

    while (stack.length) {
      var cur = stack.pop();
      if (!cur || typeof cur !== 'object') continue;
      if (++visited > 80000) break;

      if (Array.isArray(cur)) {
        for (var i = 0; i < cur.length; i++) stack.push(cur[i]);
        continue;
      }

      for (var k in cur) {
        if (!Object.prototype.hasOwnProperty.call(cur, k)) continue;
        var v = cur[k];

        if (k === KEY_ORI) {
          var u1 = urlOf(v);
          if (u1) pushUnwatermarked(u1, v, 'origin');
        } else if (k === KEY_PRE) {
          var u2 = urlOf(v);
          if (u2) pushUnwatermarked(u2, v, 'preview');
        } else if (k === KEY_DLD) {
          var u3 = urlOf(v);
          if (u3) pushWatermarked(u3);
        } else if (k === 'fallback_api' && typeof v === 'string') {
          pushFallback(v);
        }

        if (v && typeof v === 'object') {
          stack.push(v);
        } else if (typeof v === 'string' && v.length > 60 && (v.charAt(0) === '{' || v.charAt(0) === '[')) {
          if (v.indexOf(KEY_ORI) >= 0 || v.indexOf(KEY_DLD) >= 0 || v.indexOf(KEY_PRE) >= 0 || v.indexOf('fallback_api') >= 0) {
            try { stack.push(JSON.parse(v)); } catch (e2) {}
          }
        }
      }
    }
    return true;
  }

  function scanFallbackLoose(text) {
    var re = /["']?fallback_api["']?\s*[:=]\s*["']([^"']+)["']/g;
    var m;
    var n = 0;
    while ((m = re.exec(text)) !== null && n < 50) {
      pushFallback(m[1]);
      n++;
    }
  }

  function scanText(text) {
    if (!text || typeof text !== 'string') return;
    if (text.length > 8000000) text = text.slice(0, 8000000);

    // 1) 结构化解析
    var needStructured =
      text.indexOf('image_ori_raw') >= 0 ||
      text.indexOf('fallback_api') >= 0 ||
      text.indexOf('image_dld_watermark') >= 0 ||
      text.indexOf('image_pre_watermark') >= 0;
    if (needStructured) {
      var ok = tryStructured(text);
      if (!ok && text.indexOf('fallback_api') >= 0) scanFallbackLoose(text);
    }

    // 2) 兜底正则提取
    var urls = new Set();
    var m;
    MEDIA_RE.lastIndex = 0;
    while ((m = MEDIA_RE.exec(text)) !== null) {
      urls.add(m[0]);
      if (urls.size > 500) break;
    }
    if (urls.size) reportUrls(Array.from(urls));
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
              res.clone().text().then(scanText).catch(function () {});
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
          scanText(this.responseText);
        } else if (rt === 'json' && this.response) {
          scanText(JSON.stringify(this.response));
        }
      } catch (e) {}
    });
    return origOpen.apply(this, arguments);
  };

  // ---- DOM / script 补扫 ----
  function scanDom() {
    var urls = new Set();
    document.querySelectorAll('img').forEach(function (el) {
      var src = el.currentSrc || el.src;
      if (src) urls.add(src);
    });
    document.querySelectorAll('video, video source').forEach(function (el) {
      var src = el.currentSrc || el.src;
      if (src) urls.add(src);
    });
    if (urls.size) reportUrls(Array.from(urls));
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
          if (!tryStructured(args)) scanFallbackLoose(args);
          continue;
        }
        var txt = sc.textContent || '';
        if (txt.length && txt.length < 3000000 && txt.indexOf('fallback_api') >= 0) {
          if (scannedScripts) scannedScripts.add(sc);
          scanFallbackLoose(txt);
        }
      }
    } catch (e) {}
  }

  setTimeout(scanDom, 1200);
  setTimeout(scanDom, 3500);
  setInterval(scanDom, 8000);
})();
