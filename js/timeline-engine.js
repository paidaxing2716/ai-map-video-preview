import { expandUnitCards } from './unit-card.js';
import { validateOverlayObject, sampleOverlayAnimation } from './overlay-engine.js';
import { resolveTimelineObject, validatePreparedAsset } from './asset-resolver.js';
import { mapVideoTime } from './video-media.js';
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

export function compileTimeline(input, { geography, assetResolver } = {}) {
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
  const objects = new Map(), assetReferences = [];
  const generated = expandUnitCards(input.unitCards === undefined ? [] : input.unitCards);
  requireValue(!generated.length || input.objects.every(raw => (raw?.object?.composition?.layer ?? raw?.object?.layer)!=='unit-cards'), 'unit-cards 层保留给生成的组合牌');
  for (const raw of [...input.objects, ...generated]) {
    requireValue(plain(raw), '对象条目无效');
    const {object,asset}=resolveTimelineObject(raw.object,assetResolver);
    const entry={...raw,object};
    if(asset) assetReferences.push({objectId:object.id,asset});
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
        requireValue(!target.object.cardLayout || !['size.width', 'size.height', 'anchor'].includes(property), '组合牌根对象请使用 scale 而非尺寸/anchor 轨道：' + clip.id);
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
  const { unitCards: _authoredCards, ...base } = input;
  return copy({ ...base, assetReferences, mapEffects, objects: ordered, clips: [...input.clips].sort((a, b) => a.startMs - b.startMs) });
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

export function createTimelineEngine({ map, overlayEngine, geography, mapEffectRenderer, assetResolver, mapReadiness, now = () => performance.now(),
  requestFrame = callback => requestAnimationFrame(callback), cancelFrame = handle => cancelAnimationFrame(handle),
  onState = () => {} }) {
  let plan = null, owned = [], frame = null, status = 'idle', error = null;
  let preparation=[], loadAbort=null, checkAbort=null, requestedTimeMs=null, committedTicket=null;
  function cancelCheck(){checkAbort?.abort();checkAbort=null;}
  const assetFor=id=>plan?.assetReferences.find(a=>a.objectId===id)?.asset??null;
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
    generation++; sequence++; stopClock(); cancelCheck(); loadAbort?.abort(); loadAbort=null;
    preparation=[]; requestedTimeMs=null; committedTicket=null;
    for (const id of [...owned].reverse()) overlayEngine.remove(id);
    owned = []; plan = null; frame = null; status = 'idle'; error = null;
    const cleared = mapEffectRenderer?.unload();
    if (cleared && !cleared.ok) return fail(cleared.error);
    emit(); return result();
  }
  function queueFrame(timeMs) {
    cancelCheck();
    const ticket = ++sequence, version = generation;
    requestedTimeMs=Math.max(0,Math.min(plan.durationMs,timeMs));
    const work = async () => {
      const current = () => ticket === sequence && version === generation && plan;
      if (!current()) return failed('定位已被替代或取消');
      try {
        const next = sampleTimeline(plan, timeMs);
        const decoded = await Promise.all(next.media.map(media => overlayEngine.seekMedia(media.id, media.localTimeMs)));
        if (!current()) return failed('定位已被替代或取消');
        const bad = decoded.find(r => !r.ok);
        if (bad) return fail(bad.error);
        mapReadiness?.markFrame({preserveErrors:status==='loading'});
        map.jumpTo({ ...next.camera, padding: { top: 0, bottom: 0, left: 0, right: 0 } });
        if (mapEffectRenderer) {
          const effectsApplied = mapEffectRenderer.applyFrame(next.mapEffects);
          if (!effectsApplied.ok) return fail(effectsApplied.error);
        }
        const applied = overlayEngine.applyFrame(next.objects);
        if (!applied.ok) return fail(applied.error);
        frame = next; committedTicket=ticket;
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
      next = compileTimeline(input, { geography, assetResolver });
      requireValue(!next.assetReferences.length || overlayEngine.waitForVisual, 'assetId 需要素材准备适配器');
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
    const version = generation; plan = next; status = 'loading';
    loadAbort=new AbortController();
    const signal=loadAbort.signal;
    preparation=plan.objects.map(({object})=>{
      const asset=assetFor(object.id);
      return {objectId:object.id,assetId:asset?.id??null,url:object.assetUrl??null,
        source:asset?'manifest':object.assetUrl?'legacy-url':'inline',mimeType:asset?.source.mimeType??null,
        license:asset?.source.license??null,expectedMetadata:asset?.metadata??null,status:'pending',visual:null,error:null};
    });
    emit();
    try {
      map.stop?.();
      mapReadiness?.markFrame();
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
      const report=preparation;
      await Promise.all(plan.objects.map(async ({object},index)=>{
        const row=report[index];
        try {
          const ready=overlayEngine.waitForVisual?
            await overlayEngine.waitForVisual(object.id,{signal}):
            object.type==='video'?await overlayEngine.waitForMedia(object.id):{ok:true};
          if(signal.aborted) throw new Error('素材准备已取消');
          requireValue(ready.ok,ready.error);
          validatePreparedAsset(assetFor(object.id),ready.visual);
          Object.assign(row,{status:'ready',visual:ready.visual??null});
        } catch(e) {Object.assign(row,{status:'error',error:e.message});}
      }));
      if (version !== generation) return failed('加载已取消');
      const bad=report.find(r=>r.status==='error');
      requireValue(!bad,bad?.objectId+'：'+bad?.error);
      const first = await queueFrame(0);
      if (version !== generation) return failed('加载已取消');
      requireValue(first.ok, first.error);
      if(mapReadiness) await mapReadiness.wait({signal,timeoutMs:15000});
      if(version!==generation) return failed('加载已取消');
      status = 'paused'; emit(); return result();
    } catch (e) {
      if (version !== generation) return failed('加载已取消');
      const failedPreparation=preparation; unload(); preparation=failedPreparation; return fail(e.message);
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
    cancelCheck();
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
  function getReadiness() {
    const mapState=frame && mapReadiness?mapReadiness.inspect():null;
    const current=frame && committedTicket===sequence;
    const readback=frame?getFrameState():null;
    const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-5;
    const valueMatches=(a,b)=>typeof b==='number'?near(a,b):Array.isArray(b)?Array.isArray(a)&&a.length===b.length&&b.every((v,i)=>valueMatches(a[i],v)):
      plain(b)?plain(a)&&Object.keys(b).every(k=>valueMatches(a[k],b[k])):a===b;
    const cameraMatches=!!readback && ['zoom','bearing','pitch'].every(k=>near(readback.camera[k],frame.camera[k])) &&
      readback.camera.center.every((v,i)=>near(v,frame.camera.center[i]));
    const objects=frame?frame.objects.map(expected=>{
      const id=expected.id, actual=readback.objects.find(o=>o?.id===id), visual=overlayEngine.getVisualState?.(id)??null;
      const target=plan.objects.find(e=>e.object.id===id).object, media=frame.media.find(m=>m.id===id);
      let expectedSourceTimeMs=null, matches=!!actual && actual.layout?.visible===expected.visible &&
        visual?.displayed===expected.visible && visual.status==='ready';
      const tracksMatch=!!actual&&Object.entries(expected.values).every(([key,value])=>
        valueMatches(key.split('.').reduce((v,k)=>v?.[k],actual.transform),value));
      matches=matches&&tracksMatch;
      if(assetFor(id)) {try{validatePreparedAsset(assetFor(id),visual);}catch{matches=false;}}
      if(media && visual) {
        try {
          expectedSourceTimeMs=mapVideoTime(target.media,visual.durationMs,media.localTimeMs).sourceTimeMs;
          matches=matches && Math.abs(visual.sourceTimeMs-expectedSourceTimeMs)<=50 &&
            visual.paintedTimeMs!==null && Math.abs(visual.paintedTimeMs-expectedSourceTimeMs)<=50 &&
            visual.surfaceWidth===visual.width && visual.surfaceHeight===visual.height &&
            actual.media?.seeking===false && ['paused','ended'].includes(actual.media?.status);
        } catch {matches=false;}
      }
      return {objectId:id,assetId:assetFor(id)?.id??null,expectedVisible:expected.visible,expectedSourceTimeMs,
        visual, tracksMatch, matches:Boolean(matches)};
    }):[];
    const effectStates=readback?.mapEffects;
    const mapEffectsMatch=!!frame&&!!effectStates&&!effectStates.error&&effectStates.effects.length===frame.mapEffects.length&&
      frame.mapEffects.every(expected=>{
        const actual=effectStates.effects.find(e=>e.id===expected.id);
        return !!actual&&valueMatches(actual,expected)&&actual.layerVisibility.every(v=>v===(expected.visible?'visible':'none'));
      });
    const mediaReady=objects.every(o=>o.matches), available=!!mapReadiness&&!!overlayEngine.getVisualState;
    const errorState=status==='error'||mapState?.status==='error'||objects.some(o=>o.visual?.status==='error');
    const frameStatus=errorState?'error':!frame||!current||!['paused','ended'].includes(status)?'pending':!available?'unsupported':
      cameraMatches && mapEffectsMatch && mediaReady && mapState.status==='ready'?'ready':'pending';
    return {status:frameStatus, error, requestedTimeMs, committedTimeMs:frame?.timeMs??null,
      preparation:copy(preparation), cameraMatches, mapEffectsMatch, map:mapState, objects, pixelVerified:false};
  }
  async function waitForFrameReady({timeoutMs=10000}={}) {
    if(!plan||!frame||!['paused','ended'].includes(status)||committedTicket!==sequence)
      return {ok:false,error:'请先暂停并定位到已提交的帧',readiness:getReadiness()};
    if(!mapReadiness||!overlayEngine.getVisualState) return {ok:false,error:'缺少帧检查适配器',readiness:getReadiness()};
    if(!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>60000) return {ok:false,error:'timeoutMs 必须在 0–60000',readiness:getReadiness()};
    cancelCheck(); const controller=new AbortController(); checkAbort=controller;
    const version=generation,ticket=sequence;
    try {
      await mapReadiness.wait({signal:controller.signal,timeoutMs});
      requireValue(!controller.signal.aborted&&version===generation&&ticket===sequence,'帧检查已取消');
      const readiness=getReadiness();
      requireValue(readiness.status==='ready','实际对象/相机状态与预期帧不一致');
      return {ok:true,readiness};
    } catch(e) {return {ok:false,error:e.message,readiness:getReadiness()};}
    finally {if(checkAbort===controller)checkAbort=null;}
  }
  return { load, unload, seek, play, pause, getState, getFrameState, getReadiness, waitForFrameReady };
}
