/* ================= 合并宽基 + 行业数据 ================= */
window.__ETF_SHARE_DATA__ = {
  meta:   { ...(window.__ETF_SHARE_BROAD__?.meta  || {}) },
  series: { ...(window.__ETF_SHARE_BROAD__?.series || {}) },
};

/* ================= 分组定义 ================= */
window.__ETF_GROUPS__ = [
  { "name": "科创板50",         "codes": ["588080","588000","588050"],           "category": "broad" },
  { "name": "沪深300",  "codes": ["510300", "510310","159919","510330"], "category": "broad" },
  { "name": "创业系列",           "codes": ["159915", "159952","159949","159977"], "category": "broad" },
  { "name": "中证500",          "codes": ["510500","159922",'512500'],"category": "broad" },
  { "name": "中证1000",          "codes": ["512100","560010"],"category": "broad" },
  { "name": "其他",          "codes": ["510050","515800","563300"],"category": "broad" },
  { "name": "🆕 待观察", "codes": [], "category": "sector" },
  { "name": "半导体", "codes": ["588170","588710","159558","159516"], "category": "sector" },
  { "name": "通信/芯片", "codes": ["515880","588200"], "category": "sector" },
  { "name": "AI应用",       "codes": ["159852","513330","513180"], "category": "sector" },
  { "name": "机器人/AI/军工龙头",     "codes": ["562500","159819","512710"], "category": "sector" },
  { "name": "医疗/创新药",     "codes": ["159992","512170"], "category": "sector" },
  { "name": "化工",       "codes": ["159870"], "category": "sector" },
  { "name": "消费",   "codes": ["159865","512690"], "category": "sector" },
  { "name": "有色金属/黄金",   "codes": ["512400","518880"], "category": "sector" },
  { "name": "券商/银行/红利低波",       "codes": ["512000","512800","512890"], "category": "sector" },
];

/* ================= 主逻辑 ================= */
(function () {
  "use strict";

  // ★ common.js 已在 HTML 中先于本脚本加载，直接解构公共工具
  //   （formatNumber 别名 fmt；toTimeStr / diffOverDays / sortByDate 均为 window 上已有）
  const { formatNumber: fmt, sortByDate, toTimeStr, diffOverDays } = window;

  const DATA = window.__ETF_SHARE_DATA__;
  const gridEl = document.getElementById("charts-grid");

  if (!DATA || !DATA.series || !Object.keys(DATA.series).length) {
    gridEl.outerHTML = '<div class="empty">未找到数据文件，或数据为空。</div>';
    return;
  }

  const GROUPS = window.__ETF_GROUPS__ || [];
  if (!GROUPS.length) {
    gridEl.outerHTML = '<div class="empty">HTML 中未配置 __ETF_GROUPS__ 分组信息。</div>';
    return;
  }

  const SPLIT_EVENTS = {
    "510300": [{ date: "2021-02-24", ratio: "1:3", type: "split" }],
    "588000": [{ date: "2020-11-09", ratio: "1:0.6945", type: "merge" }],
    "588080": [{ date: "2020-11-09", ratio: "1:0.7006", type: "merge" }],
    "510310": [{ date: "2024-09-20", ratio: "1:0.4998", type: "merge" }],
    "510500": [{ date: "2022-08-26", ratio: "1:1.1454", type: "split" }],
    "512170": [{ date: "2021-02-24", ratio: "1:3", type: "split" }],
    "512710": [{ date: "2021-03-19", ratio: "1:2", type: "split" }],
    "512690": [{ date: "2021-05-14", ratio: "1:2", type: "split" }],
    "512890": [{ date: "2021-10-22", ratio: "1:2", type: "split" }],
    "512800": [{ date: "2025-07-04", ratio: "1:2", type: "split" }],
    "512000": [{ date: "2025-08-01", ratio: "1:2", type: "split" }],
    "159516": [
      { date: "2026-03-27", ratio: "1:2", type: "split" },
      { date: "2026-07-09", ratio: "1:2", type: "split" },
    ],
    "515880": [
      { date: "2026-02-02", ratio: "1:3", type: "split" },
      { date: "2026-07-03", ratio: "1:2", type: "split" },
    ],
    // 2026 年科创板半导体/芯片那一批高净值 ETF 的拆分（原表漏标）
    "588170": [{ date: "2026-07-03", ratio: "1:3", type: "split" }],
    "588200": [{ date: "2026-07-20", ratio: "1:3", type: "split" }],
    "588710": [{ date: "2026-08-14", ratio: "1:3", type: "split" }],
    "159558": [{ date: "2026-07-08", ratio: "1:3", type: "split" }],
    // 更早漏掉的两次
    "159977": [{ date: "2025-09-12", ratio: "1:2", type: "split" }],
    "159922": [{ date: "2024-11-29", ratio: "1:2.5", type: "split" }],
  };

  const NAME_MAP = {};
  function rebuildNameMap() {
    Object.entries(DATA.meta || {}).forEach(([code, m]) => {
      if (m && m.name) NAME_MAP[code] = m.name;
    });
  }
  rebuildNameMap();

  // 【修复】配色改成「组内按序号取色」，并且色板扩到 6 色、两套主题都能分辨：
  // 原来按全局 code 序号滚动取色，一组四只很可能拿到两个相近色（青 #22d3ee、蓝绿 #2dd4bf
  // 挤在一起），图例上分不清谁是谁；而且部分颜色只在深色底上好看，浅色主题下发白。
  // 现在这 6 色按「色相拉开 + 明度接近」挑的（蓝/琥珀/绿/红/紫/青），
  // 在 #ffffff 与 #0b1220 两种底色下都清晰、两两可分；组内按顺序取，最多用 6 色。
  const PALETTE = [
    "#3b82f6",  // 1 蓝
    "#f59e0b",  // 2 琥珀
    "#22c55e",  // 3 绿
    "#ef4444",  // 4 红
    "#a855f7",  // 5 紫
    "#06b6d4",  // 6 青
  ];


  function buildColorMap(group) {
    // 【修复】严格按组内顺序取色（第 1 只蓝、第 2 只橙、第 3 只绿、第 4 只品红），
    // 同一只在别的组里出现也不会把颜色带过来，保证「同图里四色一眼可分」。
    const m = {};
    (group.codes || []).forEach((c, i) => { m[c] = PALETTE[i % PALETTE.length]; });
    return m;
  }

  /* Lightweight Charts 不会读取 CSS 变量，明暗切换时手动同步配色 */
  function chartTheme() {
    const isLight = document.body.classList.contains("theme-light");
    return {
      text: isLight ? "#4b5563" : "#8ba0bd",
      grid: isLight ? "rgba(107,114,128,0.08)" : "rgba(139,160,189,0.06)",
      cross: isLight ? "rgba(107,114,128,0.35)" : "rgba(139,160,189,0.3)",
      labelBg: isLight ? "#6b7280" : "#22314d",
    };
  }

  const pointsOf = (code) => sortByDate(DATA.series[code] || []);
  const nameOf = (code) => NAME_MAP[code] || code;

  const stripETF = (name) => (name || "").replace(/ETF/g, "");
  const shortName = (code) => stripETF(nameOf(code));

  // 只保留真实有数据的代码，避免切到空 Tab 后图表一片空白
  const codesWithData = (g) => (g.codes || []).filter((c) => (DATA.series[c] || []).length > 0);

  const groupHasData = (g) =>
    Array.isArray(g.codes) &&
    g.codes.length > 0 &&
    g.codes.some((c) => (DATA.series[c] || []).length > 0);

  function buildTabs(group) {
    const codes = codesWithData(group);
    if (codes.length > 1) {
      return [
        { label: "全部", codes: codes.slice() },
        ...codes.map(c => ({ label: shortName(c), codes: [c] }))
      ];
    }
    return null;
  }

  // === 表格单元格模板（三个看板共用同一套右对齐 / 涨跌色） ===
  const signed = (v, digits) => (v > 0 ? "+" : "") + (digits === undefined ? fmt(v) : v.toFixed(digits));
  const numCell = (v) => `<td class="num">${fmt(v)}</td>`;
  const diffCell = (v) => {
    const cls = v > 0 ? "text-up" : (v < 0 ? "text-down" : "text-flat");
    return `<td class="num ${cls} d-val">${signed(v)}</td>`;
  };

  /* 遍历某一分类（宽基/行业）下的全部代码 */
  function eachCodeInCategory(category, fn) {
    GROUPS.forEach((g) => {
      if ((g.category || "broad") !== category) return;
      (g.codes || []).forEach(fn);
    });
  }

  /* 事件日期是否落在该代码的现有数据区间内（区间外的只在公告板公示） */
  const inData = (pts, date) => pts.length > 0 && date >= pts[0].date && date <= pts[pts.length - 1].date;

  /* 按指定指标排序后取前 n 条 */
  function sortTop(items, pick, sort, n) {
    const dir = sort.order === "desc" ? -1 : 1;
    return items.slice().sort((a, b) => (pick(a) - pick(b)) * dir).slice(0, n);
  }

  const rangeBtns    = Array.from(document.querySelectorAll(".range-btn"));
  const modeBtns     = Array.from(document.querySelectorAll(".mode-btn"));
  const categoryBtns = Array.from(document.querySelectorAll(".category-btn"));

  let currentMode = "abs";
  let currentCategory = "broad";
  let chartInstances = [];
  let isSyncingTime = false;
  let isSyncingCrosshair = false;
  let currentRangeMonths = 6;

  /* 一组代码的交易日并集（升序） */
  const datesOf = (codes) =>
    [...new Set(codes.flatMap((c) => (DATA.series[c] || []).map((p) => p.date)))].sort();

  /* 卡片显隐判断：图表的显隐都挂在 .chart-card 的 display 上 */
  const cardOf = (idx) => document.getElementById(`card-${idx}`);
  const cardVisible = (idx) => {
    const c = cardOf(idx);
    return !!c && c.style.display !== "none";
  };

  /* ---------- 行业数据按需加载 ----------
     首屏只加载宽基数据（约 1.3MB）；点「行业」时再拉 sector 文件，
     避免每次打开都先解析 1.1MB 暂时用不到的数据。 */
  let sectorState = "idle";   // idle / loading / loaded / error
  let sectorPromise = null;

  function mergeSectorData() {
    const ext = window.__ETF_SHARE_SECTOR__;
    if (!ext || !ext.series) throw new Error("行业数据为空");

    Object.assign(DATA.meta || (DATA.meta = {}), ext.meta || {});
    Object.assign(DATA.series || (DATA.series = {}), ext.series || {});

    rebuildNameMap();
  }

  /* 图例 / 组内 Tab 的 HTML，初始渲染与行业数据补载后共用 */
  const legendHtml = (g) => {
    const cmap = buildColorMap(g);
    return codesWithData(g).map((c) =>
      `<span class="legend-item"><i style="background:${cmap[c]}"></i>${shortName(c)}</span>`
    ).join("");
  };

  const tabsHtml = (g, idx) => {
    const tabs = buildTabs(g);
    if (!tabs) return "";
    return `<div class="group-tabs" id="tabs-${idx}">${tabs.map((t, ti) =>
      `<button class="tab-btn${ti === 0 ? " active" : ""}" data-tab="${ti}">${t.label}</button>`
    ).join("")}</div>`;
  };

  function refreshCardMeta(g, idx) {
    const card = cardOf(idx);
    if (!card) return;

    const legend = card.querySelector(".chart-legend");
    if (legend) legend.innerHTML = legendHtml(g);

    const oldTabs = card.querySelector(`#tabs-${idx}`);
    const html = tabsHtml(g, idx);
    if (html && oldTabs) oldTabs.outerHTML = html;
    else if (html) card.querySelector(".chart-header")?.insertAdjacentHTML("beforeend", html);
    else if (oldTabs) oldTabs.remove();
  }

  function loadSectorData() {
    if (sectorState === "loaded") return Promise.resolve();
    if (sectorState === "loading") return sectorPromise;

    sectorState = "loading";
    sectorPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "etf_share_data_sector.js";
      s.async = true;
      s.onload = () => {
        try {
          mergeSectorData();
          GROUPS.forEach((g, idx) => {
            if ((g.category || "broad") === "sector") refreshCardMeta(g, idx);
          });
          sectorState = "loaded";
          resolve();
        } catch (err) {
          sectorState = "error";
          reject(err);
        }
      };
      s.onerror = () => {
        sectorState = "error";
        reject(new Error("行业数据文件加载失败"));
      };
      document.head.appendChild(s);
    });
    return sectorPromise;
  }

  // 历史拆分/合并默认收起，点按钮才展开
  let annOpen = false;

  function renderAnnouncementBoard(category) {
    const board = document.getElementById("announcement-board");
    if (!board) return;

    const rows = [];
    // 公告只公示「图上不会出现」的事件（早于或晚于现有数据）
    eachCodeInCategory(category, (code) => {
      const pts = pointsOf(code);
      (SPLIT_EVENTS[code] || []).forEach((ev) => {
        if (!inData(pts, ev.date)) rows.push({ ...ev, code, name: nameOf(code) });
      });
    });

    const toggle = document.getElementById("ann-toggle");
    if (!rows.length) {
      board.style.display = "none";
      if (toggle) toggle.style.display = "none";
      return;
    }

    rows.sort((a, b) => a.date.localeCompare(b.date));

    renderAbTable(board, {
      title: "历史拆分 / 合并",
      sub: `${category === "sector" ? "行业" : "宽基"} · 早于现有数据，直接公示`,
      cols: [
        { label: "日期", width: "84px" },
        { label: "代码", width: "62px" },
        { label: "名称" },
        { label: "类型", width: "56px" },
        { label: "比例", width: "70px", align: "right" },
      ],
      rows: rows.map((r) => `
        <td>${r.date}</td><td>${r.code}</td><td class="cell-name" title="${r.name}">${r.name}</td>
        <td><span class="ab-tag ${r.type}">${r.type === "split" ? "拆分" : "合并"}</span></td>
        <td class="num">${r.ratio}</td>`),
    });

    board.style.display = annOpen ? "block" : "none";
    if (toggle) {
      toggle.style.display = "inline-flex";
      toggle.classList.toggle("open", annOpen);
    }
  }

// === 看板表格：colgroup + 可选排序表头 + 行 ===
  //    cols[].sort 有值时该表头可点；sort = { key, order }，onSort 由调用方决定重排后重画
  //    note 显示在标题最右侧（例：昨日单日全池合计）
  function renderAbTable(board, cfg) {
    const { title, sub, note, cols, rows, sort, onSort } = cfg;
    const icon = (k) => (!sort ? "" : sort.key !== k ? "↕" : (sort.order === "desc" ? "▼" : "▲"));
    const thCls = (c) => [
      c.sort ? "sortable" : "",
      c.sort && sort && sort.key === c.sort ? "active-sort" : "",
      c.align === "right" ? "num" : "",
    ].filter(Boolean).join(" ");

    board.innerHTML = `
      <div class="ab-title">
        ${title}
        <span class="ab-sub">（${sub}）</span>
        ${note ? `<span class="ab-note">${note}</span>` : ""}
      </div>
      <table>
        <colgroup>${cols.map((c) => `<col${c.width ? ` style="width:${c.width}"` : ""}>`).join("")}</colgroup>
        <thead>
          <tr>${cols.map((c) => {
            const cls = thCls(c);
            const tip = c.tip ? ` title="${c.tip}"` : "";
            return `<th${cls ? ` class="${cls}"` : ""}${c.sort ? ` data-sort="${c.sort}"` : ""}${tip}>${c.label}${c.sort ? " " + icon(c.sort) : ""}</th>`;
          }).join("")}</tr>
        </thead>
        <tbody>${rows.map((r) => `<tr>${r}</tr>`).join("")}</tbody>
      </table>`;

    if (!onSort) return;
    board.querySelectorAll("th.sortable").forEach((th) => {
      th.addEventListener("click", () => onSort(th.dataset.sort));
    });
  }

  // 点表头：同一列换升降序，换列则用该列默认方向
  function toggleSort(sort, key, defaultOrder) {
    if (sort.key === key) {
      sort.order = sort.order === "desc" ? "asc" : "desc";
    } else {
      sort.key = key;
      sort.order = defaultOrder;
    }
  }

  const BOARD_SORT = { key: "changeMonth", order: "desc" };

  // === 份额排行榜：周/月/季变化统一由 common.js 的 diffOverDays 计算 ===
  //    diffOverDays 内部已处理"数据跨度不足时回退到首条"的逻辑
  function renderLeaderboard(category) {
    const board = document.getElementById("leaderboard-board");
    if (!board) return;

    const items = [];
    let date = "";          // 全池最新的那个交易日
    let dayTotal = 0;       // 该交易日全池单日合计变动（亿份）
    eachCodeInCategory(category, (code) => {
      const pts = pointsOf(code);
      if (!pts.length) return;
      const last = pts[pts.length - 1];
      const prev = pts[pts.length - 2];
      const changeDay = prev ? last.shares_yi - prev.shares_yi : 0;
      if (last.date > date) date = last.date;
      items.push({
        code,
        name: nameOf(code),
        date: last.date,
        value: last.shares_yi,
        changeDay,
        changeWeek: diffOverDays(pts, 7),
        changeMonth: diffOverDays(pts, 30),
        changeQuarter: diffOverDays(pts, 90),
        changeYear: diffOverDays(pts, 365),
        changeYear3: diffOverDays(pts, 1095),
      });
    });

    if (!items.length) { board.style.display = "none"; return; }

    // 单日合计只算停在最新交易日的那批，避免个别品种停在旧日期
    items.forEach((it) => { if (it.date === date) dayTotal += it.changeDay; });

    const top = sortTop(items, (it) => it[BOARD_SORT.key], BOARD_SORT, 7);

    renderAbTable(board, {
      title: `${category === "broad" ? "宽基" : "行业"}份额变化排行`,
      sub: "点击表头排序 · 前7名",
      note: `${date} 单日 · 全池合计 ${signed(dayTotal, 1)} 亿份`,
      cols: [
        { label: "#", width: "26px", align: "right" },
        { label: "代码", width: "62px" },
        { label: "名称" },
        { label: "份额(亿)", width: "72px", sort: "value" },
        { label: "昨日", width: "72px", sort: "changeDay" },
        { label: "近一周", width: "74px", sort: "changeWeek" },
        { label: "近一月", width: "74px", sort: "changeMonth" },
        { label: "近三月", width: "74px", sort: "changeQuarter" },
        { label: "近一年", width: "74px", sort: "changeYear" },
        { label: "近三年", width: "74px", sort: "changeYear3", tip: "数据不足三年时按最早一条起算" },
      ],
      rows: top.map((it, i) => `
        <td class="num">${i + 1}</td>
        <td>${it.code}</td>
        <td class="cell-name" title="${it.name}"><span class="nm-full">${it.name}</span><span class="nm-short">${stripETF(it.name)}</span></td>
        ${numCell(it.value)}
        ${diffCell(it.changeDay)}
        ${diffCell(it.changeWeek)}
        ${diffCell(it.changeMonth)}
        ${diffCell(it.changeQuarter)}
        ${diffCell(it.changeYear)}
        ${diffCell(it.changeYear3)}`),
      sort: BOARD_SORT,
      onSort: (key) => {
        toggleSort(BOARD_SORT, key, "desc");
        renderLeaderboard(category);
      },
    });
    board.style.display = "block";
  }

  function initDOM() {
    // 只铺结构，显隐统一由 showCategory 决定，避免两处各设一次 display
    gridEl.innerHTML = GROUPS.map((g, idx) => {
      const category = g.category || "broad";
      return `
        <div class="chart-card" id="card-${idx}" data-category="${category}" style="display: none;">
          <div class="chart-header">
            <div>
              <div class="chart-title">${g.name}</div>
              <div class="chart-legend">${legendHtml(g)}</div>
            </div>
            ${tabsHtml(g, idx)}
          </div>
          <div class="chart-body" id="chart-${idx}"></div>
        </div>
      `;
    }).join("");
  }

  /* 主题相关的图表外观：建图与切换明暗共用同一份，不再各写一遍 */
  const themeOptions = (th) => ({
    layout: {
      background: { type: "solid", color: "transparent" },
      textColor: th.text, fontSize: 11, attributionLogo: false,
    },
    grid: { vertLines: { color: th.grid }, horzLines: { color: th.grid } },
    crosshair: {
      mode: LightweightCharts.CrosshairMode.Normal,
      vertLine: { color: th.cross, width: 1, style: 2, labelBackgroundColor: th.labelBg },
      horzLine: { color: th.cross, width: 1, style: 2, labelBackgroundColor: th.labelBg },
    },
  });

  function createChart(containerId, group, groupIdx) {
    const el = document.getElementById(containerId);
    const chart = LightweightCharts.createChart(el, {
      ...themeOptions(chartTheme()),
      autoSize: true,
      rightPriceScale: { borderColor: "transparent", scaleMargins: { top: 0.12, bottom: 0.06 } },
      leftPriceScale: { visible: false },
      timeScale: {
        borderColor: "transparent",
        rightOffset: 2,
        barSpacing: 4,
        tickMarkFormatter: (time) => {
          // LWC v4 在日线数据下可能传 'YYYY-MM-DD' 字符串，而非 BusinessDay 对象
          let month;
          if (typeof time === "string") {
            month = Number(time.slice(5, 7));
          } else if (typeof time === "object" && time !== null) {
            month = time.month;
          } else {
            month = new Date(time * 1000).getMonth() + 1;
          }
          return Number.isFinite(month) ? `${month}月` : "";
        },
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    });

    const ctx = {
      chart, group, groupIdx,
      seriesList: [], seriesByCode: {}, timeIndex: {}, markerInfo: {},
      splitMarkers: {}, splitEventMap: {},
      colorMap: buildColorMap(group), tabs: buildTabs(group),
      visibleCodes: codesWithData(group)
    };

    if (ctx.tabs && ctx.tabs.length > 1) {
      const tabEls = document.querySelectorAll(`#tabs-${groupIdx} .tab-btn`);
      tabEls.forEach(tabEl => {
        tabEl.addEventListener("click", () => {
          tabEls.forEach(t => t.classList.remove("active"));
          tabEl.classList.add("active");
          const ti = parseInt(tabEl.dataset.tab, 10);
          ctx.visibleCodes = ctx.tabs[ti].codes.slice();
          updateGroupVisibility(ctx);
        });
      });
    }

    bindTooltip(ctx, el);
    bindCrosshairSync(ctx);
    bindTimeScaleSync(ctx);
    return ctx;
  }

  function updateGroupVisibility(ctx) {
    const multi = ctx.visibleCodes.length > 1;
    const isNorm = currentMode === "norm";

    ctx.group.codes.forEach((code) => {
      const s = ctx.seriesByCode[code];
      if (!s) return;

      s.applyOptions({ visible: ctx.visibleCodes.includes(code) });
      const info = ctx.markerInfo[code];
      if (!info) return;

      const peakText = isNorm ? "峰值" : (multi ? "峰" : `峰 ${fmt(info.maxVal)}`);
      const lowText  = isNorm ? "低点" : (multi ? "低" : `低 ${fmt(info.lowVal)}`);

      const markers = [
        { time: info.lowDate, position: "belowBar", color: info.color, shape: "arrowUp", text: lowText },
        { time: info.maxDate, position: "aboveBar", color: info.color, shape: "arrowDown", text: peakText },
        ...(ctx.splitMarkers[code] || []),
      ];

      s.setMarkers(markers);
    });
  }

  function bindTimeScaleSync(ctx) {
    ctx.chart.timeScale().subscribeVisibleTimeRangeChange((range) => {
      if (!range || isSyncingTime) return;
      const fromStr = toTimeStr(range.from);
      const toStr = toTimeStr(range.to);
      if (!fromStr || !toStr) return;

      isSyncingTime = true;
      chartInstances.forEach(otherCtx => {
        if (otherCtx.chart !== ctx.chart) {
          try { otherCtx.chart.timeScale().setVisibleRange({ from: fromStr, to: toStr }); } catch (e) {}
        }
      });

      // 视觉区间落在哪个按钮的窗口内就高亮哪个（月份 => [最小天数, 最大天数]）
      const visibleDays = (new Date(toStr).getTime() - new Date(fromStr).getTime()) / 86400000;
      const RANGE_WINDOW = { "0": [700, Infinity], "12": [300, 400], "6": [150, 200], "3": [70, 110], "1": [0, 45] };
      rangeBtns.forEach((b) => {
        const w = RANGE_WINDOW[b.dataset.months];
        b.classList.toggle("active", !!w && visibleDays > w[0] && visibleDays < w[1]);
      });

      setTimeout(() => { isSyncingTime = false; }, 50);
    });
  }

  function bindCrosshairSync(ctx) {
    ctx.chart.subscribeCrosshairMove((param) => {
      if (isSyncingCrosshair) return;
      isSyncingCrosshair = true;

      chartInstances.forEach(otherCtx => {
        if (otherCtx.chart !== ctx.chart) {
          if (!cardVisible(otherCtx.groupIdx)) return;

          if (!param.time) {
            otherCtx.chart.clearCrosshairPosition();
          } else {
            const currentTimeStr = toTimeStr(param.time);
            const firstVisibleCode = otherCtx.visibleCodes[0] || otherCtx.group.codes[0];
            const idx = otherCtx.timeIndex[firstVisibleCode];

            if (idx && currentTimeStr) {
              const v = idx.get(currentTimeStr);
              if (v !== undefined) {
                const series = otherCtx.seriesByCode[firstVisibleCode];
                if (series) otherCtx.chart.setCrosshairPosition(v, param.time, series);
              }
            }
          }
        }
      });
      setTimeout(() => { isSyncingCrosshair = false; }, 20);
    });
  }

  // === 悬浮窗 ===
  const tooltipEl = document.getElementById("tooltip");
  function bindTooltip(ctx, chartEl) {
    ctx.chart.subscribeCrosshairMove((param) => {
      if (!param.time || !param.point) { tooltipEl.style.display = "none"; return; }

      const dateStr = toTimeStr(param.time);
      let html = `<div class="lw-tooltip-date">${dateStr}</div>`;
      let hasData = false;

      ctx.group.codes.forEach((code) => {
        if (!ctx.visibleCodes.includes(code)) return;
        const series = ctx.seriesByCode[code];
        if (!series) return;
        const d = param.seriesData.get(series);
        if (!d) return;

        hasData = true;
        const nm = nameOf(code);
        let labelHtml = nm === code
          ? `<span class="lw-label">${code}</span>`
          : `<span class="lw-label">${nm}<span class="lw-code">${code}</span></span>`;

        const ev = (ctx.splitEventMap[dateStr] || []).find(e => e.code === code);
        if (ev) {
          const isSplit = ev.type === "split";
          const color = isSplit ? "#fbbf24" : "#38bdf8";
          const txt = isSplit ? "拆" : "合";
          labelHtml += ` <span style="color:${color}; font-size:11px; font-weight:700; margin-left:4px;">${txt}(${ev.ratio})</span>`;
        }

        html += `
          <div class="lw-tooltip-row">
            <span class="lw-dot" style="background:${ctx.colorMap[code]}"></span>
            ${labelHtml}
            <b>${fmt(d.value)}${currentMode === "norm" ? "" : " 亿份"}</b>
          </div>`;
      });

      if (!hasData) { tooltipEl.style.display = "none"; return; }

      tooltipEl.innerHTML = html;
      tooltipEl.style.display = "block";

      const rect = chartEl.getBoundingClientRect();
      const left = Math.min(rect.left + param.point.x + 15, window.innerWidth - tooltipEl.offsetWidth - 10);
      tooltipEl.style.left = left + "px";
      tooltipEl.style.top = rect.top + param.point.y + 15 + "px";
    });

    chartEl.addEventListener("mouseleave", () => tooltipEl.style.display = "none");
  }

  function applyMode(mode) {
    currentMode = mode;
    const isNorm = mode === "norm";

    chartInstances.forEach((ctx) => {
      ctx.seriesList.forEach(s => ctx.chart.removeSeries(s));
      ctx.seriesList = [];
      ctx.seriesByCode = {};
      ctx.timeIndex = {};
      ctx.markerInfo = {};
      ctx.splitMarkers = {};
      ctx.splitEventMap = {};

      if (!cardVisible(ctx.groupIdx)) return;

      ctx.group.codes.forEach((code) => {
        const pts = pointsOf(code);
        if (!pts.length) return;

        const base = pts[0].shares_yi || 1;
        const chartData = pts.map((p) => ({
          time: p.date,
          value: isNorm ? +((p.shares_yi / base) * 100).toFixed(2) : p.shares_yi,
        }));

        const idx = new Map();
        chartData.forEach(d => idx.set(d.time, d.value));
        ctx.timeIndex[code] = idx;

        const color = ctx.colorMap[code];
        const series = ctx.chart.addLineSeries({
          color: color,
          lineWidth: 1.8,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: true,
          crosshairMarkerRadius: 4,
          crosshairMarkerBorderColor: color,
          crosshairMarkerBackgroundColor: color,
        });

        series.setData(chartData);

        let maxPt = pts[0];
        let lowPt = pts[0];

        pts.forEach(p => {
          if (p.shares_yi > maxPt.shares_yi) maxPt = p;
          if (p.shares_yi < lowPt.shares_yi) lowPt = p;
        });

        ctx.markerInfo[code] = {
          color: color,
          lowDate: lowPt.date,
          lowVal: lowPt.shares_yi,
          maxDate: maxPt.date,
          maxVal: maxPt.shares_yi,
        };

        // 早于/晚于现有数据的事件不上图（它们在「历史拆分 / 合并」公告板里公示）
        ctx.splitMarkers[code] = (SPLIT_EVENTS[code] || [])
          .filter((ev) => inData(pts, ev.date))
          .map((ev) => {
            let alignedDate = null;
            for (const p of pts) {
              if (p.date <= ev.date) alignedDate = p.date;
              else break;
            }
            if (!alignedDate) return null;

            if (!ctx.splitEventMap[alignedDate]) ctx.splitEventMap[alignedDate] = [];
            ctx.splitEventMap[alignedDate].push({
              code,
              name: nameOf(code),
              date: ev.date,
              ratio: ev.ratio,
              type: ev.type,
            });

            return {
              time: alignedDate,
              position: ev.type === "split" ? "aboveBar" : "belowBar",
              color: ev.type === "split" ? "#fbbf24" : "#38bdf8",
              shape: ev.type === "split" ? "arrowDown" : "arrowUp",
              text: ev.type === "split" ? "拆" : "合",
            };
          })
          .filter(Boolean);

        ctx.seriesList.push(series);
        ctx.seriesByCode[code] = series;
      });

      if (isNorm && ctx.seriesList.length > 0) {
        const isLight = document.body.classList.contains("theme-light");
        ctx.seriesList[0].createPriceLine({
          price: 100,
          color: isLight ? "rgba(0,0,0,0.18)" : "rgba(255,255,255,0.15)",
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: false,
        });
      }

      updateGroupVisibility(ctx);
    });

    modeBtns.forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
    applyRange(currentRangeMonths);
  }

  function applyRange(months) {
    currentRangeMonths = months;

    rangeBtns.forEach((b) => {
      b.classList.toggle("active", b.dataset.months === String(months));
    });

    // 用“当前可见图表”的并集算区间，避免行业/宽基互相拖着对方的时间轴
    const dates = datesOf(
      chartInstances.filter((ctx) => cardVisible(ctx.groupIdx)).flatMap((ctx) => ctx.group.codes)
    );
    if (!dates.length) return;

    const lastDateStr = dates[dates.length - 1];
    let fromStr = dates[0];

    if (months > 0) {
      const lastDate = new Date(lastDateStr + "T00:00:00");
      const targetDate = new Date(lastDate);
      targetDate.setMonth(targetDate.getMonth() - months);
      const targetTime = targetDate.getTime();

      for (let i = 0; i < dates.length; i++) {
        if (new Date(dates[i] + "T00:00:00").getTime() >= targetTime) {
          fromStr = dates[i];
          break;
        }
      }
    }

    isSyncingTime = true;
    chartInstances.forEach((ctx) => {
      if (!cardVisible(ctx.groupIdx)) return;
      try { ctx.chart.timeScale().setVisibleRange({ from: fromStr, to: lastDateStr }); } catch (e) {}
    });
    setTimeout(() => { isSyncingTime = false; }, 100);
  }

  rangeBtns.forEach((btn) => {
    btn.addEventListener("click", () => { applyRange(parseInt(btn.dataset.months, 10)); });
  });

  function applyChartTheme() {
    const opts = themeOptions(chartTheme());
    chartInstances.forEach((ctx) => ctx.chart.applyOptions(opts));
  }
  onTheme(applyChartTheme);

  modeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.classList.contains("active")) return;
      applyMode(btn.dataset.mode);
    });
  });

  function showCategory(category) {
    currentCategory = category;
    renderAnnouncementBoard(category);
    renderLeaderboard(category);

    document.querySelectorAll(".chart-card").forEach(card => {
      const idx = parseInt(card.id.replace("card-", ""), 10);
      const g = GROUPS[idx];

      if (!groupHasData(g)) {
        card.style.display = "none";
        return;
      }

      if (card.dataset.category === category) {
        card.style.display = "flex";
        const isInit = chartInstances.some(ctx => ctx.groupIdx === idx);
        if (!isInit) {
          const ctx = createChart(`chart-${idx}`, g, idx);
          chartInstances.push(ctx);
        }
      } else {
        card.style.display = "none";
      }
    });

    setTimeout(() => { applyMode(currentMode); }, 50);
  }

  /* 行业数据加载提示：传文案则显示，传 null 则移除 */
  function sectorTip(msg) {
    let tip = document.getElementById("etf-data-loading");
    if (!msg) { if (tip) tip.remove(); return; }
    if (!tip) {
      tip = document.createElement("div");
      tip.id = "etf-data-loading";
      tip.className = "empty";
      gridEl.parentNode.insertBefore(tip, gridEl);
    }
    tip.textContent = msg;
  }

  // 历史拆分/合并：点按钮展开或收起
  const annToggleBtn = document.getElementById("ann-toggle");
  if (annToggleBtn) {
    annToggleBtn.addEventListener("click", () => {
      annOpen = !annOpen;
      renderAnnouncementBoard(currentCategory);
    });
  }

  categoryBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.classList.contains("active")) return;
      categoryBtns.forEach(b => b.classList.remove("active"));
      btn.classList.add("active");

      const category = btn.dataset.category;

      if (category === "sector" && sectorState !== "loaded") {
        sectorTip("行业数据加载中…");
        loadSectorData().then(() => {
          sectorTip(null);
          if (currentCategory === "sector" || btn.classList.contains("active")) {
            showCategory("sector");
          }
        }).catch((err) => {
          sectorTip("行业数据加载失败：" + err.message);
        });
        return;
      }

      showCategory(category);
    });
  });

  initDOM();
  showCategory("broad");


})();