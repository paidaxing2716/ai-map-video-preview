import { createOverlayEngine } from './overlay-engine.js';

const button = document.getElementById('showOverlayDemoBtn');
const status = document.getElementById('overlayDemoStatus');
const workspace = document.querySelector('.workspace');
const videoControls = document.getElementById('overlayVideoControls');
const videoPlay = document.getElementById('overlayVideoPlayBtn');
const videoSeek = document.getElementById('overlayVideoSeekBtn');
const ids = ['geo-traveler', 'screen-traveler', 'screen-traveler-label', 'archive-pip', 'archive-video'];
let engine = null;
let visible = false;
let animationFrame = 0;
let demoGeneration = 0;

const travelerUrl = new URL('../assets/characters/ming-traveler.svg', import.meta.url).href;
const videoUrl = new URL('../assets/videos/maritime-route-demo.webm', import.meta.url).href;
const archiveUrl = new URL('../assets/images/archive-maritime-route.svg', import.meta.url).href;

async function waitForMap() {
  for (let attempt = 0; attempt < 120; attempt++) {
    const map = window.__map;
    const container = map?.getContainer?.();
    // MapLibre loaded() can remain false while DEM/raster tiles are pending.
    // Overlay projection only needs the map instance and a measurable container.
    if (map && typeof map.project === 'function' && container?.clientWidth > 0 &&
        container?.clientHeight > 0 && typeof window.mapCommand === 'function') return map;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('地图尚未就绪，无法创建叠加对象层');
}

function removeDemo() {
  demoGeneration++;
  cancelAnimationFrame(animationFrame);
  animationFrame = 0;
  for (const id of ids) engine?.remove(id);
  visible = false;
  if (videoControls) videoControls.hidden = true;
  button.textContent = '显示多媒体叠加原型';
  status.textContent = '叠加对象已清理';
}

function animatePip(startTime) {
  const elapsed = performance.now() - startTime;
  engine.sample('archive-pip', {
    durationMs: 900,
    easing: 'ease-in-out',
    tracks: {
      opacity: [{ timeMs: 0, value: 0 }, { timeMs: 900, value: 1 }],
      position: [
        { timeMs: 0, value: { x: 0.68, y: 0.68 } },
        { timeMs: 900, value: { x: 0.68, y: 0.66 } }
      ],
      'size.width': [{ timeMs: 0, value: 220 }, { timeMs: 900, value: 240 }],
      'size.height': [{ timeMs: 0, value: 156 }, { timeMs: 900, value: 170 }]
    }
  }, elapsed);
  if (elapsed < 900 && visible) animationFrame = requestAnimationFrame(() => animatePip(startTime));
  else {
    animationFrame = 0;
    status.textContent = '已显示：人物、图片及视频画中画';
  }
}

function showDemo() {
  const generation = ++demoGeneration;
  const results = [
    engine.add({
      id: 'geo-traveler',
      type: 'image',
      assetUrl: travelerUrl,
      alt: '地图上地理坐标绑定的历史人物',
      transform: {
        coordinateSpace: 'geographic',
        position: [73.0551, 33.6844],
        size: { width: 38, height: 52, unit: 'px' },
        anchor: 'bottom-center'
      },
      composition: { layer: 'objects', zIndex: 8 }
    }),
    engine.add({
      id: 'screen-traveler',
      type: 'image',
      assetUrl: travelerUrl,
      alt: '固定在画面上的历史人物',
      transform: {
        coordinateSpace: 'canvas-normalized',
        position: { x: 0.16, y: 0.82 },
        size: { width: 44, height: 60, unit: 'px' },
        anchor: 'bottom-center'
      },
      composition: { layer: 'objects', zIndex: 12 }
    }),
    engine.add({
      id: 'screen-traveler-label',
      type: 'label',
      text: '屏幕固定人物 · 不随地图移动',
      transform: {
        coordinateSpace: 'canvas-normalized',
        position: { x: 0.055, y: 0.70 },
        size: { width: 170, unit: 'px' },
        anchor: 'top-left'
      },
      composition: { layer: 'text', zIndex: 12 }
    }),
    engine.add({
      id: 'archive-pip',
      type: 'pip',
      assetUrl: archiveUrl,
      alt: '航海路线档案插画',
      caption: '档案插图 · 航海路线（PIP）',
      transform: {
        coordinateSpace: 'canvas-normalized',
        position: { x: 0.68, y: 0.66 },
        size: { width: 240, height: 170, unit: 'px' },
        anchor: 'top-left',
        opacity: 0
      },
      composition: { layer: 'media', zIndex: 11 }
    }),
    engine.add({
      id: 'archive-video', type: 'video', assetUrl: videoUrl,
      alt: '航海路线动态示意（原创静音视频）',
      transform: { coordinateSpace: 'canvas-normalized', position: { x: 0.055, y: 0.19 },
        size: { width: 300, height: 169, unit: 'px' }, anchor: 'top-left' },
      composition: { layer: 'media', zIndex: 12 },
      media: { inMs: 500, outMs: 5500, loop: true, muted: true, fit: 'contain' }
    })
  ];
  const failure = results.find(result => !result.ok);
  if (failure) {
    removeDemo();
    status.textContent = '叠加对象创建失败：' + failure.error;
    return;
  }
  visible = true;
  button.textContent = '隐藏多媒体叠加原型';
  status.textContent = '正在显示叠加对象…';
  animatePip(performance.now());
  if (videoControls) videoControls.hidden = false;
  if (videoPlay) { videoPlay.disabled = true; videoPlay.textContent = '视频加载中'; }
  if (videoSeek) videoSeek.disabled = true;
  engine.playMedia('archive-video').then(result => {
    if (!visible || generation !== demoGeneration || !engine.get('archive-video')) return;
    if (videoPlay) {
      videoPlay.disabled = false;
      videoPlay.textContent = result.ok ? '暂停视频' : '播放视频';
    }
    if (videoSeek) videoSeek.disabled = false;
    if (!result.ok) status.textContent = '视频播放未启动：' + result.error;
  });
}

async function initialize() {
  try {
    const map = await waitForMap();
    engine = createOverlayEngine({ map, container: workspace });
    window.overlayEngine = engine;
    window.overlayDemo = {
      show: () => { if (!visible) showDemo(); },
      hide: removeDemo,
      toggle: () => visible ? removeDemo() : showDemo()
    };
    button.disabled = false;
    status.textContent = '叠加对象层已就绪';
  } catch (error) {
    button.disabled = true;
    status.textContent = '叠加对象初始化失败：' + error.message;
  }
}

videoPlay?.addEventListener('click', async () => {
  if (!visible) return;
  const state = engine.getMediaState('archive-video');
  if (!state) return;
  const result = state.status === 'playing' ? engine.pauseMedia('archive-video') : await engine.playMedia('archive-video');
  if (!visible) return;
  videoPlay.textContent = result.ok && result.state.status === 'playing' ? '暂停视频' : '播放视频';
  if (!result.ok) status.textContent = '视频控制失败：' + result.error;
});
videoSeek?.addEventListener('click', async () => {
  if (!visible) return;
  const result = await engine.seekMedia('archive-video', 2500);
  if (!visible) return;
  if (result.ok && videoPlay) videoPlay.textContent = '播放视频';
  if (!result.ok) status.textContent = '视频定位失败：' + result.error;
});
button?.addEventListener('click', () => {
  if (!engine) return;
  if (visible) removeDemo();
  else showDemo();
});
if (button) button.disabled = true;
initialize();


