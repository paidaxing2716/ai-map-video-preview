import { validateOverlayObject, sampleOverlayAnimation } from './overlay-engine.js';
import { compileMapEffects, sampleMapEffects } from './map-effect-engine.js';

const EASINGS = new Set(['linear', 'ease-in-out', 'step']);
const finite = Number.isFinite;
const within = (n, low, high) => finite(n) && n >= low && n <= high;
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const copy = v => JSON.parse(JSON.stringify(v));
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };
const windowContains = (time, start, end, duration) => time >= start &&
  (time < end || (time === duration && end === duration));
const spaceOf = object => object.transform?.coordinateSpace ?? object.coordinateSpace;
const parentOf = object => Object.hasOwn(object.composition || {}, 'parentId')
  ? object.composition.parentId : object.parentId;

function nonOverlapping(intervals, key, start, end) {
  const existing = intervals.get(key) || [];
  requireValue(!existing.some(range => start < range.end && end > range.start), '轨道时间重叠：' + key);
  existing.push({ start, end });
  intervals.set(key, existing);
}

export function compileTimeline(input, { geography } = {}) {
  requireValue(plain(input) && input.schemaVersion === '0.7.0', 'timeline schemaVersion 必须为 0.7.0');
  const { durationMs, fps } = input;
  requireValue(Number.isInteger(durationMs) && durationMs > 0 && durationMs <= 3600000, 'durationMs 必须为 1–3600000 毫秒整数');
  requireValue(Number.isInteger(fps) && within(fps, 1, 60), 'fps 必须为 1–60 整数');
  requireValue(Array.isArray(input.camera) && input.camera.length > 0, 'camera 必须包含关键帧');
  let previous = -1;
  for (const frame of input.camera) {
    requireValue(plain(frame) && within(frame.timeMs, 0, durationMs) && frame.timeMs > previous &&
      Array.isArray(frame.center) && frame.center.length === 2 &&
      within(frame.center[0], -180, 180) && within(frame.center[1], -85, 85) &&
      within(frame.zoom, 2, 10) && within(frame.bearing, -180, 180) && within(frame.pitch, 0, 60) &&
      EASINGS.has(frame.easing ?? 'linear'), 'camera 关键帧无效：' + frame?.timeMs);
    previous = frame.timeMs;
  }
  requireValue(input.camera[0].timeMs === 0, 'camera 第一帧必须为 0ms');
  requireValue(Array.isArray(input.objects) && Array.isArray(input.clips), 'objects/clips 必须为数组');
  const objects = new Map();
  for (const entry of input.objects) {
    requireValue(plain(entry), '对象条目无效');
    const checked = validateOverlayObject(entry.object);
    requireValue(checked.valid, checked.errors.join('；'));
    const { id } = entry.object;
    requireValue(!objects.has(id), '重复对象 ID：' + id);
    requireValue(within(entry.startMs, 0, durationMs) && within(entry.endMs, 0, durationMs) && entry.startMs < entry.endMs,
      '对象可见区间无效：' + id);
    // V0.7 is a silent visual preview: no autonomous audio clock.
    requireValue(entry.object.type !== 'video' || entry.object.media?.muted !== false, '时间轴视频目前仅支持静音：' + id);
    objects.set(id, entry);
  }
  const ordered = [], visiting = new Set(), visited = new Set();
  function visit(id) {
    requireValue(objects.has(id), '父对象不存在：' + id);
    requireValue(!visiting.has(id), '对象父子关系存在循环：' + id);
    if (visited.has(id)) return;
    visiting.add(id);
    const entry = objects.get(id), parent = parentOf(entry.object);
    if (parent) visit(parent);
    visiting.delete(id); visited.add(id); ordered.push(entry);
  }
  for (const id of objects.keys()) visit(id);

  const ids = new Set(), intervals = new Map();
  for (const clip of input.clips) {
    requireValue(plain(clip) && typeof clip.id === 'string' && clip.id.trim() && !ids.has(clip.id), 'clip ID 无效或重复');
    ids.add(clip.id);
    const target = objects.get(clip.targetId);
    requireValue(target && within(clip.startMs, 0, durationMs), 'clip 目标或起点无效：' + clip.id);
    if (clip.type === 'object') {
      requireValue(plain(clip.animation) && plain(clip.animation.tracks), '对象 clip 仅支持绝对属性 tracks：' + clip.id);
      sampleOverlayAnimation(clip.animation, 0, spaceOf(target.object));
      const end = clip.startMs + clip.animation.durationMs;
      requireValue(end <= durationMs, 'clip 越过场景终点：' + clip.id);
      for (const property of Object.keys(clip.animation.tracks)) {
        nonOverlapping(intervals, JSON.stringify([clip.targetId, property]), clip.startMs, end);
      }
    } else if (clip.type === 'media') {
      requireValue(target.object.type === 'video' && finite(clip.durationMs) && clip.durationMs > 0 &&
        clip.startMs + clip.durationMs <= durationMs && within(clip.sourceOffsetMs ?? 0, 0, Number.MAX_SAFE_INTEGER),
        'media clip 无效：' + clip.id);
      nonOverlapping(intervals, JSON.stringify([clip.targetId, 'media']), clip.startMs, clip.startMs + clip.durationMs);
    } else throw new Error('不支持的 clip type：' + clip.type);
  }
  for (const entry of ordered) {
    if (entry.object.type === 'video') requireValue(input.clips.some(c => c.type === 'media' && c.targetId === entry.object.id),
      '视频缺少 media clip：' + entry.object.id);
  }
  const mapEffects = compileMapEffects(input.mapEffects === undefined ? [] : input.mapEffects, durationMs, geography);
  return copy({ ...input, mapEffects, objects: ordered, clips: [...input.clips].sort((a, b) => a.startMs - b.startMs) });
}

function cameraAt(frames, time) {
  const next = frames.findIndex(frame => frame.timeMs > time);
  const a = frames[next < 0 ? frames.length - 1 : next - 1];
  const b = next < 0 ? a : frames[next];
  let p = a === b ? 0 : (time - a.timeMs) / (b.timeMs - a.timeMs);
  if (a.easing === 'step') p = 0;
  if (a.easing === 'ease-in-out') p = p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
  const lerp = (x, y) => x + (y - x) * p;
  return { center: a.center.map((v, i) => lerp(v, b.center[i])), zoom: lerp(a.zoom, b.zoom),
    bearing: lerp(a.bearing, b.bearing), pitch: lerp(a.pitch, b.pitch) };
}

// Pure function: previous samples, native media clocks and wall time are not inputs.
export function sampleTimeline(plan, timeMs) {
  requireValue(finite(timeMs), 'timeline timeMs 必须为有限数值');
  const time = Math.max(0, Math.min(plan.durationMs, timeMs));
  const values = new Map(), media = new Map();
  for (const entry of plan.objects) values.set(entry.object.id, {});
  for (const clip of plan.clips) {
    if (clip.startMs > time) break;
    if (clip.type === 'object') {
      const target = plan.objects.find(entry => entry.object.id === clip.targetId);
      Object.assign(values.get(clip.targetId), sampleOverlayAnimation(clip.animation, time - clip.startMs, spaceOf(target.object)).values);
    } else if (windowContains(time, clip.startMs, clip.startMs + clip.durationMs, plan.durationMs)) {
      media.set(clip.targetId, (clip.sourceOffsetMs ?? 0) + time - clip.startMs);
    }
  }
  const visibility = new Map();
  const objects = plan.objects.map(({ object, startMs, endMs }) => {
    const parent = parentOf(object);
    const visible = object.visible !== false && windowContains(time, startMs, endMs, plan.durationMs) &&
      (object.type !== 'video' || media.has(object.id)) && (!parent || visibility.get(parent) === true);
    visibility.set(object.id, visible);
    return { id: object.id, visible, values: values.get(object.id) };
  });
  return { timeMs: time, camera: cameraAt(plan.camera, time), objects,
    mapEffects: sampleMapEffects(plan.mapEffects, time, plan.durationMs),
    media: [...media].filter(([id]) => visibility.get(id)).map(([id, localTimeMs]) => ({ id, localTimeMs })) };
}

export function createTimelineEngine({ map, overlayEngine, geography, mapEffectRenderer, now = () => performance.now(),
  requestFrame = callback => requestAnimationFrame(callback), cancelFrame = handle => cancelAnimationFrame(handle),
  onState = () => {} }) {
  let plan = null, owned = [], frame = null, status = 'idle', error = null;
  let generation = 0, sequence = 0, handle = null, tail = Promise.resolve(), advancing = false, playbackOrigin = 0, clockIntent = 0;
  const getState = () => ({ status, error, timeMs: frame?.timeMs ?? 0, durationMs: plan?.durationMs ?? 0, fps: plan?.fps ?? null });
  const emit = () => onState(getState());
  const result = () => ({ ok: true, state: getState() });
  const failed = message => ({ ok: false, error: String(message), state: getState() });
  function stopClock() {
    clockIntent++; advancing = false;
    if (handle !== null) cancelFrame(handle);
    handle = null;
  }
  function fail(message) {
    stopClock(); status = 'error'; error = String(message); emit(); return failed(error);
  }
  function unload() {
    generation++; sequence++; stopClock();
    for (const id of [...owned].reverse()) overlayEngine.remove(id);
    owned = []; plan = null; frame = null; status = 'idle'; error = null;
    const cleared = mapEffectRenderer?.unload();
    if (cleared && !cleared.ok) return fail(cleared.error);
    emit(); return result();
  }
  function queueFrame(timeMs) {
    const ticket = ++sequence, version = generation;
    const work = async () => {
      const current = () => ticket === sequence && version === generation && plan;
      if (!current()) return failed('定位已被替代或取消');
      try {
        const next = sampleTimeline(plan, timeMs);
        const decoded = await Promise.all(next.media.map(media => overlayEngine.seekMedia(media.id, media.localTimeMs)));
        if (!current()) return failed('定位已被替代或取消');
        const bad = decoded.find(r => !r.ok);
        if (bad) return fail(bad.error);
        map.jumpTo({ ...next.camera, padding: { top: 0, bottom: 0, left: 0, right: 0 } });
        if (mapEffectRenderer) {
          const effectsApplied = mapEffectRenderer.applyFrame(next.mapEffects);
          if (!effectsApplied.ok) return fail(effectsApplied.error);
        }
        const applied = overlayEngine.applyFrame(next.objects);
        if (!applied.ok) return fail(applied.error);
        frame = next;
        emit();
        return result();
      } catch (e) {
        return current() ? fail(e.message) : failed('定位已被替代或取消');
      }
    };
    tail = tail.then(work, work);
    return tail;
  }
  async function load(input) {
    if (status === 'loading') return failed('正在加载时间轴');
    let next;
    try {
      next = compileTimeline(input, { geography });
      requireValue(next.mapEffects.length === 0 || mapEffectRenderer, '地图动效需要 mapEffectRenderer');
      if (mapEffectRenderer) {
        const checked = mapEffectRenderer.checkPlan(next.mapEffects);
        requireValue(checked.ok, checked.error);
      }
      for (const { object } of next.objects) requireValue(!overlayEngine.get(object.id) || owned.includes(object.id),
        '对象 ID 与其他场景冲突：' + object.id);
    } catch (e) { return failed(e.message); }
    const unloaded = unload();
    if (!unloaded.ok) return unloaded;
    const version = generation; plan = next; status = 'loading'; emit();
    try {
      map.stop?.();
      if (mapEffectRenderer) {
        const effectsLoaded = mapEffectRenderer.load(plan.mapEffects);
        requireValue(effectsLoaded.ok, effectsLoaded.error);
      }
      for (const { object } of plan.objects) {
        const added = overlayEngine.add(object);
        requireValue(added.ok, added.error);
        owned.push(object.id);
      }
      const hidden = overlayEngine.applyFrame(owned.map(id => ({ id, visible: false, values: {} })));
      requireValue(hidden.ok, hidden.error);
      const ready = await Promise.all(plan.objects.filter(e => e.object.type === 'video').map(e => overlayEngine.waitForMedia(e.object.id)));
      if (version !== generation) return failed('加载已取消');
      const bad = ready.find(r => !r.ok);
      requireValue(!bad, bad?.error);
      const first = await queueFrame(0);
      if (version !== generation) return failed('加载已取消');
      requireValue(first.ok, first.error);
      status = 'paused'; emit(); return result();
    } catch (e) {
      if (version !== generation) return failed('加载已取消');
      unload(); return fail(e.message);
    }
  }
  async function seek(timeMs) {
    if (!plan || status === 'loading' || !finite(timeMs)) return failed('时间轴未就绪或定位时间无效');
    stopClock(); status = 'seeking'; error = null; emit();
    const pending = queueFrame(timeMs);
    const ticket = sequence;
    const sampled = await pending;
    if (ticket === sequence && status === 'seeking') { status = 'paused'; emit(); }
    return sampled.ok ? result() : sampled;
  }
  async function pause() {
    if (!plan || status === 'loading') return failed('时间轴未就绪');
    stopClock();
    if (status !== 'error') status = 'paused';
    emit();
    await tail;
    return status === 'error' ? failed(error) : result();
  }
  function schedule() {
    if (!advancing || handle !== null) return;
    const version = generation, intent = clockIntent;
    handle = requestFrame(async () => {
      handle = null;
      if (!advancing || generation !== version || intent !== clockIntent) return;
      const elapsed = Math.max(0, now() - playbackOrigin);
      const step = 1000 / plan.fps;
      const target = elapsed >= plan.durationMs ? plan.durationMs : Math.floor(elapsed / step) * step;
      if (target > (frame?.timeMs ?? 0)) {
        const sampled = await queueFrame(target);
        if (!sampled.ok || !advancing || generation !== version || intent !== clockIntent) return;
      }
      if (frame?.timeMs === plan.durationMs) {
        advancing = false; status = 'ended'; emit();
      } else schedule();
    });
  }
  async function play() {
    if (!plan || status === 'loading' || status === 'error') return failed('时间轴未就绪');
    if (advancing) return result();
    const version = generation, ticket = sequence, intent = ++clockIntent;
    await tail;
    if (!plan || generation !== version || ticket !== sequence || intent !== clockIntent || status === 'error') return failed('播放已取消');
    if (advancing) return result();
    if (frame?.timeMs === plan.durationMs) {
      const reset = await queueFrame(0);
      if (!reset.ok || generation !== version || intent !== clockIntent) return failed('播放已取消');
    }
    playbackOrigin = now() - (frame?.timeMs ?? 0);
    advancing = true; status = 'playing'; emit(); schedule(); return result();
  }
  function getFrameState() {
    if (!frame) return null;
    const center = map.getCenter();
    return { expected: copy(frame), camera: { center: [center.lng, center.lat], zoom: map.getZoom(),
      bearing: map.getBearing(), pitch: map.getPitch() }, objects: owned.map(id => overlayEngine.getFrameState(id)),
      mapEffects: mapEffectRenderer?.getFrameState() ?? { error: null, effects: [] } };
  }
  return { load, unload, seek, play, pause, getState, getFrameState };
}
