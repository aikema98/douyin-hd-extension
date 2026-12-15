// ============================================================
// 抖音自动最高画质 - Content Script
// 原理：抖音网页版播放器基于西瓜播放器(xgplayer)，画质菜单悬停才显示，
//       脚本通过模拟 hover 唤出控制条与设置菜单，再按优先级点击最高画质，
//       并自动避开“智能/自动”等自适应选项。
// ============================================================
(function () {
  'use strict';

  const DEBUG = false;
  const log = (...a) => { if (DEBUG) console.log('[抖音画质]', ...a); };

  // ---------- 画质优先级 ----------
  const QUALITY_RANK = [
    { re: /2160|4k|原画/i, score: 100 },
    { re: /1440|2k/i, score: 90 },
    { re: /蓝光|bluray|hdr|\bbd\b/i, score: 85 },
    { re: /1080|超清/i, score: 75 },
    { re: /720|高清/i, score: 60 },
    { re: /540/i, score: 45 },
    { re: /480/i, score: 40 },
    { re: /标清|流畅|360/i, score: 30 },
  ];
  const AUTO_RE = /智能|自动|省流|adaptive|auto/i;
  // 4K 判定（独立于“原画”，用于触发锁定机制）
  const IS_4K_RE = /4k|2160/i;

  function scoreQuality(text) {
    const t = (text || '').trim();
    if (!t) return -1;
    if (AUTO_RE.test(t)) return -2; // 排除智能/自动
    for (const r of QUALITY_RANK) {
      if (r.re.test(t)) return r.score;
    }
    return -1;
  }

  function isQualityLabel(text) {
    const t = (text || '').trim();
    if (!t || t.length > 10) return false;
    if (AUTO_RE.test(t)) return true;
    return QUALITY_RANK.some((r) => r.re.test(t));
  }

  // ---------- 状态 ----------
  const state = {
    enabled: true,
    showToast: true,
    appliedSrc: null,   // 已处理的视频源（非 blob 时）
    lastAttemptAt: 0,   // 上次尝试时间戳（节流）
    inProgress: false,
    locked: false,      // 已锁定：成功切到 4K 后停止检测，刷新页面自动重置
  };

  function loadState() {
    try {
      if (chrome.storage && chrome.storage.local) {
        chrome.storage.local.get(['enabled', 'showToast'], (r) => {
          if (r.enabled !== undefined) state.enabled = !!r.enabled;
          if (r.showToast !== undefined) state.showToast = !!r.showToast;
        });
      }
    } catch (e) { /* ignore */ }
  }

  try {
    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.enabled) state.enabled = !!changes.enabled.newValue;
        if (changes.showToast) state.showToast = !!changes.showToast.newValue;
      });
    }
  } catch (e) { /* ignore */ }

  // ---------- DOM 工具 ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function isVisible(el) {
    if (!el || !el.getClientRects) return false;
    try {
      const r = el.getBoundingClientRect();
      if (r.width < 2 && r.height < 2) return false;
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    } catch (e) {
      return false;
    }
  }

  function dispatchMouse(el, type, extra) {
    try {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const opts = Object.assign({
        bubbles: true, cancelable: true, composed: true, view: window,
        clientX: x, clientY: y, screenX: x, screenY: y, button: 0,
      }, extra || {});
      el.dispatchEvent(new MouseEvent(type, opts));
    } catch (e) { /* ignore */ }
  }

  function simulateHover(el) {
    if (!el) return;
    dispatchMouse(el, 'mouseover');
    dispatchMouse(el, 'mouseenter');
    dispatchMouse(el, 'mousemove');
    try {
      const r = el.getBoundingClientRect();
      const opts = {
        bubbles: true, cancelable: true, composed: true, view: window,
        clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
        pointerType: 'mouse', isPrimary: true,
      };
      el.dispatchEvent(new PointerEvent('pointerover', opts));
      el.dispatchEvent(new PointerEvent('pointerenter', opts));
      el.dispatchEvent(new PointerEvent('pointermove', opts));
    } catch (e) { /* ignore */ }
  }

  function simulateClick(el) {
    if (!el) return false;
    try {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const base = {
        bubbles: true, cancelable: true, composed: true, view: window,
        clientX: x, clientY: y, button: 0, pointerType: 'mouse', isPrimary: true,
      };
      el.dispatchEvent(new PointerEvent('pointerdown', base));
      el.dispatchEvent(new MouseEvent('mousedown', base));
      el.dispatchEvent(new PointerEvent('pointerup', base));
      el.dispatchEvent(new MouseEvent('mouseup', base));
      el.dispatchEvent(new MouseEvent('click', base));
      return true;
    } catch (e) {
      return false;
    }
  }

  // ---------- 定位元素 ----------
  function getActiveVideo() {
    const vids = Array.from(document.querySelectorAll('video'));
    if (!vids.length) return null;
    // 优先取正在播放且有源的视频
    let active = vids.find((v) => !v.paused && v.readyState >= 2 && (v.currentSrc || v.src));
    if (!active) active = vids.find((v) => v.currentSrc || v.src);
    if (!active) active = vids[0];
    return active;
  }

  function findPlayer(video) {
    if (!video) return null;
    return (
      video.closest('[class*="player"], [class*="Player"], [class*="xgplayer"]') ||
      video.parentElement
    );
  }

  // 齿轮/设置按钮：可见、且面积较小（按钮而非整个面板）
  function findGearButton() {
    const cands = document.querySelectorAll('[class*="setting"], [class*="Setting"], [class*="gear"], [class*="Gear"]');
    let best = null;
    let bestArea = Infinity;
    for (const el of cands) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > 0 && area < 20000 && area < bestArea) {
        bestArea = area;
        best = el;
      }
    }
    return best;
  }

  // “清晰度/画质”入口（设置面板里的一行）
  function findQualityEntry() {
    const all = document.querySelectorAll('[class*="item"], [class*="option"], [class*="label"], [class*="name"], [class*="text"], li');
    for (const el of all) {
      const t = (el.textContent || '').trim();
      if ((t.includes('清晰度') || t.includes('画质')) && t.length < 20 && el.children.length <= 2) {
        if (isVisible(el)) return el;
      }
    }
    return null;
  }

  // 收集所有疑似画质选项
  function collectQualityItems() {
    const found = new Set();
    const sels = [
      'li', '[role="menuitem"]', '[role="option"]',
      '[class*="item"]', '[class*="option"]', '[class*="quality"]', '[class*="level"]',
    ];
    for (const s of sels) {
      document.querySelectorAll(s).forEach((el) => {
        const t = (el.textContent || '').trim();
        if (isQualityLabel(t) && el.children.length <= 3) found.add(el);
      });
    }
    return Array.from(found);
  }

  function isInPanel(el) {
    return !!el.closest(
      '[class*="panel"], [class*="menu"], [class*="dropdown"], [class*="popup"], [class*="list"], [class*="option"], [class*="quality"]'
    );
  }

  function pickBest(items) {
    let best = null;
    let bestScore = -1;
    for (const el of items) {
      const t = (el.textContent || '').trim();
      if (AUTO_RE.test(t)) continue; // 跳过智能/自动
      const s = scoreQuality(t);
      if (s < 0) continue;
      let score = s;
      if (isVisible(el)) score += 5;
      if (isInPanel(el)) score += 5;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  // ---------- 核心：应用最高画质 ----------
  async function applyHighestQuality() {
    const video = getActiveVideo();
    if (!video) return false;
    const player = findPlayer(video);

    // 1) 悬停唤出控制条与设置菜单
    simulateHover(player);
    simulateHover(video);
    await sleep(250);

    // 2) 尝试打开画质菜单：先点齿轮
    let gear = findGearButton();
    if (gear) {
      simulateHover(gear);
      await sleep(120);
      simulateClick(gear);
      await sleep(350);
    }

    // 3) 若还没有画质选项，尝试点“清晰度/画质”入口
    let items = collectQualityItems();
    if (items.length === 0) {
      const entry = findQualityEntry();
      if (entry) {
        simulateHover(entry);
        await sleep(120);
        simulateClick(entry);
        await sleep(350);
        items = collectQualityItems();
      }
    }

    // 4) 选择最高画质
    const best = pickBest(items);
    if (best) {
      const label = best.textContent.trim();
      log('选择画质：', label);
      simulateClick(best);
      return label; // 返回选中画质文案，供上层判断是否 4K
    }
    return null;
  }

  // ---------- 提示气泡 ----------
  let toastEl = null;
  function showToast(msg) {
    if (!state.showToast) return;
    try {
      if (!toastEl) {
        toastEl = document.createElement('div');
        toastEl.style.cssText =
          'position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
          'background:rgba(22,24,35,.92);color:#fff;padding:9px 18px;border-radius:10px;' +
          'font-size:13px;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;' +
          'pointer-events:none;transition:opacity .35s;box-shadow:0 4px 16px rgba(0,0,0,.25);';
        (document.body || document.documentElement).appendChild(toastEl);
      }
      toastEl.textContent = msg;
      toastEl.style.opacity = '1';
      clearTimeout(toastEl._t);
      toastEl._t = setTimeout(() => { toastEl.style.opacity = '0'; }, 2500);
    } catch (e) { /* ignore */ }
  }

  // ---------- 主循环 ----------
  async function tick() {
    // 已锁定：不再检测，直到刷新页面（内容脚本重新加载，locked 归零）
    if (!state.enabled || state.inProgress || state.locked) return;
    const video = getActiveVideo();
    if (!video) return;
    const src = video.currentSrc || video.src || '';
    if (!src) return;

    const isBlob = src.startsWith('blob:');
    // 非流式源：同源只处理一次
    if (!isBlob && src === state.appliedSrc) return;

    // 节流：至少间隔 3 秒（直播 blob 流用更久间隔避免频繁触发）
    const now = Date.now();
    const minGap = isBlob ? 8000 : 3000;
    if (now - state.lastAttemptAt < minGap) return;
    state.lastAttemptAt = now;

    state.inProgress = true;
    try {
      const label = await applyHighestQuality();
      if (label) {
        if (!isBlob) state.appliedSrc = src;
        if (IS_4K_RE.test(label)) {
          // 抖音机制：成功切到 4K 后，后续刷到的视频默认就是最高画质，
          // 因此锁定，不再对后面的视频做检测；刷新页面后重新检测。
          state.locked = true;
          showToast('已切换 4K，后续视频自动保持最高画质');
        } else {
          showToast('已切换到最高画质：' + label);
        }
      }
    } catch (e) {
      log(e);
    } finally {
      state.inProgress = false;
    }
  }

  // ---------- 启动 ----------
  loadState();
  setInterval(tick, 1500);

  // 视频源变化时更及时地触发一次
  try {
    const observer = new MutationObserver(() => { tick(); });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  } catch (e) { /* ignore */ }

  log('已加载');
})();
