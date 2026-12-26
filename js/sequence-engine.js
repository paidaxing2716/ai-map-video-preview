import { compileTimeline } from './timeline-engine.js';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = Number.isFinite;
const copy = value => structuredClone(value);
function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}
function isFrameAligned(timeMs, fps) {
  const frames = timeMs * fps / 1000;
  return Math.abs(frames - Math.round(frames)) < 1e-8;
}

/** Compile and validate a V0.8 sequence without mutating its source document. */
export function compileSequence(input, options = {}) {
  requireValue(isRecord(input) && input.schemaVersion === '0.8.0', 'sequence schemaVersion 必须为 0.8.0');
  requireValue(typeof input.id === 'string' && input.id.trim(), 'sequence id 无效');
  requireValue(Number.isInteger(input.fps) && input.fps >= 1 && input.fps <= 60, 'sequence fps 必须为 1–60 整数');
  requireValue(Array.isArray(input.scenes) && input.scenes.length > 0, 'scenes 必须为非空数组');
  requireValue(Array.isArray(input.segments) && input.segments.length > 0, 'segments 必须为非空数组');

  const scenes = new Map();
  for (const entry of input.scenes) {
    requireValue(isRecord(entry) && typeof entry.id === 'string' && entry.id.trim(), 'scene id 无效');
    requireValue(!scenes.has(entry.id), '重复 scene id：' + entry.id);
    requireValue(isRecord(entry.document) && entry.document.schemaVersion === '0.7.0', 'scene 必须是 V0.7.0 文档：' + entry.id);
    requireValue(entry.document.fps === input.fps, 'scene fps 与 sequence fps 不一致：' + entry.id);
    let compiled;
    try { compiled = compileTimeline(entry.document, options); }
    catch (error) { throw new Error('scene ' + entry.id + ' 编译失败：' + error.message); }
    scenes.set(entry.id, compiled);
  }

  const segmentIds = new Set(), usedScenes = new Set(), segments = [];
  let cursor = 0;
  for (const raw of input.segments) {
    requireValue(isRecord(raw) && typeof raw.id === 'string' && raw.id.trim(), 'segment id 无效');
    requireValue(!segmentIds.has(raw.id), '重复 segment id：' + raw.id);
    segmentIds.add(raw.id);
    requireValue(scenes.has(raw.sceneId), 'segment 引用了不存在的 scene：' + raw.sceneId);
    requireValue(Number.isInteger(raw.inMs) && Number.isInteger(raw.outMs) &&
      raw.inMs >= 0 && raw.outMs > raw.inMs, 'segment 入点/出点无效：' + raw.id);
    const scene = scenes.get(raw.sceneId);
    requireValue(raw.outMs <= scene.durationMs, 'segment 出点超过场景时长：' + raw.id);
    requireValue(isFrameAligned(raw.inMs, input.fps) && isFrameAligned(raw.outMs, input.fps),
      'segment 入点/出点未对齐帧格：' + raw.id);
    requireValue(isRecord(raw.transition) && raw.transition.type === 'cut' && raw.transition.durationMs === 0,
      'V0.8 首批仅支持 durationMs=0 的 cut 转场：' + raw.id);
    const durationMs = raw.outMs - raw.inMs;
    const segment = { id: raw.id, sceneId: raw.sceneId, inMs: raw.inMs, outMs: raw.outMs,
      durationMs, globalStartMs: cursor, globalEndMs: cursor + durationMs,
      transition: { type: 'cut', durationMs: 0 } };
    segments.push(segment);
    cursor += durationMs;
    usedScenes.add(raw.sceneId);
  }
  requireValue(usedScenes.size === scenes.size, 'scenes 中存在未被 segment 使用的场景');
  return copy({ schemaVersion: '0.8.0', id: input.id, fps: input.fps, durationMs: cursor,
    scenes: [...scenes].map(([id, document]) => ({ id, document })), segments });
}

/** Pure global-time to segment/local-time mapping. */
export function sampleSequence(plan, globalTimeMs) {
  requireValue(isRecord(plan) && plan.schemaVersion === '0.8.0', 'compiled sequence 无效');
  requireValue(finite(globalTimeMs), 'globalTimeMs 必须为有限数值');
  const timeMs = Math.max(0, Math.min(plan.durationMs, globalTimeMs));
  let segmentIndex = plan.segments.findIndex(segment => timeMs < segment.globalEndMs);
  if (segmentIndex < 0) segmentIndex = plan.segments.length - 1;
  const segment = plan.segments[segmentIndex];
  const scene = plan.scenes.find(entry => entry.id === segment.sceneId);
  const localTimeMs = Math.min(segment.outMs, segment.inMs + timeMs - segment.globalStartMs);
  return {
    globalTimeMs: timeMs,
    segmentIndex,
    segmentId: segment.id,
    sceneId: segment.sceneId,
    segmentProgress: segment.durationMs === 0 ? 1 : (timeMs - segment.globalStartMs) / segment.durationMs,
    localTimeMs,
    sceneDocument: copy(scene.document)
  };
}
