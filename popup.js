'use strict';

const STORAGE_KEY = 'db_media_items';
const SORT_KEY = 'db_sort_dir';
const FLOAT_KEY = 'db_float_enabled'; // 豆包页面悬浮窗开关（默认开）
const PAGE_SIZE = 10; // 首屏只渲染 10 条，滚到底部再加载下一批

let allItems = [];
let filterType = 'all';
let minSize = 10240;
let onlyDoubao = true;
let onlyUnwatermarked = true;
let sortDir = 'desc'; // 'desc' 最新在前 / 'asc' 最早在前
let lightboxItem = null;
let currentList = []; // 当前筛选+排序后的完整列表
let renderedCount = 0; // 已渲染到列表里的条数

// ---------- DOM ----------
const scrollEl = document.getElementById('scroll');
const listEl = document.getElementById('list');
const listMoreEl = document.getElementById('listMore');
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
const floatToggleCk = document.getElementById('floatToggle');
const sortBtn = document.getElementById('sortBtn');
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
  // 按时间排序：sortDir=desc 最新在前 / asc 最早在前；同一毫秒用 DOM 顺序兜底
  const dir = sortDir === 'asc' ? 1 : -1;
  list.sort((a, b) => {
    const dt = (a.ts || 0) - (b.ts || 0);
    if (dt !== 0) return dt * dir;
    const dord = (a.domOrder || 0) - (b.domOrder || 0);
    if (dord !== 0) return dord * dir;
    return 0;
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

  // 卡片信息：优先显示对话相关的标题（用户提问 / 会话标题），没有才退回文件名
  const body = el('div', 'card-body');

  const displayName = it.title || it.conv || fileNameFromUrl(it.url);
  const name = el('div', 'card-name', displayName);
  name.title = [it.title, it.conv ? '对话：' + it.conv : '', it.url].filter(Boolean).join('\n');

  if (it.conv && it.conv !== displayName) {
    const convEl = el('div', 'card-conv', '对话：' + it.conv);
    convEl.title = '所属对话：' + it.conv;
    body.appendChild(convEl);
  }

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

  body.insertBefore(name, body.firstChild);
  body.appendChild(meta);
  body.appendChild(actions);

  card.appendChild(preview);
  card.appendChild(body);
  return card;
}

// ---------- render ----------
function updateListMore() {
  if (!listMoreEl) return;
  const total = currentList.length;
  if (!total) {
    listMoreEl.hidden = true;
    listMoreEl.textContent = '';
    return;
  }
  listMoreEl.hidden = false;
  if (renderedCount >= total) {
    listMoreEl.textContent = `已显示全部 ${total} 条`;
    listMoreEl.classList.remove('can-click');
  } else {
    listMoreEl.textContent = `已显示 ${renderedCount} / ${total} 条 · 向下滚动加载更多`;
    listMoreEl.classList.add('can-click');
  }
}

// 追加下一批（每次 PAGE_SIZE 条），返回是否还有追加
function appendNextPage() {
  if (renderedCount >= currentList.length) {
    updateListMore();
    return false;
  }
  const end = Math.min(renderedCount + PAGE_SIZE, currentList.length);
  const frag = document.createDocumentFragment();
  for (let i = renderedCount; i < end; i++) frag.appendChild(buildCard(currentList[i]));
  listEl.appendChild(frag);
  renderedCount = end;
  updateListMore();
  return true;
}

// 内容不足以撑出滚动条时自动再加载一批，避免「滚不到底」
function fillViewport() {
  let guard = 0;
  while (
    renderedCount < currentList.length &&
    scrollEl.scrollHeight <= scrollEl.clientHeight + 20 &&
    guard < 50
  ) {
    if (!appendNextPage()) break;
    guard++;
  }
}

function render(reset = true) {
  if (reset) renderedCount = 0;

  currentList = visibleItems();
  const imgCount = allItems.filter(i => i.type === 'image').length;
  const vidCount = allItems.filter(i => i.type === 'video').length;
  const unwmCount = allItems.filter(i => i.unwatermarked === true).length;
  statsEl.textContent = `无水印 ${unwmCount} · 图片 ${imgCount} · 视频 ${vidCount} · 显示 ${currentList.length}`;

  while (listEl.firstChild) listEl.removeChild(listEl.firstChild);

  if (!currentList.length) {
    renderedCount = 0;
    updateListMore();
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

  // 数据刷新时保留已加载条数（至少首屏 PAGE_SIZE 条），筛选/排序切换时回到 10 条；不能超过列表总数
  renderedCount = reset
    ? Math.min(PAGE_SIZE, currentList.length)
    : Math.min(currentList.length, Math.max(PAGE_SIZE, renderedCount || PAGE_SIZE));
  const frag = document.createDocumentFragment();
  for (let i = 0; i < renderedCount; i++) frag.appendChild(buildCard(currentList[i]));
  listEl.appendChild(frag);
  updateListMore();
  fillViewport();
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

  lbTitleEl.textContent = it.title || it.conv || fileNameFromUrl(it.url);
  lbTitleEl.title = [it.title, it.conv ? '对话：' + it.conv : '', it.url].filter(Boolean).join('\n');

  while (lbSubEl.firstChild) lbSubEl.removeChild(lbSubEl.firstChild);
  lbSubEl.appendChild(makeTag(it.type === 'video' ? '视频' : '图片', it.type === 'video' ? 'video' : ''));
  if (it.unwatermarked === true) {
    lbSubEl.appendChild(makeTag('无水印', 'ok'));
  } else if (it.watermarked === true) {
    lbSubEl.appendChild(makeTag('含 AI 水印', 'wm'));
  }
  if (it.conv) {
    const convEl = el('span', 'lb-conv', '对话：' + it.conv);
    convEl.title = '所属对话：' + it.conv;
    lbSubEl.appendChild(convEl);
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

// 下载文件名：用对话相关的标题/会话标题，去掉非法字符
function sanitizeName(s) {
  return String(s || '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 36)
    .trim();
}

function fileNameFor(it, index) {
  const title = sanitizeName(it.title);
  const conv = sanitizeName(it.conv);
  let base = title || conv;
  if (!base) base = Date.now().toString(36);
  if (index) base += '-' + index;
  return base;
}

// ---------- download ----------
async function downloadOne(it, index) {
  if (it.ext === 'm3u8') {
    toast('m3u8 是 HLS 播放列表，浏览器无法直接保存为视频文件');
    return false;
  }
  const ext = it.ext || (it.type === 'video' ? 'mp4' : 'png');
  const filename = `doubao-media/${fileNameFor(it, index)}.${ext}`;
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

// 豆包页面悬浮窗开关：立即写入存储，豆包页面里的悬浮按钮会实时隐藏 / 显示
if (floatToggleCk) {
  floatToggleCk.addEventListener('change', () => {
    const on = floatToggleCk.checked;
    try { chrome.storage.local.set({ [FLOAT_KEY]: on }); } catch (e) {}
    toast(on ? '已开启豆包页面悬浮窗' : '已关闭豆包页面悬浮窗');
  });
}

emptyActionEl.addEventListener('click', () => {
  onlyUnwatermarked = false;
  onlyUnwatermarkedCk.checked = false;
  renderFromTop();
});

function updateSortBtn() {
  if (!sortBtn) return;
  sortBtn.textContent = sortDir === 'asc' ? '时间 ↑ 最早' : '时间 ↓ 最新';
  sortBtn.title = sortDir === 'asc'
    ? '当前：按时间从早到晚，点击切换为最新在前'
    : '当前：按时间从新到旧，点击切换为最早在前';
}

sortBtn.addEventListener('click', () => {
  sortDir = sortDir === 'asc' ? 'desc' : 'asc';
  updateSortBtn();
  try { chrome.storage.local.set({ [SORT_KEY]: sortDir }); } catch (e) {}
  renderFromTop();
  toast(sortDir === 'asc' ? '已按时间排序：最早在前' : '已按时间排序：最新在前');
});

refreshBtn.addEventListener('click', loadData);

// 滚动到底部时继续加载下一批
scrollEl.addEventListener('scroll', () => {
  if (renderedCount >= currentList.length) return;
  if (scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 80) {
    appendNextPage();
  }
}, { passive: true });

if (listMoreEl) {
  listMoreEl.addEventListener('click', () => {
    if (renderedCount < currentList.length) appendNextPage();
  });
}

clearBtn.addEventListener('click', async () => {
  allItems = [];
  await chrome.storage.local.set({ [STORAGE_KEY]: [] });
  closeLightbox();
  render();
  toast('已清空，回到豆包页面会重新抓取');
});

downloadAllBtn.addEventListener('click', downloadAll);

// ---------- data ----------
updateSortBtn();

function loadData() {
  chrome.storage.local.get([STORAGE_KEY, SORT_KEY, FLOAT_KEY]).then(d => {
    allItems = Array.isArray(d[STORAGE_KEY]) ? d[STORAGE_KEY] : [];
    if (d[SORT_KEY] === 'asc' || d[SORT_KEY] === 'desc') sortDir = d[SORT_KEY];
    if (floatToggleCk) floatToggleCk.checked = d[FLOAT_KEY] !== false;
    updateSortBtn();
    render();
  }).catch(() => {
    allItems = [];
    render();
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[STORAGE_KEY]) {
    allItems = changes[STORAGE_KEY].newValue || [];
    render(false);
  }
});

loadData();
