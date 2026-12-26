/**
 * V0.5 declarative scene runner.
 * Scenes contain data, never executable JavaScript. The engine translates
 * supported actions into the existing mapCommand / mapAnimations APIs.
 */
const CAMERA_ACTIONS = new Set(['fly_to', 'fit_bounds', 'jump_to', 'ease_to']);
const ANIMATION_TYPES = new Set(['highlight', 'arrow', 'path']);

export function validateScene(scene) {
  const errors = [];
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
    return { valid: false, errors: ['场景必须是对象'] };
  }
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

  const publish = (extra = {}) => onState({
    state, sceneId: currentScene?.id || null, shotId: currentShot?.id || null, ...extra
  });

  async function runAction(action) {
    if (action.type === 'camera') {
      if (typeof mapCommand !== 'function') throw new Error('地图镜头接口 mapCommand 不可用');
      return mapCommand({ ...action.command });
    }
    if (action.type === 'wait') {
      await new Promise(resolve => setTimeout(resolve, action.duration));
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
        if (stopRequested) break;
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
    if (state === 'running') throw new Error('场景正在播放');
    const checked = validateScene(scene);
    if (!checked.valid) throw new Error('场景校验失败：' + checked.errors.join('；'));
    if (typeof mapCommand !== 'function') throw new Error('地图镜头接口尚未就绪');

    currentScene = scene;
    currentShot = null;
    stopRequested = false;
    state = 'running';
    publish({ totalShots: scene.shots.length, completedShots: 0 });
    let completedShots = 0;
    try {
      for (const shot of scene.shots) {
        if (stopRequested) break;
        currentShot = shot;
        publish({ shotTitle: shot.title, shotIndex: completedShots + 1, totalShots: scene.shots.length, narration: shot.narration || '' });
        for (const action of shot.actions) {
          if (stopRequested) break;
          await runAction(action);
        }
        if (!stopRequested) completedShots += 1;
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
    }
  }

  function stop() {
    if (state !== 'running') return { ok: false, state, message: '当前没有正在播放的场景' };
    stopRequested = true;
    publish();
    return { ok: true, state: 'stopping' };
  }

  return {
    play, stop,
    getState: () => ({ state, sceneId: currentScene?.id || null, shotId: currentShot?.id || null })
  };
}
