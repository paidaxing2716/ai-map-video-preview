// 南亚动态地图演示：将 V0.3 动画能力与 V0.4 地理数据查询结合。
const playButton = document.getElementById('playDemoBtn');
const resetButton = document.getElementById('resetDemoBtn');
const status = document.getElementById('demoStatus');
const map = window.__map;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function waitForEngine() {
  for (let i = 0; i < 120; i++) {
    if (window.__map?.loaded() && window.mapAnimations?.isReady?.() &&
        typeof window.mapCommand === 'function' && window.mapGeography) return;
    await sleep(250);
  }
  throw new Error('地图引擎尚未准备完成，请稍后重试。');
}

async function playAnimation(config, { keep = false } = {}) {
  const created = window.mapAnimations.create(config);
  if (!created?.ok) {
    throw new Error(created?.error?.message || '动画创建失败：' + config.type);
  }

  // 统一使用 seek 驱动动画，避免 CI/后台标签页中的 RAF 节流造成卡住。
  const frames = [0.15, 0.45, 0.75, 1];
  for (const progress of frames) {
    const state = window.mapAnimations.seek(created.id, progress);
    if (!state?.ok) {
      window.mapAnimations.clear(created.id);
      throw new Error(state?.error?.message || '动画渲染失败：' + config.type);
    }
    if (progress < 1) await sleep(180);
  }

  const finalState = window.mapAnimations.getState(created.id);
  if (!finalState?.ok) {
    window.mapAnimations.clear(created.id);
    throw new Error(finalState?.error?.message || '动画状态读取失败：' + config.type);
  }
  if (!keep) window.mapAnimations.clear(created.id);
  return finalState;
}
async function animateHighlight(target, label) {
  const city = window.mapGeography.getCity(target);
  const targetConfig = city ? { city: city.name } : { country: target };
  return playAnimation({
    type: 'highlight',
    ...targetConfig,
    label,
    duration: 900
  });
}

async function playSouthAsiaDemo() {
  if (playButton.disabled) return;
  playButton.disabled = true;
  resetButton.disabled = true;
  status.textContent = '正在准备地图…';
  try {
    await waitForEngine();
    window.mapAnimations.clearAll();

    // 从地理数据层取坐标，不在演示脚本中重复维护城市经纬度。
    const islamabad = window.mapGeography.getCity('伊斯兰堡');
    const karachi = window.mapGeography.getCity('卡拉奇');
    const lahore = window.mapGeography.getCity('拉合尔');
    if (!islamabad || !karachi || !lahore) {
      throw new Error('地理数据中缺少巴基斯坦演示城市。');
    }

    status.textContent = '镜头 1/5：南亚全景';
    await window.mapCommand({
      action: 'fit_bounds',
      bounds: [[60, 4], [101, 39]],
      padding: 70,
      duration: 1700
    });

    status.textContent = '镜头 2/5：突出南亚主要国家';
    await animateHighlight('印度', '印度');
    await animateHighlight('巴基斯坦', '巴基斯坦');
    await animateHighlight('孟加拉国', '孟加拉国');

    status.textContent = '镜头 3/5：推进巴基斯坦，定位伊斯兰堡';
    await window.mapCommand({
      action: 'fly_to',
      target: islamabad.name,
      zoom: 5.7,
      duration: 1900
    });
    await animateHighlight(islamabad.name, '伊斯兰堡');

    status.textContent = '镜头 4/5：绘制伊斯兰堡至卡拉奇的路线';
    await playAnimation({
      type: 'arrow',
      from: islamabad.name,
      to: karachi.name,
      duration: 2400
    }, { keep: true });

    await window.mapCommand({
      action: 'fly_to',
      target: karachi.name,
      zoom: 5.8,
      duration: 1700
    });
    await animateHighlight(karachi.name, '卡拉奇');
    await animateHighlight(lahore.name, '拉合尔');

    status.textContent = '镜头 5/5：拉远镜头，回到南亚全景';
    await window.mapCommand({
      action: 'fit_bounds',
      bounds: [[60, 4], [101, 39]],
      padding: 70,
      duration: 1900
    });

    status.textContent = '演示完成：路线保留在地图上，可重新播放。';
  } catch (error) {
    console.error('[South Asia demo]', error);
    status.textContent = '演示未完成：' + (error.message || String(error));
  } finally {
    playButton.disabled = false;
    resetButton.disabled = false;
  }
}

async function resetMap() {
  if (resetButton.disabled) return;
  resetButton.disabled = true;
  playButton.disabled = true;
  try {
    await waitForEngine();
    window.mapAnimations.clearAll();
    await window.mapCommand({
      action: 'fit_bounds',
      bounds: [[60, 4], [101, 39]],
      padding: 70,
      duration: 1200
    });
    status.textContent = '地图已重置，可以重新播放演示。';
  } catch (error) {
    status.textContent = '重置失败：' + (error.message || String(error));
  } finally {
    resetButton.disabled = false;
    playButton.disabled = false;
  }
}

playButton.addEventListener('click', playSouthAsiaDemo);
resetButton.addEventListener('click', resetMap);
