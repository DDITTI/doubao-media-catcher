// 邦布游侠豆包抓取器 - 豆包页面悬浮窗
// 打开豆包网页版时，在页面右侧出现一个圆形悬浮按钮：
//   · 鼠标放上去：显示文字提示（附带已抓到的无水印资源数量）
//   · 点击：打开扩展弹窗（优先打开工具栏弹窗；不支持时弹出独立小窗）
//   · 弹窗里的「悬浮窗」开关可随时隐藏 / 显示（chrome.storage.local: db_float_enabled，默认开）
// 用 Shadow DOM 隔离样式，避免和豆包页面互相影响。
(function () {
  'use strict';
  if (window.__dbFloatLoaded) return;
  window.__dbFloatLoaded = true;

  var HOST_ID = 'db-float-root';
  var FLOAT_KEY = 'db_float_enabled';
  var ITEMS_KEY = 'db_media_items';
  var APP_NAME = '邦布游侠豆包抓取器';

  var host = null, wrap = null, ballEl = null, tipEl = null, tipSubEl = null, badgeEl = null;
  var enabled = true;
  var count = 0;

  function extAlive() {
    try { return !!(chrome && chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
  }

  function storageGet(keys) {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get(keys, function (d) {
          void chrome.runtime.lastError;
          resolve(d || {});
        });
      } catch (e) { resolve({}); }
    });
  }

  function unwatermarkedCount(list) {
    if (!Array.isArray(list)) return 0;
    var n = 0;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].unwatermarked === true) n++;
    }
    return n;
  }

  function updateBadge() {
    if (!badgeEl || !tipSubEl) return;
    if (count > 0) {
      badgeEl.textContent = count > 99 ? '99+' : String(count);
      badgeEl.classList.add('show');
      tipSubEl.textContent = '已抓到 ' + count + ' 个无水印资源';
    } else {
      badgeEl.classList.remove('show');
      tipSubEl.textContent = '点击查看抓到的图片和视频';
    }
    if (ballEl) {
      ballEl.setAttribute(
        'aria-label',
        APP_NAME + '：' + (count > 0 ? '已抓到 ' + count + ' 个无水印资源，点击打开弹窗' : '点击打开弹窗')
      );
    }
  }

  function applyVisible(show) {
    if (!host) return;
    if (show) {
      host.style.display = 'block';
    } else {
      host.style.display = 'none';
    }
  }

  function requestOpen() {
    if (!extAlive()) return;
    try {
      chrome.runtime.sendMessage({ type: 'db-open-popup' }, function (res) {
        var err = chrome.runtime.lastError;
        if (err || !res || !res.ok) {
          // 兜底：直接新标签打开弹窗页面
          try { window.open(chrome.runtime.getURL('popup.html'), '_blank', 'noopener'); } catch (e) {}
        }
      });
    } catch (e) {
      try { window.open(chrome.runtime.getURL('popup.html'), '_blank', 'noopener'); } catch (e2) {}
    }
  }

  function build() {
    if (document.getElementById(HOST_ID)) return;
    host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('data-db-float', '1');
    host.style.cssText =
      'position:fixed!important;right:20px!important;bottom:140px!important;' +
      'width:52px!important;height:52px!important;margin:0!important;padding:0!important;' +
      'border:0!important;background:transparent!important;z-index:2147483000!important;' +
      'display:block;line-height:normal!important;';
    // 挂在 <html> 上，避免页面重新渲染 body 时把它清掉
    (document.documentElement || document.body).appendChild(host);

    var shadow = host.attachShadow({ mode: 'open' });
    var iconUrl = '';
    try { iconUrl = chrome.runtime.getURL('icons/icon48.png'); } catch (e) {}

    var style = document.createElement('style');
    style.textContent = [
      '*{box-sizing:border-box;margin:0;padding:0;}',
      '.wrap{position:relative;width:52px;height:52px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;}',
      '.ball{position:relative;width:52px;height:52px;padding:0;border-radius:16px;border:1px solid #e7e9ee;background:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;outline:none;-webkit-tap-highlight-color:transparent;box-shadow:0 8px 22px rgba(31,35,41,.20),0 2px 6px rgba(31,35,41,.10);transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease;}',
      '.ball img{width:34px;height:34px;display:block;border-radius:9px;pointer-events:none;user-select:none;}',
      '.ball:hover{transform:translateY(-2px) scale(1.06);border-color:#c9d6ff;box-shadow:0 12px 28px rgba(59,110,246,.30),0 3px 8px rgba(31,35,41,.14);}',
      '.ball:active{transform:scale(.95);}',
      '.ball:focus-visible{box-shadow:0 0 0 3px rgba(59,110,246,.38),0 8px 22px rgba(31,35,41,.20);}',
      '.badge{position:absolute;top:-7px;right:-7px;min-width:20px;height:20px;padding:0 5px;border-radius:10px;background:#3b6ef6;color:#fff;font-size:10px;font-weight:700;line-height:20px;text-align:center;letter-spacing:0;white-space:nowrap;pointer-events:none;box-shadow:0 0 0 2px #fff,0 2px 6px rgba(59,110,246,.45);opacity:0;transform:scale(.4);transition:opacity .18s ease,transform .18s cubic-bezier(.34,1.56,.64,1);}',
      '.badge.show{opacity:1;transform:scale(1);}',
      '.tip{position:absolute;right:64px;top:50%;transform:translateY(-50%) translateX(6px);background:rgba(31,35,41,.94);color:#fff;padding:7px 11px;border-radius:10px;white-space:nowrap;opacity:0;visibility:hidden;pointer-events:none;text-align:left;box-shadow:0 8px 22px rgba(0,0,0,.22);transition:opacity .16s ease,transform .16s ease,visibility .16s;}',
      '.tip::after{content:"";position:absolute;right:-5px;top:50%;margin-top:-5px;border-top:5px solid transparent;border-bottom:5px solid transparent;border-left:5px solid rgba(31,35,41,.94);}',
      '.wrap:hover .tip,.wrap:focus-within .tip{opacity:1;visibility:visible;transform:translateY(-50%) translateX(0);}',
      '.tip-title{display:block;font-size:12px;font-weight:600;line-height:1.35;color:#fff;}',
      '.tip-sub{display:block;font-size:10.5px;line-height:1.45;color:#c7ccd6;margin-top:2px;}'
    ].join('\n');
    shadow.appendChild(style);

    wrap = document.createElement('div');
    wrap.className = 'wrap';

    ballEl = document.createElement('button');
    ballEl.type = 'button';
    ballEl.className = 'ball';
    ballEl.setAttribute('aria-label', APP_NAME + '：点击打开弹窗');
    if (iconUrl) {
      var img = document.createElement('img');
      img.src = iconUrl;
      img.alt = '';
      img.draggable = false;
      ballEl.appendChild(img);
    }

    badgeEl = document.createElement('span');
    badgeEl.className = 'badge';

    tipEl = document.createElement('span');
    tipEl.className = 'tip';
    tipEl.setAttribute('role', 'tooltip');
    var tipTitle = document.createElement('span');
    tipTitle.className = 'tip-title';
    tipTitle.textContent = '打开' + APP_NAME;
    tipSubEl = document.createElement('span');
    tipSubEl.className = 'tip-sub';
    tipSubEl.textContent = '点击查看抓到的图片和视频';
    tipEl.appendChild(tipTitle);
    tipEl.appendChild(tipSubEl);

    wrap.appendChild(ballEl);
    wrap.appendChild(badgeEl);
    wrap.appendChild(tipEl);
    shadow.appendChild(wrap);

    // 点击事件不外泄给豆包页面
    ['pointerdown', 'mousedown', 'touchstart'].forEach(function (ev) {
      wrap.addEventListener(ev, function (e) { e.stopPropagation(); }, true);
    });

    ballEl.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      requestOpen();
    });
  }

  function init() {
    if (!extAlive()) return;
    if (!document.documentElement) return;
    build();
    if (!host) return;
    storageGet([FLOAT_KEY, ITEMS_KEY]).then(function (d) {
      enabled = d[FLOAT_KEY] !== false;
      count = unwatermarkedCount(d[ITEMS_KEY]);
      updateBadge();
      applyVisible(enabled);
    });
    try {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local') return;
        if (changes[FLOAT_KEY]) {
          enabled = changes[FLOAT_KEY].newValue !== false;
          applyVisible(enabled);
        }
        if (changes[ITEMS_KEY]) {
          count = unwatermarkedCount(changes[ITEMS_KEY].newValue);
          updateBadge();
        }
      });
    } catch (e) {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
