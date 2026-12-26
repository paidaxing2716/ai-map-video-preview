// Bounded waits for explicit frame inspection. No promise of pixel-atomic
// compositing or that a successfully loaded tile is historically accurate.
export function bounded(promise, { signal, timeoutMs=10000, label='资源' }={}) {
  return new Promise((resolve,reject)=>{
    let finished=false, timer;
    function finish(error,value) {
      if (finished) return;
      finished=true; clearTimeout(timer); signal?.removeEventListener('abort',abort);
      error ? reject(error) : resolve(value);
    }
    function abort() { finish(new Error(label+' 操作已取消')); }
    timer=setTimeout(()=>finish(new Error(label+' 等待超时')),timeoutMs);
    signal?.addEventListener('abort',abort,{once:true});
    Promise.resolve(promise).then(v=>finish(null,v),e=>finish(e));
    if (signal?.aborted) abort();
  });
}

export function createMapReadinessMonitor(map) {
  let renders=0, mark=0, errors=[];
  const rendered=()=>{ renders++; };
  const failed=e=>{ if(errors.length<20) errors.push({sourceId:e.sourceId??null,message:String(e.error?.message??e.message??'地图资源错误')}); };
  map.on('render',rendered); map.on('error',failed);
  function markFrame({preserveErrors=false}={}) { mark=renders; if(!preserveErrors)errors=[]; }
  function inspect() {
    const styleSources=map.getStyle()?.sources??{};
    const sources=['countries',...Object.keys(styleSources).filter(id=>id.startsWith('timeline-effect-'))];
    const sourceStates=sources.map(id=>({id,loaded:Object.hasOwn(styleSources,id)&&map.isSourceLoaded(id)===true}));
    const styleLoaded=map.isStyleLoaded()===true, tilesLoaded=map.areTilesLoaded()===true, loaded=map.loaded()===true;
    const renderedAfterMark=renders>mark;
    return {status:errors.length?'error':styleLoaded&&tilesLoaded&&loaded&&renderedAfterMark&&sourceStates.every(s=>s.loaded)?'ready':'pending',
      styleLoaded,tilesLoaded,loaded,renderedAfterMark,sources:sourceStates,errors:errors.map(e=>({...e}))};
  }
  async function wait({signal,timeoutMs=10000}={}) {
    const start=Date.now();
    while(true) {
      if(signal?.aborted) throw new Error('帧检查已取消');
      const value=inspect();
      if(value.status==='error') throw new Error('地图资源错误：'+value.errors.map(e=>e.message).join('；'));
      if(value.status==='ready') return value;
      const remaining=timeoutMs-(Date.now()-start);
      if(remaining<=0) throw new Error('地图 source/tile/render 等待超时');
      map.triggerRepaint();
      await bounded(new Promise(resolve=>setTimeout(resolve,Math.min(60,remaining))),{signal,timeoutMs:remaining+100,label:'地图帧'});
    }
  }
  function destroy(){map.off('render',rendered);map.off('error',failed);}
  return {markFrame,inspect,wait,destroy};
}
