const COORDINATE_SPACES = new Set(['geographic', 'canvas-normalized']);
const OBJECT_TYPES = new Set(['image', 'pip', 'label']);
const ANCHORS = new Set(['center', 'bottom-center', 'top-left']);

export function validateOverlayObject(object) {
  const errors = [];
  if (!object || typeof object !== 'object' || Array.isArray(object)) {
    return { valid: false, errors: ['对象必须是普通对象'] };
  }
  if (typeof object.id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(object.id)) {
    errors.push('id 格式无效');
  }
  if (!OBJECT_TYPES.has(object.type)) errors.push('type 必须是 image / pip / label');
  if (!COORDINATE_SPACES.has(object.coordinateSpace)) errors.push('coordinateSpace 不受支持');
  if (!ANCHORS.has(object.anchor || 'center')) errors.push('anchor 不受支持');
  if (object.coordinateSpace === 'geographic') {
    if (!Array.isArray(object.position) || object.position.length !== 2 ||
        !object.position.every(Number.isFinite) ||
        object.position[0] < -180 || object.position[0] > 180 ||
        object.position[1] < -90 || object.position[1] > 90) {
      errors.push('geographic position 必须是有效的 [longitude, latitude]');
    }
  } else if (!object.position || !Number.isFinite(object.position.x) ||
      !Number.isFinite(object.position.y) ||
      object.position.x < 0 || object.position.x > 1 ||
      object.position.y < 0 || object.position.y > 1) {
    errors.push('canvas-normalized position 的 x/y 必须在 0 到 1 之间');
  }
  if (object.type !== 'label' && (typeof object.assetUrl !== 'string' || !object.assetUrl.trim())) {
    errors.push('image / pip 必须提供 assetUrl');
  }
  if (object.type === 'label' && (typeof object.text !== 'string' || !object.text.trim())) {
    errors.push('label 必须提供 text');
  }
  for (const key of ['width', 'height']) {
    if (object[key] !== undefined && (!Number.isFinite(object[key]) || object[key] <= 0)) {
      errors.push(key + ' 必须是正数');
    }
  }
  return { valid: errors.length === 0, errors };
}

export function sampleOverlayAnimation(animation, timeMs) {
  const duration = Number(animation?.durationMs);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error('durationMs 必须是正数');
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
  const anchorTransform = {
    center: 'translate(-50%, -50%)',
    'bottom-center': 'translate(-50%, -100%)',
    'top-left': 'translate(0, 0)'
  };

  function createElement(object) {
    if (object.type === 'label') {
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

  function renderOne(record) {
    const { object, element, animationValues } = record;
    const rect = container.getBoundingClientRect();
    let x;
    let y;
    if (object.coordinateSpace === 'geographic') {
      const point = map.project(object.position);
      x = point.x;
      y = point.y;
    } else {
      x = object.position.x * rect.width;
      y = object.position.y * rect.height;
    }
    element.style.left = x + 'px';
    element.style.top = y + 'px';
    element.style.width = object.width ? object.width + 'px' : '';
    element.style.height = object.height ? object.height + 'px' : '';
    const values = animationValues || {};
    const opacity = Number.isFinite(values.opacity) ? values.opacity : (object.opacity ?? 1);
    const scale = Number.isFinite(values.scale) ? values.scale : (object.scale ?? 1);
    const offsetX = Number.isFinite(values.offsetX) ? values.offsetX : 0;
    const offsetY = Number.isFinite(values.offsetY) ? values.offsetY : 0;
    const rotation = Number.isFinite(values.rotation) ? values.rotation : (object.rotation ?? 0);
    element.style.opacity = String(Math.max(0, Math.min(1, opacity)));
    element.style.zIndex = String(object.zIndex ?? 1);
    element.style.display = object.visible === false ? 'none' : '';
    element.style.transform = `${anchorTransform[object.anchor || 'center']} translate(${offsetX}px, ${offsetY}px) rotate(${rotation}deg) scale(${scale})`;
  }

  function render() {
    for (const record of objects.values()) renderOne(record);
  }

  function add(object) {
    const checked = validateOverlayObject(object);
    if (!checked.valid) return { ok: false, error: checked.errors.join('；') };
    if (objects.has(object.id)) return { ok: false, error: '对象 ID 已存在：' + object.id };
    const normalized = {
      anchor: 'center',
      opacity: 1,
      scale: 1,
      zIndex: 1,
      visible: true,
      ...object
    };
    const element = createElement(normalized);
    element.dataset.objectId = normalized.id;
    element.classList.add('scene-overlay-object');
    root.appendChild(element);
    const record = { object: normalized, element, animationValues: null };
    objects.set(normalized.id, record);
    renderOne(record);
    return { ok: true, id: normalized.id, element };
  }

  function remove(id) {
    const record = objects.get(id);
    if (!record) return { ok: false, error: '对象不存在：' + id };
    record.element.remove();
    objects.delete(id);
    return { ok: true, id };
  }

  function setVisible(id, visible) {
    const record = objects.get(id);
    if (!record) return { ok: false, error: '对象不存在：' + id };
    record.object.visible = Boolean(visible);
    renderOne(record);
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
    return record ? { ...record.object } : null;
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
    add, remove, setVisible, sample, get, render, destroy,
    list: () => [...objects.keys()],
    getRoot: () => root
  };
}
