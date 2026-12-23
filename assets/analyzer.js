/* ==========================================================================
   BrandLens 在线分析器
   - 文件解析、统计、图表与报告导出全部在浏览器本地完成
   - 不发起任何网络请求；唯一的外部依赖是本地打包的 SheetJS
   ========================================================================== */
(function () {
  'use strict';

  const MAX_FILE_BYTES = 20 * 1024 * 1024;
  const MAX_ROWS = 50000;
  const MAX_COLS = 80;
  const MAX_GROUP_BARS = 8;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const COLORS = ['#4c6fff', '#7c5cf5', '#0ea5a4', '#e8a33d', '#ef6f9b', '#5b8def', '#38a169', '#8b6f47', '#64748b', '#d97706'];

  const state = {
    fileName: '',
    brand: '未命名项目',
    tables: [],
    active: 0,
    table: null,
    profile: null,
    metric: '__count__',
    dim: '__none__',
    time: '__none__',
    analysis: null,
  };

  const $ = (id) => document.getElementById(id);

  /* ------------------------------ 基础工具 ------------------------------ */
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }
  function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }
  function isBlank(v) {
    return v == null || (typeof v === 'string' && v.trim() === '');
  }
  function fmtNum(n, digits) {
    if (n == null || !isFinite(n)) return '—';
    return Number(n).toLocaleString('zh-CN', {
      maximumFractionDigits: digits == null ? 2 : digits,
      minimumFractionDigits: 0,
    });
  }
  function fmtInt(n) {
    if (n == null || !isFinite(n)) return '—';
    return Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 0 });
  }
  function fmtCompact(n) {
    if (n == null || !isFinite(n)) return '—';
    const abs = Math.abs(n);
    const trim = (s) => s.replace(/\.?0+$/, '');
    if (abs >= 1e12) return trim((n / 1e12).toFixed(2)) + '万亿';
    if (abs >= 1e8) return trim((n / 1e8).toFixed(2)) + '亿';
    if (abs >= 1e4) return trim((n / 1e4).toFixed(2)) + '万';
    return fmtNum(n, 2);
  }
  function fmtPct(x, digits) {
    if (x == null || !isFinite(x)) return '—';
    return (x * 100).toFixed(digits == null ? 1 : digits) + '%';
  }
  function fmtDate(d) {
    if (!(d instanceof Date) || isNaN(d)) return '';
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }
  function trimText(value, max) {
    const s = String(value);
    return s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s;
  }
  function safeFileName(name) {
    return String(name || 'BrandLens').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || 'BrandLens';
  }
  function baseName(name) {
    return String(name || '').replace(/\.[^.]+$/, '') || '未命名项目';
  }

  /* ------------------------------ 字段语义 ------------------------------ */
  function hintsFor(name) {
    const s = String(name || '').trim();
    return {
      time: /(日期|时间|月份|月度|期间|季度|年份|年度|date|time|period|month|year|quarter|week|day)/i.test(s),
      id: /(^id$|^编号$|编号|编码|代码|序号|sku|商品id|用户id|订单号|工号|条码|barcode|(^id[_\s])|([_\s]id$)|_id$)/i.test(s),
      metric: /(销售额|销售金额|营收|营业收入|收入|revenue|sales|gmv|成交额|金额|amount|销量|销售量|volume|quantity|qty|利润|profit|毛利|margin|库存|inventory|价格|price|成本|cost|人数|用户数|数量|count)/i.test(s),
      group: /(类目|品类|类别|分类|大类|小类|子类|渠道|地区|区域|城市|省份|国家|性别|品牌|产品|商品名称|名称|门店|店铺|部门|团队|客户|等级|级别|类型|活动|category|type|channel|region|city|country|segment|group|department|product|brand|store)/i.test(s),
    };
  }

  function parseNumber(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (v instanceof Date || typeof v !== 'string') return null;
    let s = v.trim();
    if (!s) return null;
    s = s.replace(/[,，\s]/g, '').replace(/^[¥￥$€£]/, '');
    if (/%$/.test(s)) s = s.slice(0, -1);
    if (s === '' || s === '-' || s === '+') return null;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function validDate(year, month, day) {
    const y = Number(year); const m = Number(month); const d = Number(day || 1);
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return null;
    if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return dt;
  }

  const MONTHS = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
    may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
    sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  };

  function toDate(value, timeHint) {
    if (value instanceof Date) return isNaN(value) ? null : value;
    if (typeof value === 'number') {
      if (Number.isInteger(value) && value >= 1900 && value <= 2200 && timeHint) {
        return validDate(value, 1, 1);
      }
      return null;
    }
    if (typeof value !== 'string') return null;
    const s = value.trim();
    if (!s) return null;
    let m;

    if ((m = /^((?:19|20|21)\d{2})$/.exec(s))) {
      return timeHint ? validDate(m[1], 1, 1) : null;
    }
    if ((m = /^(\d{4})年$/.exec(s))) return validDate(m[1], 1, 1);
    if ((m = /^(\d{4})\s*[-/.]\s*(\d{1,2})$/.exec(s))) return validDate(m[1], m[2], 1);
    if ((m = /^(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})(?:[T\s].*)?$/.exec(s))) {
      return validDate(m[1], m[2], m[3]);
    }
    if ((m = /^(\d{4})\s*年\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?$/.exec(s))) {
      return validDate(m[1], m[2], m[3] || 1);
    }
    if ((m = /^(\d{4})\s*年?\s*[-\s]?\s*[Qq]\s*([1-4])$/.exec(s))) {
      return validDate(m[1], (Number(m[2]) - 1) * 3 + 1, 1);
    }
    if ((m = /^(\d{4})\s*[-\s]?\s*[Hh]\s*([12])$/.exec(s))) {
      return validDate(m[1], m[2] === '1' ? 1 : 7, 1);
    }
    if ((m = /^(\d{4})\s*年?\s*(上半年|下半年)$/.exec(s))) {
      return validDate(m[1], m[2] === '上半年' ? 1 : 7, 1);
    }
    if ((m = /^([A-Za-z]{3,9})[-\s/]+(\d{4})$/.exec(s))) {
      const mon = MONTHS[m[1].toLowerCase()];
      if (mon) return validDate(m[2], mon, 1);
    }
    if ((m = /^(\d{4})[-\s/]+([A-Za-z]{3,9})$/.exec(s))) {
      const mon = MONTHS[m[2].toLowerCase()];
      if (mon) return validDate(m[1], mon, 1);
    }
    if (/^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(s)) {
      const d = new Date(s);
      return isNaN(d) ? null : d;
    }
    return null;
  }

  /* ------------------------------ 文件解析 ------------------------------ */
  function decodeBytes(bytes) {
    let start = 0;
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) start = 3;
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
      try { return new TextDecoder('utf-16le').decode(bytes.subarray(2)); } catch (e) { /* continue */ }
    }
    const data = bytes.subarray(start);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch (e) {
      try { return new TextDecoder('gbk').decode(data); }
      catch (err) { return new TextDecoder('utf-8').decode(data); }
    }
  }

  function cellText(value) {
    if (value instanceof Date && !isNaN(value)) return fmtDate(value);
    if (typeof value === 'number') return String(value);
    return String(value == null ? '' : value).trim();
  }

  function normalizeTable(rows, name) {
    const cleaned = (rows || []).filter((row) => Array.isArray(row) && row.some((v) => !isBlank(v)));
    if (!cleaned.length) return null;

    let headerIndex = 0; let best = -1;
    for (let i = 0; i < Math.min(5, cleaned.length); i++) {
      const cells = cleaned[i].filter((v) => !isBlank(v));
      if (!cells.length) continue;
      const textual = cells.filter((v) => typeof v === 'string' && parseNumber(v) == null).length;
      const score = cells.length + textual * 0.15 - (i === 0 ? 0 : 0.01);
      if (score > best + 0.2) { best = score; headerIndex = i; }
    }

    const headerRow = cleaned[headerIndex] || [];
    const dataRows = cleaned.slice(headerIndex + 1);
    let width = headerRow.length;
    dataRows.forEach((r) => { width = Math.max(width, r.length); });
    width = Math.min(width, MAX_COLS);
    if (width < 1) return null;

    const seen = new Map();
    const headers = [];
    for (let i = 0; i < width; i++) {
      let title = cellText(headerRow[i]);
      if (!title) title = '列' + (i + 1);
      const count = (seen.get(title) || 0) + 1;
      seen.set(title, count);
      if (count > 1) title = title + '（' + count + '）';
      headers.push(title);
    }

    const rawRows = dataRows.filter((r) => Array.isArray(r) && r.some((v) => !isBlank(v)));
    const truncated = rawRows.length > MAX_ROWS;
    const rowsOut = [];
    for (let r = 0; r < Math.min(rawRows.length, MAX_ROWS); r++) {
      const src = rawRows[r];
      const row = [];
      for (let c = 0; c < width; c++) {
        const v = src[c];
        if (v instanceof Date) row.push(isNaN(v) ? null : v);
        else if (typeof v === 'string') row.push(v.trim() === '' ? null : v.trim());
        else row.push(v == null ? null : v);
      }
      rowsOut.push(row);
    }
    if (!rowsOut.length) return null;
    return { name, headers, rows: rowsOut, width, totalRows: rawRows.length, truncated };
  }

  async function readTables(file) {
    if (!window.XLSX) throw new Error('表格解析组件未加载，请刷新页面后重试。');
    if (file.size > MAX_FILE_BYTES) throw new Error('文件超过 20MB 上限，请拆分后再试。');
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (['csv', 'txt', 'tsv'].indexOf(ext) < 0 && ['xlsx', 'xls'].indexOf(ext) < 0) {
      throw new Error('仅支持 .csv / .xlsx / .xls 文件。');
    }
    const buffer = await file.arrayBuffer();
    let workbook;
    if (ext === 'csv' || ext === 'txt' || ext === 'tsv') {
      const text = decodeBytes(new Uint8Array(buffer));
      workbook = window.XLSX.read(text, { type: 'string', cellDates: true });
    } else {
      workbook = window.XLSX.read(buffer, { type: 'array', cellDates: true });
    }
    const tables = [];
    (workbook.SheetNames || []).forEach((sheetName) => {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet) return;
      const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null, raw: true, blankrows: false });
      const table = normalizeTable(rows, sheetName || 'Sheet1');
      if (table) tables.push(table);
    });
    if (!tables.length) throw new Error('没有读到可分析的数据行，请检查文件内容。');
    return tables;
  }

  /* ------------------------------ 数据画像 ------------------------------ */
  function keyOf(v) {
    if (v instanceof Date) return 'd:' + v.getTime();
    return typeof v + ':' + String(v);
  }

  function inferColumn(header, values, index) {
    const hint = hintsFor(header);
    const nonBlank = values.filter((v) => !isBlank(v));
    const n = nonBlank.length;
    const unique = new Set(nonBlank.map(keyOf)).size;
    const dateHits = nonBlank.filter((v) => toDate(v, hint.time) != null).length;
    const numericHits = nonBlank.filter((v) => parseNumber(v) != null).length;
    let type = 'text';
    if (!n) type = 'empty';
    else if (hint.id && unique / n >= 0.7) type = 'id';
    else if (dateHits / n >= 0.8 && (unique >= 2 || hint.time)) type = 'date';
    else if (numericHits / n >= 0.8 && unique >= 1) type = 'number';
    else if (unique <= 1) type = 'constant';

    const samples = [];
    const used = new Set();
    for (let i = 0; i < nonBlank.length && samples.length < 3; i++) {
      const s = cellText(nonBlank[i]);
      if (s && !used.has(s)) { used.add(s); samples.push(s); }
    }
    return {
      index, name: header, type, hint,
      missing: values.length - n,
      total: values.length,
      unique,
      dateRatio: n ? dateHits / n : 0,
      numericRatio: n ? numericHits / n : 0,
      samples,
    };
  }

  function profileTable(table) {
    const columns = table.headers.map((header, index) => (
      inferColumn(header, table.rows.map((r) => r[index]), index)
    ));
    let missing = 0;
    columns.forEach((c) => { missing += c.missing; });
    const totalCells = Math.max(1, table.rows.length * table.width);
    return { columns, rows: table.rows.length, missingCells: missing, missingRate: missing / totalCells };
  }

  function metricScore(c) {
    const s = c.name;
    let score = c.hint.metric ? 80 : 0;
    if (/(销售额|销售金额|营收|营业收入|收入|revenue|sales|gmv|成交额|金额|amount)/i.test(s)) score += 40;
    else if (/(利润|profit|毛利|margin)/i.test(s)) score += 32;
    else if (/(销量|销售量|volume|quantity|qty)/i.test(s)) score += 24;
    else if (/(库存|inventory|成本|cost|价格|price)/i.test(s)) score += 14;
    if (c.hint.id || c.hint.time) score -= 120;
    return score;
  }

  function dimScore(c) {
    const s = c.name;
    let score = c.hint.group ? 90 : 0;
    if (/(类目|品类|类别|分类|大类|小类|子类|category)/i.test(s)) score += 32;
    else if (/(渠道|channel)/i.test(s)) score += 24;
    else if (/(地区|区域|省份|城市|国家|region|city|country)/i.test(s)) score += 24;
    else if (/(品牌|brand)/i.test(s)) score += 22;
    else if (/(门店|店铺|store)/i.test(s)) score += 20;
    else if (/(促销|promotion)/i.test(s)) score += 16;
    else if (/(性别|gender|age|年龄)/i.test(s)) score += 12;
    score += Math.max(0, 24 - c.unique);
    if (c.hint.metric && c.unique > 12) score -= 40;
    return score;
  }

  function timeScore(c) {
    return (c.hint.time ? 100 : 0) + c.dateRatio * 50 - c.missing / Math.max(1, c.total) * 10;
  }

  function sortByScore(cols, scorer) {
    return cols.slice().sort((a, b) => scorer(b) - scorer(a) || a.index - b.index);
  }

  function candidateMetrics(profile) {
    return sortByScore(profile.columns.filter((c) => c.type === 'number' && !c.hint.id), metricScore);
  }
  function candidateDims(profile, table) {
    const maxUnique = Math.min(60, Math.max(2, Math.round(table.rows.length * 0.45)));
    return sortByScore(profile.columns.filter((c) => (
      ['text', 'number', 'constant'].indexOf(c.type) >= 0
      && !c.hint.id
      && c.unique >= 2 && c.unique <= maxUnique
    )), dimScore);
  }
  function candidateTimes(profile) {
    return sortByScore(profile.columns.filter((c) => c.type === 'date'), timeScore);
  }

  /* ------------------------------ 统计分析 ------------------------------ */
  function quantile(sorted, p) {
    if (!sorted.length) return null;
    const pos = (sorted.length - 1) * p;
    const base = Math.floor(pos);
    const rest = pos - base;
    if (sorted[base + 1] !== undefined) return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
    return sorted[base];
  }

  function groupRows(rowsData, dimIndex, valueOf) {
    const map = new Map();
    rowsData.forEach((item) => {
      const raw = item.row[dimIndex];
      const label = isBlank(raw) ? '（空）' : cellText(raw);
      map.set(label, (map.get(label) || 0) + valueOf(item));
    });
    const groups = Array.from(map, ([label, value]) => ({ label, value }))
      .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, 'zh-CN'));
    return groups;
  }

  function timeKey(date, mode) {
    const y = date.getUTCFullYear();
    const m = date.getUTCMonth() + 1;
    if (mode === 'year') return String(y);
    if (mode === 'quarter') return y + ' Q' + (Math.floor((m - 1) / 3) + 1);
    if (mode === 'month') return y + '-' + String(m).padStart(2, '0');
    return fmtDate(date);
  }

  function chooseTimeMode(dates) {
    const times = dates.map((d) => d.getTime()).sort((a, b) => a - b);
    const spanDays = (times[times.length - 1] - times[0]) / 86400000;
    const months = new Set(dates.map((d) => d.getUTCFullYear() + '-' + d.getUTCMonth())).size;
    const quarters = new Set(dates.map((d) => d.getUTCFullYear() + '-' + Math.floor(d.getUTCMonth() / 3))).size;
    if (spanDays <= 45) return 'day';
    if (months <= 36) return 'month';
    if (quarters <= 40) return 'quarter';
    return 'year';
  }

  function groupRowsByTime(rowsData, timeCol, valueOf) {
    const hint = timeCol.hint.time;
    const parsed = rowsData.map((item) => ({ item, date: toDate(item.row[timeCol.index], hint), raw: item.row[timeCol.index] }))
      .filter((x) => x.date instanceof Date);
    if (!parsed.length) return [];
    const rawStrings = parsed.map((x) => cellText(x.raw));
    const quarterOrHalf = rawStrings.some((s) => (
      /^\d{4}\s*[-]?\s*[Qq][1-4]$/.test(s) || /^\d{4}\s*[-]?\s*[Hh][12]$/.test(s)
    ));
    const yearOnly = rawStrings.every((s) => /^(19|20|21)\d{2}$/.test(s));
    const yearMonth = rawStrings.every((s) => /^\d{4}[-/]\d{1,2}$/.test(s));
    const preserveRaw = quarterOrHalf || yearOnly || yearMonth;
    const uniqueRaw = new Set(rawStrings).size;
    const mode = preserveRaw && uniqueRaw <= 40 ? 'raw' : chooseTimeMode(parsed.map((x) => x.date));
    const map = new Map();
    parsed.forEach((x) => {
      let label; let ts;
      if (mode === 'raw') {
        label = cellText(x.raw);
        ts = x.date.getTime();
      } else {
        label = timeKey(x.date, mode);
        if (mode === 'year') ts = Date.UTC(x.date.getUTCFullYear(), 0, 1);
        else if (mode === 'quarter') ts = Date.UTC(x.date.getUTCFullYear(), Math.floor(x.date.getUTCMonth() / 3) * 3, 1);
        else if (mode === 'month') ts = Date.UTC(x.date.getUTCFullYear(), x.date.getUTCMonth(), 1);
        else ts = x.date.getTime();
      }
      const cur = map.get(label);
      if (cur) cur.value += valueOf(x.item);
      else map.set(label, { label, ts, value: valueOf(x.item) });
    });
    const points = Array.from(map.values()).sort((a, b) => a.ts - b.ts);
    if (points.length > 48) {
      // 极端情况下保持图表可读：按年合并
      const byYear = new Map();
      points.forEach((p) => {
        const y = new Date(p.ts).getUTCFullYear();
        const cur = byYear.get(y);
        if (cur) cur.value += p.value;
        else byYear.set(y, { label: String(y), ts: Date.UTC(y, 0, 1), value: p.value });
      });
      return Array.from(byYear.values()).sort((a, b) => a.ts - b.ts);
    }
    return points;
  }

  function findWorstMissing(profile) {
    let worst = null;
    profile.columns.forEach((c) => {
      if (!c.total) return;
      const rate = c.missing / c.total;
      if (rate > 0 && (!worst || rate > worst.rate)) worst = { name: c.name, rate, missing: c.missing };
    });
    return worst;
  }

  function conf(n) { return n >= 100 ? 'high' : n >= 30 ? 'mid' : 'low'; }
  function confLabel(v) { return v === 'high' ? '高置信' : v === 'mid' ? '中置信' : '低置信'; }

  function analyze(table, profile) {
    const rows = table.rows;
    const metricCol = state.metric !== '__count__'
      ? profile.columns.find((c) => String(c.index) === String(state.metric) && c.type === 'number') : null;
    const dimCol = state.dim !== '__none__'
      ? profile.columns.find((c) => String(c.index) === String(state.dim)) : null;
    const timeCol = state.time !== '__none__'
      ? profile.columns.find((c) => String(c.index) === String(state.time) && c.type === 'date') : null;

    const useMetric = !!metricCol;
    const metricLabel = useMetric ? metricCol.name : '记录数';
    const rowsData = [];
    for (let i = 0; i < rows.length; i++) {
      const v = useMetric ? parseNumber(rows[i][metricCol.index]) : 1;
      if (v == null || !Number.isFinite(v)) continue;
      rowsData.push({ row: rows[i], value: v });
    }
    const metricValues = rowsData.map((x) => x.value);
    const n = metricValues.length;
    const sum = metricValues.reduce((a, b) => a + b, 0);
    const mean = n ? sum / n : null;
    const sorted = metricValues.slice().sort((a, b) => a - b);
    const median = quantile(sorted, 0.5);
    const q1 = quantile(sorted, 0.25);
    const q3 = quantile(sorted, 0.75);
    const iqr = q1 == null || q3 == null ? null : q3 - q1;
    const lowFence = iqr == null ? null : q1 - 1.5 * iqr;
    const highFence = iqr == null ? null : q3 + 1.5 * iqr;
    let outliers = 0; let negatives = 0;
    metricValues.forEach((v) => {
      if (lowFence != null && (v < lowFence || v > highFence)) outliers++;
      if (v < 0) negatives++;
    });

    const groups = dimCol ? groupRows(rowsData, dimCol.index, (x) => x.value) : [];
    const groupTotal = groups.reduce((a, b) => a + b.value, 0);
    const topGroup = groups.length ? groups[0] : null;
    const topShare = topGroup && groupTotal > 0 ? topGroup.value / groupTotal : null;
    const top3Share = groupTotal > 0 && groups.length
      ? groups.slice(0, 3).reduce((a, b) => a + b.value, 0) / groupTotal : null;

    const points = timeCol ? groupRowsByTime(rowsData, timeCol, (x) => x.value) : [];
    const missingRate = profile.missingRate;
    const worstMissing = findWorstMissing(profile);
    const numCols = profile.columns.filter((c) => c.type === 'number').length;

    const findings = [];
    findings.push({
      confidence: 'high',
      text: '<b>' + esc(table.name) + '</b> 共 <span class="num">' + fmtInt(rows.length) + '</span> 行、'
        + '<span class="num">' + table.headers.length + '</span> 列，其中 <span class="num">' + numCols + '</span> 个数值字段。'
        + (table.truncated ? '文件行数较多，当前分析基于前 ' + fmtInt(rows.length) + ' 行。' : ''),
    });

    if (useMetric) {
      findings.push({
        confidence: conf(n),
        text: '<b>' + esc(metricCol.name) + '</b> 有 <span class="num">' + fmtInt(n) + '</span> 个有效值：合计 '
          + '<span class="num">' + fmtNum(sum) + '</span>，均值 <span class="num">' + fmtNum(mean) + '</span>，中位数 '
          + '<span class="num">' + fmtNum(median) + '</span>。'
          + (outliers ? 'IQR 法识别出 <span class="num">' + outliers + '</span> 个潜在异常值。' : 'IQR 法未发现明显异常值。')
          + (negatives ? '其中 <span class="num">' + negatives + '</span> 行为负值。' : ''),
      });
    } else {
      findings.push({
        confidence: conf(n),
        text: '当前没有数值指标，已按<b>记录数</b>汇总：共 <span class="num">' + fmtInt(n) + '</span> 条有效记录。',
      });
    }

    if (dimCol && topGroup && topShare != null) {
      findings.push({
        confidence: conf(rowsData.length),
        text: '按「' + esc(dimCol.name) + '」分组共 <span class="num">' + groups.length + '</span> 组：'
          + '<b>' + esc(topGroup.label) + '</b> 贡献最高，占 <span class="num">' + fmtPct(topShare) + '</span>'
          + (top3Share != null ? '；前 3 组合计占 <span class="num">' + fmtPct(top3Share) + '</span>' : '') + '。',
      });
    } else if (!dimCol) {
      findings.push({
        confidence: 'mid',
        text: '还没有选择分组维度。选择一个低基数类别字段，即可看到各组贡献与集中度。',
      });
    }

    if (timeCol) {
      if (points.length >= 2) {
        const first = points[0]; const last = points[points.length - 1];
        const peak = points.reduce((a, b) => (b.value > a.value ? b : a), points[0]);
        let change;
        if (first.value === 0) change = '由 0 变为 <span class="num">' + fmtNum(last.value) + '</span>';
        else {
          const pct = (last.value - first.value) / Math.abs(first.value);
          const word = pct >= 0 ? '增长' : '下降';
          change = word + ' <span class="num">' + fmtPct(Math.abs(pct)) + '</span>';
        }
        findings.push({
          confidence: points.length >= 8 ? 'high' : points.length >= 4 ? 'mid' : 'low',
          text: '<b>' + esc(metricLabel) + '</b> 在「' + esc(timeCol.name) + '」上从 <b>' + esc(first.label) + '</b> 的 '
            + '<span class="num">' + fmtNum(first.value) + '</span> 变为 <b>' + esc(last.label) + '</b> 的 '
            + '<span class="num">' + fmtNum(last.value) + '</span>，' + change
            + '；峰值 <span class="num">' + fmtNum(peak.value) + '</span> 出现在 <b>' + esc(peak.label) + '</b>。',
        });
      } else if (points.length === 1) {
        findings.push({ confidence: 'low', text: '时间字段只有一个有效时间点，暂不足以判断趋势。' });
      }
    }

    if (missingRate > 0) {
      const level = missingRate > 0.2 ? 'low' : missingRate > 0.05 ? 'mid' : 'high';
      findings.push({
        confidence: level,
        text: '整体缺失率 <span class="num">' + fmtPct(missingRate) + '</span>'
          + (worstMissing ? '，最高为「<b>' + esc(worstMissing.name) + '</b>」的 <span class="num">'
            + fmtPct(worstMissing.rate) + '</span>' : '')
          + '。缺失字段保持为空，不参与对应计算，也没有用 0 补齐。',
      });
    } else {
      findings.push({ confidence: 'high', text: '表中没有缺失单元格，所有字段均完整。' });
    }

    return {
      rows: rows.length, cols: table.headers.length, rowCountUsed: n,
      useMetric, metricCol, metricLabel,
      metricValues, sum, mean, median, min: sorted[0] == null ? null : sorted[0],
      max: sorted[sorted.length - 1] == null ? null : sorted[sorted.length - 1],
      outliers, negatives, dimCol, groups, topGroup, topShare, top3Share,
      timeCol, points, findings, missingRate, worstMissing, profile,
      truncated: table.truncated, totalRows: table.totalRows,
    };
  }

  /* ------------------------------ SVG 图表 ------------------------------ */
  function svgEl(tag, attrs, text) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) Object.keys(attrs).forEach((k) => node.setAttribute(k, attrs[k]));
    if (text != null) node.textContent = String(text);
    return node;
  }
  function makeSvg(width, height) {
    return svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height,
      role: 'img',
      preserveAspectRatio: 'xMidYMid meet',
    });
  }
  function emptyChart(el, title, sub) {
    el.innerHTML = '<div class="chart-empty"><svg viewBox="0 0 24 24"><use href="#i-chart"/></svg>'
      + '<span>' + esc(title) + '</span>'
      + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</div>';
  }
  function addTitle(node, text) {
    const t = svgEl('title', null, text);
    node.appendChild(t);
  }

  function drawBarChart(el, data, meta) {
    if (!data.length) {
      emptyChart(el, '选择一个分组维度，查看各组贡献。', '也可以直接在原始表里查看每组对应的指标。');
      return;
    }
    const top = data.slice(0, MAX_GROUP_BARS);
    const mobile = window.innerWidth <= 720;
    const width = mobile ? 360 : 780;
    const rowH = mobile ? 33 : 36;
    const topPad = 8;
    const bottomPad = 22;
    const left = mobile ? 104 : 150;
    const right = mobile ? 56 : 76;
    const height = topPad + top.length * rowH + bottomPad;
    const maxAbs = Math.max.apply(null, top.map((d) => Math.abs(d.value)).concat([1]));
    const plotW = width - left - right;
    const svg = makeSvg(width, height);

    for (let t = 0; t <= 4; t++) {
      const x = left + (plotW * t) / 4;
      svg.appendChild(svgEl('line', { x1: x, y1: topPad, x2: x, y2: height - bottomPad, stroke: '#eef2f8', 'stroke-width': 1 }));
    }

    top.forEach((d, i) => {
      const y = topPad + i * rowH;
      const label = trimText(d.label, mobile ? 8 : 12);
      const labelText = svgEl('text', {
        x: left - 12, y: y + rowH / 2 + 4, 'text-anchor': 'end',
        'font-size': mobile ? 10.5 : 12, fill: '#56657f', 'font-weight': 550,
      }, label);
      addTitle(labelText, d.label);
      svg.appendChild(labelText);

      const barW = Math.max(2, Math.abs(d.value) / maxAbs * plotW);
      const fill = d.value < 0 ? '#e26d6d' : COLORS[i % COLORS.length];
      const rect = svgEl('rect', {
        x: left, y: y + 8, width: barW, height: rowH - 18, rx: 6,
        fill: fill, opacity: 0.9,
      });
      addTitle(rect, d.label + '：' + fmtNum(d.value) + '（' + fmtPct(meta.total ? d.value / meta.total : null) + '）');
      svg.appendChild(rect);

      svg.appendChild(svgEl('text', {
        x: left + barW + 9, y: y + rowH / 2 + 4, 'font-size': mobile ? 10.5 : 12,
        fill: '#2f3e5c', 'font-weight': 650,
      }, fmtCompact(d.value)));
    });

    el.innerHTML = '';
    el.appendChild(svg);
  }

  function drawTrendChart(el, points, meta) {
    if (!points.length) {
      emptyChart(el, '需要可识别的时间字段。', '表头含日期、月份、季度或年份时，趋势会自动出现。');
      return;
    }
    const mobile = window.innerWidth <= 720;
    const width = mobile ? 360 : 560; const height = mobile ? 226 : 250;
    const m = mobile ? { l: 46, r: 12, t: 17, b: 40 } : { l: 58, r: 22, t: 20, b: 44 };
    const plotW = width - m.l - m.r;
    const plotH = height - m.t - m.b;
    const values = points.map((p) => p.value);
    let yMin = Math.min.apply(null, values); let yMax = Math.max.apply(null, values);
    if (yMin === yMax) {
      const pad = Math.abs(yMin) * 0.15 || 1;
      yMin -= pad; yMax += pad;
    } else {
      const pad = (yMax - yMin) * 0.14;
      yMin -= pad; yMax += pad;
    }
    const svg = makeSvg(width, height);
    const defs = svgEl('defs');
    const grad = svgEl('linearGradient', { id: 'blArea', x1: 0, y1: 0, x2: 0, y2: 1 });
    grad.appendChild(svgEl('stop', { offset: 0, 'stop-color': '#4c6fff', 'stop-opacity': 0.28 }));
    grad.appendChild(svgEl('stop', { offset: 1, 'stop-color': '#4c6fff', 'stop-opacity': 0 }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    const yOf = (v) => m.t + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
    for (let t = 0; t <= 4; t++) {
      const y = m.t + (plotH * t) / 4;
      const val = yMax - ((yMax - yMin) * t) / 4;
      svg.appendChild(svgEl('line', { x1: m.l, y1: y, x2: width - m.r, y2: y, stroke: '#eef2f8', 'stroke-width': 1 }));
      svg.appendChild(svgEl('text', { x: m.l - 9, y: y + 4, 'text-anchor': 'end', 'font-size': mobile ? 9.5 : 10.5, fill: '#8793a8' }, fmtCompact(val)));
    }
    const xOf = (i) => points.length === 1 ? m.l + plotW / 2 : m.l + (plotW * i) / (points.length - 1);

    const lineD = points.map((p, i) => (i === 0 ? 'M' : 'L') + xOf(i).toFixed(1) + ' ' + yOf(p.value).toFixed(1)).join(' ');
    const areaD = lineD + ' L' + xOf(points.length - 1).toFixed(1) + ' ' + (m.t + plotH) + ' L' + xOf(0).toFixed(1) + ' ' + (m.t + plotH) + ' Z';
    svg.appendChild(svgEl('path', { d: areaD, fill: 'url(#blArea)' }));
    svg.appendChild(svgEl('path', {
      d: lineD, fill: 'none', stroke: '#4c6fff', 'stroke-width': 2.6,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    }));

    const every = Math.max(1, Math.ceil(points.length / (mobile ? 4 : 6)));
    points.forEach((p, i) => {
      const x = xOf(i); const y = yOf(p.value);
      const dot = svgEl('circle', { cx: x, cy: y, r: 3.8, fill: '#fff', stroke: '#4c6fff', 'stroke-width': 2.2 });
      addTitle(dot, p.label + '：' + fmtNum(p.value));
      svg.appendChild(dot);
      if (i % every === 0 || i === points.length - 1) {
        const label = svgEl('text', {
          x, y: height - 16, 'text-anchor': 'middle', 'font-size': mobile ? 9.5 : 10.5, fill: '#7a879d',
        }, trimText(p.label, mobile ? 7 : 9));
        addTitle(label, p.label);
        svg.appendChild(label);
      }
    });
    el.innerHTML = '';
    el.appendChild(svg);
  }

  function drawHistogram(el, values, meta) {
    if (!values.length) {
      emptyChart(el, '选择一个数值指标，查看数值分布。');
      return;
    }
    if (!meta.useMetric) {
      emptyChart(el, '当前按记录数汇总。', '选择一个数值指标后，这里会显示分布。');
      return;
    }
    let min = Math.min.apply(null, values); let max = Math.max.apply(null, values);
    const mobile = window.innerWidth <= 720;
    const width = mobile ? 360 : 560; const height = mobile ? 226 : 250;
    const m = mobile ? { l: 38, r: 12, t: 16, b: 40 } : { l: 48, r: 18, t: 18, b: 44 };
    const plotW = width - m.l - m.r; const plotH = height - m.t - m.b;
    const bins = 10;
    let counts = [];
    if (min === max) {
      counts = [values.length];
      min = min - 1; max = max + 1;
    } else {
      counts = new Array(bins).fill(0);
      const span = max - min;
      values.forEach((v) => {
        const idx = Math.min(bins - 1, Math.floor(((v - min) / span) * bins));
        counts[idx]++;
      });
    }
    const maxCount = Math.max.apply(null, counts.concat([1]));
    const svg = makeSvg(width, height);
    const n = counts.length; const gap = 5;
    const barW = (plotW - gap * (n - 1)) / n;
    for (let t = 0; t <= 3; t++) {
      const y = m.t + (plotH * t) / 3;
      svg.appendChild(svgEl('line', { x1: m.l, y1: y, x2: width - m.r, y2: y, stroke: '#eef2f8', 'stroke-width': 1 }));
      const val = maxCount - (maxCount * t) / 3;
      svg.appendChild(svgEl('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end', 'font-size': mobile ? 9.5 : 10.5, fill: '#8793a8' }, String(Math.round(val))));
    }
    counts.forEach((c, i) => {
      const h = Math.max(1, (c / maxCount) * plotH);
      const x = m.l + i * (barW + gap);
      const y = m.t + plotH - h;
      const rect = svgEl('rect', { x, y, width: barW, height: h, rx: 4, fill: COLORS[i % COLORS.length], opacity: 0.88 });
      const lo = min + ((max - min) * i) / n; const hi = min + ((max - min) * (i + 1)) / n;
      addTitle(rect, '区间 ' + fmtCompact(lo) + ' – ' + fmtCompact(hi) + '：' + c + ' 行');
      svg.appendChild(rect);
    });
    svg.appendChild(svgEl('text', { x: m.l, y: height - 16, 'font-size': mobile ? 9.5 : 10.5, fill: '#7a879d' }, fmtCompact(min)));
    svg.appendChild(svgEl('text', { x: width - m.r, y: height - 16, 'text-anchor': 'end', 'font-size': mobile ? 9.5 : 10.5, fill: '#7a879d' }, fmtCompact(max)));
    el.innerHTML = '';
    el.appendChild(svg);
  }

  /* ------------------------------ 页面渲染 ------------------------------ */
  function typeLabel(type) {
    return { number: '数值', date: '日期', text: '文本', id: '标识', constant: '常量', empty: '空' }[type] || type;
  }

  function renderKpis(analysis) {
    const topLabel = analysis.topGroup ? analysis.topGroup.label : '';
    const cards = [
      { label: '数据行数', value: fmtInt(analysis.rows), note: analysis.cols + ' 个字段' },
      {
        label: analysis.useMetric ? (analysis.metricLabel + ' 合计') : '有效记录数',
        value: fmtCompact(analysis.useMetric ? analysis.sum : analysis.rowCountUsed),
        note: analysis.useMetric ? '均值 ' + fmtCompact(analysis.mean) : '每行计 1',
        title: fmtNum(analysis.useMetric ? analysis.sum : analysis.rowCountUsed),
      },
      {
        label: '头部集中度',
        value: analysis.topShare == null ? '—' : fmtPct(analysis.topShare),
        note: topLabel ? 'Top: ' + topLabel : '需要分组维度',
      },
      {
        label: '整体缺失率',
        value: fmtPct(analysis.missingRate),
        note: analysis.worstMissing ? '最高：' + analysis.worstMissing.name : '字段完整',
      },
    ];
    $('kpiGrid').innerHTML = cards.map((c) => (
      '<div class="kpi-card">'
      + '<span class="kpi-label">' + esc(c.label) + '</span>'
      + '<span class="kpi-value"' + (c.title ? ' title="' + esc(c.title) + '"' : '') + '>' + esc(c.value) + '</span>'
      + '<span class="kpi-note">' + esc(c.note) + '</span>'
      + '</div>'
    )).join('');
  }

  function renderProfile(profile) {
    const rows = profile.columns.map((c) => {
      const miss = fmtPct(c.total ? c.missing / c.total : 0);
      const sample = c.samples.length ? c.samples.map((s) => esc(trimText(s, 22))).join('、') : '—';
      return '<tr>'
        + '<td>' + esc(c.name) + '</td>'
        + '<td><span class="type ' + esc(c.type) + '">' + esc(typeLabel(c.type)) + '</span></td>'
        + '<td>' + fmtInt(c.missing) + '（' + miss + '）</td>'
        + '<td>' + fmtInt(c.unique) + '</td>'
        + '<td title="' + esc(c.samples.join('、')) + '">' + sample + '</td>'
        + '</tr>';
    }).join('');
    $('profileTable').innerHTML = '<table class="profile-table"><thead><tr>'
      + '<th>字段</th><th>类型</th><th>缺失</th><th>唯一值</th><th>示例</th>'
      + '</tr></thead><tbody>' + rows + '</tbody></table>';
    $('profileSummary').textContent = profile.rows + ' 行 × ' + profile.columns.length + ' 列 · 缺失率 '
      + fmtPct(profile.missingRate) + ' · 数值字段 ' + profile.columns.filter((c) => c.type === 'number').length + ' 个';
  }

  function renderFindings(findings) {
    $('findingsCount').textContent = findings.length + ' 条';
    $('findingsList').innerHTML = findings.map((f) => (
      '<li class="finding-item">'
      + '<span class="finding-badge ' + esc(f.confidence) + '">' + esc(confLabel(f.confidence)) + '</span>'
      + '<div class="finding-text">' + f.text + '</div>'
      + '</li>'
    )).join('');
  }

  function renderReport() {
    if (!state.table || !state.profile) return;
    const analysis = analyze(state.table, state.profile);
    state.analysis = analysis;
    renderKpis(analysis);

    const topGroups = analysis.groups.slice(0, MAX_GROUP_BARS);
    drawBarChart($('barChart'), topGroups, { total: analysis.groups.reduce((a, b) => a + b.value, 0) });
    $('barSub').textContent = analysis.dimCol
      ? '按「' + analysis.dimCol.name + '」汇总「' + analysis.metricLabel + '」'
      : '按所选维度汇总';
    $('barTag').textContent = analysis.dimCol
      ? (analysis.groups.length ? 'Top ' + Math.min(MAX_GROUP_BARS, analysis.groups.length) + ' / ' + analysis.groups.length + ' 组' : '暂无分组')
      : '未分组';

    drawTrendChart($('trendChart'), analysis.points, analysis);
    $('trendSub').textContent = analysis.timeCol
      ? '按「' + analysis.timeCol.name + '」汇总「' + analysis.metricLabel + '」'
      : '按时间字段汇总';
    $('trendTag').textContent = analysis.timeCol
      ? (analysis.points.length ? analysis.points.length + ' 期' : '无法解析')
      : '未选时间';

    drawHistogram($('histChart'), analysis.metricValues, analysis);
    $('histSub').textContent = analysis.useMetric
      ? '「' + analysis.metricLabel + '」字段 · ' + fmtInt(analysis.metricValues.length) + ' 个有效值'
      : '指标字段的分布';
    $('histTag').textContent = analysis.useMetric ? (analysis.outliers ? '异常 ' + analysis.outliers + ' 个' : '未见异常') : '记录数模式';

    renderFindings(analysis.findings);
    renderProfile(state.profile);
  }

  /* ------------------------------ 控件与状态 ------------------------------ */
  function populateControls() {
    if (!state.profile) return;
    const metrics = candidateMetrics(state.profile);
    const dims = candidateDims(state.profile, state.table);
    const times = candidateTimes(state.profile);

    const metricSel = $('metricSelect');
    metricSel.innerHTML = '';
    metrics.forEach((c) => {
      metricSel.add(new Option(c.name, String(c.index)));
    });
    metricSel.add(new Option('记录数（每行计 1）', '__count__'));
    if (!metrics.some((c) => String(c.index) === String(state.metric))) state.metric = metrics.length ? String(metrics[0].index) : '__count__';
    metricSel.value = String(state.metric);

    const dimSel = $('dimSelect');
    dimSel.innerHTML = '';
    dims.forEach((c) => dimSel.add(new Option(c.name + ' · ' + c.unique + ' 组', String(c.index))));
    dimSel.add(new Option('不分组', '__none__'));
    if (!dims.some((c) => String(c.index) === String(state.dim))) state.dim = dims.length ? String(dims[0].index) : '__none__';
    dimSel.value = String(state.dim);

    const timeSel = $('timeSelect');
    timeSel.innerHTML = '';
    times.forEach((c) => timeSel.add(new Option(c.name, String(c.index))));
    timeSel.add(new Option('不分析时间', '__none__'));
    if (!times.some((c) => String(c.index) === String(state.time))) state.time = times.length ? String(times[0].index) : '__none__';
    timeSel.value = String(state.time);
  }

  function renderDatasetTabs() {
    const wrap = $('datasetTabs');
    if (state.tables.length <= 1) { wrap.hidden = true; wrap.innerHTML = ''; return; }
    wrap.hidden = false;
    wrap.innerHTML = state.tables.map((t, i) => (
      '<button type="button" class="dataset-tab' + (i === state.active ? ' active' : '') + '" data-dataset="' + i + '">'
      + esc(trimText(t.name, 18)) + '<small>' + fmtInt(t.rows.length) + ' 行</small></button>'
    )).join('');
    wrap.querySelectorAll('[data-dataset]').forEach((btn) => {
      btn.addEventListener('click', () => activateTable(Number(btn.dataset.dataset)));
    });
  }

  function activateTable(index) {
    if (index < 0 || index >= state.tables.length) return;
    state.active = index;
    state.table = state.tables[index];
    state.profile = profileTable(state.table);
    state.metric = '__count__'; state.dim = '__none__'; state.time = '__none__';
    populateControls();
    renderDatasetTabs();
    renderReport();
  }

  function showError(message) {
    const box = $('analyzerError');
    box.textContent = message;
    box.hidden = false;
  }
  function clearError() {
    const box = $('analyzerError');
    box.hidden = true; box.textContent = '';
  }

  async function handleFile(file) {
    if (!file) return;
    clearError();
    $('fileMeta').innerHTML = '<svg><use href="#i-file"/></svg><span>正在解析 ' + esc(file.name) + '…</span>';
    try {
      const tables = await readTables(file);
      state.fileName = file.name;
      state.tables = tables;
      if (!state.brand || state.brand === '未命名项目') {
        state.brand = baseName(file.name);
        $('brandInput').value = state.brand;
      }
      $('dropzone').hidden = true;
      $('analyzerBody').hidden = false;
      $('resetBtn').hidden = false;
      $('fileMeta').innerHTML = '<svg><use href="#i-file"/></svg><span>' + esc(file.name) + ' · '
        + tables.length + ' 张表 · ' + fmtCompact(tables.reduce((a, t) => a + t.rows.length, 0)) + ' 行</span>';
      activateTable(0);
    } catch (err) {
      showError(err && err.message ? err.message : '解析文件失败，请检查文件格式。');
      $('fileMeta').innerHTML = '<svg><use href="#i-file"/></svg><span>等待数据文件</span>';
      $('dropzone').hidden = false;
      $('analyzerBody').hidden = true;
      $('resetBtn').hidden = true;
    }
  }

  function resetAnalyzer() {
    state.fileName = '';
    state.tables = [];
    state.active = 0;
    state.table = null;
    state.profile = null;
    state.metric = '__count__'; state.dim = '__none__'; state.time = '__none__';
    state.analysis = null;
    $('fileInput').value = '';
    $('dropzone').hidden = false;
    $('analyzerBody').hidden = true;
    $('resetBtn').hidden = true;
    $('datasetTabs').hidden = true;
    $('fileMeta').innerHTML = '<svg><use href="#i-file"/></svg><span>等待数据文件</span>';
    clearError();
  }

  /* ------------------------------ 报告导出 ------------------------------ */
  const REPORT_CSS = `
    *{box-sizing:border-box}
    body{margin:0;background:#f4f7fb;color:#101a33;font:14px/1.7 "PingFang SC","Microsoft YaHei",system-ui,sans-serif}
    .report{max-width:1040px;margin:0 auto;padding:40px 28px 50px}
    .report-head{padding:28px 30px;border-radius:18px;background:linear-gradient(135deg,#0c1530,#172750);color:#fff;margin-bottom:22px}
    .report-head small{display:block;font-size:11px;letter-spacing:.12em;color:#9db0df;margin-bottom:8px}
    .report-head h1{margin:0 0 10px;font-size:28px;line-height:1.3;letter-spacing:-.02em}
    .report-head p{margin:0;color:#b8c6e5;font-size:12px}
    .report-body{background:#fff;border:1px solid #e2e8f2;border-radius:18px;padding:24px}
    .kpi-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:12px}
    .kpi-card{padding:14px 15px;border-radius:12px;background:#f8faff;border:1px solid #e2e8f2}
    .kpi-label{display:block;font-size:10.5px;color:#6b7890;margin-bottom:4px}
    .kpi-value{display:block;font-size:20px;font-weight:760;line-height:1.25;color:#101a33}
    .kpi-note{display:block;margin-top:3px;font-size:10px;color:#94a0b5}
    .chart-layout{display:grid;grid-template-columns:1.1fr .9fr;gap:12px;margin-bottom:12px}
    .chart-card{padding:16px;border-radius:14px;border:1px solid #e2e8f2;background:#fff;break-inside:avoid}
    .chart-card.wide{grid-column:1/-1}
    .chart-head{display:flex;justify-content:space-between;gap:12px;margin-bottom:8px}
    .chart-head h3{margin:0;font-size:14px}
    .chart-head p{margin:2px 0 0;font-size:11px;color:#6b7890}
    .chart-tag{font-size:9.5px;color:#3e57cf;background:#eef2ff;border-radius:5px;padding:4px 7px;align-self:flex-start}
    .chart svg{display:block;width:100%;height:auto}
    .chart-empty{min-height:180px;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#94a0b5;font-size:12px}
    .chart-empty svg{display:none}
    .findings-card{padding:18px 20px;border:1px solid #e2e8f2;border-radius:14px;background:#fbfcff;margin-bottom:12px}
    .findings-head{display:flex;align-items:flex-end;justify-content:space-between;margin-bottom:10px}
    .kicker{font-size:9.5px;letter-spacing:.12em;color:#4c6fff;font-weight:700}
    .findings-head h3{margin:4px 0 0;font-size:16px}
    .findings-count{font-size:10px;color:#6b7890}
    .finding-list{list-style:none;margin:0;padding:0;display:grid;gap:8px}
    .finding-item{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;background:#fff;border:1px solid #e2e8f2;border-radius:10px}
    .finding-badge{font-size:9px;white-space:nowrap;padding:4px 6px;border-radius:5px;font-weight:700}
    .finding-badge.high{color:#0e8f68;background:#e8f8f1}
    .finding-badge.mid{color:#9a6a18;background:#fff5e2}
    .finding-badge.low{color:#5a6579;background:#f0f3f8}
    .finding-text{font-size:12px;line-height:1.7;color:#33415c}
    .finding-text b{color:#101a33}
    .finding-text .num{font-family:Consolas,monospace;font-size:11px;color:#354fe0;background:#f0f4ff;border-radius:4px;padding:1px 4px;font-weight:700}
    .profile-card{border:1px solid #e2e8f2;border-radius:14px;background:#fff;overflow:hidden;margin-bottom:4px}
    .profile-card summary{display:flex;justify-content:space-between;gap:12px;padding:13px 16px;font-weight:650;font-size:12.5px}
    .profile-card summary svg{display:none}
    .profile-card summary small{color:#6b7890;font-weight:400;font-size:10.5px}
    .profile-table-wrap{border-top:1px solid #e2e8f2;overflow-x:auto}
    .profile-table{width:100%;border-collapse:collapse;font-size:11px;white-space:nowrap}
    .profile-table th{text-align:left;padding:8px 11px;background:#f6f8fd;color:#6b7890;border-bottom:1px solid #e2e8f2}
    .profile-table td{padding:7px 11px;border-bottom:1px solid #eef2f8;color:#33415c}
    .profile-table .type{display:inline-block;padding:1px 6px;border-radius:4px;font-size:9px;background:#eef3ff;color:#4662d8}
    .report-foot{margin-top:16px;color:#818ea4;font-size:10.5px;line-height:1.8}
    .chart text{font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif}
    @media (max-width:760px){
      .report{padding:18px 12px}.report-head{padding:22px}.report-body{padding:14px}
      .kpi-grid{grid-template-columns:1fr 1fr}.chart-layout{grid-template-columns:1fr}
      .chart-card.wide{grid-column:auto}
    }
    @media print{
      @page{size:A4;margin:12mm}
      body{background:#fff}.report{padding:0;max-width:none}.report-body{border:0;padding:0}
      .report-head{border-radius:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .chart-card,.findings-card,.profile-card{break-inside:avoid}
    }
  `;

  function buildExportHtml() {
    const area = $('reportArea');
    const clone = area.cloneNode(true);
    clone.querySelectorAll('details').forEach((d) => { d.open = true; });
    const now = new Date();
    const stamp = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-'
      + String(now.getDate()).padStart(2, '0') + ' ' + String(now.getHours()).padStart(2, '0') + ':'
      + String(now.getMinutes()).padStart(2, '0');
    const title = (state.brand || '未命名项目') + ' · 数据分析简报';
    return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<title>' + esc(title) + '</title><style>' + REPORT_CSS + '</style></head><body><div class="report">'
      + '<div class="report-head"><small>BRANDLENS · DATA BRIEF</small><h1>' + esc(title) + '</h1>'
      + '<p>数据文件：' + esc(state.fileName) + ' · 生成时间：' + esc(stamp)
      + ' · 解析、统计与图表在浏览器本地完成，未上传服务器</p></div>'
      + '<div class="report-body">' + clone.innerHTML + '</div>'
      + '<div class="report-foot">本简报由 BrandLens 官网在线分析器生成，适用于探索性分析。'
      + '结论基于当前所选指标、分组与时间字段；缺失值未用 0 补齐，异常值采用 IQR 法识别。'
      + '完整版引擎可进一步生成 8 大经营模块、问卷统计与可溯源 DOCX 报告书。</div>'
      + '</div></body></html>';
  }

  function exportReport() {
    if (!state.analysis) return;
    const html = buildExportHtml();
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const date = new Date();
    const stamp = date.getFullYear() + String(date.getMonth() + 1).padStart(2, '0') + String(date.getDate()).padStart(2, '0');
    a.href = url;
    a.download = safeFileName(state.brand || baseName(state.fileName)) + '_数据分析简报_' + stamp + '.html';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ------------------------------ 事件绑定 ------------------------------ */
  function init() {
    if (!$('dropzone')) return;
    $('pickBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      $('fileInput').click();
    });
    $('dropzone').addEventListener('click', (e) => {
      if (!e.target.closest('button')) $('fileInput').click();
    });
    $('fileInput').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) handleFile(f);
      e.target.value = '';
    });
    ['dragenter', 'dragover'].forEach((evt) => {
      $('dropzone').addEventListener(evt, (e) => {
        e.preventDefault(); e.stopPropagation();
        $('dropzone').classList.add('drag');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      $('dropzone').addEventListener(evt, (e) => {
        e.preventDefault(); e.stopPropagation();
        $('dropzone').classList.remove('drag');
      });
    });
    $('dropzone').addEventListener('drop', (e) => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) handleFile(files[0]);
    });
    $('resetBtn').addEventListener('click', resetAnalyzer);
    $('metricSelect').addEventListener('change', (e) => { state.metric = e.target.value || '__count__'; renderReport(); });
    $('dimSelect').addEventListener('change', (e) => { state.dim = e.target.value || '__none__'; renderReport(); });
    $('timeSelect').addEventListener('change', (e) => { state.time = e.target.value || '__none__'; renderReport(); });
    $('brandInput').addEventListener('input', (e) => { state.brand = e.target.value.trim() || '未命名项目'; });
    $('exportBtn').addEventListener('click', exportReport);
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (state.table && state.profile) renderReport(); }, 180);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
