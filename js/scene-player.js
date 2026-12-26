import { createSceneEngine } from './scene-engine.js';

const button = document.getElementById('playSceneBtn');
const status = document.getElementById('sceneStatus');
let engine = null;
let scenePromise = null;

async function loadScene() {
  if (!scenePromise) {
    scenePromise = fetch(new URL('../scenes/south-asia-intro.json', import.meta.url))
      .then(response => {
        if (!response.ok) throw new Error('分镜文件加载失败：HTTP ' + response.status);
        return response.json();
      });
  }
  return scenePromise;
}

async function waitForMap() {
  for (let i = 0; i < 120; i++) {
    if (window.__map?.loaded() && window.mapAnimations?.isReady?.() &&
        typeof window.mapCommand === 'function' && window.mapGeography) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('地图引擎尚未准备完成。');
}

button?.addEventListener('click', async () => {
  button.disabled = true;
  try {
    status.textContent = '正在加载分镜…';
    await waitForMap();
    const scene = await loadScene();
    if (!engine) {
      engine = createSceneEngine({
        mapCommand: window.mapCommand,
        animations: window.mapAnimations,
        geography: window.mapGeography,
        onState: update => {
          if (update.state === 'running') {
            const index = update.shotIndex || 0;
            status.textContent = `正在播放 ${index}/${update.totalShots}：${update.shotTitle || '准备中'}`;
          } else if (update.state === 'completed') {
            status.textContent = `分镜播放完成：${update.completedShots} 个镜头`;
          } else if (update.state === 'failed') {
            status.textContent = '分镜播放失败：' + update.error;
          } else if (update.state === 'stopped') {
            status.textContent = '分镜已停止。';
          }
        }
      });
    }
    const result = await engine.play(scene);
    if (!result.ok) status.textContent = '分镜播放失败：' + result.error;
  } catch (error) {
    status.textContent = '分镜播放失败：' + (error.message || String(error));
  } finally {
    button.disabled = false;
  }
});
