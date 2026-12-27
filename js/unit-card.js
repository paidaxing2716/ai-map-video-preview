// Declarative unit-card expansion and deterministic screen-space collision layout.
// No asset selection or geographic movement is performed by this component.
const CARD_THEMES = {
  dark: { backgroundColor:'#263633', borderColor:'#baa477', wellColor:'#e2d9bd', color:'#fff4db' },
  warm: { backgroundColor:'#eee3cb', borderColor:'#8d7550', wellColor:'#faf5e9', color:'#283832' }
};
const COMPACT_THEMES = {
  dark: {backgroundColor:'#282a24',borderColor:'#7f6f51',wellColor:'#c1b087',flagWellColor:'#353b31',color:'#f1e7cf'},
  warm: {backgroundColor:'#e1d3b5',borderColor:'#82704f',wellColor:'#d5c39b',flagWellColor:'#a89a7d',color:'#2d342c'}
};
// 复刻版式：按参考视频 10s 帧逐像素量出的结构（128×65 卡片）。
// 槽位顺序：序列灰条 | 旗帜区 | 装备区，下方深色分隔线 + 文字条。
// 配色取自参考帧中位色，见 docs/asset-review/round-8/REFERENCE_CARD_SPEC.md
const REF_THEMES = {
  dark: {
    backgroundColor:'#1d1e1c',   // 外壳近黑
    borderColor:'#0b0d0c',       // 描边更深
    wellColor:'#424243',         // 装备区中灰
    flagWellColor:'#252626',     // 旗帜区近黑绿
    color:'#e8e6e0',             // 文字浅灰白
    stripeColor:'#7b7b7e',       // 左侧序列灰条
    dividerColor:'#0b0d0c'       // 分隔线
  },
  warm: {
    backgroundColor:'#2a2824',
    borderColor:'#131110',
    wellColor:'#4a4744',
    flagWellColor:'#2b2a26',
    color:'#efeae0',
    stripeColor:'#8a8378',
    dividerColor:'#131110'
  }
};
// 舰船版式：装备是 4:1~6:1 的细长侧视/俯视图，方形图井会留下大量空白。
// 这里让图井横向铺满整张牌，文字压缩为底部细条。
const SHIP_THEMES = {
  dark: {backgroundColor:'#1f3330',borderColor:'#96a08c',wellColor:'#0d1a18',flagWellColor:'#2a3a36',color:'#efe6d0'},
  warm: {backgroundColor:'#ded2b8',borderColor:'#7d8a72',wellColor:'#f2f7f4',flagWellColor:'#bdc4ae',color:'#26332c'}
};
const plainCard = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const cardCheck = (ok, message) => { if (!ok) throw new Error('unitCard: ' + message); };
const cardRange = (v,min,max) => Number.isFinite(v) && v>=min && v<=max;
const cardColor = v => typeof v==='string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v);
const cardKeys = (v,keys) => plainCard(v) && Object.keys(v).every(k=>keys.includes(k));
const compareId = (a,b) => a.id<b.id?-1:a.id>b.id?1:0;

export function validateCardLayout(v) {
  return cardKeys(v,['mode','priority','maxOffsetPx','gapPx','topOverhangPx']) &&
    ['allow','avoid'].includes(v.mode) && Number.isInteger(v.priority) && cardRange(v.priority,-10000,10000) &&
    cardRange(v.maxOffsetPx,0,320) && cardRange(v.gapPx,0,32) &&
    (v.topOverhangPx===undefined || cardRange(v.topOverhangPx,0,64));
}

export function validateAppearance(v) {
  if (!cardKeys(v,['backgroundColor','borderColor','borderWidth','borderRadius','color','fontSize','fontWeight','shadow','shape'])) return false;
  return Object.entries(v).every(([k,n]) => k.endsWith('Color') || k==='color' ? cardColor(n):
    k==='borderWidth'?cardRange(n,0,8):k==='borderRadius'?cardRange(n,0,40):
    k==='shape'?n==='flag':k==='fontSize'?cardRange(n,8,72):k==='fontWeight'?[400,500,600,700].includes(n):typeof n==='boolean');
}

// Child IDs and order are stable; all geometry is authored in CSS pixels.
export function expandUnitCards(cards) {
  cardCheck(Array.isArray(cards)&&cards.length<=100,'unitCards 必须为最多100项的数组');
  const known=new Set();
  const parsed=cards.map((c,i)=>{
    cardCheck(cardKeys(c,['id','startMs','endMs','transform','equipmentAssetId','flagAssetId','label','theme','variant','style','layout','zIndex','statusFlag','quantity']),'未知字段或无效对象');
    cardCheck(typeof c.id==='string'&&/^[a-z0-9][a-z0-9._-]*$/i.test(c.id)&&!known.has(c.id),'重复或无效 id');
    known.add(c.id);
    cardCheck(typeof c.equipmentAssetId==='string'&&c.equipmentAssetId.trim()&&
      (c.flagAssetId===undefined||typeof c.flagAssetId==='string'&&c.flagAssetId.trim()),'素材 ID 无效：'+c.id);
    cardCheck(typeof c.label==='string'&&c.label.trim()&&c.label.length<=80,'label 无效：'+c.id);
    const t=c.transform;
    cardCheck(cardKeys(t,['coordinateSpace','position','size','scale','rotation','opacity'])&&
      ['geographic','canvas-normalized'].includes(t.coordinateSpace)&&cardKeys(t.size,['width','height'])&&
      cardRange(t.size.width,112,480)&&cardRange(t.size.height,56,240)&&t.size.width>=t.size.height*1.4,
      'transform 或卡片尺寸无效：'+c.id);
    cardCheck(t.scale===undefined || (Number.isFinite(t.scale)&&t.scale>0) ||
      (cardKeys(t.scale,['x','y'])&&Object.hasOwn(t.scale,'x')&&Object.hasOwn(t.scale,'y')&&
       Number.isFinite(t.scale.x)&&t.scale.x>0&&Number.isFinite(t.scale.y)&&t.scale.y>0),'scale 无效：'+c.id);
    const variant=c.variant===undefined?'classic':c.variant;
    cardCheck(['classic','compact','ship','ref'].includes(variant),'未知版式：'+c.id);
    const theme=c.theme===undefined?'dark':c.theme;
    cardCheck(Object.hasOwn(CARD_THEMES,theme),'未知主题：'+c.id);
    const s=c.style===undefined?{}:c.style;
    cardCheck(cardKeys(s,['backgroundColor','borderColor','wellColor','color','fontSize','borderRadius','flagWellColor','flagRatio','labelRatio','padding','equipmentShadow','flagCorner','stripeColor','dividerColor','stripeRatio','fontSpacing'])&&Object.entries(s).every(([k,v])=>
      k==='fontSize'?cardRange(v,10,36):k==='borderRadius'?cardRange(v,0,20):k==='flagRatio'?cardRange(v,.24,.50):
      k==='labelRatio'?cardRange(v,.23,.36):k==='padding'?cardRange(v,2,5):k==='stripeRatio'?cardRange(v,0,.12):
      k==='fontSpacing'?cardRange(v,0,4):
      k==='flagCorner'?typeof v==='boolean':k==='equipmentShadow'?typeof v==='boolean':cardColor(v)),'样式无效：'+c.id);
    // Compact/ship/ref-only controls are explicit instead of silently changing legacy geometry.
    cardCheck(variant!=='classic'||!['flagWellColor','flagRatio','labelRatio','padding','equipmentShadow','flagCorner','stripeColor','dividerColor','stripeRatio','fontSpacing'].some(k=>Object.hasOwn(s,k)),'compact/ship/ref 样式需指定 variant：'+c.id);
    // 舰船版式专用于长宽比明显的装备（>=3:1），否则图井拉满会让普通装备变形留空。
    if(variant==='ship') cardCheck(c.transform.size.width>=c.transform.size.height*2.2,'ship 版式需要更宽的长宽比（宽 >= 2.2 × 高）：'+c.id);
    const windowOK=(v)=> {
      const start=v.startMs===undefined?c.startMs:v.startMs,end=v.endMs===undefined?c.endMs:v.endMs;
      return Number.isFinite(start)&&Number.isFinite(end)&&start>=c.startMs&&end<=c.endMs&&end>start;
    };
    if(c.statusFlag!==undefined) {
      const f=c.statusFlag;
      cardCheck(cardKeys(f,['color','poleColor','borderColor','label','startMs','endMs'])&&cardColor(f.color)&&
        (f.poleColor===undefined||cardColor(f.poleColor))&&(f.borderColor===undefined||cardColor(f.borderColor))&&
        (f.label===undefined||typeof f.label==='string'&&f.label.trim()&&f.label.length<=40)&&windowOK(f),'statusFlag 无效：'+c.id);
    }
    if(c.quantity!==undefined) {
      const q=c.quantity;
      cardCheck(cardKeys(q,['value','unit','backgroundColor','color','startMs','endMs'])&&Number.isInteger(q.value)&&cardRange(q.value,0,999999)&&
        (q.unit===undefined||typeof q.unit==='string'&&q.unit.trim()&&Array.from(q.unit).length<=2)&&
        (q.backgroundColor===undefined||cardColor(q.backgroundColor))&&(q.color===undefined||cardColor(q.color))&&windowOK(q),'quantity 无效：'+c.id);
    }
    const layout=c.layout===undefined?{}:c.layout;
    cardCheck(cardKeys(layout,['mode','priority','maxOffsetPx','gapPx']),'layout 无效：'+c.id);
    const l={mode:'allow',priority:0,maxOffsetPx:192,gapPx:8,...layout};
    cardCheck(validateCardLayout(l),'layout 无效：'+c.id);
    const z=c.zIndex===undefined?i:c.zIndex;
    cardCheck(Number.isInteger(z)&&cardRange(z,-10000,10000),'zIndex 无效：'+c.id);
    const themeSet=variant==='compact'?COMPACT_THEMES:variant==='ship'?SHIP_THEMES:variant==='ref'?REF_THEMES:CARD_THEMES;
    return {...c,variant,zIndex:z,style:{...themeSet[theme],...s},layout:l};
  }).sort((a,b)=>a.zIndex-b.zIndex||compareId(a,b));
  return parsed.flatMap((c,i)=>{
    const {width:w,height:h}=c.transform.size,s=c.style,
      compact=c.variant==='compact', ship=c.variant==='ship', ref=c.variant==='ref';
    // ship: 图井横向铺满、文字压成底部细条。
    // 关键：图井高度取「总高 - 文字条 - 上下内边距」的余量，不再额外乘系数，
    // 否则细长装备会被高度卡住，横向拉满也换不来可视面积。
    const pad=compact||ship||ref?(s.padding??Math.max(2,Math.min(4,h*.045))):Math.min(6,h*.08),
      // 参考帧：上图区 61.5% | 分隔线 ~4.6% | 文字区 27.7%（文字本体仅占其中约 11px）
      labelH=h*((compact||ship)?(s.labelRatio??.28):ref?(s.labelRatio??.277):.30),
      wellH=ship?Math.max(8,h-labelH-pad*2):ref?Math.max(8,h-labelH-pad*2-h*.046):h-labelH-pad*3,
      wellW=w-pad*2, flagW=c.flagAssetId?(compact||ship||ref?wellW*(s.flagRatio??.37):w*.26):0,
      wellY=-h/2+pad+wellH/2, labelY=h/2-pad-labelH/2;
    const list=[];
    // Badge extents are reserved from load, even before their visibility window.
    // A symmetric vertical overhang keeps the root's geographic center unchanged.
    const flagH=Math.min(24,Math.max(13,h*.24)), flagWidth=flagH*1.48,
      quantityH=Math.min(26,Math.max(16,h*.25)), overhang=Math.max(c.statusFlag?flagH+3:0,c.quantity?quantityH-2:0);
    const root={id:c.id,type:'panel',transform:{...c.transform,anchor:'center'},
      appearance:{backgroundColor:s.backgroundColor,borderColor:s.borderColor,borderWidth:ref?2.5:compact?1.5:2,borderRadius:s.borderRadius??(ref?6:compact?5:8),shadow:true},
      cardLayout:{...c.layout,...(overhang?{topOverhangPx:overhang}:{})}};
    const add=(o,slot,window=c)=>list.push({startMs:window.startMs??c.startMs,endMs:window.endMs??c.endMs,object:{...o,
      composition:{layer:'unit-cards',zIndex:i*16+list.length,groupId:c.id,...(slot?{parentId:c.id,inheritOpacity:true}:{})}}});
    const child=(suffix,type,x,y,width,height,extra)=>({id:c.id+'.'+suffix,type,
      transform:{coordinateSpace:'parent-local',position:{x,y},anchor:'center',size:{width,height}},...extra});
    add(root,0);
    if(ref) {
      // 复刻参考视频外壳：三段式横向分区 + 深色分隔线 + 底部文字条。
      // 实测比例（128×65 卡片）：灰条 4.7% | 旗区 40.6% | 装备区 51.6%
      //                       上图区 61.5% | 分隔线 ~3% | 文字条 27.7%
      const stripeW = c.flagAssetId ? wellW*(s.stripeRatio??.047) : 0;
      const restW = wellW - stripeW;
      const flagWr = c.flagAssetId ? restW*(s.flagRatio??.44) : 0;
      const equipW = c.flagAssetId ? restW - flagWr : restW;
      const left = -wellW/2;

      // 左侧序列灰条（档案卡编号栏质感）
      if(c.flagAssetId && stripeW>0) {
        add(child('stripe','panel', left+stripeW/2, wellY, stripeW, wellH,
          {appearance:{backgroundColor:s.stripeColor??'#7b7b7e',borderRadius:1}}),1);
      }
      // 旗帜区
      if(c.flagAssetId) {
        const fx = left + stripeW + flagWr/2;
        add(child('flag-well','panel',fx,wellY,flagWr,wellH,
          {appearance:{backgroundColor:s.flagWellColor??'#252626',borderRadius:1}}),2);
        add(child('flag','flag',fx,wellY,flagWr-2,wellH-2,
          {assetId:c.flagAssetId,alt:c.label+' flag',appearance:{shadow:false}}),3);
      }
      // 装备区
      const ex = c.flagAssetId ? left + stripeW + flagWr + equipW/2 : 0;
      add(child('well','panel',ex,wellY,equipW,wellH,
        {appearance:{backgroundColor:s.wellColor??'#424243',borderRadius:1}}),1);
      add(child('equipment','icon',ex,wellY,equipW-2,wellH-2,
        {assetId:c.equipmentAssetId,alt:c.label,appearance:{shadow:s.equipmentShadow??true}}),4);
      // 上图区与文字条之间的深色分隔线（z 序在图区之上、文字之下）
      const divH = Math.max(1, h*.03);
      add(child('divider','panel',0, labelY+labelH/2, wellW, divH,
        {appearance:{backgroundColor:s.dividerColor??'#0b0d0c',borderRadius:0}}),2);
    } else if(ship) {
      // 图井铺满整宽；旗帜默认移到右上角小徽标，横条全部留给舰体。
      const corner=s.flagCorner!==false && !!c.flagAssetId;
      if(c.flagAssetId && !corner) {
        const gutter=Math.max(1,pad*.6), flagWc=wellW*(s.flagRatio??.20),
          equipmentW=wellW-flagWc-gutter, equipmentX=(flagWc+gutter)/2;
        add(child('well','panel',equipmentX,wellY,equipmentW,wellH,{appearance:{backgroundColor:s.wellColor,borderRadius:2,borderColor:s.borderColor,borderWidth:.5}}),1);
        const fx=-wellW/2+flagWc/2;
        add(child('flag-well','panel',fx,wellY,flagWc,wellH,{appearance:{backgroundColor:s.flagWellColor,borderRadius:2}}),2);
        add(child('flag','flag',fx,wellY,flagWc-2,wellH-2,{assetId:c.flagAssetId,alt:c.label+' flag',appearance:{shadow:false}}),3);
        add(child('equipment','icon',equipmentX,wellY,equipmentW-2,wellH-2,{assetId:c.equipmentAssetId,alt:c.label,appearance:{shadow:s.equipmentShadow??false}}),4);
      } else {
        add(child('well','panel',0,wellY,wellW,wellH,{appearance:{backgroundColor:s.wellColor,borderRadius:2,borderColor:s.borderColor,borderWidth:.5}}),1);
        add(child('equipment','icon',0,wellY,wellW-2,wellH-2,{assetId:c.equipmentAssetId,alt:c.label,appearance:{shadow:s.equipmentShadow??false}}),4);
        if(c.flagAssetId && corner) {
          // 右上角徽标：尺寸取井高的 62%，不侵占舰体横向空间
          const bh=Math.max(9,Math.min(20,wellH*.62)), bw=bh*1.45,
            bx=wellW/2-bw/2-pad*.4, by=wellY-wellH/2+bh/2+pad*.4;
          add(child('flag-well','panel',bx,by,bw,bh,{appearance:{backgroundColor:s.flagWellColor,borderRadius:1.5,borderColor:s.borderColor,borderWidth:.5}}),2);
          add(child('flag','flag',bx,by,bw-1.5,bh-1.5,{assetId:c.flagAssetId,alt:c.label+' flag',appearance:{shadow:false}}),3);
        }
      }
    } else if(compact) {
      const gutter=c.flagAssetId?Math.max(1,pad*.6):0, equipmentW=wellW-flagW-gutter,
        equipmentX=(flagW+gutter)/2;
      add(child('well','panel',equipmentX,wellY,equipmentW,wellH,{appearance:{backgroundColor:s.wellColor,borderRadius:2,borderColor:s.borderColor,borderWidth:.5}}),1);
      if(c.flagAssetId) {
        const fx=-wellW/2+flagW/2;
        add(child('flag-well','panel',fx,wellY,flagW,wellH,{appearance:{backgroundColor:s.flagWellColor,borderRadius:2}}),2);
        add(child('flag','flag',fx,wellY,flagW-2,wellH-2,{assetId:c.flagAssetId,alt:c.label+' flag',appearance:{shadow:false}}),3);
      }
      add(child('equipment','icon',equipmentX,wellY,equipmentW-2,wellH-2,{assetId:c.equipmentAssetId,alt:c.label,appearance:{shadow:s.equipmentShadow??false}}),4);
    } else {
      add(child('well','panel',0,wellY,wellW,wellH,{appearance:{backgroundColor:s.wellColor,borderRadius:4}}),1);
      if(c.flagAssetId) add(child('flag','flag',-wellW/2+flagW/2+pad,wellY,flagW-pad*2,wellH-pad*2,{assetId:c.flagAssetId,alt:c.label+' flag'}),3);
      add(child('equipment','icon',flagW/2,wellY,wellW-flagW-pad*2,wellH-pad*2,{assetId:c.equipmentAssetId,alt:c.label}),4);
    }
    // 文字宽度留出左右内边距，避免中文长标签溢出卡片边缘
    const labelW = ref ? wellW : wellW;
    // 参考帧实测：文字高约 11px / 卡片高 65px ≈ 0.169；此前 0.30 大了一倍导致溢出
    const baseFont = s.fontSize ?? Math.round(Math.min(24, h*((compact||ship)?.215:ref?.169:.22)));
    // 参考版式：中文 4-6 字在 128px 卡内会顶满，按字数反推安全字号
    const fontFit = ref ? Math.max(8, Math.min(baseFont, (labelW-4) / (Array.from(c.label).length*1.02))) : baseFont;
    add(child('label','text',0,labelY,labelW,labelH,{text:c.label,appearance:{backgroundColor:'#00000000',borderWidth:0,color:s.color,fontSize:Math.round(fontFit),fontWeight:600}}),6);
    if(c.statusFlag) {
      const f=c.statusFlag,x=w/2-pad-flagWidth, poleW=Math.max(1.5,Math.min(2.5,h*.027)), poleH=flagH+7,
        flagY=-h/2-flagH/2+1, poleY=-h/2-poleH/2+5;
      add(child('status-pole','panel',x,poleY,poleW,poleH,{appearance:{backgroundColor:f.poleColor??'#3b3528',borderRadius:1}}),6,f);
      add(child('status-flag','panel',x+flagWidth/2,flagY,flagWidth,flagH,{alt:f.label??'Status flag',appearance:{backgroundColor:f.color,borderColor:f.borderColor??'#514b3c',borderWidth:1,borderRadius:1,shape:'flag'}}),7,f);
    }
    if(c.quantity) {
      const q=c.quantity, text=q.unit?String(q.value)+q.unit:'×'+q.value,
        font=Math.min(15,Math.max(10,quantityH*.64)), qw=Math.min(w*.60,Math.max(quantityH+4,Array.from(text).length*font*.78+9)),
        qfont=Math.max(8,Math.min(font,(qw-8)/(Array.from(text).length*.85)));
      add(child('quantity','text',-w/2+pad+qw/2,-h/2-quantityH/2+2,qw,quantityH,{text,appearance:{backgroundColor:q.backgroundColor??'#37342a',borderColor:s.borderColor,borderWidth:1,borderRadius:3,color:q.color??'#f7ead0',fontSize:qfont,fontWeight:700}}),8,q);
    }
    return list;
  });
}

// The desired map/projected anchor is immutable. Return visual offsets only.
// Fixed cards block avoid cards; if no legal placement exists, report unresolved.
export function placeUnitCards(candidates, viewport) {
  const result=new Map(), occupied=[];
  const rect=(c,dx=0,dy=0)=>({left:c.x+dx-c.width/2,right:c.x+dx+c.width/2,top:c.y+dy-c.height/2,bottom:c.y+dy+c.height/2});
  const inView=c=>c.x>=0&&c.y>=0&&c.x<=viewport.width&&c.y<=viewport.height;
  const fits=(r)=>r.left>=0&&r.top>=0&&r.right<=viewport.width&&r.bottom<=viewport.height;
  const overlaps=(a,b,g)=>a.left<b.right+g&&a.right>b.left-g&&a.top<b.bottom+g&&a.bottom>b.top-g;
  const set=(c,status,x=0,y=0,block=true)=>{result.set(c.id,{status,offsetX:x,offsetY:y});if(block)occupied.push({rect:rect(c,x,y),gap:c.gapPx});};
  for(const c of candidates) {
    if(!inView(c))set(c,'offscreen',0,0,false);
    else if(c.mode==='allow')set(c,'fixed');
  }
  const sorted=candidates.filter(c=>c.mode==='avoid'&&!result.has(c.id)).sort((a,b)=>b.priority-a.priority||compareId(a,b));
  for(const c of sorted) {
    const possible=[[0,0]], step=16, m=c.maxOffsetPx;
    for(let x=-Math.floor(m/step)*step;x<=m;x+=step) for(let y=-Math.floor(m/step)*step;y<=m;y+=step) {
      if((x||y)&&x*x+y*y<=m*m) possible.push([x,y]);
    }
    possible.sort((a,b)=>(a[0]**2+a[1]**2)-(b[0]**2+b[1]**2)||a[1]-b[1]||a[0]-b[0]);
    const best=possible.find(([x,y])=>{const r=rect(c,x,y);return fits(r)&&!occupied.some(b=>overlaps(r,b.rect,Math.max(c.gapPx,b.gap)));});
    if(best)set(c,best[0]||best[1]?'shifted':'clear',...best);
    else set(c,'unresolved');
  }
  return result;
}
