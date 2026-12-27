// Declarative unit-card expansion and deterministic screen-space collision layout.
// No asset selection or geographic movement is performed by this component.
const CARD_THEMES = {
  dark: { backgroundColor:'#263633', borderColor:'#baa477', wellColor:'#e2d9bd', color:'#fff4db' },
  warm: { backgroundColor:'#eee3cb', borderColor:'#8d7550', wellColor:'#faf5e9', color:'#283832' }
};
const plainCard = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const cardCheck = (ok, message) => { if (!ok) throw new Error('unitCard: ' + message); };
const cardRange = (v,min,max) => Number.isFinite(v) && v>=min && v<=max;
const cardColor = v => typeof v==='string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v);
const cardKeys = (v,keys) => plainCard(v) && Object.keys(v).every(k=>keys.includes(k));
const compareId = (a,b) => a.id<b.id?-1:a.id>b.id?1:0;

export function validateCardLayout(v) {
  return cardKeys(v,['mode','priority','maxOffsetPx','gapPx']) &&
    ['allow','avoid'].includes(v.mode) && Number.isInteger(v.priority) && cardRange(v.priority,-10000,10000) &&
    cardRange(v.maxOffsetPx,0,320) && cardRange(v.gapPx,0,32);
}

export function validateAppearance(v) {
  if (!cardKeys(v,['backgroundColor','borderColor','borderWidth','borderRadius','color','fontSize','fontWeight','shadow'])) return false;
  return Object.entries(v).every(([k,n]) => k.endsWith('Color') || k==='color' ? cardColor(n):
    k==='borderWidth'?cardRange(n,0,8):k==='borderRadius'?cardRange(n,0,40):
    k==='fontSize'?cardRange(n,8,72):k==='fontWeight'?[400,500,600,700].includes(n):typeof n==='boolean');
}

// Child IDs and order are stable; all geometry is authored in CSS pixels.
export function expandUnitCards(cards) {
  cardCheck(Array.isArray(cards)&&cards.length<=100,'unitCards 必须为最多100项的数组');
  const known=new Set();
  const parsed=cards.map((c,i)=>{
    cardCheck(cardKeys(c,['id','startMs','endMs','transform','equipmentAssetId','flagAssetId','label','theme','style','layout','zIndex']),'未知字段或无效对象');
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
    const theme=c.theme===undefined?'dark':c.theme;
    cardCheck(Object.hasOwn(CARD_THEMES,theme),'未知主题：'+c.id);
    const s=c.style===undefined?{}:c.style;
    cardCheck(cardKeys(s,['backgroundColor','borderColor','wellColor','color','fontSize','borderRadius'])&&Object.entries(s).every(([k,v])=>
      k==='fontSize'?cardRange(v,10,36):k==='borderRadius'?cardRange(v,0,20):cardColor(v)),'样式无效：'+c.id);
    const layout=c.layout===undefined?{}:c.layout;
    cardCheck(plainCard(layout),'layout 无效：'+c.id);
    const l={mode:'allow',priority:0,maxOffsetPx:192,gapPx:8,...layout};
    cardCheck(validateCardLayout(l),'layout 无效：'+c.id);
    const z=c.zIndex===undefined?i:c.zIndex;
    cardCheck(Number.isInteger(z)&&cardRange(z,-10000,10000),'zIndex 无效：'+c.id);
    return {...c,zIndex:z,style:{...CARD_THEMES[theme],...s},layout:l};
  }).sort((a,b)=>a.zIndex-b.zIndex||compareId(a,b));
  return parsed.flatMap((c,i)=>{
    const {width:w,height:h}=c.transform.size,s=c.style, pad=Math.min(6,h*.08), labelH=h*.30,
      wellH=h-labelH-pad*3, flagW=c.flagAssetId?w*.26:0, wellW=w-pad*2,
      wellY=-h/2+pad+wellH/2, labelY=h/2-pad-labelH/2;
    const list=[];
    const root={id:c.id,type:'panel',transform:{...c.transform,anchor:'center'},
      appearance:{backgroundColor:s.backgroundColor,borderColor:s.borderColor,borderWidth:2,borderRadius:s.borderRadius??8,shadow:true},
      cardLayout:c.layout};
    const add=(o,slot)=>list.push({startMs:c.startMs,endMs:c.endMs,object:{...o,
      composition:{layer:'unit-cards',zIndex:i*8+slot,groupId:c.id,...(slot?{parentId:c.id,inheritOpacity:true}:{})}}});
    const child=(suffix,type,x,y,width,height,extra)=>({id:c.id+'.'+suffix,type,
      transform:{coordinateSpace:'parent-local',position:{x,y},anchor:'center',size:{width,height}},...extra});
    add(root,0);
    add(child('well','panel',0,wellY,wellW,wellH,{appearance:{backgroundColor:s.wellColor,borderRadius:4}}),1);
    if(c.flagAssetId) add(child('flag','flag',-wellW/2+flagW/2+pad,wellY,flagW-pad*2,wellH-pad*2,{assetId:c.flagAssetId,alt:c.label+' flag'}),2);
    add(child('equipment','icon',flagW/2,wellY,wellW-flagW-pad*2,wellH-pad*2,{assetId:c.equipmentAssetId,alt:c.label}),3);
    add(child('label','text',0,labelY,wellW,labelH,{text:c.label,appearance:{backgroundColor:'#00000000',borderWidth:0,color:s.color,fontSize:s.fontSize??Math.round(Math.min(24,h*.22)),fontWeight:600}}),4);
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
