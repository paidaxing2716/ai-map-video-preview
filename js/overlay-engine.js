const COORDINATE_SPACES = new Set(['geographic', 'canvas-normalized', 'parent-local']);
const OBJECT_TYPES = new Set(['image', 'pip', 'label', 'character', 'icon', 'flag', 'text']);
const ASSET_TYPES = new Set(['image', 'pip', 'character', 'icon', 'flag']);
const TEXT_TYPES = new Set(['label', 'text']);
const ANCHORS = new Set(['center', 'bottom-center', 'top-left']);
const DEFAULT_LAYERS = ['map', 'routes', 'objects', 'media', 'text', 'effects'];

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
    groupId: composition.groupId ?? input.groupId ?? null,
    parentId: composition.parentId ?? input.parentId ?? null
  };
  return {
    ...input,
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

export function sampleOverlayAnimation(animation, timeMs) {
  const duration = Number(animation?.durationMs);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('durationMs 必须是正数');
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
    for (const record of sorted) root.appendChild(record.element);
    sorted.forEach((record, index) => {
      record.element.style.zIndex = String(index + 1);
    });
  }

  function resolveLayout(record, visiting = new Set()) {
    const { object } = record;
    const transform = object.transform;
    const parentId = object.composition.parentId;
    if (visiting.has(object.id)) throw new Error('检测到 parentId 循环引用：' + object.id);
    if (!parentId) {
      const rect = container.getBoundingClientRect();
      const point = transform.coordinateSpace === 'geographic'
        ? map.project(transform.position)
        : { x: transform.position.x * rect.width, y: transform.position.y * rect.height };
      return { x: point.x, y: point.y, rotation: transform.rotation, scaleX: transform.scale.x, scaleY: transform.scale.y };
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
      x: base.x + dx * Math.cos(radians) - dy * Math.sin(radians),
      y: base.y + dx * Math.sin(radians) + dy * Math.cos(radians),
      rotation: base.rotation + transform.rotation,
      scaleX: base.scaleX * transform.scale.x,
      scaleY: base.scaleY * transform.scale.y
    };
  }

  function renderOne(record) {
    const { object, element, animationValues } = record;
    const transform = object.transform;
    const layout = resolveLayout(record);
    element.style.left = layout.x + 'px';
    element.style.top = layout.y + 'px';
    element.style.width = transform.size.width ? transform.size.width + 'px' : '';
    element.style.height = transform.size.height ? transform.size.height + 'px' : '';
    const values = animationValues || {};
    const opacity = Number.isFinite(values.opacity) ? values.opacity : transform.opacity;
    const animationScale = Number.isFinite(values.scale) ? values.scale : 1;
    const offsetX = Number.isFinite(values.offsetX) ? values.offsetX : 0;
    const offsetY = Number.isFinite(values.offsetY) ? values.offsetY : 0;
    const rotation = layout.rotation + (Number.isFinite(values.rotation) ? values.rotation : 0);
    const groupVisible = object.composition.groupId === null || groupVisibility.get(object.composition.groupId) !== false;
    const parentVisible = object.composition.parentId ? objects.get(object.composition.parentId)?.effectiveVisible !== false : true;
    record.effectiveVisible = object.visible !== false && groupVisible && parentVisible;
    element.style.opacity = String(Math.max(0, Math.min(1, opacity)));
    element.style.display = record.effectiveVisible ? '' : 'none';
    element.style.transform = `${anchorTransform[transform.anchor]} translate(${offsetX}px, ${offsetY}px) rotate(${rotation}deg) scale(${layout.scaleX * animationScale}, ${layout.scaleY * animationScale})`;
  }

  function render() {
    for (const record of objects.values()) renderOne(record);
    sortElements();
  }

  function syncContent(record) {
    const { object, element } = record;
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
    objects.set(object.id, record);
    root.appendChild(element);
    renderOne(record);
    sortElements();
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
    const contentChanged = ['assetUrl', 'alt', 'caption', 'text'].some(key =>
      candidate[key] !== previous[key]
    );
    record.object = candidate;
    if (contentChanged) syncContent(record);
    renderOne(record);
    sortElements();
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
    record.element.remove();
    objects.delete(id);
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
    const frame = sampleOverlayAnimation(animation, timeMs);
    record.animationValues = frame.values;
    renderOne(record);
    return { ok: true, id, ...frame };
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
      composition: { ...record.object.composition }
    };
  }

  function destroy() {
    for (const eventName of listeners) map.off(eventName, render);
    if (resizeObserver) resizeObserver.disconnect();
    for (const record of objects.values()) record.element.remove();
    objects.clear();
    root.remove();
  }

  for (const eventName of listeners) map.on(eventName, render);
  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(render)
    : null;
  resizeObserver?.observe(container);

  return {
    add, update, setZIndex, setLayerOrder, remove, setVisible, sample, get, render, destroy,
    list: (filter = {}) => [...objects.values()].filter(record => !filter.groupId || record.object.composition.groupId === filter.groupId).map(record => record.object.id),
    setGroupVisible,
    getRoot: () => root
  };
}
