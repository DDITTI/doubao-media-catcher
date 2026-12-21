// 运行在隔离环境(ISOLATED world)：接收 content-hook.js 的 postMessage，转发给 background
(function () {
  'use strict';
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.__dbMedia !== true) return;

    var payload = { type: 'media' };
    var has = false;
    if (Array.isArray(d.urls) && d.urls.length) { payload.urls = d.urls; has = true; }
    if (Array.isArray(d.unwatermarked) && d.unwatermarked.length) { payload.unwatermarked = d.unwatermarked; has = true; }
    if (Array.isArray(d.watermarked) && d.watermarked.length) { payload.watermarked = d.watermarked; has = true; }
    if (Array.isArray(d.fallbackApis) && d.fallbackApis.length) { payload.fallbackApis = d.fallbackApis; has = true; }
    if (!has) return;

    try {
      chrome.runtime.sendMessage(payload, function () {
        void chrome.runtime.lastError;
      });
    } catch (err) {
      // 扩展被重载后 context 失效，忽略
    }
  });
})();
