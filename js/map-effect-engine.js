// Absolute-time map effects. No independent clock or requestAnimationFrame.
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const copy = v => JSON.parse(JSON.stringify(v));
const finite = Number.isFinite;
const within = (v, a, b) => finite(v) && v >= a && v <= b;
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };
const TYPES = new Set(['path', 'arrow', 'point-highlight', 'marker', 'region-highlight']);
const EASINGS = new Set(['linear', 'ease-in-out', 'step']);
const PREFIX = 'timeline-effect-';
const PALETTE = { route: '#aa4d31', arrow: '#e4b553', ink: '#31443b', point: '#983e2d', ring: '#f7dab0', area: '#bc723d' };

function coordinate(value, name) {
  requireValue(Array.isArray(value) && value.length === 2 &&
    within(value[0], -180, 180) && within(value[1], -85, 85), '地图动效坐标无效：' + name);
  return [...value];
}
function point(target, geography, name) {
  requireValue(plain(target) && ((target.coordinates !== undefined) !== (target.city !== undefined)), '动效点位需要 coordinates 或 city：' + name);
  if (target.coordinates !== undefined) return { coordinates: coordinate(target.coordinates, name) };
  requireValue(typeof target.city === 'string' && !!target.city.trim(), 'city 无效：' + name);
  const city = geography?.getCity?.(target.city);
  requireValue(city, '地图动效城市不存在：' + target.city);
  return { cityId: city.id, coordinates: coordinate(city.coordinates, name) };
}
function distance(a, b) {
  const radians = Math.PI / 180;
  const h = Math.sin((b[1] - a[1]) * radians / 2) ** 2 +
    Math.cos(a[1] * radians) * Math.cos(b[1] * radians) * Math.sin((b[0] - a[0]) * radians / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, h))));
}
function route(points, geography, name) {
  requireValue(Array.isArray(points) && points.length >= 2 && points.length <= 1000, '路线需要 2–1000 个点：' + name);
  const coordinates = points.map(p => point(p, geography, name).coordinates);
  const lengths = [];
  for (let i = 1; i < coordinates.length; i++) {
    requireValue(Math.abs(coordinates[i][0] - coordinates[i - 1][0]) < 180, '暂不支持跨日界线或半球路线：' + name);
    const length = distance(coordinates[i - 1], coordinates[i]);
    requireValue(length > 0, '路线不可包含连续重复点：' + name);
    lengths.push(length);
  }
  return { coordinates, lengths, lengthKm: lengths.reduce((a, b) => a + b, 0) };
}

export function compileMapEffects(input, durationMs, geography) {
  requireValue(Array.isArray(input), 'mapEffects 必须为数组');
  const ids = new Set();
  return input.map(effect => {
    requireValue(plain(effect) && typeof effect.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(effect.id) && !ids.has(effect.id),
      '地图动效 ID 无效或重复：' + effect?.id);
    const { id, type, startMs, endMs } = effect;
    ids.add(id);
    requireValue(TYPES.has(type), '地图动效类型不支持：' + type);
    requireValue(within(startMs, 0, durationMs) && within(endMs, 0, durationMs) && startMs < endMs, '地图动效时间窗无效：' + id);
    const duration = endMs - startMs;
    const progress = effect.progress ?? [{ timeMs: 0, value: 0 }, { timeMs: duration, value: 1 }];
    requireValue(Array.isArray(progress) && progress.length > 0, 'progress 关键帧不能为空：' + id);
    let previous = -1;
    for (const key of progress) {
      requireValue(plain(key) && within(key.timeMs, 0, duration) && key.timeMs > previous &&
        within(key.value, 0, 1) && EASINGS.has(key.easing ?? 'linear'), '地图动效 progress 关键帧无效：' + id);
      previous = key.timeMs;
    }
    requireValue(progress[0].timeMs === 0, '地图动效第一关键帧必须为 0ms：' + id);
    let resolved;
    if (type === 'path' || type === 'arrow') resolved = route(effect.points, geography, id);
    else if (type === 'region-highlight') {
      requireValue(typeof effect.country === 'string' && !!effect.country.trim(), '区域高亮需要 country：' + id);
      const country = geography?.getCountry?.(effect.country);
      requireValue(country && /^\d{3}$/.test(country.isoNumeric), '地图动效国家不存在或无 ISO 数字码：' + effect.country);
      resolved = { countryId: country.id, isoNumeric: Number(country.isoNumeric) };
    } else resolved = point(effect.target, geography, id);
    return { id, type, startMs, endMs, progress: copy(progress), resolved };
  });
}
function progressAt(keys, localTime) {
  const next = keys.findIndex(k => k.timeMs > localTime);
  if (next < 0) return keys.at(-1).value;
  const a = keys[next - 1], b = keys[next];
  if (a.easing === 'step') return a.value;
  let p = (localTime - a.timeMs) / (b.timeMs - a.timeMs);
  if (a.easing === 'ease-in-out') p = p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
  return a.value + (b.value - a.value) * p;
}
// By distance along the polyline; linear longitude/latitude interpolation inside each segment.
function sliceRoute(resolved, progress) {
  if (progress <= 0) return [];
  if (progress >= 1) return copy(resolved.coordinates);
  let remaining = progress * resolved.lengthKm;
  const coords = [resolved.coordinates[0].slice()];
  for (let i = 0; i < resolved.lengths.length; i++) {
    const a = resolved.coordinates[i], b = resolved.coordinates[i + 1], length = resolved.lengths[i];
    if (remaining <= length) {
      const ratio = remaining / length;
      if (ratio > 0) coords.push([a[0] + (b[0] - a[0]) * ratio, a[1] + (b[1] - a[1]) * ratio]);
      break;
    }
    remaining -= length;
    coords.push(b.slice());
  }
  return coords;
}
export function sampleMapEffects(plan, timeMs, durationMs) {
  return plan.map(effect => {
    const { id, type, startMs, endMs, resolved } = effect;
    const visible = timeMs >= startMs && (timeMs < endMs || (timeMs === durationMs && endMs === durationMs));
    const local = Math.max(0, Math.min(endMs - startMs, timeMs - startMs));
    const progress = progressAt(effect.progress, local);
    const base = { id, type, visible, progress };
    if (type === 'path' || type === 'arrow') return { ...base, coordinates: visible ? sliceRoute(resolved, progress) : [], lengthKm: resolved.lengthKm };
    return { ...base, ...copy(resolved) };
  });
}

const sourceIdFor = id => PREFIX + id + '-source';
const layerIdFor = (id, suffix) => PREFIX + id + '-' + suffix;
const suffixes = {
  path: ['casing', 'line'], arrow: ['casing', 'line', 'head'],
  'point-highlight': ['pulse', 'core'], marker: ['core'], 'region-highlight': ['fill', 'outline']
};
const layerIdsFor = effect => suffixes[effect.type].map(s => layerIdFor(effect.id, s));
const emptyData = () => ({ type: 'FeatureCollection', features: [] });
const feature = (type, coordinates, properties = {}) => ({ type: 'Feature', geometry: { type, coordinates }, properties });
const layerVisibility = show => show ? 'visible' : 'none';

// The geographic tip comes from the pure sample. Only its screen-sized head depends on the sampled camera.
function arrowHead(map, coordinates) {
  if (coordinates.length < 2) return null;
  const tip = coordinates.at(-1), prev = coordinates.at(-2);
  const a = map.project(prev), b = map.project(tip);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (!finite(len) || len < 1) return null;
  const dx = (b.x - a.x) / len, dy = (b.y - a.y) / len;
  const length = Math.min(18, len), half = length * 8 / 18;
  const x = b.x - dx * length, y = b.y - dy * length;
  const left = map.unproject([x - dy * half, y + dx * half]).toArray();
  const right = map.unproject([x + dy * half, y - dx * half]).toArray();
  if (![left, right].every(c => c.every(finite))) return null;
  return [tip.slice(), left, right, tip.slice()];
}
function featuresFor(map, sample) {
  const features = [];
  if (!sample.visible) return emptyData();
  if (sample.type === 'path' || sample.type === 'arrow') {
    if (sample.coordinates.length >= 2) {
      features.push(feature('LineString', copy(sample.coordinates), { role: 'line' }));
      if (sample.type === 'arrow') {
        const triangle = arrowHead(map, sample.coordinates);
        if (triangle) features.push(feature('Polygon', [triangle], { role: 'head' }));
      }
    }
  } else {
    features.push(feature('Point', [...sample.coordinates], { progress: sample.progress }));
  }
  return { type: 'FeatureCollection', features };
}
function layersFor(effect) {
  const { id, type } = effect;
  const source = type === 'region-highlight' ? 'countries' : sourceIdFor(id);
  const make = (suffix, layerType, paint, filter, layout = {}) => ({
    id: layerIdFor(id, suffix), type: layerType, source, layout: { visibility: 'none', ...layout }, paint,
    ...(filter ? { filter } : {})
  });
  if (type === 'region-highlight') {
    const filter = ['==', ['to-number', ['get', 'id']], effect.resolved.isoNumeric];
    return [
      make('fill', 'fill', { 'fill-color': PALETTE.area, 'fill-opacity': 0, 'fill-opacity-transition': { duration: 0, delay: 0 } }, filter),
      make('outline', 'line', { 'line-color': '#793d26', 'line-width': 2.4, 'line-opacity': 0, 'line-opacity-transition': { duration: 0, delay: 0 } }, filter)
    ];
  }
  if (type === 'path' || type === 'arrow') {
    const lineFilter = ['==', ['geometry-type'], 'LineString'];
    const joins = { 'line-cap': 'round', 'line-join': 'round' };
    const lineColor = type === 'path' ? PALETTE.route : PALETTE.arrow;
    const layers = [
      make('casing', 'line', { 'line-color': PALETTE.ink, 'line-width': type === 'path' ? 7 : 8 }, lineFilter, joins),
      make('line', 'line', { 'line-color': lineColor, 'line-width': type === 'path' ? 3.8 : 4.5 }, lineFilter, joins)
    ];
    if (type === 'arrow') layers.push(make('head', 'fill', { 'fill-color': PALETTE.arrow, 'fill-outline-color': PALETTE.ink }, ['==', ['geometry-type'], 'Polygon']));
    return layers;
  }
  if (type === 'marker') return [
    make('core', 'circle', { 'circle-color': '#e2bc6e', 'circle-radius': 7, 'circle-stroke-width': 2.5, 'circle-stroke-color': PALETTE.ink,
      'circle-opacity': ['get', 'progress'], 'circle-stroke-opacity': ['get', 'progress'] })
  ];
  return [
    make('pulse', 'circle', {
      'circle-radius': ['interpolate', ['linear'], ['get', 'progress'], 0, 12, 1, 42],
      'circle-color': PALETTE.ring, 'circle-opacity': ['interpolate', ['linear'], ['get', 'progress'], 0, .55, 1, .02],
      'circle-stroke-color': '#d0a655', 'circle-stroke-opacity': ['interpolate', ['linear'], ['get', 'progress'], 0, .95, 1, .25], 'circle-stroke-width': 2
    }),
    make('core', 'circle', { 'circle-radius': 6, 'circle-color': PALETTE.point, 'circle-stroke-width': 2, 'circle-stroke-color': PALETTE.ring })
  ];
}

export function createMapEffectRenderer({ map, hasCountry = () => false }) {
  const records = new Map();
  let resizeAttached = false, lastError = null;
  const fail = e => ({ ok: false, error: e instanceof Error ? e.message : String(e) });
  function checkPlan(effects) {
    try {
      const ownedSources = new Set([...records.values()].map(r => r.sourceId).filter(Boolean));
      const ownedLayers = new Set([...records.values()].flatMap(r => r.layerIds));
      for (const e of effects) {
        if (e.type === 'region-highlight') requireValue(map.getSource('countries') && hasCountry(e.resolved.isoNumeric), '国家边界未就绪或未覆盖：' + e.id);
        else requireValue(!map.getSource(sourceIdFor(e.id)) || ownedSources.has(sourceIdFor(e.id)), '地图动效 source 冲突：' + e.id);
        for (const id of layerIdsFor(e)) requireValue(!map.getLayer(id) || ownedLayers.has(id), '地图动效 layer 冲突：' + id);
      }
      return { ok: true };
    } catch (e) { return fail(e); }
  }
  function unload() {
    if (resizeAttached) { map.off?.('resize', resize); resizeAttached = false; }
    const errors = [];
    for (const rec of [...records.values()].reverse()) {
      for (const id of [...rec.layerIds].reverse()) {
        try { if (map.getLayer(id)) map.removeLayer(id); } catch (e) { errors.push(String(e)); }
      }
      if (rec.sourceId) try { if (map.getSource(rec.sourceId)) map.removeSource(rec.sourceId); } catch (e) { errors.push(String(e)); }
    }
    records.clear(); lastError = null;
    return errors.length ? fail(errors.join('; ')) : { ok: true };
  }
  function load(effects) {
    const checked = checkPlan(effects);
    if (!checked.ok) return checked;
    const cleared = unload();
    if (!cleared.ok) return cleared;
    try {
      // Regions below routes/markers, deterministic declaration order within each family.
      const ordered = effects.slice().sort((a,b) => (a.type === 'region-highlight' ? 0 : 1) - (b.type === 'region-highlight' ? 0 : 1));
      for (const e of ordered) {
        const rec = { effect: e, sourceId: null, layerIds: [], sample: null, data: null };
        records.set(e.id, rec);
        if (e.type !== 'region-highlight') {
          const id = sourceIdFor(e.id);
          map.addSource(id, { type: 'geojson', data: emptyData() });
          rec.sourceId = id;
        }
        for (const definition of layersFor(e)) {
          map.addLayer(definition);
          rec.layerIds.push(definition.id);
        }
      }
      if (records.size && map.on) { map.on('resize', resize); resizeAttached = true; }
      return { ok: true };
    } catch (e) { unload(); return fail(e); }
  }
  function applyOne(rec, sample) {
    requireValue(rec.layerIds.every(id => map.getLayer(id)), '地图动效图层已丢失：' + sample.id);
    if (sample.type === 'region-highlight') {
      const [fill, outline] = rec.layerIds;
      const fillOpacity = sample.progress * .42, outlineOpacity = sample.progress * .95;
      if (map.getPaintProperty(fill, 'fill-opacity') !== fillOpacity) map.setPaintProperty(fill, 'fill-opacity', fillOpacity);
      if (map.getPaintProperty(outline, 'line-opacity') !== outlineOpacity) map.setPaintProperty(outline, 'line-opacity', outlineOpacity);
    } else {
      const source = map.getSource(rec.sourceId);
      requireValue(source, '地图动效 source 已丢失：' + sample.id);
      const data = featuresFor(map, sample);
      if (JSON.stringify(data) !== JSON.stringify(rec.data)) source.setData(data);
      rec.data = data;
    }
    for (const id of rec.layerIds) {
      const desired = layerVisibility(sample.visible);
      if (map.getLayoutProperty(id, 'visibility') !== desired) map.setLayoutProperty(id, 'visibility', desired);
    }
    rec.sample = copy(sample);
  }
  function applyFrame(samples) {
    try {
      requireValue(Array.isArray(samples) && samples.length === records.size && new Set(samples.map(s => s.id)).size === records.size &&
        samples.every(s => records.get(s.id)?.effect.type === s.type), '地图动效帧与已加载轨道不匹配');
      for (const sample of samples) applyOne(records.get(sample.id), sample);
      lastError = null;
      return { ok: true };
    } catch (e) { lastError = e.message; return fail(e); }
  }
  function resize() {
    try {
      for (const rec of records.values()) if (rec.sample?.type === 'arrow' && rec.sample.visible) applyOne(rec, rec.sample);
    } catch (e) { lastError = e.message; }
  }
  function getFrameState() {
    return { error: lastError, effects: [...records.values()].filter(r => r.sample).map(rec => ({
      ...copy(rec.sample), sourceId: rec.sourceId ?? 'countries', layerIds: [...rec.layerIds],
      data: rec.data ? copy(rec.data) : null,
      layerVisibility: rec.layerIds.map(id => map.getLayer(id) ? map.getLayoutProperty(id, 'visibility') : 'missing'),
      ...(rec.effect.type === 'region-highlight' ? {
        fillOpacity: map.getLayer(rec.layerIds[0]) ? map.getPaintProperty(rec.layerIds[0], 'fill-opacity') : null,
        outlineOpacity: map.getLayer(rec.layerIds[1]) ? map.getPaintProperty(rec.layerIds[1], 'line-opacity') : null
      } : {})
    })) };
  }
  return { checkPlan, load, unload, applyFrame, getFrameState };
}
