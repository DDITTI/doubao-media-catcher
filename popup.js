'use strict';

const STORAGE_KEY = 'db_media_items';

let allItems = [];
let filterType = 'all';
let minSize = 10240;
let onlyDoubao = true;
let onlyUnwatermarked = true;
let lightboxItem = null;

// ---------- DOM ----------
const scrollEl = document.getElementById('scroll');
const listEl = document.getElementById('list');
const emptyEl = document.getElementById('empty');
const emptyTitleEl = document.getElementById('emptyTitle');
const emptyDescEl = document.getElementById('emptyDesc');
const emptyActionEl = document.getElementById('emptyAction');
const statsEl = document.getElementById('stats');
const toastEl = document.getElementById('toast');
const typeTabs = document.getElementById('typeTabs');
const minSizeSel = document.getElementById('minSize');
const onlyDoubaoCk = document.getElementById('onlyDoubao');
const onlyUnwatermarkedCk = document.getElementById('onlyUnwatermarked');
const refreshBtn = document.getElementById('refreshBtn');
const clearBtn = document.getElementById('clearBtn');
const downloadAllBtn = document.getElementById('downloadAllBtn');

const lightboxEl = document.getElementById('lightbox');
const lbBackdropEl = document.getElementById('lbBackdrop');
const lbStageEl = document.getElementById('lbStage');
const lbTitleEl = document.getElementById('lbTitle');
const lbSubEl = document.getElementById('lbSub');
const lbDownloadBtn = document.getElementById('lbDownload');
const lbOpenBtn = document.getElementById('lbOpen');
const lbCloseBtn = document.getElementById('lbClose');

const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';

// ---------- helpers ----------
function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let toastTimer = null;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1800);
}

function fmtSize(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function fileNameFromUrl(url) {
  try {
    const u = new URL(url);
    const seg = u.pathname.split('/').filter(Boolean).pop() || '';
    let name = decodeURIComponent(seg);
    if (name.length > 34) name = name.slice(0, 31) + '...';
    return name || u.hostname;
  } catch (e) {
    return url.slice(0, 34);
  }
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch (e) { return ''; }
}

function isDoubaoItem(it) {
  const s = ((it.initiator || '') + ' ' + (it.url || '')).toLowerCase();
  return (
    s.includes('doubao.com') ||
    s.includes('byteimg.com') ||
    s.includes('bytecdntp.com') ||
    s.includes('volccdn') ||
    s.includes('bytedance') ||
    s.includes('flow-imagex') ||
    s.includes('douyinvod.com') ||
    s.includes('snssdk.com')
  );
}

function visibleItems() {
  const list = allItems.filter(it => {
    if (filterType !== 'all' && it.type !== filterType) return false;
    if (onlyDoubao && !isDoubaoItem(it)) return false;
    if (onlyUnwatermarked && it.unwatermarked !== true) return false;
    if (minSize > 0 && it.size && it.size < minSize) return false;
    return true;
  });
  // 无水印排前面，其余按时间倒序
  list.sort((a, b) => {
    const ua = a.unwatermarked === true ? 1 : 0;
    const ub = b.unwatermarked === true ? 1 : 0;
    if (ua !== ub) return ub - ua;
    return (b.ts || 0) - (a.ts || 0);
  });
  return list;
}

// ---------- preview builders ----------
function makePill(text, cls) {
  return el('span', 'pill ' + cls, text);
}

function fallbackBox(text, dark) {
  const fb = el('div', 'fallback' + (dark ? ' dark' : ''));
  const ico = el('span', 'fb-ico', dark ? '🎬' : '🖼️');
  fb.appendChild(ico);
  fb.appendChild(el('span', '', text));
  return fb;
}

function buildImagePreview(it, preview) {
  const img = document.createElement('img');
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.src = it.url;
  img.addEventListener('error', () => {
    img.remove();
    preview.appendChild(fallbackBox('预览加载失败', false));
  });
  preview.appendChild(img);
}

function buildVideoPreview(it, preview) {
  if (it.ext === 'm3u8') {
    preview.appendChild(fallbackBox('无法直接预览', true));
    return;
  }

  const v = document.createElement('video');
  v.muted = true;
  v.loop = true;
  v.playsInline = true;
  v.preload = 'metadata';
  v.src = it.url;
  let broken = false;

  // 取首帧当封面
  v.addEventListener('loadedmetadata', () => {
    try {
      const d = isFinite(v.duration) ? v.duration : 0;
      v.currentTime = d > 0 ? Math.min(0.15, d / 2) : 0.01;
    } catch (e) {}
  });
  v.addEventListener('error', () => {
    broken = true;
    v.remove();
    preview.classList.remove('playing');
    const play = preview.querySelector('.play-btn');
    if (play) play.remove();
    preview.appendChild(fallbackBox('点击预览播放', true));
  });

  preview.appendChild(v);

  const play = el('div', 'play-btn');
  play.innerHTML = PLAY_ICON;
  preview.appendChild(play);

  // 悬停时自动预览播放
  preview.addEventListener('mouseenter', () => {
    if (broken) return;
    try {
      const p = v.play();
      if (p && p.then) {
        p.then(() => preview.classList.add('playing')).catch(() => {});
      } else {
        preview.classList.add('playing');
      }
    } catch (e) {}
  });
  preview.addEventListener('mouseleave', () => {
    preview.classList.remove('playing');
    if (broken) return;
    try {
      v.pause();
      const d = isFinite(v.duration) ? v.duration : 0;
      v.currentTime = d > 0 ? Math.min(0.15, d / 2) : 0.01;
    } catch (e) {}
  });
}

// ---------- card ----------
function buildCard(it) {
  const card = el('article', 'card');

  const preview = el('div', 'preview');
  preview.title = '点击放大预览';

  if (it.type === 'image') {
    buildImagePreview(it, preview);
  } else {
    buildVideoPreview(it, preview);
    preview.appendChild(makePill(it.ext === 'm3u8' ? 'HLS' : '视频', 'bl'));
  }

  if (it.unwatermarked === true) {
    preview.appendChild(makePill('无水印', 'tl'));
  } else if (it.watermarked === true) {
    preview.appendChild(makePill('含 AI 水印', 'tl wm'));
  }

  const sizeText = fmtSize(it.size);
  if (sizeText) preview.appendChild(makePill(sizeText, 'br'));
  preview.appendChild(makePill('预览', 'tr'));

  preview.addEventListener('click', () => openLightbox(it));

  // 卡片信息
  const body = el('div', 'card-body');

  const displayName = it.title || fileNameFromUrl(it.url);
  const name = el('div', 'card-name', displayName);
  name.title = it.title || it.url;

  const metaParts = [];
  if (it.width && it.height) metaParts.push(`${it.width}×${it.height}`);
  if (sizeText) metaParts.push(sizeText);
  const host = hostOf(it.url).replace(/^www\./, '');
  if (host) metaParts.push(host);
  const meta = el('div', 'card-meta', metaParts.join(' · ') || '—');
  meta.title = metaParts.join(' · ');

  const actions = el('div', 'card-actions');

  const prevBtn = el('button', 'mini-btn ghost', '预览');
  prevBtn.title = '放大预览';
  prevBtn.addEventListener('click', () => openLightbox(it));

  const dlBtn = el('button', 'mini-btn primary', '下载');
  dlBtn.title = it.ext === 'm3u8' ? 'm3u8 播放列表无法直接保存为视频' : '下载到本地';
  dlBtn.addEventListener('click', async () => {
    dlBtn.disabled = true;
    dlBtn.textContent = '…';
    const ok = await downloadOne(it, 0);
    dlBtn.textContent = ok ? '已下载' : '失败';
    if (!ok) toast('下载失败，可点「预览」后手动保存');
    setTimeout(() => {
      dlBtn.textContent = '下载';
      dlBtn.disabled = false;
    }, 1200);
  });

  actions.appendChild(prevBtn);
  actions.appendChild(dlBtn);

  body.appendChild(name);
  body.appendChild(meta);
  body.appendChild(actions);

  card.appendChild(preview);
  card.appendChild(body);
  return card;
}

// ---------- render ----------
function render() {
  const visible = visibleItems();
  const imgCount = allItems.filter(i => i.type === 'image').length;
  const vidCount = allItems.filter(i => i.type === 'video').length;
  const unwmCount = allItems.filter(i => i.unwatermarked === true).length;
  statsEl.textContent = `无水印 ${unwmCount} · 图片 ${imgCount} · 视频 ${vidCount} · 显示 ${visible.length}`;

  while (listEl.firstChild) listEl.removeChild(listEl.firstChild);

  if (!visible.length) {
    emptyEl.classList.add('show');
    listEl.style.display = 'none';
    downloadAllBtn.disabled = true;
    emptyActionEl.hidden = true;
    if (!allItems.length) {
      emptyTitleEl.textContent = '还没有抓到媒体';
      emptyDescEl.textContent = '打开豆包网页版，正常对话或让豆包生成图片 / 视频，资源会自动出现在这里。';
    } else if (onlyUnwatermarked) {
      emptyTitleEl.textContent = '当前没有无水印版本';
      emptyDescEl.textContent = '无水印图片来自接口的 image_ori_raw 字段，无水印视频在播放或生成时自动解析，刷新页面重新加载对话通常能抓到；也可以先关闭「仅无水印」查看全部抓取结果。';
      emptyActionEl.hidden = false;
      emptyActionEl.textContent = '关闭「仅无水印」，查看全部';
    } else {
      emptyTitleEl.textContent = '当前筛选条件下没有资源';
      emptyDescEl.textContent = '换个类型，或放宽大小 / 来源筛选试试。';
    }
    closeLightbox();
    return;
  }
  emptyEl.classList.remove('show');
  listEl.style.display = 'grid';
  downloadAllBtn.disabled = false;

  const frag = document.createDocumentFragment();
  visible.forEach(it => frag.appendChild(buildCard(it)));
  listEl.appendChild(frag);
}

// ---------- lightbox ----------
function lbMessage(text) {
  return el('div', 'lb-msg', text);
}

function openLightbox(it) {
  lightboxItem = it;
  while (lbStageEl.firstChild) lbStageEl.removeChild(lbStageEl.firstChild);

  if (it.type === 'image') {
    const img = document.createElement('img');
    img.alt = '';
    img.src = it.url;
    img.addEventListener('error', () => {
      img.remove();
      lbStageEl.appendChild(lbMessage('图片预览加载失败，链接可能已过期。可点「新标签打开」查看，或刷新豆包页面重新抓取。'));
    });
    lbStageEl.appendChild(img);
  } else if (it.ext === 'm3u8') {
    lbStageEl.appendChild(lbMessage('HLS（.m3u8）播放列表无法直接保存为视频文件，可点「新标签打开」查看。'));
  } else {
    const v = document.createElement('video');
    v.src = it.url;
    v.controls = true;
    v.autoplay = true;
    v.playsInline = true;
    v.addEventListener('error', () => {
      v.remove();
      lbStageEl.appendChild(lbMessage('视频预览加载失败，链接可能已过期。可点「新标签打开」查看。'));
    });
    lbStageEl.appendChild(v);
  }

  lbTitleEl.textContent = it.title || fileNameFromUrl(it.url);
  lbTitleEl.title = it.title || it.url;

  while (lbSubEl.firstChild) lbSubEl.removeChild(lbSubEl.firstChild);
  lbSubEl.appendChild(makeTag(it.type === 'video' ? '视频' : '图片', it.type === 'video' ? 'video' : ''));
  if (it.unwatermarked === true) {
    lbSubEl.appendChild(makeTag('无水印', 'ok'));
  } else if (it.watermarked === true) {
    lbSubEl.appendChild(makeTag('含 AI 水印', 'wm'));
  }
  if (it.width && it.height) lbSubEl.appendChild(el('span', '', `${it.width}×${it.height}`));
  const sizeText = fmtSize(it.size);
  if (sizeText) lbSubEl.appendChild(el('span', '', sizeText));
  const host = hostOf(it.url).replace(/^www\./, '');
  if (host) lbSubEl.appendChild(el('span', '', host));

  lbDownloadBtn.disabled = it.ext === 'm3u8';
  lbDownloadBtn.textContent = '下载';

  lightboxEl.classList.add('show');
  lightboxEl.setAttribute('aria-hidden', 'false');
}

function makeTag(text, cls) {
  return el('span', 'tag' + (cls ? ' ' + cls : ''), text);
}

function closeLightbox() {
  if (!lightboxEl.classList.contains('show')) return;
  const v = lbStageEl.querySelector('video');
  if (v) {
    try { v.pause(); } catch (e) {}
  }
  while (lbStageEl.firstChild) lbStageEl.removeChild(lbStageEl.firstChild);
  lightboxEl.classList.remove('show');
  lightboxEl.setAttribute('aria-hidden', 'true');
  lightboxItem = null;
}

lbBackdropEl.addEventListener('click', closeLightbox);
lbCloseBtn.addEventListener('click', closeLightbox);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeLightbox();
});

lbOpenBtn.addEventListener('click', () => {
  if (lightboxItem) window.open(lightboxItem.url, '_blank', 'noopener');
});

lbDownloadBtn.addEventListener('click', async () => {
  if (!lightboxItem) return;
  lbDownloadBtn.disabled = true;
  lbDownloadBtn.textContent = '下载中…';
  const ok = await downloadOne(lightboxItem, 0);
  lbDownloadBtn.textContent = ok ? '已下载' : '下载失败';
  if (!ok) toast('下载失败，可点「新标签打开」后手动保存');
  setTimeout(() => {
    if (lightboxItem) lbDownloadBtn.textContent = '下载';
    lbDownloadBtn.disabled = false;
  }, 1400);
});

// ---------- download ----------
async function downloadOne(it, index) {
  if (it.ext === 'm3u8') {
    toast('m3u8 是 HLS 播放列表，浏览器无法直接保存为视频文件');
    return false;
  }
  const ext = it.ext || (it.type === 'video' ? 'mp4' : 'png');
  const stamp = Date.now().toString(36);
  const suffix = index ? `-${index}` : '';
  const filename = `doubao-media/${stamp}${suffix}.${ext}`;
  try {
    await chrome.downloads.download({ url: it.url, filename, saveAs: false });
    return true;
  } catch (e) {
    try {
      await chrome.downloads.download({ url: it.url, saveAs: false });
      return true;
    } catch (e2) {
      return false;
    }
  }
}

async function downloadAll() {
  const list = visibleItems();
  if (!list.length) return;
  downloadAllBtn.disabled = true;
  downloadAllBtn.textContent = '下载中…';
  let ok = 0;
  for (let i = 0; i < list.length; i++) {
    const r = await downloadOne(list[i], i + 1);
    if (r) ok++;
    await sleep(150);
  }
  downloadAllBtn.disabled = false;
  downloadAllBtn.textContent = '下载全部';
  toast(`已提交 ${ok} / ${list.length} 个下载`);
}

// ---------- events ----------
function renderFromTop() {
  if (scrollEl) scrollEl.scrollTop = 0;
  render();
}

typeTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (!btn) return;
  filterType = btn.dataset.type;
  typeTabs.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t === btn));
  renderFromTop();
});

minSizeSel.addEventListener('change', () => {
  minSize = parseInt(minSizeSel.value, 10) || 0;
  renderFromTop();
});

onlyDoubaoCk.addEventListener('change', () => {
  onlyDoubao = onlyDoubaoCk.checked;
  renderFromTop();
});

onlyUnwatermarkedCk.addEventListener('change', () => {
  onlyUnwatermarked = onlyUnwatermarkedCk.checked;
  renderFromTop();
});

emptyActionEl.addEventListener('click', () => {
  onlyUnwatermarked = false;
  onlyUnwatermarkedCk.checked = false;
  renderFromTop();
});

refreshBtn.addEventListener('click', loadData);

clearBtn.addEventListener('click', async () => {
  allItems = [];
  await chrome.storage.local.set({ [STORAGE_KEY]: [] });
  closeLightbox();
  render();
  toast('已清空，回到豆包页面会重新抓取');
});

downloadAllBtn.addEventListener('click', downloadAll);

// ---------- data ----------
function loadData() {
  chrome.storage.local.get(STORAGE_KEY).then(d => {
    allItems = Array.isArray(d[STORAGE_KEY]) ? d[STORAGE_KEY] : [];
    render();
  }).catch(() => {
    allItems = [];
    render();
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[STORAGE_KEY]) {
    allItems = changes[STORAGE_KEY].newValue || [];
    render();
  }
});

loadData();
