import { placeUnitCards, validateAppearance, validateCardLayout } from './unit-card.js';
import { bounded } from './frame-readiness.js';
import { normalizeVideoMedia, validateVideoMedia, resolveVideoRange, createVideoMediaAdapter } from './video-media.js';

const COORDINATE_SPACES = new Set(['geographic', 'canvas-normalized', 'parent-local']);
const OBJECT_TYPES = new Set(['image', 'pip', 'label', 'character', 'icon', 'flag', 'text', 'video', 'panel']);
const ASSET_TYPES = new Set(['image', 'pip', 'character', 'icon', 'flag']);
const TEXT_TYPES = new Set(['label', 'text']);
const ANCHORS = new Set(['center', 'bottom-center', 'top-left']);
const DEFAULT_LAYERS = ['map', 'routes', 'objects', 'unit-cards', 'media', 'text', 'effects'];

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeOverlayObject(input) {
  if (!isPlainObject(input)) return input;
  const transform = isPlainObject(input.transform) ? input.transform : {};
  const composition = isPlainObject(input.composition) ? input.composition : {};
  const rawScale = transform.scale ?? input.scale ?? 1;
  const scale = typeof rawScale === 'number'
    ? { x: rawScale, y: rawScale }
    : { x: rawScale?.x ?? 1, y: rawScale?.y ?? 1 };
  const position = transform.position ?? input.position;
  const size = transform.size || {};
  const normalizedTransform = {
    coordinateSpace: transform.coordinateSpace ?? input.coordinateSpace,
    position: Array.isArray(position) ? [...position] : (isPlainObject(position) ? { ...position } : position),
    size: {
      width: size.width ?? input.width,
      height: size.height ?? input.height,
      unit: size.unit ?? 'px'
    },
    anchor: transform.anchor ?? input.anchor ?? 'center',
    rotation: transform.rotation ?? input.rotation ?? 0,
    scale,
    opacity: transform.opacity ?? input.opacity ?? 1
  };
  const normalizedComposition = {
    layer: composition.layer ?? input.layer ?? 'objects',
    zIndex: composition.zIndex ?? input.zIndex ?? 1,
    groupId: Object.hasOwn(composition, 'groupId') ? composition.groupId : input.groupId ?? null,
    parentId: Object.hasOwn(composition, 'parentId') ? composition.parentId : input.parentId ?? null,
    ...(composition.inheritOpacity !== undefined ? { inheritOpacity: composition.inheritOpacity } : {})
  };
  return {
    ...input,
    ...(isPlainObject(input.appearance)?{appearance:{...input.appearance}}:{}),
    ...(isPlainObject(input.cardLayout)?{cardLayout:{...input.cardLayout}}:{}),
    // Keep the original flat aliases synchronized for V0.6 callers migrating from the prototype API.
    coordinateSpace: normalizedTransform.coordinateSpace,
    position: Array.isArray(normalizedTransform.position)
      ? [...normalizedTransform.position] : { ...normalizedTransform.position },
    width: normalizedTransform.size.width,
    height: normalizedTransform.size.height,
    anchor: normalizedTransform.anchor,
    rotation: normalizedTransform.rotation,
    opacity: normalizedTransform.opacity,
    scale: normalizedTransform.scale.x === normalizedTransform.scale.y
      ? normalizedTransform.scale.x : { ...normalizedTransform.scale },
    layer: normalizedComposition.layer,
    zIndex: normalizedComposition.zIndex,
    groupId: normalizedComposition.groupId,
    parentId: normalizedComposition.parentId,
    transform: normalizedTransform,
    composition: normalizedComposition,
    ...(input.type === 'video' ? { media: normalizeVideoMedia(isPlainObject(input.media) ? input.media : {}) } : {}),
    visible: input.visible ?? true
  };
}

export function validateOverlayObject(input) {
  const errors = [];
  if (!isPlainObject(input)) return { valid: false, errors: ['对象必须是普通对象'] };
  if (typeof input.id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(input.id)) errors.push('id 格式无效');
  if (!OBJECT_TYPES.has(input.type)) errors.push('type 不受支持');
  const object = normalizeOverlayObject(input);
  if (!object || !isPlainObject(object.transform)) return { valid: false, errors: [...errors, 'transform 必须是对象'] };
  const transform = object.transform;
  if (!COORDINATE_SPACES.has(transform.coordinateSpace)) errors.push('coordinateSpace 不受支持');
  if (!ANCHORS.has(transform.anchor)) errors.push('anchor 不受支持');
  if (transform.coordinateSpace === 'geographic') {
    if (!Array.isArray(transform.position) || transform.position.length !== 2 ||
        !transform.position.every(Number.isFinite) ||
        transform.position[0] < -180 || transform.position[0] > 180 ||
        transform.position[1] < -90 || transform.position[1] > 90) {
      errors.push('geographic position 必须是有效的 [longitude, latitude]');
    }
  } else if (transform.coordinateSpace === 'canvas-normalized') {
    const p = transform.position;
    if (!isPlainObject(p) || !Number.isFinite(p.x) || !Number.isFinite(p.y) ||
        p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) {
      errors.push('canvas-normalized position 的 x/y 必须在 0 到 1 之间');
    }
  } else if (transform.coordinateSpace === 'parent-local') {
    const p = transform.position;
    if (!isPlainObject(p) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      errors.push('parent-local position 必须包含有限数值 x/y');
    }
  }
  if (ASSET_TYPES.has(input.type) && (typeof input.assetUrl !== 'string' || !input.assetUrl.trim())) {
    errors.push('图片类对象必须提供 assetUrl');
  }
  if (input.type === 'video') {
    if (typeof input.assetUrl !== 'string' || !input.assetUrl.trim()) errors.push('视频对象必须提供 assetUrl');
    errors.push(...validateVideoMedia(input.media));
  }
  if (TEXT_TYPES.has(input.type) && (typeof input.text !== 'string' || !input.text.trim())) {
    errors.push('文字对象必须提供 text');
  }
  const { size, scale } = transform;
  if (size.unit !== 'px') errors.push('当前阶段 size.unit 仅支持 px');
  for (const key of ['width', 'height']) {
    if (size[key] !== undefined && (!Number.isFinite(size[key]) || size[key] <= 0)) errors.push(key + ' 必须是正数');
  }
  if (!Number.isFinite(transform.rotation)) errors.push('rotation 必须是有限数值');
  if (!Number.isFinite(transform.opacity) || transform.opacity < 0 || transform.opacity > 1) errors.push('opacity 必须在 0 到 1 之间');
  if (!isPlainObject(scale) || !Number.isFinite(scale.x) || !Number.isFinite(scale.y) || scale.x <= 0 || scale.y <= 0) {
    errors.push('scale.x/scale.y 必须是正数');
  }
  if (!isPlainObject(object.composition) || typeof object.composition.layer !== 'string' ||
      !object.composition.layer.trim()) errors.push('composition.layer 必须是非空字符串');
  if (!Number.isInteger(object.composition.zIndex)) errors.push('composition.zIndex 必须是整数');
  if (object.composition.groupId !== null && (typeof object.composition.groupId !== 'string' || !object.composition.groupId.trim())) errors.push('composition.groupId 必须是非空字符串或 null');
  if (object.composition.parentId !== null && (typeof object.composition.parentId !== 'string' || !object.composition.parentId.trim())) errors.push('composition.parentId 必须是非空字符串或 null');
  if (transform.coordinateSpace === 'parent-local' && !object.composition.parentId) errors.push('parent-local 对象必须指定 composition.parentId');
  if (transform.coordinateSpace !== 'parent-local' && object.composition.parentId) errors.push('指定 parentId 的对象必须使用 parent-local 坐标');
  if (input.visible !== undefined && typeof input.visible !== 'boolean') errors.push('visible 必须是布尔值');
  if (input.appearance !== undefined && (!(TEXT_TYPES.has(input.type) || input.type === 'panel' || (['icon','flag'].includes(input.type)&&isPlainObject(input.appearance)&&Object.keys(input.appearance).every(k=>k==='shadow'))) || !validateAppearance(input.appearance) || (input.appearance?.shape!==undefined&&input.type!=='panel'))) errors.push('appearance 无效');
  if (input.type === 'panel' && (!size.width || !size.height)) errors.push('panel 必须包含尺寸');
  if (input.cardLayout !== undefined && (input.type!=='panel' || transform.anchor!=='center' || object.composition.parentId || !validateCardLayout(input.cardLayout))) errors.push('cardLayout 无效');
  if (object.composition.inheritOpacity !== undefined && typeof object.composition.inheritOpacity !== 'boolean') errors.push('inheritOpacity 无效');
  return { valid: errors.length === 0, errors };
}

function mergeOverlayPatch(current, patch) {
  if (!isPlainObject(patch)) throw new Error('patch 必须是普通对象');
  if (patch.id !== undefined && patch.id !== current.id) throw new Error('对象 ID 不允许修改');
  if (patch.type !== undefined && patch.type !== current.type) throw new Error('对象 type 不允许原地修改，请删除后重新创建');
  const next = { ...current, ...patch, id: current.id, type: current.type };
  const currentTransform = current.transform || {};
  const patchTransform = patch.transform || {};
  const currentComposition = current.composition || {};
  const patchComposition = patch.composition || {};
  next.transform = { ...currentTransform, ...patchTransform };
  next.transform.size = { ...(currentTransform.size || {}), ...(patchTransform.size || {}) };
  next.transform.scale = { ...(currentTransform.scale || {}), ...(patchTransform.scale || {}) };
  next.composition = { ...currentComposition, ...patchComposition };
  if (current.type === 'video' && Object.hasOwn(patch, 'media')) {
    if (!isPlainObject(patch.media)) throw new Error('media patch 必须是对象');
    const media = { ...current.media, ...patch.media };
    const errors = validateVideoMedia(media);
    if (errors.length) throw new Error(errors.join('；'));
    next.media = media;
  }
  // Legacy flat fields remain accepted and are folded into the canonical model.
  const legacyToTransform = {
    coordinateSpace: 'coordinateSpace', position: 'position', width: 'width',
    height: 'height', anchor: 'anchor', rotation: 'rotation', opacity: 'opacity'
  };
  for (const [legacy, canonical] of Object.entries(legacyToTransform)) {
    if (Object.prototype.hasOwnProperty.call(patch, legacy)) {
      if (canonical === 'width' || canonical === 'height') next.transform.size[canonical] = patch[legacy];
      else next.transform[canonical] = patch[legacy];
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'scale')) {
    const value = patch.scale;
    next.transform.scale = typeof value === 'number' ? { x: value, y: value } : value;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'zIndex')) next.composition.zIndex = patch.zIndex;
  if (Object.prototype.hasOwnProperty.call(patch, 'layer')) next.composition.layer = patch.layer;
  if (Object.prototype.hasOwnProperty.call(patch, 'groupId')) next.composition.groupId = patch.groupId;
  if (Object.prototype.hasOwnProperty.call(patch, 'parentId')) next.composition.parentId = patch.parentId;
  return normalizeOverlayObject(next);
}

// Canonical tracks are absolute property overrides; legacy from/to clips retain
// their original opacity override and relative scale/rotation/offset semantics.
const TRACK_PROPERTIES = new Set([
  'position', 'size.width', 'size.height', 'anchor', 'rotation',
  'scale.x', 'scale.y', 'opacity', 'offsetX', 'offsetY'
]);
const EASINGS = new Set(['linear', 'ease-in-out', 'step']);

function ease(progress, easing) {
  if (easing === 'step') return progress === 1 ? 1 : 0;
  if (easing === 'ease-in-out') return progress < 0.5
    ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;
  return progress;
}

function validateTrackValue(property, value, coordinateSpace) {
  if (property === 'anchor') return ANCHORS.has(value);
  if (property === 'position') {
    if (coordinateSpace === 'geographic' || (!coordinateSpace && Array.isArray(value))) {
      return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite) &&
        Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90;
    }
    return isPlainObject(value) && Number.isFinite(value.x) && Number.isFinite(value.y) &&
      (coordinateSpace !== 'canvas-normalized' ||
        (value.x >= 0 && value.x <= 1 && value.y >= 0 && value.y <= 1));
  }
  if (!Number.isFinite(value)) return false;
  if (property.startsWith('size.') || property.startsWith('scale.')) return value > 0;
  if (property === 'opacity') return value >= 0 && value <= 1;
  return true;
}

function cloneValue(value) {
  return Array.isArray(value) ? [...value] : isPlainObject(value) ? { ...value } : value;
}

function interpolateValue(a, b, progress) {
  const lerp = (x, y) => x * (1 - progress) + y * progress;
  if (typeof a === 'string') return progress === 1 ? b : a;
  if (Array.isArray(a)) return a.map((v, i) => lerp(v, b[i]));
  if (isPlainObject(a)) return { x: lerp(a.x, b.x), y: lerp(a.y, b.y) };
  return lerp(a, b);
}

function sampleTracks(animation, elapsed, duration, coordinateSpace) {
  if (!isPlainObject(animation.tracks) || !Object.keys(animation.tracks).length ||
      animation.from !== undefined || animation.to !== undefined) {
    throw new Error('tracks 必须为非空属性轨道对象，且不能混用 from/to');
  }
  const defaultEasing = animation.easing ?? 'linear';
  if (!EASINGS.has(defaultEasing)) throw new Error('不支持的 easing：' + defaultEasing);
  const values = {};
  for (const [property, frames] of Object.entries(animation.tracks)) {
    if (!TRACK_PROPERTIES.has(property)) throw new Error('不支持的动画属性：' + property);
    if (!Array.isArray(frames) || !frames.length) throw new Error(property + ' 需要非空关键帧列表');
    let previous = -1;
    for (const frame of frames) {
      if (!isPlainObject(frame) || !Number.isFinite(frame.timeMs) ||
          frame.timeMs < 0 || frame.timeMs > duration || frame.timeMs <= previous) {
        throw new Error(property + ' 的 timeMs 必须严格递增且在 durationMs 内');
      }
      if (!validateTrackValue(property, frame.value, coordinateSpace) ||
          (property === 'position' && Array.isArray(frame.value) !== Array.isArray(frames[0].value))) {
        throw new Error(property + ' 的关键帧值无效');
      }
      if (frame.easing !== undefined && !EASINGS.has(frame.easing)) {
        throw new Error('不支持的 easing：' + frame.easing);
      }
      previous = frame.timeMs;
    }
    const first = frames[0], last = frames[frames.length - 1];
    if (elapsed <= first.timeMs) values[property] = cloneValue(first.value);
    else if (elapsed >= last.timeMs) values[property] = cloneValue(last.value);
    else {
      const index = frames.findIndex(frame => frame.timeMs >= elapsed);
      const a = frames[index - 1], b = frames[index];
      const progress = (elapsed - a.timeMs) / (b.timeMs - a.timeMs);
      values[property] = interpolateValue(a.value, b.value,
        ease(progress, property === 'anchor' ? 'step' : a.easing ?? defaultEasing));
    }
  }
  return values;
}

export function sampleOverlayAnimation(animation, timeMs, coordinateSpace) {
  const duration = Number(animation?.durationMs);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('durationMs 必须是正数');
  if (animation.tracks !== undefined) {
    if (!Number.isFinite(animation.durationMs) || !Number.isFinite(timeMs)) {
      throw new Error('tracks 采样要求有限数值 durationMs 和 timeMs');
    }
    const elapsed = Math.max(0, Math.min(duration, timeMs));
    return { progress: elapsed / duration, values: sampleTracks(animation, elapsed, duration, coordinateSpace), done: elapsed >= duration };
  }
  const elapsed = Math.max(0, Math.min(duration, Number(timeMs) || 0));
  let progress = elapsed / duration;
  if (animation.easing === 'ease-in-out') {
    progress = progress < 0.5
      ? 2 * progress * progress
      : 1 - Math.pow(-2 * progress + 2, 2) / 2;
  } else if (animation.easing && animation.easing !== 'linear') {
    throw new Error('不支持的 easing：' + animation.easing);
  }
  const from = animation.from || {};
  const to = animation.to || {};
  const values = {};
  for (const key of ['opacity', 'scale', 'offsetX', 'offsetY', 'rotation']) {
    const start = Number.isFinite(from[key]) ? from[key] : (key === 'opacity' || key === 'scale' ? 1 : 0);
    const end = Number.isFinite(to[key]) ? to[key] : start;
    values[key] = start + (end - start) * progress;
  }
  return { progress: elapsed / duration, values, done: elapsed >= duration };
}

export function createOverlayEngine({ map, container } = {}) {
  if (!map || typeof map.project !== 'function' || typeof map.on !== 'function') {
    throw new Error('overlay engine 需要有效的 MapLibre map 实例');
  }
  if (!container || typeof container.appendChild !== 'function') {
    throw new Error('overlay engine 需要有效的 overlay container');
  }
  const doc = container.ownerDocument || document;
  const root = doc.createElement('div');
  root.className = 'scene-overlay-root';
  root.setAttribute('aria-label', '场景叠加对象层');
  container.appendChild(root);

  const objects = new Map();
  const listeners = ['move', 'zoom', 'rotate', 'pitch', 'resize'];
  const layerOrder = [...DEFAULT_LAYERS];
  const groupVisibility = new Map();
  let sequence = 0;
  const anchorTransform = {
    center: 'translate(-50%, -50%)',
    'bottom-center': 'translate(-50%, -100%)',
    'top-left': 'translate(0, 0)'
  };

  function createElement(object) {
    if (object.type === 'video') {
      const frame = doc.createElement('div');
      frame.className = 'scene-overlay-video';
      frame.setAttribute('role', 'img');
      const video = doc.createElement('video');
      video.className = 'scene-overlay-video-decoder';
      video.setAttribute('aria-hidden', 'true');
      const canvas = doc.createElement('canvas');
      canvas.className = 'scene-overlay-video-surface';
      canvas.setAttribute('aria-hidden', 'true');
      frame.appendChild(video);
      frame.appendChild(canvas);
      return frame;
    }
    if (object.type === 'panel') {
      const panel = doc.createElement('div');
      panel.className = 'scene-overlay-panel';
      if(object.alt) { panel.setAttribute('role','img'); panel.setAttribute('aria-label',object.alt); }
      return panel;
    }
    if (TEXT_TYPES.has(object.type)) {
      const label = doc.createElement('div');
      label.className = 'scene-overlay-label';
      label.textContent = object.text;
      return label;
    }
    if (object.type === 'pip') {
      const frame = doc.createElement('figure');
      frame.className = 'scene-overlay-pip';
      const img = doc.createElement('img');
      img.src = object.assetUrl;
      img.alt = object.alt || '';
      img.draggable = false;
      img.addEventListener('error', () => frame.classList.add('is-broken'));
      frame.appendChild(img);
      if (object.caption) {
        const caption = doc.createElement('figcaption');
        caption.textContent = object.caption;
        frame.appendChild(caption);
      }
      return frame;
    }
    const img = doc.createElement('img');
    img.className = 'scene-overlay-image';
    img.src = object.assetUrl;
    img.alt = object.alt || '';
    img.draggable = false;
    img.addEventListener('error', () => img.classList.add('is-broken'));
    return img;
  }

  function layerRank(layer) {
    const index = layerOrder.indexOf(layer);
    return index === -1 ? layerOrder.length : index;
  }

  function sortElements() {
    const sorted = [...objects.values()].sort((a, b) =>
      layerRank(a.object.composition.layer) - layerRank(b.object.composition.layer) ||
      a.object.composition.zIndex - b.object.composition.zIndex ||
      a.sequence - b.sequence
    );
    // Avoid moving already-ordered native media nodes on every animation/map frame.
    if (sorted.some((record, index) => root.children[index] !== record.element)) {
      for (const record of sorted) root.appendChild(record.element);
    }
    sorted.forEach((record, index) => {
      record.element.style.zIndex = String(index + 1);
    });
  }

  function effectiveTransform(record) {
    const base = record.object.transform;
    const v = record.animationValues || {};
    const canonical = record.animationMode === 'tracks';
    const legacyScale = Number.isFinite(v.scale) ? v.scale : 1;
    return {
      ...base,
      position: v.position ?? base.position,
      size: { ...base.size, width: v['size.width'] ?? base.size.width, height: v['size.height'] ?? base.size.height },
      anchor: v.anchor ?? base.anchor,
      rotation: canonical ? v.rotation ?? base.rotation : base.rotation + (v.rotation ?? 0),
      scale: canonical ? { x: v['scale.x'] ?? base.scale.x, y: v['scale.y'] ?? base.scale.y }
        : { x: base.scale.x * legacyScale, y: base.scale.y * legacyScale },
      opacity: v.opacity ?? base.opacity,
      offsetX: v.offsetX ?? 0,
      offsetY: v.offsetY ?? 0
    };
  }

  function resolveLayout(record, visiting = new Set()) {
    const { object } = record;
    const transform = effectiveTransform(record);
    const parentId = object.composition.parentId;
    if (visiting.has(object.id)) throw new Error('检测到 parentId 循环引用：' + object.id);
    const groupVisible = object.composition.groupId === null || groupVisibility.get(object.composition.groupId) !== false;
    const visible = object.visible !== false && record.frameVisible !== false && groupVisible;
    if (!parentId) {
      const rect = container.getBoundingClientRect();
      const point = transform.coordinateSpace === 'geographic'
        ? map.project(transform.position)
        : { x: transform.position.x * rect.width, y: transform.position.y * rect.height };
      return { x: point.x, y: point.y, rotation: transform.rotation, scaleX: transform.scale.x, scaleY: transform.scale.y,
        offsetX: transform.offsetX + (record.cardPlacement?.offsetX ?? 0), offsetY: transform.offsetY + (record.cardPlacement?.offsetY ?? 0), visible,
        ...(record.cardPlacement ? { cardPlacement: {...record.cardPlacement} } : {}) };
    }
    const parent = objects.get(parentId);
    if (!parent) throw new Error('父对象不存在：' + parentId);
    visiting.add(object.id);
    const base = resolveLayout(parent, visiting);
    visiting.delete(object.id);
    const local = transform.position;
    const radians = base.rotation * Math.PI / 180;
    const dx = local.x * base.scaleX;
    const dy = local.y * base.scaleY;
    return {
      x: base.x + base.offsetX + dx * Math.cos(radians) - dy * Math.sin(radians),
      y: base.y + base.offsetY + dx * Math.sin(radians) + dy * Math.cos(radians),
      rotation: base.rotation + transform.rotation,
      scaleX: base.scaleX * transform.scale.x,
      scaleY: base.scaleY * transform.scale.y,
      offsetX: transform.offsetX, offsetY: transform.offsetY,
      visible: visible && base.visible
    };
  }

  function effectiveOpacity(record) {
    const own=effectiveTransform(record).opacity;
    const parent=record.object.composition.inheritOpacity && objects.get(record.object.composition.parentId);
    return parent ? own*effectiveOpacity(parent) : own;
  }

  function renderAppearance(record) {
    const {object,element}=record;
    const a=object.appearance;
    if (['icon','flag'].includes(object.type)) {
      element.style.filter=a?.shadow===false?'none':a?.shadow===true?'drop-shadow(0 1px 2px #13201955)':'';
      return;
    }
    if (!(TEXT_TYPES.has(object.type)||object.type==='panel')) return;
    if(a) element.classList.add('scene-overlay-custom-appearance');
    else element.classList.remove('scene-overlay-custom-appearance');
    for(const k of ['backgroundColor','borderColor','color','borderWidth','borderRadius','fontSize','fontWeight']) {
      const value=a?.[k];
      element.style[k]=value===undefined?'':String(value)+(['borderWidth','borderRadius','fontSize'].includes(k)?'px':'');
    }
    element.style.clipPath=a?.shape==='flag'?'polygon(0 0, 48% 9%, 100% 0, 100% 86%, 55% 100%, 0 89%)':'';
    element.style.boxShadow=a?.shadow===true?'0 3px 10px #14251d66':a?'none':'';
    if(TEXT_TYPES.has(object.type)&&a) { element.style.lineHeight=effectiveTransform(record).size.height+'px'; }
    else element.style.lineHeight='';
  }

  function renderOne(record) {
    const { element } = record;
    const transform = effectiveTransform(record);
    const layout = resolveLayout(record);
    element.style.left = layout.x + 'px';
    element.style.top = layout.y + 'px';
    element.style.width = transform.size.width ? transform.size.width + 'px' : '';
    element.style.height = transform.size.height ? transform.size.height + 'px' : '';
    record.effectiveVisible = layout.visible;
    element.style.opacity = String(Math.max(0, Math.min(1, effectiveOpacity(record))));
    renderAppearance(record);
    element.style.display = layout.visible ? '' : 'none';
    element.style.transform = `${anchorTransform[transform.anchor]} translate(${layout.offsetX}px, ${layout.offsetY}px) rotate(${layout.rotation}deg) scale(${layout.scaleX}, ${layout.scaleY})`;
  }

  function render() {
    const candidates=[];
    for(const record of objects.values()) record.cardPlacement=null;
    for(const record of objects.values()) {
      const l=record.object.cardLayout; if(!l)continue;
      const p=resolveLayout(record); if(!p.visible||effectiveOpacity(record)===0)continue;
      const t=effectiveTransform(record), a=p.rotation*Math.PI/180, w=t.size.width*p.scaleX,h=(t.size.height+2*(l.topOverhangPx??0))*p.scaleY;
      candidates.push({id:record.object.id,...l,x:p.x+p.offsetX,y:p.y+p.offsetY,width:Math.abs(Math.cos(a))*w+Math.abs(Math.sin(a))*h,height:Math.abs(Math.sin(a))*w+Math.abs(Math.cos(a))*h});
    }
    if(candidates.length) {
      const r=container.getBoundingClientRect();
      for(const [id,placement] of placeUnitCards(candidates,r)) objects.get(id).cardPlacement=placement;
    }
    for (const record of objects.values()) renderOne(record);
    sortElements();
  }

  function syncContent(record) {
    const { object, element } = record;
    record.decodedSource = null;
    if (object.type === 'video') {
      record.media.configure(object);
      return;
    }
    if (object.type === 'panel') return;
    if (TEXT_TYPES.has(object.type)) {
      element.textContent = object.text;
      return;
    }
    if (object.type === 'pip') {
      const img = element.querySelector?.('img');
      if (img) {
        img.src = object.assetUrl;
        img.alt = object.alt || '';
      }
      const caption = element.querySelector?.('figcaption');
      if (object.caption) {
        if (caption) caption.textContent = object.caption;
        else {
          const next = doc.createElement('figcaption');
          next.textContent = object.caption;
          element.appendChild(next);
        }
      } else caption?.remove();
      return;
    }
    element.src = object.assetUrl;
    element.alt = object.alt || '';
  }

  function add(input) {
    const checked = validateOverlayObject(input);
    if (!checked.valid) return { ok: false, error: checked.errors.join('；') };
    const normalized = normalizeOverlayObject(input);
    if (normalized.composition.parentId && !objects.has(normalized.composition.parentId)) return { ok: false, error: '父对象不存在：' + normalized.composition.parentId };
    if (objects.has(input.id)) return { ok: false, error: '对象 ID 已存在：' + input.id };
    const object = normalized;
    const element = createElement(object);
    element.dataset.objectId = object.id;
    element.classList.add('scene-overlay-object');
    const record = { object, element, animationValues: null, sequence: sequence++ };
    if (object.type === 'video') record.media = createVideoMediaAdapter(element.querySelector('video'), object, { frame: element, surface: element.querySelector('canvas') });
    objects.set(object.id, record);
    root.appendChild(element);
    render();
    return { ok: true, id: object.id, element };
  }

  function update(id, patch) {
    const record = objects.get(id);
    if (!record) return { ok: false, error: '对象不存在：' + id };
    let candidate;
    try {
      candidate = mergeOverlayPatch(record.object, patch);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    const checked = validateOverlayObject(candidate);
    if (!checked.valid) return { ok: false, error: checked.errors.join('；') };
    const nextParentId = candidate.composition.parentId;
    if (nextParentId && !objects.has(nextParentId)) return { ok: false, error: '父对象不存在：' + nextParentId };
    if (nextParentId) {
      let cursor = objects.get(nextParentId);
      const seen = new Set([id]);
      while (cursor) {
        if (seen.has(cursor.object.id)) return { ok: false, error: 'parentId 不允许形成循环引用' };
        seen.add(cursor.object.id);
        const ancestorId = cursor.object.composition.parentId;
        cursor = ancestorId ? objects.get(ancestorId) : null;
      }
    }
    const previous = record.object;
    if (record.media && candidate.assetUrl === previous.assetUrl) {
      const duration = record.media.getState().sourceDurationMs;
      if (duration !== null) {
        try { resolveVideoRange(candidate.media, duration); }
        catch (error) { return { ok: false, error: error.message }; }
      }
    }
    const contentChanged = ['assetUrl', 'alt', 'caption', 'text'].some(key =>
      candidate[key] !== previous[key]
    );
    record.object = candidate;
    // The position track is defined in one coordinate space. Changing it
    // invalidates the current sample rather than interpreting stale coordinates.
    if (candidate.transform.coordinateSpace !== previous.transform.coordinateSpace) {
      record.animationValues = null;
      record.animationMode = null;
    }
    if (contentChanged || (candidate.type === 'video' && JSON.stringify(candidate.media) !== JSON.stringify(previous.media))) syncContent(record);
    render();
    return { ok: true, id, object: get(id) };
  }

  function setZIndex(id, zIndex) {
    return update(id, { composition: { zIndex } });
  }

  function setLayerOrder(order) {
    if (!Array.isArray(order) || order.some(layer => typeof layer !== 'string' || !layer.trim()) ||
        new Set(order).size !== order.length) {
      return { ok: false, error: 'layer order 必须是无重复的字符串数组' };
    }
    layerOrder.splice(0, layerOrder.length, ...order);
    sortElements();
    return { ok: true, layerOrder: [...layerOrder] };
  }

  function remove(id, { cascade = false } = {}) {
    const record = objects.get(id);
    if (!record) return { ok: false, error: '对象不存在：' + id };
    const children = [...objects.values()].filter(item => item.object.composition.parentId === id);
    if (children.length && !cascade) return { ok: false, error: '对象仍有子对象；如需一并删除请传入 cascade: true' };
    if (cascade) for (const child of children) remove(child.object.id, { cascade: true });
    record.media?.destroy();
    record.element.remove();
    objects.delete(id);
    render();
    return { ok: true, id };
  }

  function setGroupVisible(groupId, visible) {
    if (typeof groupId !== 'string' || !groupId.trim()) return { ok: false, error: 'groupId 必须是非空字符串' };
    groupVisibility.set(groupId, Boolean(visible));
    render();
    return { ok: true, groupId, visible: Boolean(visible) };
  }

  function setVisible(id, visible) {
    const record = objects.get(id);
    if (!record) return { ok: false, error: '对象不存在：' + id };
    record.object.visible = Boolean(visible);
    render();
    return { ok: true, id, visible: record.object.visible };
  }

  function sample(id, animation, timeMs) {
    const record = objects.get(id);
    if (!record) return { ok: false, error: '对象不存在：' + id };
    let frame;
    try {
      frame = sampleOverlayAnimation(animation, timeMs, record.object.transform.coordinateSpace);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    record.animationValues = Object.fromEntries(Object.entries(frame.values).map(([key, value]) => [key, cloneValue(value)]));
    record.animationMode = animation.tracks !== undefined ? 'tracks' : 'legacy';
    render();
    return { ok: true, id, ...frame };
  }

  // A timeline frame replaces all ephemeral overrides, not the authored object.
  // Validate the entire batch before touching any object.
  function applyFrame(states) {
    if (!Array.isArray(states)) return { ok: false, error: 'frame 必须是数组' };
    const prepared = new Map();
    for (const state of states) {
      const record = objects.get(state?.id);
      if (!record || prepared.has(record) || typeof state.visible !== 'boolean' || !isPlainObject(state.values)) {
        return { ok: false, error: '无效或重复的 frame 对象：' + state?.id };
      }
      for (const [key, value] of Object.entries(state.values)) {
        if (!TRACK_PROPERTIES.has(key) || !validateTrackValue(key, value, record.object.transform.coordinateSpace)) {
          return { ok: false, error: '无效的 frame 属性：' + key };
        }
      }
      prepared.set(record, { visible: state.visible, values: Object.fromEntries(
        Object.entries(state.values).map(([key, value]) => [key, cloneValue(value)])) });
    }
    for (const [record, state] of prepared) {
      record.frameVisible = state.visible;
      record.animationValues = state.values;
      record.animationMode = 'tracks';
    }
    render();
    return { ok: true };
  }

  function clearFrame(ids) {
    if (!Array.isArray(ids) || ids.some(id => !objects.has(id))) return { ok: false, error: 'frame 对象不存在' };
    for (const id of ids) {
      const record = objects.get(id);
      record.frameVisible = undefined;
      record.animationValues = null;
      record.animationMode = null;
    }
    render();
    return { ok: true };
  }

  function clearAnimation(id) {
    const record = objects.get(id);
    if (!record) return { ok: false, error: '对象不存在：' + id };
    record.animationValues = null;
    record.animationMode = null;
    render();
    return { ok: true, id };
  }

  function get(id) {
    const record = objects.get(id);
    if (!record) return null;
    return {
      ...record.object,
      transform: {
        ...record.object.transform,
        position: Array.isArray(record.object.transform.position)
          ? [...record.object.transform.position]
          : { ...record.object.transform.position },
        size: { ...record.object.transform.size },
        scale: { ...record.object.transform.scale }
      },
      composition: { ...record.object.composition },
      ...(record.object.appearance?{appearance:{...record.object.appearance}}:{}),
      ...(record.object.cardLayout?{cardLayout:{...record.object.cardLayout}}:{}),
      ...(record.media ? { media: { ...record.object.media } } : {})
    };
  }

  function getVisualState(id) {
    const record=objects.get(id);
    if(!record) return null;
    const {object,element}=record;
    const displayed=element.style.display!=='none' && element.isConnected!==false;
    if (record.media) return {...record.media.getVisualState(),displayed};
    if (object.type === 'panel') return {kind:'panel',status:'ready',displayed};
    if (TEXT_TYPES.has(object.type)) return {kind:'text',status:'ready',displayed};
    const img=object.type==='pip'?element.querySelector('img'):element;
    const src=img?.currentSrc||img?.src;
    const broken=img?.complete && !img.naturalWidth;
    return {kind:'image',status:broken?'error':img?.complete&&img.naturalWidth>0&&record.decodedSource===src?'ready':'pending',
      sourceUrl:src,width:img?.naturalWidth??0,height:img?.naturalHeight??0,displayed,
      error:broken?'图片未成功解码':null};
  }

  async function waitForVisual(id,{signal,timeoutMs=10000}={}) {
    const record=objects.get(id);
    if(!record) return {ok:false,error:'对象不存在：'+id};
    try {
      if(record.media) {
        const ready=await bounded(record.media.ready(),{signal,timeoutMs,label:id});
        if(!ready.ok) throw new Error(ready.error);
      } else if(!TEXT_TYPES.has(record.object.type)&&record.object.type!=='panel') {
        const img=record.object.type==='pip'?record.element.querySelector('img'):record.element;
        const src=img.src;
        await bounded(img.decode(),{signal,timeoutMs,label:id+' 图片'});
        if(signal?.aborted||objects.get(id)!==record||img.src!==src) throw new Error('图片准备已取消或更换');
        record.decodedSource=img.currentSrc||img.src;
      }
      if(signal?.aborted||objects.get(id)!==record) throw new Error('素材准备已取消');
      const visual=getVisualState(id);
      if(visual.status!=='ready') throw new Error(visual.error||'素材尚未绘制');
      return {ok:true,visual};
    } catch(e) {return {ok:false,error:id+'：'+e.message};}
  }

  function getFrameState(id) {
    const record = objects.get(id);
    if (!record) return null;
    const transform = effectiveTransform(record);
    return { id, type: record.object.type, transform: {
      ...transform, position: cloneValue(transform.position), size: { ...transform.size }, scale: { ...transform.scale }
    }, layout: resolveLayout(record), media: record.media?.getState() ?? null };
  }

  function mediaCommand(id, method, ...args) {
    const record = objects.get(id);
    if (!record) return { ok: false, error: '对象不存在：' + id };
    if (!record.media) return { ok: false, error: '对象不是视频：' + id };
    return record.media[method](...args);
  }

  function destroy() {
    for (const eventName of listeners) map.off(eventName, render);
    if (resizeObserver) resizeObserver.disconnect();
    for (const record of objects.values()) { record.media?.destroy(); record.element.remove(); }
    objects.clear();
    root.remove();
  }

  for (const eventName of listeners) map.on(eventName, render);
  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(render)
    : null;
  resizeObserver?.observe(container);

  return {
    add, update, setZIndex, setLayerOrder, remove, setVisible, sample, clearAnimation, get, render, destroy,
    list: (filter = {}) => [...objects.values()].filter(record => !filter.groupId || record.object.composition.groupId === filter.groupId).map(record => record.object.id),
    setGroupVisible, getFrameState, getVisualState, waitForVisual, applyFrame, clearFrame,
    getMediaState: id => objects.get(id)?.media?.getState() ?? null,
    waitForMedia: id => Promise.resolve(mediaCommand(id, 'ready')),
    playMedia: id => Promise.resolve(mediaCommand(id, 'play')),
    pauseMedia: id => mediaCommand(id, 'pause'),
    seekMedia: (id, timeMs) => Promise.resolve(mediaCommand(id, 'seek', timeMs)),
    getRoot: () => root
  };
}



