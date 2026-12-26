import { createSceneEngine } from './scene-engine.js';

const playButton = document.getElementById('playSceneBtn');
const pauseButton = document.getElementById('pauseSceneBtn');
const stopButton = document.getElementById('stopSceneBtn');
const status = document.getElementById('sceneStatus');
const progress = document.getElementById('sceneProgress');
const narration = document.getElementById('sceneNarration');
let engine = null;
let scenePromise = null;
let currentScene = null;
let playingPromise = null;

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

function updateControls(state) {
  const active = state === 'running' || state === 'paused';
  playButton.disabled = active;
  pauseButton.disabled = state !== 'running' && state !== 'paused';
  pauseButton.textContent = state === 'paused' ? '继续播放' : '暂停';
  stopButton.disabled = !active;
}

function handleState(update) {
  const total = update.totalShots || currentScene?.shots?.length || 0;
  const done = update.completedShots || 0;
  if (progress) {
    progress.max = total || 1;
    progress.value = done;
    progress.setAttribute('aria-label', `已完成 ${done}/${total} 个镜头`);
  }
  if (update.narration !== undefined && narration) narration.textContent = update.narration;
  if (update.state === 'running') {
    if (update.stopping) status.textContent = '正在停止…';
    else if (update.shotTitle) status.textContent = `播放中 ${update.shotIndex}/${total}：${update.shotTitle}`;
    else status.textContent = '正在准备分镜…';
  } else if (update.state === 'paused') status.textContent = '已暂停（当前地图镜头动作完成后保持暂停）';
  else if (update.state === 'completed') status.textContent = `分镜播放完成：${done} 个镜头`;
  else if (update.state === 'failed') status.textContent = '分镜播放失败：' + update.error;
  else if (update.state === 'stopped') status.textContent = `分镜已停止：完成 ${done}/${total} 个镜头`;
  updateControls(update.state);
}

async function startPlayback() {
  if (playingPromise) return;
  playButton.disabled = true;
  try {
    status.textContent = '正在加载分镜…';
    await waitForMap();
    currentScene = await loadScene();
    if (!engine) engine = createSceneEngine({
      mapCommand: window.mapCommand,
      animations: window.mapAnimations,
      geography: window.mapGeography,
      onState: handleState
    });
    playingPromise = engine.play(currentScene);
    const result = await playingPromise;
    if (!result.ok) status.textContent = '分镜播放失败：' + result.error;
  } catch (error) {
    status.textContent = '分镜播放失败：' + (error.message || String(error));
  } finally {
    playingPromise = null;
    updateControls(engine?.getState().state || 'idle');
  }
}

playButton?.addEventListener('click', startPlayback);
pauseButton?.addEventListener('click', () => {
  if (!engine) return;
  const state = engine.getState().state;
  if (state === 'paused') engine.resume();
  else engine.pause();
});
stopButton?.addEventListener('click', () => engine?.stop());
updateControls('idle');
