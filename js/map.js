import maplibregl from 'https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.2/+esm';
import { feature } from 'https://cdn.jsdelivr.net/npm/topojson-client@3/+esm';
import { cities as cityData, getCity, getCountry, getSource, getAllCities, countries, geographySources, geographyVersion } from './geography.js';

const statusText = document.getElementById('statusText');
const setStatus = (s) => statusText.textContent = s;
const southAsia = { center: [79.5, 23.5], zoom: 3.45, bearing: 0, pitch: 0 };
const map = new maplibregl.Map({
  container: 'map',
  center: southAsia.center,
  zoom: southAsia.zoom,
  minZoom: 2,
  maxZoom: 10,
  maxPitch: 65,
  pitch: 0,
  bearing: 0,
  attributionControl: true,
  renderWorldCopies: false,
  style: {
    version: 8,
    sources: {
      terrain: {
        type: 'raster-dem',
        tiles: [
          'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
        ],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 13
      }
    },
    layers: [
      { id: 'ocean', type: 'background', paint: { 'background-color': '#9eafb3' } },

      // 陆地浮雕：夸张系数按“陆地质感”调，海洋稍后由 sea-flatten 压平
      { id: 'hillshade', type: 'hillshade', source: 'terrain', paint: {
        'hillshade-method': 'standard',
        'hillshade-illumination-direction': 315,
        'hillshade-shadow-color': '#4a5347',
        'hillshade-highlight-color': '#efe9d6',
        'hillshade-accent-color': '#8a8f7c',
        'hillshade-exaggeration': 1.0
      }},

      // 按海拔压平海底：0 米以下填成统一灰蓝，0 米以上完全透明。
      // 这样同一个 hillshade 图层，陆地保留强烈起伏，海洋回到安静平面。
      { id: 'sea-flatten', type: 'color-relief', source: 'terrain', paint: {
        'color-relief-color': ['interpolate', ['linear'], ['elevation'],
          -12000, 'rgba(150,166,170,0.93)',
          -1,    'rgba(150,166,170,0.93)',
          2,     'rgba(150,166,170,0)'
        ]
      }}
    ]
  }
});
window.__map = map;
const countryBoundaryIds = new Set();

const countryColors = [
  356, '#d4b16e', // India
  586, '#78977a', // Pakistan
  50, '#c98759',  // Bangladesh
  524, '#c8b58a', // Nepal
  64, '#a8a77d',  // Bhutan
  144, '#c6a477', // Sri Lanka
  4, '#b8a98c',   // Afghanistan
  156, '#d7c99a', // China
  104, '#a9a47d', // Myanmar
  398, '#b5a98d', // Kazakhstan
  417, '#c4b28f', // Kyrgyzstan
  762, '#b6a88b', // Tajikistan
  860, '#c4b58e'  // Uzbekistan
];

map.on('load', async () => {
  try {
    setStatus('正在载入国家边界…');
    const response = await fetch('https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json');
    if (!response.ok) throw new Error(`国家边界下载失败：HTTP ${response.status}`);
    const topology = await response.json();
    const countries = feature(topology, topology.objects.countries);
    // Promote TopoJSON feature IDs into ordinary properties so the style expression can match them.
    countries.features.forEach(f => {
      f.properties = { ...(f.properties || {}), id: Number(f.id) };
      if (f.geometry && ['Polygon', 'MultiPolygon'].includes(f.geometry.type)) countryBoundaryIds.add(Number(f.id));
    });

    map.addSource('countries', { type:'geojson', data:countries, promoteId:'id' });
    // 填充改为 multiply 混合：颜色仍然区分国家，但底层地形阴影透出来。
    // 单纯降 opacity 会让颜色发白、国家难分辨；multiply 保色且显影。
    map.addLayer({
      id:'country-fill', type:'fill', source:'countries',
      paint:{
        'fill-color':['match',['to-number',['get','id']], ...countryColors, '#c9c2a9'],
        'fill-opacity':0.78,
        'fill-antialias':true
      }
    });
    map.addLayer({
      id:'country-outline', type:'line', source:'countries',
      paint:{'line-color':'#596052','line-width':['interpolate',['linear'],['zoom'],2,0.45,6,1.15,9,1.7],'line-opacity':0.9}
    });

    // HTML markers keep Chinese labels crisp and are geographically anchored by MapLibre.
    const cityMarkers = cityData.map(c => {
      const el = document.createElement('div');
      el.className = 'city-marker-wrap' + (c.kind === 'capital' ? ' is-capital' : '');
      el.innerHTML = `<span class="city-pin"></span><span class="city-label">${c.name}</span>`;
      el.addEventListener('click', (event) => {
        event.stopPropagation();
        new maplibregl.Popup({closeButton:true,offset:12})
          .setLngLat(c.coordinates)
          .setHTML(`<strong>${c.name}</strong><br>${c.en}<br>${c.country}<br><small>${c.coordinates[0].toFixed(4)}°, ${c.coordinates[1].toFixed(4)}°</small>`)
          .addTo(map);
      });
      return new maplibregl.Marker({element:el, anchor:'left'})
        .setLngLat(c.coordinates).addTo(map);
    });
    window.cityMarkers = cityMarkers;

    setStatus('地图已就绪 · 国家边界与城市坐标已加载');
  } catch (err) {
    console.error(err);
    setStatus('地图数据加载失败：请检查网络后刷新');
  }
});

map.addControl(new maplibregl.NavigationControl({visualizePitch:true}), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({maxWidth:120,unit:'metric'}), 'bottom-left');
map.on('mousemove',(e)=>{document.getElementById('coords').textContent=`${e.lngLat.lng.toFixed(3)}°, ${e.lngLat.lat.toFixed(3)}°`;});

function fly(view, buttonId){
  document.querySelectorAll('.tool-button').forEach(b=>b.classList.remove('active'));
  document.getElementById(buttonId).classList.add('active');
  map.flyTo({...view,duration:1800,essential:true,curve:1.35});
}
document.getElementById('southAsiaBtn').addEventListener('click',()=>fly(southAsia,'southAsiaBtn'));
document.getElementById('indiaBtn').addEventListener('click',()=>fly({center:[78.5,22.8],zoom:4.55,pitch:0,bearing:0},'indiaBtn'));
document.getElementById('bengalBtn').addEventListener('click',()=>fly({center:[87.4,18.8],zoom:5.25,pitch:0,bearing:0},'bengalBtn'));
document.getElementById('hillshadeToggle').addEventListener('change',e=>map.setLayoutProperty('hillshade','visibility',e.target.checked?'visible':'none'));
document.getElementById('citiesToggle').addEventListener('change',e=>{
  (window.cityMarkers || []).forEach(marker => {
    const el = marker.getElement();
    el.style.display = e.target.checked ? 'flex' : 'none';
  });
});
document.getElementById('labelsToggle').addEventListener('change',e=>{
  document.querySelectorAll('.city-label').forEach(el=>el.style.display=e.target.checked?'inline-block':'none');
});

/* ============================================================
   指令接口：供后续 GPT 生成分镜时直接调用，无需计算屏幕坐标。
   用法（浏览器控制台或脚本）：
     mapCommand({ action:'fly_to', target:'卡拉奇', zoom:7, duration:3000 })
     mapCommand({ action:'fly_to', center:[88,22], zoom:6, duration:2000 })
     mapCommand({ action:'fit_bounds', bounds:[[66,5],[97,37]], duration:2500 })
   返回 Promise，在镜头动画结束后 resolve，便于分镜串行编排。
   ============================================================ */
const cityIndex = Object.fromEntries(
  cityData.flatMap(c => [[c.name, c], [c.en, c], [c.id, c]])
);

// 只保留真正提供了值的字段，避免把 undefined 传给 MapLibre（会触发内部崩溃）
function pickDefined(src, keys) {
  const out = {};
  for (const k of keys) {
    if (src[k] !== undefined && src[k] !== null) out[k] = src[k];
  }
  return out;
}

function mapCommand(cmd) {
  return new Promise((resolve, reject) => {
    if (!cmd || typeof cmd !== 'object') return reject(new Error('指令必须是对象'));

    const duration = Number.isFinite(cmd.duration) ? cmd.duration : 2000;
    const common = { duration, essential: true, curve: 1.35 };

    try {
      switch (cmd.action) {
        case 'fly_to': {
          let center = cmd.center;
          if (!center && cmd.target) {
            const city = cityIndex[cmd.target];
            if (!city) {
              // 允许传无匹配城市名时直接给出坐标
              return reject(new Error(`未知目标：${cmd.target}。可用：${Object.keys(cityIndex).filter(k => /[\u4e00-\u9fa5]/.test(k)).join('、')}`));
            }
            center = city.coordinates;
          }
          if (!Array.isArray(center) || center.length !== 2) {
            return reject(new Error('fly_to 需要 center:[lng,lat] 或 target:城市名'));
          }
          map.flyTo({
            ...common,
            center,
            ...pickDefined(
              { zoom: cmd.zoom, pitch: cmd.pitch, bearing: cmd.bearing },
              ['zoom', 'pitch', 'bearing']
            ),
          });
          break;
        }
        case 'fit_bounds': {
          if (!Array.isArray(cmd.bounds)) return reject(new Error('fit_bounds 需要 bounds:[[lng,lat],[lng,lat]]'));
          map.fitBounds(cmd.bounds, { ...common, padding: cmd.padding ?? 60 });
          break;
        }
        case 'jump_to': {
          // 注意：MapLibre 收到显式 undefined 参数会内部崩溃且不可恢复，
          // 因此只放入确实存在的字段。
          const opt = pickDefined(cmd, ['center', 'zoom', 'pitch', 'bearing']);
          if (!Object.keys(opt).length) return reject(new Error('jump_to 至少需要 center / zoom / pitch / bearing 之一'));
          map.jumpTo(opt);
          resolve({ action: cmd.action, instant: true });
          return;
        }
        case 'ease_to': {
          const opt = { ...common, ...pickDefined(cmd, ['center', 'zoom', 'pitch', 'bearing']) };
          map.easeTo(opt);
          break;
        }
        default:
          return reject(new Error(`未知 action:${cmd.action}。支持 fly_to / fit_bounds / jump_to / ease_to`));
      }
    } catch (err) {
      return reject(err);
    }

    // moveend 可能在动画被中断时不触发，加超时兜底
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      map.off('moveend', done);
      clearTimeout(timer);
      resolve({ action: cmd.action, center: map.getCenter(), zoom: map.getZoom() });
    };
    const timer = setTimeout(done, duration + 1500);
    map.on('moveend', done);
  });
}

// 暴露给外部调用（后续分镜脚本 / GPT 指令）
window.mapCommand = mapCommand;
window.mapCities = getAllCities();
window.mapGeography = Object.freeze({
  version: geographyVersion,
  cities: getAllCities,
  countries: () => countries.map(country => ({ ...country })),
  getCity,
  getCountry,
  hasCountryBoundary: isoNumeric => !!map.getSource('countries') && countryBoundaryIds.has(Number(isoNumeric)),
  getSource,
  sources: () => geographySources.map(source => ({ ...source }))
});

/* ============================================================
   mapState：只读状态快照，供分镜校验与调试验收使用。
   不修改地图，不触发任何动画。
   ============================================================ */
function mapState() {
  const center = map.getCenter();
  const bounds = map.getBounds();
  const canvas = map.getCanvas();
  const rect = canvas.getBoundingClientRect();

  const visibleCities = cityData
    .filter(c => bounds.contains(c.coordinates))
    .map(c => {
      const p = map.project(c.coordinates);
      return {
        id: c.id,
        name: c.name,
        en: c.en,
        country: c.country,
        kind: c.kind,
        coordinates: c.coordinates.slice(),
        screen: { x: Math.round(p.x), y: Math.round(p.y) },
        insideCanvas:
          p.x >= 0 && p.y >= 0 && p.x <= rect.width && p.y <= rect.height,
      };
    });

  return {
    center: { lng: center.lng, lat: center.lat },
    zoom: map.getZoom(),
    bearing: map.getBearing(),
    pitch: map.getPitch(),
    bounds: {
      west: bounds.getWest(),
      south: bounds.getSouth(),
      east: bounds.getEast(),
      north: bounds.getNorth(),
    },
    visibleCities,
    loaded: map.loaded(),
    styleLoaded: map.isStyleLoaded(),
    timestamp: Date.now(),
  };
}
window.mapState = mapState;
