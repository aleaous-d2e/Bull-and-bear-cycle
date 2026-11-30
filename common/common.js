/* =========================================================
   common.js —— 全局公共交互脚本
   包含：主题控制(自动/手动) / 侧边栏交互 / 导航高亮
   ========================================================= */

(function () {
  'use strict';

  /* ===== 导航数据 =====
     由 common/build_nav.py 扫描项目内所有 html 自动生成，勿手改。
     字段：path 相对项目根 / title 二级导航文案 / group 一级导航 / sub 子分组 / order 排序 */
  /* NAV:BEGIN */
  const NAV_PAGES = [
    {"path":"top_base/base_watch.html","title":"熊底监测","group":"顶底研究","sub":"","order":1},
    {"path":"market/avg_price.html","title":"阿巴阿钟","group":"顶底研究","sub":"","order":1},
    {"path":"top_base/top_watch.html","title":"牛顶监测","group":"顶底研究","sub":"","order":999},
    {"path":"etf/etf_share.html","title":"ETF 份额变动","group":"资金结构","sub":"","order":1},
    {"path":"etf/etf_gjd_report.html","title":"国家队行为框架","group":"资金结构","sub":"","order":2}
  ];
  /* NAV:END */

  /* ================= 1. 主题控制逻辑 ================= */

  // 更新主题切换按钮的文案和图标
  const updateThemeBtn = (theme) => {
    // 两个入口共用一套文案：PC 在侧栏头部，H5 是悬浮按钮
    ['themeToggle', 'themeToggleFab'].forEach((id) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      // 只保留图标，避免文字将按钮撑破
      btn.innerHTML = theme === 'light' ? '🌙' : '☀️';
      btn.title = theme === 'light' ? '切换深色' : '切换浅色';
    });
  };

  // 当前主题：优先看 <html> 上的类（由本文件 initTheme 打到 documentElement 上）
  const currentTheme = () => {
    if (document.documentElement.classList.contains('theme-light')) return 'light';
    if (document.documentElement.classList.contains('theme-dark')) return 'dark';
    if (document.body && document.body.classList.contains('theme-light')) return 'light';
    return 'dark';
  };

  // 应用主题：html 与 body 同步，避免只改 body 时根变量不一致
  const applyTheme = (theme) => {
    [document.documentElement, document.body].forEach((el) => {
      if (!el) return;
      el.classList.remove('theme-light', 'theme-dark');
      el.classList.add(`theme-${theme}`);
    });
    updateThemeBtn(theme);
    window.dispatchEvent(new CustomEvent('themeChanged', { detail: { theme } }));
  };

  // 手动选择的主题只在 12 小时内有效：昨晚选了深色、第二天白天再看还是深色，
  // 就是这里没有过期时间导致的。超过 12 小时就回到「按时间自动」。
  const THEME_TTL = 12 * 60 * 60 * 1000;

  const readSavedTheme = () => {
    try {
      const raw = localStorage.getItem('site-theme');
      if (!raw) return null;
      if (raw === 'light' || raw === 'dark') return { theme: raw, ts: 0 };  // 旧格式：无时间戳，按过期处理
      const obj = JSON.parse(raw);
      if (obj && (obj.theme === 'light' || obj.theme === 'dark')) return obj;
    } catch (e) { /* 坏数据直接忽略 */ }
    return null;
  };

  const autoTheme = () => {
    const hour = new Date().getHours();
    return (hour >= 7 && hour < 19) ? 'light' : 'dark';   // 白天 7:00–19:00 用浅色
  };

  // 初始化主题
  const initTheme = () => {
    const saved = readSavedTheme();
    const fresh = saved && saved.ts && (Date.now() - saved.ts) < THEME_TTL;
    applyTheme(fresh ? saved.theme : autoTheme());
  };

  // 手动切换主题
  const toggleTheme = () => {
    const isLight = currentTheme() === 'light';
    const newTheme = isLight ? 'dark' : 'light';
    localStorage.setItem('site-theme', JSON.stringify({ theme: newTheme, ts: Date.now() }));
    applyTheme(newTheme);
  };



  /* ================= 1.4 H5 悬浮主题按钮 =================
     主题按钮原本在侧栏头部，而 H5 上侧栏是抽屉（默认移出屏幕），手机上切不了主题。
     窄屏另挂一个悬浮按钮；手机端不做导航栏，靠返回回到首页再切页面。 */
  const mountFabThemeBtn = () => {
    if (document.getElementById('themeToggleFab')) return;
    const btn = document.createElement('button');
    btn.id = 'themeToggleFab';
    btn.className = 'fab fab-theme';
    btn.type = 'button';
    btn.title = '切换深浅色';
    btn.addEventListener('click', toggleTheme);
    document.body.appendChild(btn);
    updateThemeBtn(currentTheme());
  };

  /* ================= 1.5 侧边栏导航自动渲染 ================= */
  /* 页面只写：<nav class="sidebar-menu" data-nav></nav>
     导航项来自 nav.js（common/build_nav.py 扫描项目内所有 html 生成）。
     链接用「站点根 + path」的绝对地址，根由本脚本的 src 反推，
     因此不管页面在第几层目录都不会拼错路径。 */

  const siteRoot = () => {
    const tail = '/common/common.js';
    const tag = Array.from(document.scripts)
      .find(sc => (sc.getAttribute('src') || '').indexOf('common/common.js') >= 0);
    if (tag) {
      const u = new URL(tag.src, location.href);
      if (u.pathname.endsWith(tail)) {
        return u.origin + u.pathname.slice(0, u.pathname.length - tail.length + 1);
      }
    }
    return location.origin + '/';
  };

  /* 页面不必手写 <aside>；只写
       <div class="app-layout"><main class="main-content">…</main></div>
     侧栏骨架（品牌 + 主题/收起按钮 + 导航容器）在这里自动补齐。 */
  const mountSidebar = () => {
    if (document.querySelector('.sidebar')) return;   // 页面自己写了，就尊重它
    const layout = document.querySelector('.app-layout');
    if (!layout) return;

    const aside = document.createElement('aside');
    aside.className = 'sidebar';
    aside.id = 'sidebar';
    aside.innerHTML = '<div class="sidebar-header">'
      + '<a class="brand" href="' + siteRoot() + '">'
      + '<span class="brand-logo"><svg viewBox="0 0 24 24"><path d="M4 18 L9 11 L13 14 L20 5"/><path d="M15 5 H20 V10"/></svg></span>'
      + '<span class="brand-title">数据中心</span></a>'
      + '<div class="header-actions">'
      + '<button class="theme-toggle-btn" id="themeToggle" title="切换深浅色">🌙</button>'
      + '<button class="sidebar-toggle" id="sidebarToggle" title="收起侧边栏">☰</button>'
      + '</div></div>'
      + '<nav class="sidebar-menu" data-nav></nav>';
    layout.insertBefore(aside, layout.firstChild);

    // 骨架来得比 initTheme 晚，这里补一次图标
    updateThemeBtn(currentTheme());
  };

  const renderNav = () => {
    const holder = document.querySelector('[data-nav]') || document.querySelector('.sidebar-menu');
    if (!holder) return;
    if (!NAV_PAGES.length) { holder.style.display = 'none'; return; }

    const root = siteRoot();
    const self = (document.body.dataset.page || '').toLowerCase();
    const path = decodeURIComponent(location.pathname).toLowerCase();
    const isOn = p => self
      ? p.path.toLowerCase() === self
      : path.endsWith('/' + p.path.toLowerCase());

    /* 一级 group -> 二级 sub -> 页面 */
    const groups = new Map();
    for (const p of NAV_PAGES) {
      if (!groups.has(p.group)) groups.set(p.group, new Map());
      const subs = groups.get(p.group);
      const sub = p.sub || '';
      if (!subs.has(sub)) subs.set(sub, []);
      subs.get(sub).push(p);
    }

    holder.innerHTML = Array.from(groups.entries()).map(([group, subs]) => `
      <div class="menu-group">
        <div class="menu-title">${group}</div>
        ${Array.from(subs.entries()).map(([sub, items]) => `
          ${sub ? `<div class="menu-subtitle">${sub}</div>` : ''}
          ${items.map(p => `<a class="menu-item${isOn(p) ? ' current' : ''}"
              href="${root}${encodeURI(p.path)}"${isOn(p) ? ' aria-current="page"' : ''}>${p.title}</a>`).join('')}
        `).join('')}
      </div>`).join('');
  };

  /* ================= 2. 侧边栏逻辑 ================= */

  const initSidebar = () => {
    const appLayout = document.querySelector('.app-layout');
    const sidebarToggle = document.getElementById('sidebarToggle');

    // 如果页面没有侧边栏，直接退出
    if (!appLayout || !sidebarToggle) return;

    // 动态创建一个固定在页面左上角的“展开按钮”
    const expandBtn = document.createElement('button');
    expandBtn.id = 'sidebarExpandBtn';
    expandBtn.className = 'sidebar-expand-btn';
    expandBtn.innerHTML = '☰';
    expandBtn.title = '展开侧边栏';
    document.body.appendChild(expandBtn);

    // 侧栏折叠只改布局宽度、不会触发 window.resize，ECharts 会停在旧宽度（右边留白）。
    // 等 0.3s 的宽度过渡结束再补发一次 resize，各页已有监听会重算尺寸。
    const refitCharts = () => setTimeout(() => window.dispatchEvent(new Event('resize')), 340);

    // 点击侧边栏内的折叠按钮（手机端侧栏不显示，这条只会在大屏触发）
    sidebarToggle.addEventListener('click', () => {
      appLayout.classList.add('collapsed');
      expandBtn.style.display = 'flex'; // 显示左上角的悬浮展开按钮
      refitCharts();
    });

    // 点击悬浮的展开按钮
    expandBtn.addEventListener('click', () => {
      appLayout.classList.remove('collapsed');
      expandBtn.style.display = 'none'; // 隐藏悬浮按钮
      refitCharts();
    });

    // 监听窗口大小变化：窄屏不显示展开按钮，大屏折叠态保持显示
    window.addEventListener('resize', () => {
      if (window.innerWidth <= 768) {
        expandBtn.style.display = 'none';
      } else if (appLayout.classList.contains('collapsed')) {
        expandBtn.style.display = 'flex';
      }
    });
  };


  /* ================= 3. 导航菜单高亮 ================= */

  const highlightMenu = () => {
    const path = decodeURIComponent(window.location.pathname);
    const menuItems = document.querySelectorAll('.menu-item');

    menuItems.forEach(link => {
      const href = link.getAttribute('href');
      if (!href) return;
      // href 是站点根绝对地址，不能直接和当前 pathname 的末段比较
      const linkPath = decodeURIComponent(new URL(href, location.href).pathname);
      link.classList.toggle('active', linkPath === path);
    });
  };


  /* ================= 4. 页面初始化 ================= */

  // 公共骨架尽早挂载：脚本放在正文末尾、数据脚本之前，解析到这里就把侧栏铺好，
  // 避免大数据文件解析完后侧栏才出现、主内容突然右移。
  const initCommon = () => {
    initTheme();
    mountFabThemeBtn();   // 先挂悬浮按钮，侧栏还没渲染也能切主题
    mountSidebar();
    renderNav();
    const themeBtn = document.getElementById('themeToggle');
    if (themeBtn) {
      themeBtn.addEventListener('click', toggleTheme);
    }
    initSidebar();
    if (!document.querySelector('.menu-item.current')) highlightMenu();
  };

  if (document.body) {
    initCommon();
  } else {
    document.addEventListener('DOMContentLoaded', initCommon, { once: true });
  }

})();

/* =========================================================
   5. 跨页面通用工具（window 挂载）
   ========================================================= */

window.$  = window.$  || (id => document.getElementById(id));

window.formatNumber = (n, d = 2) => {
  const v = Number(n);
  if (n === null || n === undefined || n === '' || !isFinite(v)) return '—';   // 各页原来各自判空，统一到这里
  return v.toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
};
window.fmt = window.formatNumber;

// #rrggbb / #rgb → rgba()，各页原来各写一份 alpha/rgba
window.rgba = (hex, a) => {
  const h = String(hex).replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

// 图表的 window.resize + 容器尺寸监听：原来每张图都抄一遍
window.autoResizeChart = (getChart, el) => {
  const resize = () => { const c = getChart(); if (c) c.resize(); };
  window.addEventListener('resize', resize);
  if (window.ResizeObserver && el) new ResizeObserver(resize).observe(el);
};

window.sortByDate = (arr) =>
  arr.slice().sort((a, b) => a.date.localeCompare(b.date));

window.debounce = (fn, wait = 250) => {
  let timer = null;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), wait);
  };
};

// 各页都抄过一遍的「脚本可能比 DOM 先跑」启动判断：DOM 没好就等 DOMContentLoaded，否则立刻执行
window.onReady = (fn) => {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
  else fn();
};

// 切主题后统一在下一帧重绘：合并同一帧内的多次重绘请求，且保证自定义事件处理里读到的是新配色
window.onTheme = (fn) => window.addEventListener('themeChanged', () => requestAnimationFrame(fn));

window.getChartTheme = () => {
  const isLight = document.documentElement.classList.contains('theme-light')
    || (document.body && document.body.classList.contains('theme-light'));
  return {
    isLight,
    text: isLight ? '#6b7280' : '#8ba0bd',
    grid: isLight ? '#f3f4f6' : 'rgba(139,160,189,0.08)',
    axis: isLight ? '#e5e7eb' : 'rgba(139,160,189,0.2)',
    tooltipBg: isLight ? '#ffffff' : 'rgba(17, 28, 48, 0.96)',
    tooltipBorder: isLight ? '#e5e7eb' : '#22314d',
    tooltipText: isLight ? '#1f2937' : '#e6edf7',
    crossLine: isLight ? '#d1d5db' : 'rgba(139,160,189,0.4)',
    crossLabelBg: isLight ? '#9ca3af' : '#22314d',
    crossLabelText: '#ffffff',
    zoomBorder: isLight ? '#e5e7eb' : '#22314d',
    zoomFill: isLight ? 'rgba(37,99,235,.08)' : 'rgba(56,189,248,.15)',
    zoomText: isLight ? '#6b7280' : '#8ba0bd',
    zoomHandle: isLight ? '#2563eb' : '#38bdf8',
    lineBlue: isLight ? '#2563eb' : '#38bdf8',
    lineYellow: isLight ? '#f59e0b' : '#fbbf24',
    lineRed: isLight ? '#ef4444' : '#f87171',
    lineGreen: isLight ? '#10b981' : '#34d399',
    linePurple: isLight ? '#8b5cf6' : '#c084fc',
  };
};

/* =========================================================
   6. 日期 / 时间工具（跨页面复用）
   ========================================================= */

// Date 对象 → 'YYYY-MM-DD'
window.formatDate = (d) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

// 某日期所在周的周一（'YYYY-MM-DD'）
window.getWeekKey = (dateStr) => {
  const d = new Date(dateStr + 'T00:00:00');
  const day = d.getDay() || 7;
  const monday = new Date(d);
  monday.setDate(d.getDate() - day + 1);
  return window.formatDate(monday);
};

// 月份偏移（返回 'YYYY-MM-DD'）
window.shiftMonths = (dateStr, months) => {
  const d = new Date(dateStr + 'T00:00:00');
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() - months);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};

// 月份字符串 'YYYY-MM' → 月序号（0 起）；趋势推演、月度 K 线都靠它算月差
window.ymToIndex = (ym) => {
  const p = String(ym).split('-');
  return parseInt(p[0], 10) * 12 + parseInt(p[1], 10) - 1;
};

// 月序号 → 月份字符串 'YYYY-MM'（与 ymToIndex 互逆）
window.indexToYM = (i) => Math.floor(i / 12) + '-' + String(i % 12 + 1).padStart(2, '0');

// Lightweight Charts 时间 → 'YYYY-MM-DD'
window.toTimeStr = (t) => {
  if (!t) return null;
  if (typeof t === 'string') return t;
  if (typeof t === 'number') return new Date(t * 1000).toISOString().slice(0, 10);
  if (typeof t === 'object' && t.year !== undefined) {
    return `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
  }
  return null;
};

// 日期数组（升序）中找 >= target 的最近值
window.nearestOnOrAfter = (dates, target) => {
  for (let i = 0; i < dates.length; i++) if (dates[i] >= target) return dates[i];
  return null;
};

// 日期数组（升序）中找 <= target 的最近值
window.nearestOnOrBefore = (dates, target) => {
  for (let i = dates.length - 1; i >= 0; i--) if (dates[i] <= target) return dates[i];
  return null;
};

// 读取 CSS 变量（带 fallback）
window.getCssVar = (name, fallback) => {
  const v = getComputedStyle(document.body).getPropertyValue(name);
  return (v && v.trim()) || fallback;
};

/* =========================================================
   7. 通用数据聚合与数学拟合
   ========================================================= */

// 聚合 OHLC（月线 / 周线），输入为对象数组
window.aggregateOHLC = (daily, gran) => {
  const groups = new Map();
  for (const r of daily) {
    if (r.open == null || r.high == null || r.low == null || r.close == null) continue;
    const key = gran === 'month' ? r.date.slice(0, 7) : window.getWeekKey(r.date);
    const g = groups.get(key);
    if (!g) groups.set(key, { key, open: r.open, high: r.high, low: r.low, close: r.close });
    else {
      if (r.high > g.high) g.high = r.high;
      if (r.low < g.low) g.low = r.low;
      g.close = r.close;
    }
  }
  return Array.from(groups.values()).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
};

// 最小二乘线性拟合：输入 [{x, y}]，返回预测函数 x => y；点数 < 2 或退化时返回 null
window.fitTrend = (points) => {
  if (!points || points.length < 2) return null;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (const p of points) { sx += p.x; sy += p.y; sxy += p.x * p.y; sxx += p.x * p.x; }
  const n = points.length;
  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const slope = (n * sxy - sx * sy) / denom;
  const intercept = (sy - slope * sx) / n;
  return (x) => slope * x + intercept;
};

// N 天前的差值（用于排行榜周/月/季变化）
window.diffOverDays = (pts, days, field = 'shares_yi') => {
  if (!pts || !pts.length) return 0;
  const last = pts[pts.length - 1];
  const targetStr = new Date(new Date(last.date + 'T00:00:00Z').getTime() - days * 86400000)
    .toISOString().slice(0, 10);
  let base = pts[0];
  for (let i = pts.length - 1; i >= 0; i--) {
    if (pts[i].date <= targetStr) { base = pts[i]; break; }
  }
  return last[field] - base[field];
};

/* =========================================================
   8. ECharts 通用组件
   ========================================================= */

// 构造 inside + slider 两个 dataZoom
window.buildDataZoom = (range, isMobile, bottom, theme, extra = {}) => {
  const base = {
    height: isMobile ? 14 : 18, bottom: bottom,
    borderColor: theme.zoomBorder, fillerColor: theme.zoomFill,
    handleStyle: { color: theme.zoomHandle },
    textStyle: { fontSize: isMobile ? 9 : 11, color: theme.zoomText },
    dataBackground: { lineStyle: { color: theme.axis }, areaStyle: { color: theme.grid } }
  };
  return [
    Object.assign({ type: 'inside' }, range),
    Object.assign({ type: 'slider' }, base, extra, range)
  ];
};

// 坐标轴骨架：横轴留一条轴线、不要竖网格；纵轴不要轴线、要横向网格。
// 各页原来每个 xAxis/yAxis 都抄一遍这三段，改配色还得逐个改，这里收成两个构造器。
window.axX = (theme, label = {}) => ({
  axisLine: { lineStyle: { color: theme.axis } },
  axisTick: { show: false },
  splitLine: { show: false },
  axisLabel: label.show === false ? { show: false } : { color: theme.text, ...label },
});

window.axY = (theme, label = {}, line = {}) => ({
  axisLine: { show: false },
  axisTick: { show: false },
  splitLine: { lineStyle: { color: theme.grid, ...line } },
  axisLabel: { color: theme.text, ...label },
});

// 统一 ECharts 轴触发的 tooltip 配置
window.buildAxisTooltip = (theme, formatter, opts = {}) => ({
  trigger: 'axis',
  axisPointer: {
    type: 'cross',
    label: { backgroundColor: theme.crossLabelBg, color: theme.crossLabelText },
    crossStyle: { color: theme.crossLine },
    lineStyle: { color: theme.crossLine },
  },
  confine: true,
  backgroundColor: theme.tooltipBg,
  borderColor: theme.tooltipBorder,
  borderWidth: 1,
  textStyle: { color: theme.tooltipText },
  extraCssText: 'box-shadow: 0 4px 12px rgba(0,0,0,.1); border-radius: 6px;',
  formatter,
  ...opts,
});

// 公共 K 线 (Candlestick) 悬浮框排版
window.formatCandlestickTooltip = (theme, params, getDataFn) => {
  if (!params || !params.length) return '';
  const p = params.find(item => item.seriesType === 'candlestick');
  if (!p) return '';
  const d = getDataFn(p.dataIndex);
  if (!d) return '';
  const upCls = d.close >= d.open;
  const color = upCls ? theme.lineRed : theme.lineGreen;

  let html = `<div style="font-weight:600;margin-bottom:4px;font-size:13px;">${d.date}</div><div style="font-size:12px;line-height:1.75;">`;
  html += `<div>开盘：<b>${d.open.toFixed(2)}</b></div>`;
  html += `<div>最高：<b>${d.high.toFixed(2)}</b></div>`;
  html += `<div>最低：<b>${d.low.toFixed(2)}</b></div>`;
  html += `<div>收盘：<b style="color:${color}">${d.close.toFixed(2)}</b></div>`;

  if (d.prevClose != null) {
    const chg = (d.close / d.prevClose - 1) * 100;
    html += `<div>涨跌幅：<b style="color:${chg >= 0 ? theme.lineRed : theme.lineGreen}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</b></div>`;
  }
  return html + '</div>';
};