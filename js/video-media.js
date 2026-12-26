// The native media clock is independent of object animation time.
// All external time values use milliseconds; only HTMLMediaElement uses seconds.
export function normalizeVideoMedia(media = {}) {
  return {
    inMs: media.inMs ?? 0,
    outMs: media.outMs ?? null,
    muted: media.muted ?? true,
    loop: media.loop ?? false,
    fit: media.fit ?? 'contain'
  };
}

export function validateVideoMedia(media) {
  if (media !== undefined && (!media || typeof media !== 'object' || Array.isArray(media))) {
    return ['media 必须是对象'];
  }
  const input = media || {};
  const errors = [];
  const known = new Set(['inMs', 'outMs', 'muted', 'loop', 'fit']);
  if (Object.keys(input).some(key => !known.has(key))) errors.push('media 包含不支持的属性');
  const config = normalizeVideoMedia(input);
  if (!Number.isFinite(config.inMs) || config.inMs < 0) errors.push('media.inMs 必须是非负有限数值');
  if (config.outMs !== null && (!Number.isFinite(config.outMs) || config.outMs <= config.inMs)) {
    errors.push('media.outMs 必须是 null 或大于 inMs 的有限数值');
  }
  for (const key of ['muted', 'loop']) {
    if (Object.hasOwn(input, key) && typeof input[key] !== 'boolean') errors.push('media.' + key + ' 必须是布尔值');
  }
  if (Object.hasOwn(input, 'inMs') && input.inMs === null) errors.push('media.inMs 不能为空');
  if (Object.hasOwn(input, 'fit') && !['contain', 'cover'].includes(input.fit)) errors.push('media.fit 必须是 contain 或 cover');
  return errors;
}

export function resolveVideoRange(media, sourceDurationMs) {
  const checked = validateVideoMedia(media);
  if (checked.length) throw new Error(checked.join('；'));
  const config = normalizeVideoMedia(media);
  if (!Number.isFinite(sourceDurationMs) || sourceDurationMs <= 0) throw new Error('仅支持具有有限时长的视频素材');
  const outMs = config.outMs === null ? sourceDurationMs : Math.min(config.outMs, sourceDurationMs);
  if (config.outMs !== null && config.outMs > sourceDurationMs + 1) throw new Error('media.outMs 超出素材时长');
  if (config.inMs >= outMs) throw new Error('media.inMs 超出可播放范围');
  return { inMs: config.inMs, outMs, durationMs: outMs - config.inMs };
}

export function mapVideoTime(media, sourceDurationMs, localTimeMs) {
  if (!Number.isFinite(localTimeMs)) throw new Error('媒体时间必须是有限毫秒数');
  const range = resolveVideoRange(media, sourceDurationMs);
  const elapsed = Math.max(0, localTimeMs);
  const loop = normalizeVideoMedia(media).loop;
  const timeMs = loop ? elapsed % range.durationMs : Math.min(elapsed, range.durationMs);
  return { ...range, localTimeMs: timeMs, sourceTimeMs: range.inMs + timeMs, done: !loop && elapsed >= range.durationMs };
}

export function createVideoMediaAdapter(video, initialObject, { frame = video, surface = null } = {}) {
  let config, source, range = null, failure = null;
  let disposed = false, prepared = false, ended = false, wantsPlay = false;
  let revision = 0, command = 0, readyPromise;
  const waiters = new Set();
  const context = surface?.getContext?.('2d');
  let paintRequest = null, paintedTimeMs = null, paintError = null;

  // Paint decoded frames into a normal canvas layer. Direct Chromium video
  // compositing above MapLibre's WebGL canvas can leave a mirrored blank
  // rectangle on the map; the hidden native element still owns the media clock.
  function paintFrame() {
    if (!context || video.readyState < 2 || video.seeking || !video.videoWidth || !video.videoHeight) return;
    if (surface.width !== video.videoWidth || surface.height !== video.videoHeight) {
      surface.width = video.videoWidth;
      surface.height = video.videoHeight;
    }
    try {
      context.drawImage(video, 0, 0, surface.width, surface.height);
      paintedTimeMs = video.currentTime * 1000;
      paintError = null;
    } catch (e) { paintedTimeMs = null; paintError = e.message; }
  }
  function paintTick() {
    paintRequest = null;
    if (disposed) return;
    paintFrame();
    if (!video.paused && typeof requestAnimationFrame === 'function') paintRequest = requestAnimationFrame(paintTick);
  }
  function startPaint() {
    paintFrame();
    if (!video.paused && paintRequest === null && typeof requestAnimationFrame === 'function') paintRequest = requestAnimationFrame(paintTick);
  }
  const paintEvents = ['loadeddata', 'seeked', 'playing', 'pause', 'ended', 'timeupdate'];
  const waitEvents = ['loadedmetadata', 'loadeddata', 'canplay', 'seeked', 'timeupdate', 'error', 'durationchange'];
  video.preload = 'auto';
  video.playsInline = true;
  video.controls = false;

  const ok = () => ({ ok: true, state: getState() });
  const rejected = error => ({ ok: false, error: error instanceof Error ? error.message : String(error) });
  const sourceError = () => new Error(video.error?.message || '视频素材加载或解码失败');
  function cancelWaiters(commandsOnly = false) {
    for (const waiter of [...waiters]) if (!commandsOnly || waiter.isCommand) waiter.cancel();
  }

  function waitFor(predicate, version, operation = null) {
    return new Promise((resolve, reject) => {
      let timeout;
      const waiter = { isCommand: operation !== null, cancel: () => finish(new Error('媒体操作已取消或被替换')) };
      function finish(error) {
        if (!waiters.delete(waiter)) return;
        clearTimeout(timeout);
        for (const event of waitEvents) video.removeEventListener(event, check);
        error ? reject(error) : resolve();
      }
      function check() {
        if (disposed || version !== revision || (operation !== null && operation !== command)) return waiter.cancel();
        if (video.error) return finish(sourceError());
        if (predicate()) finish();
      }
      waiters.add(waiter);
      for (const event of waitEvents) video.addEventListener(event, check);
      timeout = setTimeout(() => finish(new Error('等待视频 metadata / frame 超时')), 10000);
      check();
    });
  }

  function ensureCurrent(version, operation = null) {
    if (disposed || version !== revision || (operation !== null && operation !== command)) {
      throw new Error('媒体操作已取消或被替换');
    }
  }

  async function positionSource(ms, version, operation = null) {
    ensureCurrent(version, operation);
    if (Math.abs(video.currentTime * 1000 - ms) > 0.5) video.currentTime = ms / 1000;
    await waitFor(() => !video.seeking && video.readyState >= 2 &&
      Math.abs(video.currentTime * 1000 - ms) <= 50, version, operation);
    ensureCurrent(version, operation);
    paintFrame();
  }

  async function prepare(version) {
    try {
      await waitFor(() => video.readyState >= 1, version);
      ensureCurrent(version);
      range = resolveVideoRange(config, video.duration * 1000);
      await positionSource(range.inMs, version);
      prepared = true;
      frame.classList.remove('is-broken');
      return ok();
    } catch (error) {
      if (!disposed && version === revision) {
        failure = error.message;
        frame.classList.add('is-broken');
      }
      return rejected(error);
    }
  }

  function newCommand() {
    command++;
    cancelWaiters(true);
    return command;
  }

  function configure(object) {
    const next = normalizeVideoMedia(object.media);
    const sourceChanged = object.assetUrl !== source;
    const timingChanged = sourceChanged || !config || next.inMs !== config.inMs || next.outMs !== config.outMs;
    const wasLooping = config?.loop;
    config = next;
    video.muted = config.muted;
    video.loop = false; // Native loop covers the whole file, not the selected trim.
    (surface || video).style.objectFit = config.fit;
    frame.setAttribute('aria-label', object.alt || '场景视频素材');
    if (!timingChanged) {
      if (!wasLooping && config.loop && ended) ended = false;
      return;
    }
    revision++;
    newCommand();
    cancelWaiters();
    wantsPlay = false;
    video.pause();
    paintedTimeMs = null; paintError = null;
    if (context && surface) context.clearRect(0, 0, surface.width, surface.height);
    range = null;
    prepared = false;
    failure = null;
    ended = false;
    frame.classList.remove('is-broken');
    if (sourceChanged) {
      source = object.assetUrl;
      video.src = source;
      video.load();
    }
    readyPromise = prepare(revision);
  }

  function getState() {
    const durationMs = Number.isFinite(video.duration) ? video.duration * 1000 : null;
    const sourceTimeMs = Number.isFinite(video.currentTime) ? video.currentTime * 1000 : null;
    return {
      status: disposed ? 'disposed' : failure ? 'error' : !prepared ? 'loading' : ended ? 'ended' : video.paused ? 'paused' : 'playing',
      sourceDurationMs: durationMs,
      sourceTimeMs,
      localTimeMs: prepared && range && sourceTimeMs !== null ? Math.max(0, Math.min(range.durationMs, sourceTimeMs - range.inMs)) : null,
      inMs: config.inMs,
      outMs: range?.outMs ?? config.outMs,
      durationMs: range?.durationMs ?? null,
      muted: video.muted,
      loop: config.loop,
      seeking: video.seeking,
      error: failure
    };
  }

  function getVisualState() {
    const state = getState();
    return {kind:'video', status:state.error || paintError ? 'error' :
      prepared && !video.seeking && video.readyState >= 2 && paintedTimeMs !== null ? 'ready' : 'pending',
      sourceUrl:video.currentSrc||video.src,width:video.videoWidth,height:video.videoHeight,durationMs:state.sourceDurationMs,
      nativeReadyState:video.readyState,sourceTimeMs:state.sourceTimeMs,paintedTimeMs,
      surfaceWidth:surface?.width??null,surfaceHeight:surface?.height??null,error:state.error||paintError};
  }

  async function ready() {
    const version = revision;
    const result = await readyPromise;
    try { ensureCurrent(version); } catch (error) { return rejected(error); }
    return failure ? rejected(failure) : result.ok ? ok() : result;
  }

  async function play() {
    const operation = newCommand();
    const version = revision;
    try {
      const result = await readyPromise;
      ensureCurrent(version, operation);
      if (failure) return rejected(failure);
      if (!result.ok) return result;
      if (ended || video.currentTime * 1000 >= range.outMs) {
        ended = false;
        await positionSource(range.inMs, version, operation);
      }
      wantsPlay = true;
      await video.play();
      ensureCurrent(version, operation);
      return ok();
    } catch (error) {
      if (version === revision && operation === command) wantsPlay = false;
      return rejected(error);
    }
  }

  function pause() {
    newCommand();
    wantsPlay = false;
    video.pause();
    return ok();
  }

  async function seek(localTimeMs) {
    if (!Number.isFinite(localTimeMs)) return rejected('媒体时间必须是有限毫秒数');
    const operation = newCommand();
    const version = revision;
    wantsPlay = false;
    video.pause();
    try {
      const result = await readyPromise;
      ensureCurrent(version, operation);
      if (failure) return rejected(failure);
      if (!result.ok) return result;
      const target = mapVideoTime(config, video.duration * 1000, localTimeMs);
      await positionSource(target.sourceTimeMs, version, operation);
      ended = target.done;
      return ok();
    } catch (error) {
      return rejected(error);
    }
  }

  // Browser timeupdate/ended are the real-time guard; arbitrary frame requests
  // must use seek() and await decode readiness instead of relying on that guard.
  function enforceBoundary() {
    if (!prepared || !wantsPlay || failure || disposed || !range || video.seeking ||
        (video.currentTime * 1000 < range.outMs && !video.ended)) return;
    if (config.loop) {
      ended = false;
      video.currentTime = range.inMs / 1000;
      if (video.paused) {
        const version = revision, operation = command;
        video.play().catch(error => {
          if (version === revision && operation === command) {
            wantsPlay = false;
            failure = error.message;
          }
        });
      }
    } else {
      wantsPlay = false;
      video.pause();
      video.currentTime = range.outMs / 1000;
      ended = true;
    }
  }

  function onError() {
    if (disposed || !video.error) return;
    failure = sourceError().message;
    wantsPlay = false;
    frame.classList.add('is-broken');
  }

  function destroy() {
    if (disposed) return;
    disposed = true;
    revision++;
    newCommand();
    cancelWaiters();
    wantsPlay = false;
    video.removeEventListener('timeupdate', enforceBoundary);
    video.removeEventListener('ended', enforceBoundary);
    video.removeEventListener('error', onError);
    for (const event of paintEvents) video.removeEventListener(event, startPaint);
    if (paintRequest !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(paintRequest);
    paintRequest = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  for (const event of paintEvents) video.addEventListener(event, startPaint);
  video.addEventListener('timeupdate', enforceBoundary);
  video.addEventListener('ended', enforceBoundary);
  video.addEventListener('error', onError);
  configure(initialObject);
  return { configure, getState, getVisualState, ready, play, pause, seek, destroy };
}

