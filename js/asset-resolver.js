// Stable manifest IDs are resolved before the renderer sees a scene. No network
// access is performed by this module; manifest data is passed in explicitly.
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const IMAGE = new Set(['image/svg+xml','image/png','image/jpeg','image/webp','image/gif','image/avif']);
const VIDEO = new Set(['video/webm','video/mp4','video/ogg']);
const IMAGE_OBJECT = new Set(['image','pip','character','icon','flag']);
const plain = v => v && typeof v === 'object' && !Array.isArray(v);
const nonempty = v => typeof v === 'string' && v.trim().length > 0;
const positive = v => Number.isFinite(v) && v > 0;
const requireValue = (condition,message) => { if (!condition) throw new Error(message); };
const clone = value => JSON.parse(JSON.stringify(value));

export function createAssetResolver(manifest, { baseUrl } = {}) {
  requireValue(plain(manifest) && nonempty(manifest.version) && Array.isArray(manifest.assets), '素材 manifest 无效');
  const base = new URL(baseUrl);
  requireValue(['http:','https:'].includes(base.protocol) && base.pathname.endsWith('/') && !base.search && !base.hash,
    '素材 baseUrl 必须是 HTTP(S) 项目根目录');
  const entries = new Map();
  for (const entry of manifest.assets) {
    const id = entry?.id, source = entry?.source, meta = entry?.metadata;
    requireValue(plain(entry) && typeof id === 'string' && ID.test(id) && !entries.has(id), '素材 ID 无效或重复：' + id);
    requireValue(nonempty(entry.name) && nonempty(entry.category) && plain(source) && plain(meta) &&
      nonempty(source.creator) && nonempty(source.license), '素材元数据/许可缺失：' + id);
    // Project-relative, literal filenames; no traversal, query, fragment, URL or encoded separators.
    requireValue(typeof source.path === 'string' && /^assets\/(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(source.path),
      '素材路径必须位于 assets/：' + id);
    const kind = IMAGE.has(source.mimeType) ? 'image' : VIDEO.has(source.mimeType) ? 'video' : null;
    requireValue(kind && (kind === 'video') === (entry.category === 'video'), '素材 MIME/category 不匹配：' + id);
    requireValue(Number.isInteger(meta.width) && positive(meta.width) && Number.isInteger(meta.height) && positive(meta.height) &&
      positive(meta.aspectRatio) && Math.abs(meta.aspectRatio-meta.width/meta.height) <= 0.001 && typeof meta.hasAlpha === 'boolean',
      '素材尺寸/比例无效：' + id);
    requireValue(kind !== 'video' || positive(meta.durationSeconds), '视频素材时长缺失：' + id);
    entries.set(id, { ...clone(entry), kind, url: new URL(source.path,base).href });
  }
  function resolve(id, objectType) {
    requireValue(typeof id === 'string' && ID.test(id) && entries.has(id), '未知素材 ID：' + id);
    const entry = entries.get(id);
    requireValue((objectType === 'video' && entry.kind === 'video') ||
      (IMAGE_OBJECT.has(objectType) && entry.kind === 'image'), '素材类型与对象不匹配：' + id + ' / ' + objectType);
    return clone(entry);
  }
  return { version:manifest.version, resolve, list:()=>[...entries.values()].map(clone) };
}

export function resolveTimelineObject(object, resolver) {
  if (!plain(object)) throw new Error('对象必须是普通对象');
  if (!Object.hasOwn(object,'assetId')) return { object, asset:null };
  requireValue(!Object.hasOwn(object,'assetUrl'), 'assetId 与 assetUrl 不可同时指定：' + object.id);
  requireValue(resolver && typeof resolver.resolve === 'function', 'assetId 需要素材解析器：' + object.id);
  const asset = resolver.resolve(object.assetId, object.type);
  const resolved = { ...object, assetUrl:asset.url };
  delete resolved.assetId;
  return { object:resolved, asset };
}

export function validatePreparedAsset(asset, visual) {
  if (!asset) return;
  requireValue(visual?.status === 'ready' && visual.kind === asset.kind, '素材未实际就绪：' + asset.id);
  requireValue(visual.sourceUrl === asset.url, '素材实际 URL 与 manifest 不匹配：' + asset.id);
  requireValue(visual.width === asset.metadata.width && visual.height === asset.metadata.height,
    '素材实际尺寸与 manifest 不匹配：' + asset.id);
  if (asset.kind === 'video') requireValue(Number.isFinite(visual.durationMs) &&
    Math.abs(visual.durationMs-asset.metadata.durationSeconds*1000) <= 50, '素材实际时长与 manifest 不匹配：' + asset.id);
}
