/* ============================================================================
   MapVideo Animations — V0.3 动态叙事动画层
   ----------------------------------------------------------------------------
   设计目标：供 AI 导演系统程序化驱动，不依赖任何人工点击/拖动。

   核心原则：
   1. 所有几何绑定真实地理坐标（经纬度），绝不使用固定屏幕像素存储位置。
   2. 全部公开接口返回统一结构化结果 { ok, ... }，不抛异常，便于 AI 自检修正。
   3. 与 map.js 完全解耦：本文件只读取 window.__map / window.mapCities，
      不改动 map.js 的任何逻辑。
   4. 动画结束后保留最终视觉状态，仅 clear() 移除。
   5. 地图 setStyle 重载后自动恢复图层与动画进度。
   ========================================================================== */

(() => {
  'use strict';

  // --------------------------------------------------------------------------
  // 常量与内部状态
  // --------------------------------------------------------------------------
  const SRC_PREFIX = 'anim-src-';
  const LAYER_PREFIX = 'anim-lyr-';

  /** @type {Map<string, AnimRecord>} */
  const registry = new Map();
  let seq = 0;
  let rafId = null;
  let lastFrame = 0;
  let ready = false;
  let map = null;
  const pending = [];   // 地图未就绪时排队的操作

  // 颜色：与 V0.2 军事地图配色协调
  const C = {
    highlightRing: '#d8b268',
    highlightCore: '#8c3b2e',
    highlightGlow: '#e8cf9a',
    countryFill: '#b8632f',
    countryLine: '#7d3b1d',
    arrowCasing: '#2f4235',
    arrowBody: '#c9922f',
    pathCasing: '#2f4235',
    pathBody: '#b8552c',
  };

  // --------------------------------------------------------------------------
  // 工具函数
  // --------------------------------------------------------------------------
  const ok = (data) => ({ ok: true, ...data });
  const fail = (code, message, hint, extra) => ({
    ok: false,
    error: { code, message, hint: hint || null, ...(extra ? { ...extra } : {}) },
  });

  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  /** 球面距离（km），用于几何信息回报 */
  function haversine(a, b) {
    const R = 6371;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b[1] - a[1]);
    const dLng = toRad(b[0] - a[0]);
    const la1 = toRad(a[1]);
    const la2 = toRad(b[1]);
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  /** 折线总长（km） */
  function pathLength(coords) {
    let L = 0;
    for (let i = 1; i < coords.length; i++) L += haversine(coords[i - 1], coords[i]);
    return L;
  }

  /** 按比例截取折线（保留真实经纬度） */
  function slicePolyline(coords, t) {
    if (t <= 0) return [coords[0], coords[0]];
    if (t >= 1) return coords.slice();
    const segLens = [];
    let total = 0;
    for (let i = 1; i < coords.length; i++) {
      const d = haversine(coords[i - 1], coords[i]);
      segLens.push(d);
      total += d;
    }
    if (total === 0) return [coords[0], coords[0]];
    let target = total * t;
    const out = [coords[0]];
    for (let i = 0; i < segLens.length; i++) {
      if (target <= segLens[i] || i === segLens.length - 1) {
        const f = segLens[i] === 0 ? 0 : clamp01(target / segLens[i]);
        const a = coords[i];
        const b = coords[i + 1];
        out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
        break;
      }
      target -= segLens[i];
      out.push(coords[i + 1]);
    }
    return out;
  }

  /** 屏幕像素 → 经纬度（用于构造恒定像素尺寸的箭头头部） */
  function pixelOffsetToLngLat(center, dx, dy) {
    const p = map.project(center);
    return map.unproject([p.x + dx, p.y + dy]).toArray();
  }

  // --------------------------------------------------------------------------
  // 地理目标解析：城市名 / 国家名 / ISO / 经纬度
  // --------------------------------------------------------------------------
  // ISO 3166-1 alpha-3 → 数字码（用于 iso:"IND" 这类写法）
  const ISO3_MAP = {
    IND: '356', PAK: '586', BGD: '050', NPL: '524', BTN: '064', LKA: '144',
    AFG: '004', CHN: '156', MMR: '104', IRN: '364', MDV: '462', KAZ: '398',
    UZB: '860', TJK: '762', KGZ: '417', TKM: '795', THA: '764', VNM: '704',
    LAO: '418', KHM: '116', MYS: '458', IDN: '360', PHL: '608', JPN: '392',
    KOR: '410', PRK: '408', RUS: '643', MNG: '496',
  };

  const COUNTRY_ALIASES = {
    // 中文 → ISO numeric
    '印度': '356', '巴基斯坦': '586', '孟加拉国': '050', '孟加拉': '050',
    '尼泊尔': '524', '不丹': '064', '斯里兰卡': '144', '阿富汗': '004',
    '中国': '156', '缅甸': '104', '伊朗': '364', '马尔代夫': '462',
    '哈萨克斯坦': '398', '乌兹别克斯坦': '860', '塔吉克斯坦': '762',
    '吉尔吉斯斯坦': '417', '土库曼斯坦': '795', '泰国': '764',
    '越南': '704', '老挝': '418', '柬埔寨': '116', '马来西亚': '458',
    '印度尼西亚': '360', '菲律宾': '608', '日本': '392', '韩国': '410',
    '朝鲜': '408', '俄罗斯': '643', '蒙古': '496', '沙特阿拉伯': '682',
    '阿联酋': '784', '阿曼': '512', '也门': '887', '伊拉克': '368',
    '土耳其': '792', '埃及': '818', '美国': '840', '英国': '826',
    '法国': '250', '德国': '276', '澳大利亚': '036',
  };

  // 英文名（小写）→ ISO numeric，运行时从 GeoJSON 动态补全，这里放常用项
  const COUNTRY_EN = {
    india: '356', pakistan: '586', bangladesh: '050', nepal: '524',
    bhutan: '064', 'sri lanka': '144', afghanistan: '004', china: '156',
    myanmar: '104', iran: '364', maldives: '462', kazakhstan: '398',
    uzbekistan: '860', tajikistan: '762', kyrgyzstan: '417',
    turkmenistan: '795', thailand: '764', vietnam: '704', laos: '418',
    cambodia: '116', malaysia: '458', indonesia: '360', philippines: '608',
    japan: '392', 'south korea': '410', russia: '643', mongolia: '496',
  };

  /** 从已加载的 countries GeoJSON 建英文名索引（运行时） */
  let enIndexBuilt = false;
  function buildCountryIndex() {
    if (enIndexBuilt) return;
    const src = map.getSource('countries');
    const feats = src && src._data && src._data.features;
    if (!feats) return;
    for (const f of feats) {
      const nm = f.properties && f.properties.name;
      if (!nm) continue;
      const key = String(nm).toLowerCase();
      if (!COUNTRY_EN[key]) COUNTRY_EN[key] = String(f.id).padStart(3, '0');
    }
    enIndexBuilt = true;
  }

  function normalizeIso(v) {
    const s = String(v).trim();
    if (/^\d+$/.test(s)) return s.padStart(3, '0');
    return s.toUpperCase();
  }

  /**
   * 解析地理目标。
   * @returns {{ok:true, kind:'city'|'country'|'point', name:string|undefined,
   *            coordinates:[number,number]|null, iso:string|null,
   *            feature:object|null}|{ok:false,error:object}}
   */
  function resolveTarget(spec) {
    // 容错：直接传字符串时，按“城市名优先，其次国家名”解析。
    // AI 生成指令时常简写成 from:"卡拉奇"，不应因此报错。
    if (typeof spec === 'string') {
      const key = spec.trim();
      const cities = window.mapCities || [];
      const hit = cities.find((x) => x.name === key) ||
                  cities.find((x) => x.en && x.en.toLowerCase() === key.toLowerCase()) ||
                  cities.find((x) => x.id === key);
      if (hit) {
        return ok({ kind: 'city', name: hit.name, coordinates: hit.coordinates.slice(), iso: null, feature: null });
      }
      // 退回按国家解析
      return resolveTarget({ country: key });
    }

    if (!spec || typeof spec !== 'object') {
      return fail('INVALID_TARGET', 'target 必须是对象或字符串',
        '示例："卡拉奇"、{ city:"卡拉奇" }、{ coordinates:[67,24.9] } 或 { country:"印度" }');
    }

    // 1) 直接给经纬度
    if (spec.coordinates) {
      const c = spec.coordinates;
      if (!Array.isArray(c) || c.length !== 2 || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) {
        return fail('INVALID_COORDINATES', 'coordinates 必须是 [经度, 纬度] 两个数值',
          '经度范围 -180~180，纬度 -90~90。不要传屏幕坐标。');
      }
      if (c[0] < -180 || c[0] > 180 || c[1] < -90 || c[1] > 90) {
        return fail('COORDINATES_OUT_OF_RANGE', `坐标超出范围：[${c[0]}, ${c[1]}]`,
          '经度应在 -180~180，纬度在 -90~90。');
      }
      return ok({ kind: 'point', name: spec.label || null, coordinates: [c[0], c[1]], iso: null, feature: null });
    }

    // 2) 城市 / 城市 ID
    if (spec.city || spec.target) {
      const key = String(spec.city || spec.target).trim();
      const cities = window.mapCities || [];
      const hit =
        cities.find((x) => x.name === key) ||
        cities.find((x) => x.en && x.en.toLowerCase() === key.toLowerCase()) ||
        cities.find((x) => x.id === key);
      if (!hit) {
        const names = cities.map((x) => x.name);
        return fail('UNKNOWN_CITY', `未知城市：${key}`,
          `可用城市（${names.length} 个）：${names.join('、')}`,
          { availableTargets: names });
      }
      return ok({ kind: 'city', name: hit.name, coordinates: hit.coordinates.slice(), iso: null, feature: null });
    }

    // 3) 国家（中文 / 英文 / ISO）
    if (spec.country || spec.iso) {
      buildCountryIndex();
      // country 与 iso 两个字段统一走同一套解析：
      // 中文名 / 英文名 / ISO 数字码 / ISO3 三字母码
      const raw = spec.country != null ? String(spec.country).trim() : String(spec.iso).trim();
      let iso = null;

      if (COUNTRY_ALIASES[raw]) iso = COUNTRY_ALIASES[raw];
      else if (COUNTRY_EN[raw.toLowerCase()]) iso = COUNTRY_EN[raw.toLowerCase()];
      else if (/^\d{1,3}$/.test(raw)) iso = raw.padStart(3, '0');
      else if (/^[A-Za-z]{3}$/.test(raw)) iso = ISO3_MAP[raw.toUpperCase()] || null;

      if (!iso) {
        return fail('UNKNOWN_COUNTRY', `未知国家：${raw}`,
          '支持中文名（印度）、英文名（India）、ISO 数字码（356）或 ISO3（IND）。',
          { availableTargets: Object.keys(COUNTRY_ALIASES) });
      }

      const src = map.getSource('countries');
      const feats = (src && src._data && src._data.features) || [];
      const feat = feats.find((f) => String(f.id).padStart(3, '0') === iso);
      if (!feat) {
        return fail('COUNTRY_NOT_FOUND', `边界数据中找不到国家 ${raw}（ISO ${iso}）`,
          '该国家可能不在当前 1:50m 边界数据内。');
      }
      const props = feat.properties || {};
      return ok({
        kind: 'country',
        name: props.name || raw,
        coordinates: centroidOf(feat.geometry),
        iso,
        feature: feat,
      });
    }

    return fail('MISSING_TARGET', '未提供目标',
      '请使用 { city:"卡拉奇" }、{ country:"印度" } 或 { coordinates:[67,24.9] }。');
  }

  /** 粗略质心（多边形顶点平均），仅用于回报，不用于绘制 */
  function centroidOf(geom) {
    if (!geom) return null;
    let sx = 0, sy = 0, n = 0;
    const walk = (coords) => {
      if (typeof coords[0] === 'number') {
        sx += coords[0]; sy += coords[1]; n++;
        return;
      }
      for (const c of coords) walk(c);
    };
    walk(geom.coordinates);
    return n ? [sx / n, sy / n] : null;
  }

  // --------------------------------------------------------------------------
  // 图层管理（每个动画独立 source+layer，天然隔离）
  // --------------------------------------------------------------------------
  function layerIdsFor(rec) {
    return {
      src: `${SRC_PREFIX}${rec.id}`,
      ...rec.layerSuffixes.reduce((acc, s) => {
        acc[s] = `${LAYER_PREFIX}${rec.id}-${s}`;
        return acc;
      }, {}),
    };
  }

  function ensureSource(rec) {
    const ids = layerIdsFor(rec);
    if (!map.getSource(ids.src)) {
      map.addSource(ids.src, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    return ids;
  }

  function removeLayerSafe(rec) {
    const ids = layerIdsFor(rec);
    for (const key of Object.keys(ids)) {
      if (key === 'src') continue;
      if (map.getLayer(ids[key])) {
        try { map.removeLayer(ids[key]); } catch (e) { /* 忽略 */ }
      }
    }
    if (map.getSource(ids.src)) {
      try { map.removeSource(ids.src); } catch (e) { /* 忽略 */ }
    }
  }

  // 所有动画图层统一插到 country-outline 之上（若存在），保证压在地图之上
  function insertAnchor() {
    const layers = map.getStyle().layers || [];
    for (let i = layers.length - 1; i >= 0; i--) {
      if (layers[i].id.indexOf(LAYER_PREFIX) === 0) return undefined; // 已有序，直接追加到末尾
    }
    return undefined;
  }

  // --------------------------------------------------------------------------
  // 几何构建：每个动画类型返回「当前 progress 下应有的 Feature 集合」
  // --------------------------------------------------------------------------
  function buildFeatures(rec) {
    const t = clamp01(rec.progress);
    const ids = layerIdsFor(rec);

    switch (rec.type) {
      case 'highlight': {
        const feats = [];
        const coord = rec.resolved.coordinates;

        if (rec.resolved.kind === 'country' && rec.resolved.feature) {
          // 国家高亮：整体多边形填充 + 描边（两个图层共用同一几何）
          const f = {
            type: 'Feature',
            geometry: rec.resolved.feature.geometry,
            properties: { _pulse: t, _kind: 'country' },
          };
          return { [ids.fill]: [f], [ids.outline]: [f] };
        }

        // 点/城市高亮：脉冲环 + 核心
        const phase = rec.repeat ? (rec.elapsed % rec.duration) / rec.duration : t;
        const pulseT = Math.sin(clamp01(phase) * Math.PI); // 0→1→0
        feats.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: coord },
          properties: { _pulse: pulseT, _phase: phase },
        });
        return { [ids.pulse]: feats, [ids.core]: feats };
      }

      case 'arrow': {
        const line = slicePolyline([rec.resolved.from, rec.resolved.to], t);
        const tip = line[line.length - 1];
        const prev = line.length > 1 ? line[line.length - 2] : tip;

        // 头部：在屏幕空间构造等腰三角，再 unproject 回经纬度
        const pTip = map.project(tip);
        const pPrev = map.project(prev);
        let dx = pTip.x - pPrev.x;
        let dy = pTip.y - pPrev.y;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len; dy /= len;
        // 垂直方向 + 后向
        const perpX = -dy, perpY = dx;
        const headLen = 18, headHalf = 8;
        const baseX = pTip.x - dx * headLen;
        const baseY = pTip.y - dy * headLen;
        const tri = [
          map.unproject([pTip.x, pTip.y]).toArray(),
          map.unproject([baseX + perpX * headHalf, baseY + perpY * headHalf]).toArray(),
          map.unproject([baseX - perpX * headHalf, baseY - perpY * headHalf]).toArray(),
          map.unproject([pTip.x, pTip.y]).toArray(),
        ];

        return {
          [ids.line]: [{
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: line },
            properties: {},
          }],
          [ids.head]: [{
            type: 'Feature',
            geometry: { type: 'Polygon', coordinates: [tri] },
            properties: {},
          }],
        };
      }

      case 'path': {
        const seg = slicePolyline(rec.coords, t);
        return {
          [ids.casing]: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: seg }, properties: {} }],
          [ids.body]: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: seg }, properties: {} }],
        };
      }
      default:
        return {};
    }
  }

  function applyFeatures(rec) {
    const ids = layerIdsFor(rec);
    const group = buildFeatures(rec);
    const srcId = ids.src;
    if (!map.getSource(srcId)) return;

    // 同一动画的所有图层共用一个 source，因此把各图层的 feature 合并成一个
    // FeatureCollection，再用 _layer 属性 + 图层 filter 区分归属。
    const merged = { type: 'FeatureCollection', features: [] };
    for (const [layerId, feats] of Object.entries(group)) {
      for (const f of feats) {
        merged.features.push({
          ...f,
          properties: { ...(f.properties || {}), _layer: layerId },
        });
      }
    }

    map.getSource(srcId).setData(merged);

    // filter 只需设置一次
    for (const layerId of Object.keys(group)) {
      if (map.getLayer(layerId) && !rec._filterApplied[layerId]) {
        map.setFilter(layerId, ['==', ['get', '_layer'], layerId]);
        rec._filterApplied[layerId] = true;
      }
    }
  }

  // --------------------------------------------------------------------------
  // 图层定义（创建一次）
  // --------------------------------------------------------------------------
  function addLayersFor(rec) {
    const ids = layerIdsFor(rec);
    const srcId = ids.src;

    const add = (layer) => {
      if (!map.getLayer(layer.id)) map.addLayer(layer);
    };

    switch (rec.type) {
      case 'highlight':
        if (rec.resolved.kind === 'country') {
          add({
            id: ids.fill, type: 'fill', source: srcId,
            paint: {
              'fill-color': C.countryFill,
              'fill-opacity': ['interpolate', ['linear'], ['get', '_pulse'], 0, 0.18, 1, 0.42],
            },
          });
          add({
            id: ids.outline, type: 'line', source: srcId,
            paint: { 'line-color': C.countryLine, 'line-width': 2.4, 'line-opacity': 0.95 },
          });
        } else {
          add({
            id: ids.pulse, type: 'circle', source: srcId,
            paint: {
              'circle-radius': ['interpolate', ['linear'], ['get', '_pulse'], 0, 10, 1, 40],
              'circle-color': C.highlightGlow,
              'circle-opacity': ['interpolate', ['linear'], ['get', '_pulse'], 0, 0.55, 1, 0.02],
              'circle-stroke-width': 1.5,
              'circle-stroke-color': C.highlightRing,
              'circle-stroke-opacity': 0.5,
            },
          });
          add({
            id: ids.core, type: 'circle', source: srcId,
            paint: {
              'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 5, 8, 8],
              'circle-color': C.highlightCore,
              'circle-stroke-width': 2,
              'circle-stroke-color': C.highlightRing,
            },
          });
        }
        break;

      case 'arrow':
        add({
          id: ids.line, type: 'line', source: srcId,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': C.arrowCasing, 'line-width': 5, 'line-opacity': 0.9 },
        });
        add({
          id: ids.head, type: 'fill', source: srcId,
          paint: { 'fill-color': C.arrowBody, 'fill-outline-color': C.arrowCasing },
        });
        break;

      case 'path':
        add({
          id: ids.casing, type: 'line', source: srcId,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': C.pathCasing, 'line-width': 7, 'line-opacity': 0.85 },
        });
        add({
          id: ids.body, type: 'line', source: srcId,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': C.pathBody, 'line-width': 3.4 },
        });
        break;
    }
  }

  function setupRecord(rec) {
    rec._filterApplied = {};
    ensureSource(rec);
    addLayersFor(rec);
    applyFeatures(rec);
  }

  // --------------------------------------------------------------------------
  // 动画记录
  // --------------------------------------------------------------------------
  function newRecord(cfg) {
    return {
      id: cfg.id,
      type: cfg.type,
      duration: cfg.duration,
      repeat: !!cfg.repeat,
      progress: 0,
      elapsed: 0,
      status: 'pending',      // pending | playing | paused | finished | error
      resolved: null,
      coords: cfg.coords || null,
      layerSuffixes: cfg.layerSuffixes,
      _filterApplied: {},
      _popup: null,
      _error: null,
      createdAt: Date.now(),
    };
  }

  // --------------------------------------------------------------------------
  // 主循环
  // --------------------------------------------------------------------------
  function tick(now) {
    const dt = lastFrame ? Math.min(now - lastFrame, 100) : 0;
    lastFrame = now;

    let anyPlaying = false;
    for (const rec of registry.values()) {
      if (rec.status !== 'playing') continue;
      anyPlaying = true;

      rec.elapsed += dt;

      if (rec.repeat) {
        // 无限脉冲：progress 为当前周期内进度，永不 finished
        rec.progress = (rec.elapsed % rec.duration) / rec.duration;
      } else {
        rec.progress = clamp01(rec.elapsed / rec.duration);
        if (rec.progress >= 1) {
          rec.status = 'finished';
          rec.progress = 1;
        }
      }

      try {
        ensureSource(rec);          // style 重载后可能丢失
        applyFeatures(rec);
        syncPopup(rec);
      } catch (e) {
        rec.status = 'error';
        rec._error = { code: 'RENDER_FAILED', message: String(e && e.message || e) };
      }

      // 结束瞬间通知等待者
      if (rec.status === 'finished' && rec._waiters && rec._waiters.length) {
        const ws = rec._waiters.splice(0);
        ws.forEach((fn) => { try { fn(); } catch (e) {} });
      }
    }

    if (anyPlaying) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
      lastFrame = 0;
    }
  }

  function kick() {
    if (rafId == null) {
      lastFrame = 0;
      rafId = requestAnimationFrame(tick);
    }
  }

  /** 标签跟随地理坐标：每次相机变化用 project() 重算屏幕位置 */
  function positionLabel(rec) {
    if (!rec._popup || !rec._popup.el || !rec.resolved || !rec.resolved.coordinates) return;
    const c = rec.resolved.coordinates;
    const p = map.project(c);
    const el = rec._popup.el;
    el.style.transform = `translate(-50%, -100%) translate(${Math.round(p.x)}px, ${Math.round(p.y - 14)}px)`;
  }

  function syncPopup(rec) {
    if (rec.type !== 'highlight') return;
    positionLabel(rec);
  }

  // --------------------------------------------------------------------------
  // 状态输出
  // --------------------------------------------------------------------------
  function stateOf(rec) {
    const resolved = rec.resolved || {};
    const base = {
      ok: true,
      id: rec.id,
      type: rec.type,
      status: rec.status,
      progress: +clamp01(rec.progress).toFixed(4),
      duration: rec.duration,
      elapsed: Math.round(rec.elapsed),
      remaining: Math.max(0, Math.round(rec.duration - rec.elapsed)),
      repeat: rec.repeat,
      finished: !rec.repeat && rec.status === 'finished',
      paused: rec.status === 'paused',
      playing: rec.status === 'playing',
      resolved: {
        kind: resolved.kind || null,
        name: resolved.name || null,
        coordinates: resolved.coordinates || null,
        iso: resolved.iso || null,
        from: resolved.from || null,
        to: resolved.to || null,
      },
    };

    if (rec.type === 'arrow' && resolved.from && resolved.to) {
      base.geometry = {
        from: resolved.from,
        to: resolved.to,
        lengthKm: +haversine(resolved.from, resolved.to).toFixed(2),
      };
    }
    if (rec.type === 'path' && rec.coords) {
      base.geometry = {
        pointCount: rec.coords.length,
        lengthKm: +pathLength(rec.coords).toFixed(2),
        start: rec.coords[0],
        end: rec.coords[rec.coords.length - 1],
      };
    }
    if (rec._error) base.error = rec._error;
    return base;
  }

  // --------------------------------------------------------------------------
  // 公开 API
  // --------------------------------------------------------------------------

  /** 校验并创建动画记录（不启动） */
  function create(cfg) {
    if (!map || !ready) {
      return fail('MAP_NOT_READY', '地图尚未加载完成', '请等待地图 load 事件后再调用，或使用 waitForMap()。');
    }
    if (!cfg || typeof cfg !== 'object') {
      return fail('INVALID_CONFIG', '配置必须是对象', '示例：{ type:"highlight", city:"卡拉奇", duration:2000 }');
    }

    const type = cfg.type;
    if (!['highlight', 'arrow', 'path'].includes(type)) {
      return fail('UNKNOWN_TYPE', `未知动画类型：${type}`,
        '支持 highlight（地点高亮）、arrow（动态箭头）、path（路径绘制）。');
    }

    const duration = Number.isFinite(cfg.duration) && cfg.duration > 0 ? cfg.duration : 2000;
    if (duration < 100) {
      return fail('DURATION_TOO_SHORT', `duration=${duration}ms 过短`, '建议不小于 100ms。');
    }

    const id = cfg.id || `a${++seq}`;
    if (registry.has(id)) {
      return fail('DUPLICATE_ID', `动画 ID 已存在：${id}`, '请换一个 ID，或先 clear 掉旧动画。');
    }

    let rec;

    if (type === 'highlight') {
      const r = resolveTarget(cfg);
      if (!r.ok) return r;
      rec = newRecord({
        id, type, duration, repeat: cfg.repeat,
        layerSuffixes: r.kind === 'country' ? ['fill', 'outline'] : ['pulse', 'core'],
      });
      rec.resolved = { kind: r.kind, name: r.name, coordinates: r.coordinates, iso: r.iso, feature: r.feature };
      rec._label = cfg.label || r.name || null;
      rec._showPopup = cfg.popup !== false;
    } else if (type === 'arrow') {
      const from = resolveTarget(cfg.from);
      if (!from.ok) return { ...from, error: { ...from.error, code: 'INVALID_FROM_' + from.error.code, message: '起点：' + from.error.message } };
      const to = resolveTarget(cfg.to);
      if (!to.ok) return { ...to, error: { ...to.error, code: 'INVALID_TO_' + to.error.code, message: '终点：' + to.error.message } };
      if (from.kind === 'country' || to.kind === 'country') {
        return fail('ARROW_NEEDS_POINT', '箭头需要点目标（城市或经纬度），不能直接用国家',
          '国家请用 highlight，或先指定具体城市。');
      }
      rec = newRecord({ id, type, duration, layerSuffixes: ['line', 'head'] });
      rec.resolved = { from: from.coordinates, to: to.coordinates, name: `${from.name || '起点'} → ${to.name || '终点'}` };
    } else {
      const coords = cfg.coords || cfg.points;
      if (!Array.isArray(coords) || coords.length < 2) {
        return fail('INVALID_PATH', 'path 需要至少 2 个坐标点', 'coords: [[lng,lat],[lng,lat],...]');
      }
      for (let i = 0; i < coords.length; i++) {
        const c = coords[i];
        if (!Array.isArray(c) || c.length !== 2 || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) {
          return fail('INVALID_PATH_POINT', `第 ${i} 个坐标点无效：${JSON.stringify(c)}`,
            '每个点必须是 [经度, 纬度] 数值对。');
        }
      }
      // 若提供的是城市名数组，则解析
      rec = newRecord({ id, type, duration, layerSuffixes: ['casing', 'body'] });
      rec.coords = coords.map((c) => [c[0], c[1]]);
      rec.resolved = { name: cfg.label || null, coordinates: coords[0] };
    }

    registry.set(id, rec);
    setupRecord(rec);
    return ok({
      id: rec.id,
      type: rec.type,
      status: rec.status,
      duration: rec.duration,
      resolved: stateOf(rec).resolved,
      geometry: stateOf(rec).geometry || null,
    });
  }

  /** 启动（立即返回，不等待完成） */
  function start(cfgOrId) {
    let rec;
    let created = null;

    if (typeof cfgOrId === 'string') {
      rec = registry.get(cfgOrId);
      if (!rec) return fail('NOT_FOUND', `找不到动画：${cfgOrId}`, '用 list() 查看现有动画。');
    } else {
      created = create(cfgOrId);
      if (!created.ok) return created;
      rec = registry.get(created.id);
    }

    if (rec.status === 'playing') {
      return ok({ ...stateOf(rec), alreadyRunning: true });
    }

    rec.status = 'playing';
    if (rec.elapsed >= rec.duration && !rec.repeat) {
      rec.elapsed = 0;
      rec.progress = 0;
    }

    // 地点高亮标签：用纯 DOM 覆盖层，自行用 map.project 定位。
    // 不依赖 maplibregl.Popup（map.js 未导出该引用），且随地图变化实时重算。
    if (rec.type === 'highlight' && rec._showPopup && rec._label && !rec._popup && ready) {
      try {
        const el = document.createElement('div');
        el.className = 'anim-label';
        el.textContent = rec._label;
        const host = map.getCanvasContainer().parentElement;
        if (host) {
          host.appendChild(el);
          rec._popup = { el, host, setLngLat() {} , remove() { el.remove(); } };
          positionLabel(rec);
        }
      } catch (e) { /* 标签失败不影响动画 */ }
    }

    kick();
    return stateOf(rec);
  }

  /** 等待动画完成（repeat:true 永不 resolve） */
  function wait(id) {
    const rec = registry.get(id);
    if (!rec) return Promise.resolve(fail('NOT_FOUND', `找不到动画：${id}`, '用 list() 查看现有动画。'));
    if (rec.repeat) {
      return Promise.resolve(fail('REPEAT_NEVER_FINISHES',
        'repeat:true 的动画永不结束，wait() 不会返回',
        '无限动画不应用 wait()。请改用 getState() 查询，或用 clear() 停止。'));
    }
    if (rec.status === 'finished') return Promise.resolve(stateOf(rec));
    if (rec.status === 'pending') {
      return Promise.resolve(fail('NOT_STARTED', `动画 ${id} 尚未启动`, '请先调用 start()。'));
    }
    return new Promise((resolve) => {
      rec._waiters = rec._waiters || [];
      rec._waiters.push(() => resolve(stateOf(rec)));
    });
  }

  /** 创建 + 启动 + 等待完成（AI 最常用的单步操作） */
  async function play(cfg) {
    const started = start(cfg);
    if (!started.ok) return started;
    if (started.repeat) {
      // 无限动画：立即返回句柄，不等待
      return { ...started, note: 'repeat:true，已启动并在后台持续运行，可随时 clear()' };
    }
    return await wait(started.id);
  }

  /** 暂停 */
  function pause(id) {
    const rec = registry.get(id);
    if (!rec) return fail('NOT_FOUND', `找不到动画：${id}`, '用 list() 查看现有动画。');
    if (rec.status === 'finished') {
      return fail('ALREADY_FINISHED', `动画 ${id} 已结束，无法暂停`, '可以用 seek() 回到中间状态。');
    }
    if (rec.status === 'paused') return stateOf(rec);
    rec.status = 'paused';
    return stateOf(rec);
  }

  /** 恢复 */
  function resume(id) {
    const rec = registry.get(id);
    if (!rec) return fail('NOT_FOUND', `找不到动画：${id}`, '用 list() 查看现有动画。');
    if (rec.status === 'finished' && !rec.repeat) {
      return fail('ALREADY_FINISHED', `动画 ${id} 已结束，无法恢复`, '可以用 seek() 回到中间状态。');
    }
    rec.status = 'playing';
    kick();
    return stateOf(rec);
  }

  /** 跳转到指定进度 */
  function seek(id, progress) {
    const rec = registry.get(id);
    if (!rec) return fail('NOT_FOUND', `找不到动画：${id}`, '用 list() 查看现有动画。');
    const p = Number(progress);
    if (!Number.isFinite(p)) {
      return fail('INVALID_PROGRESS', `progress 必须是 0~1 的数值，收到 ${progress}`, '示例：seek("a1", 0.5)');
    }
    const t = clamp01(p);
    rec.progress = t;
    rec.elapsed = t * rec.duration;
    if (!rec.repeat && t >= 1) {
      rec.status = 'finished';
    } else if (rec.status === 'finished') {
      rec.status = 'paused';
    }
    if (ready) {
      ensureSource(rec);
      applyFeatures(rec);
    }
    if (!rec.repeat && t >= 1) wakeWaiters();
    return stateOf(rec);
  }

  /** 查询单个 */
  function getState(id) {
    const rec = registry.get(id);
    if (!rec) return fail('NOT_FOUND', `找不到动画：${id}`, '用 list() 查看现有动画。');
    return stateOf(rec);
  }

  /** 列出所有 ID */
  function list() {
    return ok({
      count: registry.size,
      ids: [...registry.keys()],
      summary: [...registry.values()].map((r) => ({
        id: r.id, type: r.type, status: r.status,
        progress: +r.progress.toFixed(3), finished: !r.repeat && r.status === 'finished',
      })),
    });
  }

  /** 全部状态 */
  function getAllStates() {
    const all = [...registry.values()].map(stateOf);
    return ok({ count: all.length, states: all });
  }

  /** 清除单个（只影响自己） */
  function clear(id) {
    const rec = registry.get(id);
    if (!rec) return fail('NOT_FOUND', `找不到动画：${id}`, '用 list() 查看现有动画。');
    if (rec._popup) { try { rec._popup.remove(); } catch (e) {} }
    if (ready) removeLayerSafe(rec);
    registry.delete(id);
    return ok({ cleared: id, remaining: registry.size });
  }

  /** 清除全部 */
  function clearAll() {
    const ids = [...registry.keys()];
    for (const id of ids) {
      const rec = registry.get(id);
      if (rec && rec._popup) { try { rec._popup.remove(); } catch (e) {} }
      if (rec && ready) removeLayerSafe(rec);
    }
    registry.clear();
    return ok({ cleared: ids, remaining: 0 });
  }

  /**
   * 批量执行。
   * mode: 'parallel'  同时启动，等所有有限动画完成
   *       'sequence'  逐个执行，前一个有限动画完成后才开始下一个
   * repeat:true 的动画不阻塞批量流程，立即返回句柄。
   */
  async function run(actions, options) {
    const mode = (options && options.mode) || 'sequence';
    if (!Array.isArray(actions) || actions.length === 0) {
      return fail('INVALID_ACTIONS', 'actions 必须是非空数组', '示例：[{type:"highlight",city:"卡拉奇"},{type:"arrow",...}]');
    }
    if (mode !== 'parallel' && mode !== 'sequence') {
      return fail('INVALID_MODE', `未知 mode：${mode}`, '支持 "parallel" 或 "sequence"。');
    }

    const startedIds = [];
    const failures = [];

    const startOne = (cfg) => {
      const r = start(cfg);
      if (!r.ok) {
        failures.push({ config: cfg, error: r.error });
        return null;
      }
      startedIds.push(r.id);
      return r;
    };

    if (mode === 'parallel') {
      const handles = [];
      for (const cfg of actions) {
        const r = startOne(cfg);
        if (r) handles.push({ id: r.id, repeat: !!r.repeat });
      }
      // 只等有限动画
      const finite = handles.filter((h) => !h.repeat).map((h) => wait(h.id));
      const settled = await Promise.all(finite);
      const infinite = handles.filter((h) => h.repeat).map((h) => ({
        id: h.id, note: 'repeat:true，持续运行中，未阻塞批量执行',
      }));
      return ok({
        mode,
        started: startedIds,
        finished: settled.filter((s) => s.ok).map((s) => ({ id: s.id, status: s.status })),
        infinite,
        failures,
        states: startedIds.map((id) => stateOf(registry.get(id))).filter(Boolean),
      });
    }

    // sequence
    const steps = [];
    for (const cfg of actions) {
      const r = startOne(cfg);
      if (!r) continue;
      if (r.repeat) {
        steps.push({ id: r.id, note: 'repeat:true，不阻塞序列，继续下一步' });
        continue;
      }
      const s = await wait(r.id);
      steps.push({ id: r.id, status: s.ok ? s.status : 'error', finished: s.ok ? s.finished : false });
      if (!s.ok) {
        failures.push({ config: cfg, error: s.error });
        break;   // 顺序模式遇到错误即停，便于 AI 定位问题
      }
    }
    return ok({
      mode,
      started: startedIds,
      steps,
      failures,
      states: startedIds.map((id) => stateOf(registry.get(id))).filter(Boolean),
    });
  }

  // --------------------------------------------------------------------------
  // Style 重载恢复
  // --------------------------------------------------------------------------
  function rebuildAll() {
    if (!map.getSource('countries')) {
      // countries 还没加载，稍后再试
      return;
    }
    buildCountryIndex();
    for (const rec of registry.values()) {
      try {
        ensureSource(rec);
        addLayersFor(rec);
        rec._filterApplied = {};
        // 国家几何在 style 重载后会丢失 feature 引用，需要重新解析
        if (rec.type === 'highlight' && rec.resolved.kind === 'country' && rec.resolved.iso) {
          const src = map.getSource('countries');
          const feats = (src._data && src._data.features) || [];
          const feat = feats.find((f) => String(f.id).padStart(3, '0') === rec.resolved.iso);
          if (feat) rec.resolved.feature = feat;
        }
        applyFeatures(rec);
      } catch (e) {
        rec.status = 'error';
        rec._error = { code: 'REBUILD_FAILED', message: String(e && e.message || e) };
      }
    }
  }

  // --------------------------------------------------------------------------
  // 初始化：等待地图就绪
  // --------------------------------------------------------------------------
  function initOnce() {
    if (ready) return;
    if (!window.__map) return;
    if (!window.__map.isStyleLoaded()) return;
    if (!window.__map.getSource('countries')) return;   // countries 尚未加入

    ready = true;
    buildCountryIndex();
    rebuildAll();

    // style 重载后自动恢复
    window.__map.on('styledata', () => {
      // 延迟一点，确保 countries 已经重新加回来
      setTimeout(() => {
        if (window.__map.getSource('countries')) rebuildAll();
      }, 60);
    });

    // 相机变化时，箭头头部需要在屏幕空间重算
    window.__map.on('move', () => {
      if (!ready) return;
      for (const rec of registry.values()) {
        // 箭头头部在屏幕空间构造，相机一变必须重算
        if (rec.type === 'arrow') {
          try { applyFeatures(rec); } catch (e) { /* 单帧失败忽略 */ }
        }
        // 标签必须始终贴住地理坐标
        if (rec.type === 'highlight' && rec._popup) {
          try { positionLabel(rec); } catch (e) {}
        }
      }
    });
    window.__map.on('resize', () => {
      if (!ready) return;
      for (const rec of registry.values()) {
        try { applyFeatures(rec); } catch (e) {}
      }
    });
  }

  // 首次尝试 + 轮询兜底
  map = window.__map;
  if (map) {
    if (map.isStyleLoaded() && map.getSource('countries')) initOnce();
    map.on('load', () => setTimeout(initOnce, 0));
    map.on('idle', initOnce);
  }
  const bootTimer = setInterval(() => {
    map = window.__map;
    if (map && map.isStyleLoaded() && map.getSource('countries')) {
      initOnce();
    }
    if (ready) clearInterval(bootTimer);
  }, 300);
  setTimeout(() => clearInterval(bootTimer), 60000);

  // seek() 直接跳到 1 时也要唤醒等待者
  function wakeWaiters() {
    for (const rec of registry.values()) {
      if (rec._waiters && rec._waiters.length && rec.status === 'finished') {
        const ws = rec._waiters.splice(0);
        ws.forEach((fn) => { try { fn(); } catch (e) {} });
      }
    }
  }

  // --------------------------------------------------------------------------
  // 导出
  // --------------------------------------------------------------------------
  const api = {
    create, start, wait, play, pause, resume, seek,
    getState, list, getAllStates, clear, clearAll, run,
    // 诊断
    isReady: () => ready,
    _registry: registry,
    _version: 'v0.3.0',
  };

  window.mapAnimations = api;
})();
