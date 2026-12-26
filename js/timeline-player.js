import { createTimelineEngine } from './timeline-engine.js';
import { createMapEffectRenderer } from './map-effect-engine.js';

const openButton = document.getElementById('openTimelineBtn');
const panel = document.getElementById('timelinePanel');
const playButton = document.getElementById('timelinePlayBtn');
const closeButton = document.getElementById('timelineCloseBtn');
const slider = document.getElementById('timelineSeek');
const time = document.getElementById('timelineTime');
const status = document.getElementById('timelineStatus');
let engine, unlocked = [], opening = false, active = false;

function render(state) {
  slider.max = state.durationMs || 1;
  if (state.status !== 'seeking') slider.value = state.timeMs;
  time.textContent = (state.timeMs / 1000).toFixed(2) + ' / ' + (state.durationMs / 1000).toFixed(2) + ' s';
  playButton.disabled = state.status === 'loading' || state.status === 'idle' || state.status === 'error' || state.status === 'seeking';
  slider.disabled = state.status === 'loading' || state.status === 'idle';
  playButton.textContent = state.status === 'playing' ? '暂停' : '播放';
  status.textContent = state.status === 'error' ? '失败：' + state.error :
    ({ idle: '等待加载', loading: '准备地图动效与视频…', paused: '已暂停', seeking: '正在定位场景帧…', playing: '统一时钟播放中', ended: '播放完成' }[state.status] || state.status);
}
function lockLegacy() {
  for (const id of ['southAsiaBtn', 'indiaBtn', 'bengalBtn', 'playDemoBtn', 'resetDemoBtn', 'playSceneBtn', 'pauseSceneBtn', 'stopSceneBtn', 'showOverlayDemoBtn']) {
    const element = document.getElementById(id);
    const disabled = element.disabled;
    element.disabled = true;
    unlocked.push(() => { element.disabled = disabled; });
  }
  // While the demo owns the camera, user gestures cannot alter its sampled state.
  for (const name of ['dragPan', 'dragRotate', 'scrollZoom', 'boxZoom', 'doubleClickZoom', 'keyboard', 'touchZoomRotate', 'touchPitch']) {
    const handler = window.__map[name];
    if (handler?.isEnabled?.()) {
      handler.disable();
      unlocked.push(() => handler.enable());
    }
  }
  const container = window.__map.getContainer();
  container.classList.add('timeline-active');
  unlocked.push(() => container.classList.remove('timeline-active'));
  const controls = container.querySelector('.maplibregl-ctrl-container');
  if (controls) {
    const prev = controls.style.pointerEvents;
    // Individual MapLibre controls enable pointer events explicitly.
    for (const child of controls.querySelectorAll('button')) {
      const disabled = child.disabled; child.disabled = true;
      unlocked.push(() => { child.disabled = disabled; });
    }
    controls.style.pointerEvents = 'none';
    unlocked.push(() => { controls.style.pointerEvents = prev; });
  }
}
function close() {
  engine?.unload();
  active = false;
  panel.hidden = true;
  unlocked.splice(0).reverse().forEach(fn => fn());
  openButton.disabled = false;
}
async function open() {
  if (!engine || opening || active) return;
  if (document.getElementById('playDemoBtn').disabled || document.getElementById('playSceneBtn').disabled ||
      document.getElementById('resetDemoBtn').disabled || (window.mapAnimations?.list().count ?? 0) > 0) {
    status.textContent = '请先停止或重置旧版地图演示，避免两套动效同时控制画面。';
    panel.hidden = false;
    return;
  }
  opening = true; active = true; openButton.disabled = true;
  window.overlayDemo.hide();
  lockLegacy();
  panel.hidden = false; closeButton.disabled = true; status.textContent = '正在读取时间轴…';
  try {
    const response = await fetch(new URL('../scenes/v07-map-effects-demo.json', import.meta.url));
    if (!response.ok) throw new Error('时间轴文件 HTTP ' + response.status);
    const document = await response.json();
    for (const { object } of document.objects) {
      if (object.assetUrl) object.assetUrl = new URL('../' + object.assetUrl, import.meta.url).href;
    }
    const loaded = await engine.load(document);
    if (!loaded.ok) status.textContent = '加载失败：' + loaded.error;
  } catch (error) { status.textContent = '加载失败：' + error.message; }
  finally { opening = false; closeButton.disabled = false; }
}
openButton.addEventListener('click', open);
closeButton.addEventListener('click', close);
playButton.addEventListener('click', () => engine.getState().status === 'playing' ? engine.pause() : engine.play());
slider.addEventListener('change', () => { engine.seek(Number(slider.value)); });
openButton.disabled = true;
(async () => {
  for (let i = 0; i < 120; i++) {
    if (window.__map?.getSource('countries') && window.mapGeography && window.overlayEngine && window.overlayDemo) {
      const map = window.__map, geography = window.mapGeography;
      const mapEffectRenderer = createMapEffectRenderer({ map, hasCountry: geography.hasCountryBoundary });
      engine = createTimelineEngine({ map, overlayEngine: window.overlayEngine, geography, mapEffectRenderer, onState: render });
      window.timelineEngine = engine;
      window.timelineDemo = { open, close };
      render(engine.getState());
      openButton.disabled = false;
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  openButton.textContent = '时间轴初始化失败';
})();
