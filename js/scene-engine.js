/**
 * V0.5.1 declarative scene runner with pause/resume/stop.
 * Camera commands are atomic: pause/stop take effect after an in-flight camera
 * transition completes. Waits and animation progress are interruptible.
 */
const CAMERA_ACTIONS = new Set(['fly_to', 'fit_bounds', 'jump_to', 'ease_to']);
const ANIMATION_TYPES = new Set(['highlight', 'arrow', 'path']);

export function validateScene(scene) {
  const errors = [];
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) return { valid: false, errors: ['场景必须是对象'] };
  if (scene.version !== '0.5.0') errors.push('version 必须为 0.5.0');
  if (typeof scene.id !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(scene.id)) errors.push('id 格式无效');
  if (typeof scene.title !== 'string' || !scene.title.trim()) errors.push('title 不能为空');
  if (!Array.isArray(scene.shots) || scene.shots.length === 0) errors.push('shots 必须是非空数组');
  const shotIds = new Set();
  for (const [index, shot] of (Array.isArray(scene.shots) ? scene.shots : []).entries()) {
    const prefix = `shots[${index}]`;
    if (!shot || typeof shot !== 'object') { errors.push(prefix + ' 必须是对象'); continue; }
    if (typeof shot.id !== 'string' || !shot.id.trim()) errors.push(prefix + '.id 不能为空');
    else if (shotIds.has(shot.id)) errors.push(prefix + '.id 重复：' + shot.id);
    else shotIds.add(shot.id);
    if (typeof shot.title !== 'string' || !shot.title.trim()) errors.push(prefix + '.title 不能为空');
    if (!Array.isArray(shot.actions) || shot.actions.length === 0) errors.push(prefix + '.actions 必须是非空数组');
    for (const [actionIndex, action] of (Array.isArray(shot.actions) ? shot.actions : []).entries()) {
      const at = `${prefix}.actions[${actionIndex}]`;
      if (!action || typeof action !== 'object') { errors.push(at + ' 必须是对象'); continue; }
      if (action.type === 'camera') {
        if (!action.command || !CAMERA_ACTIONS.has(action.command.action)) errors.push(at + ' 的 camera command 不受支持');
      } else if (action.type === 'animation') {
        if (!action.animation || !ANIMATION_TYPES.has(action.animation.type)) errors.push(at + ' 的 animation 类型不受支持');
      } else if (action.type === 'wait') {
        if (!Number.isFinite(action.duration) || action.duration < 0) errors.push(at + '.duration 必须是非负数');
      } else errors.push(at + '.type 不受支持');
    }
  }
  return { valid: errors.length === 0, errors };
}

export function createSceneEngine({ mapCommand, animations, geography, onState = () => {} } = {}) {
  let state = 'idle';
  let currentScene = null;
  let currentShot = null;
  let stopRequested = false;
  let resumeGate = null;
  let completedShots = 0;

  const publish = (extra = {}) => onState({
    state, sceneId: currentScene?.id || null, shotId: currentShot?.id || null, ...extra
  });

  function waitForResume() {
    if (state !== 'paused') return Promise.resolve();
    if (!resumeGate) {
      let resolve;
      const promise = new Promise(r => { resolve = r; });
      resumeGate = { promise, resolve };
    }
    return resumeGate.promise;
  }

  async function checkpoint() {
    await waitForResume();
    return !stopRequested;
  }

  async function runAction(action) {
    if (action.type === 'camera') {
      if (typeof mapCommand !== 'function') throw new Error('地图镜头接口 mapCommand 不可用');
      // MapLibre camera transitions are atomic here; pause/stop is observed afterwards.
      return mapCommand({ ...action.command });
    }
    if (action.type === 'wait') {
      let remaining = action.duration;
      while (remaining > 0 && await checkpoint()) {
        const slice = Math.min(remaining, 100);
        await new Promise(resolve => setTimeout(resolve, slice));
        remaining -= slice;
      }
      return { waited: action.duration };
    }
    if (action.type === 'animation') {
      if (!animations || typeof animations.create !== 'function' || typeof animations.seek !== 'function') {
        throw new Error('地图动画接口 mapAnimations 不可用');
      }
      const config = { ...action.animation };
      if (config.type === 'highlight' && config.target) {
        const city = geography?.getCity?.(config.target);
        const country = geography?.getCountry?.(config.target);
        if (city) { config.city = city.name; delete config.target; }
        else if (country) { config.country = country.name; delete config.target; }
        else throw new Error('无法识别高亮目标：' + config.target);
      }
      if (config.type === 'arrow') {
        const from = geography?.getCity?.(config.from);
        const to = geography?.getCity?.(config.to);
        if (!from || !to) throw new Error(`路线端点无法识别：${config.from} → ${config.to}`);
        config.from = from.name;
        config.to = to.name;
      }
      const created = animations.create(config);
      if (!created?.ok) throw new Error(created?.error?.message || '动画创建失败：' + config.type);
      for (const progress of [0.2, 0.4, 0.6, 0.8, 1]) {
        if (!await checkpoint()) break;
        const result = animations.seek(created.id, progress);
        if (!result?.ok) {
          animations.clear?.(created.id);
          throw new Error(result?.error?.message || '动画渲染失败：' + config.type);
        }
        if (progress < 1) await new Promise(resolve => setTimeout(resolve, 100));
      }
      return { animationId: created.id };
    }
    throw new Error('不支持的动作类型：' + action.type);
  }

  async function play(scene) {
    if (state === 'running' || state === 'paused') throw new Error('场景正在播放');
    const checked = validateScene(scene);
    if (!checked.valid) throw new Error('场景校验失败：' + checked.errors.join('；'));
    if (typeof mapCommand !== 'function') throw new Error('地图镜头接口尚未就绪');
    currentScene = scene;
    currentShot = null;
    stopRequested = false;
    completedShots = 0;
    state = 'running';
    publish({ totalShots: scene.shots.length, completedShots });
    try {
      for (const shot of scene.shots) {
        if (!await checkpoint()) break;
        currentShot = shot;
        publish({ shotTitle: shot.title, shotIndex: completedShots + 1, totalShots: scene.shots.length, narration: shot.narration || '' });
        for (const action of shot.actions) {
          if (!await checkpoint()) break;
          await runAction(action);
        }
        if (stopRequested) break;
        completedShots += 1;
        publish({ completedShots, totalShots: scene.shots.length });
      }
      state = stopRequested ? 'stopped' : 'completed';
      publish({ completedShots, totalShots: scene.shots.length });
      return { ok: true, state, completedShots, totalShots: scene.shots.length };
    } catch (error) {
      state = 'failed';
      publish({ error: error.message, completedShots, totalShots: scene.shots.length });
      return { ok: false, state, error: error.message, completedShots, totalShots: scene.shots.length };
    } finally {
      currentShot = null;
      if (resumeGate) { resumeGate.resolve(); resumeGate = null; }
    }
  }

  function pause() {
    if (state !== 'running') return { ok: false, state, message: '当前没有正在播放的场景' };
    state = 'paused';
    publish();
    return { ok: true, state };
  }

  function resume() {
    if (state !== 'paused') return { ok: false, state, message: '当前场景未暂停' };
    state = 'running';
    const gate = resumeGate;
    resumeGate = null;
    publish();
    gate?.resolve();
    return { ok: true, state };
  }

  function stop() {
    if (state !== 'running' && state !== 'paused') return { ok: false, state, message: '当前没有正在播放的场景' };
    stopRequested = true;
    if (state === 'paused') {
      state = 'running';
      const gate = resumeGate;
      resumeGate = null;
      gate?.resolve();
    }
    publish({ stopping: true });
    return { ok: true, state: 'stopping' };
  }

  return { play, pause, resume, stop, getState: () => ({ state, sceneId: currentScene?.id || null, shotId: currentShot?.id || null, completedShots }) };
}
