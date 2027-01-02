import type { Coordinate } from '../../types';
import { displayLabel, modes, type StudioMode, type StudioStop } from './studioModel';
type Ring = number[];
type Country = [string, Ring[][]];
type EarthTile={x:number;y:number;image:HTMLImageElement};
const renderedModes=['auto','camper','volo','traghetto'] as const;
type RenderedMode=typeof renderedModes[number];
export interface StudioMap { countries: Country[]; shapes: {path:Path2D; minX:number;maxX:number;minY:number;maxY:number}[]; earth?:HTMLImageElement|null; detail?:EarthTile[]; vehicles?:Partial<Record<RenderedMode,HTMLImageElement>> }
type Located = StudioStop & {coordinate: Coordinate};
type Point = {x:number;y:number};
const clamp = (n:number,min:number,max:number)=>Math.max(min,Math.min(max,n));
// NASA Blue Marble is equirectangular; use its actual georeferencing for every pin and route.
const geoY = (lat:number)=>-clamp(lat,-85,85);
export const unwrapLongitude = (lng:number,ref:number)=>lng+360*Math.round((ref-lng)/360);
function studioImage(path:string,signal:AbortSignal,timeout=5000):Promise<HTMLImageElement|null>{
  return new Promise(resolve=>{
    if(signal.aborted){resolve(null);return;}
    const image=new Image();let done=false;
    const finish=(value:HTMLImageElement|null)=>{if(done)return;done=true;clearTimeout(timer);signal.removeEventListener('abort',cancel);image.onload=null;image.onerror=null;resolve(value);};
    const cancel=()=>{image.src='';finish(null);};
    const timer=window.setTimeout(cancel,timeout);
    signal.addEventListener('abort',cancel,{once:true});
    image.onload=()=>finish(image.naturalWidth&&image.naturalHeight?image:null);
    image.onerror=()=>finish(null);
    image.src=(import.meta.env.BASE_URL||'/')+path;
  });
}
export async function loadStudioMap(signal:AbortSignal): Promise<StudioMap> {
  const [response,earth,sprites]=await Promise.all([fetch(import.meta.env.BASE_URL+'studio-world.json.gz',{signal}),studioImage('studio-earth/world.webp',signal),Promise.all(renderedModes.map(mode=>studioImage('studio-earth/vehicle-'+mode+'.webp',signal)))]);
  const vehicles:StudioMap['vehicles']={};renderedModes.forEach((mode,i)=>{if(sprites[i])vehicles[mode]=sprites[i]!});
  if(!response.ok) throw new Error('Mappa non disponibile. Riprova con una connessione.');
  const bytes=await response.arrayBuffer();
  const raw=new Uint8Array(bytes);
  const payload=raw[0]===31&&raw[1]===139
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
    : new TextDecoder().decode(bytes);
  const countries=JSON.parse(payload) as Country[];
  const shapes:StudioMap['shapes']=[];
  for(const [,polys] of countries) for(const rings of polys) {
    const path=new Path2D();
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    for(const ring of rings) {
      for(let i=0;i<ring.length;i+=2){
        const x=ring[i],y=geoY(ring[i+1]);
        minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
        if(i===0)path.moveTo(x,y);else path.lineTo(x,y);
      }
      path.closePath();
    }
    shapes.push({path,minX,maxX,minY,maxY});
  }
  return {countries,shapes,earth,vehicles};
}
/** Retain only the six most useful high-resolution sectors in memory. All
 * are static same-origin images and the coarse mosaic always covers the globe.
 * Near a tile boundary include the adjacent sector for seamless close-ups. */
export async function loadStudioDetails(map:StudioMap,rows:Located[],signal:AbortSignal):Promise<StudioMap>{
  if(!map.earth)return map;
  const scores=new Map<string,number>();
  for(const row of rows){
    for(const dx of [-5,0,5])for(const dy of [-5,0,5]){
      const x=Math.floor((((row.coordinate.lng+dx+180)%360+360)%360)/90);
      const y=clamp(Math.floor((90-row.coordinate.lat+dy)/45),0,3);
      const key=x+'-'+y;scores.set(key,(scores.get(key)||0)+(dx===0&&dy===0?row.named?5:3:1));
    }
  }
  const selected=[...scores].sort((a,b)=>b[1]-a[1]).slice(0,6).map(([key])=>key);
  const old=new Map((map.detail||[]).map(tile=>[tile.x+'-'+tile.y,tile]));
  const detail:EarthTile[]=[];
  // Bounded parallel decoding limits the peak memory on mobile Safari.
  for(let i=0;i<selected.length&&!signal.aborted;i+=2){
    const tiles=await Promise.all(selected.slice(i,i+2).map(async key=>{
      if(old.has(key))return old.get(key)!;
      const image=await studioImage('studio-earth/'+key+'.webp',signal,3000);
      if(!image)return null;
      const [x,y]=key.split('-').map(Number);return{x,y,image};
    }));
    for(const tile of tiles)if(tile)detail.push(tile);
  }
  return {...map,detail};
}
function inside(ring:Ring,p:Coordinate) {
  let yes=false;
  for(let i=0,j=ring.length-2;i<ring.length;j=i,i+=2){
    const x=ring[i],y=ring[i+1],xx=ring[j],yy=ring[j+1];
    if((y>p.lat)!==(yy>p.lat)&&p.lng<(xx-x)*(p.lat-y)/(yy-y)+x)yes=!yes;
  }return yes;
}
export function identifyCountry(map:StudioMap,p:Coordinate):string {
  for(const [name,polys] of map.countries) if(polys.some(r=>inside(r[0],p)&&!r.slice(1).some(h=>inside(h,p)))) return name;
  return '';
}
/** Existing public brand artwork, fetched only when a branded preview is made.
 * The wordmark fallback lets a local export work even if this asset is unavailable. */
export function loadStudioBrand(signal:AbortSignal):Promise<HTMLImageElement|null>{
  return new Promise(resolve=>{
    if(signal.aborted){resolve(null);return}
    const logo=new Image();
    let done=false;
    function finish(image:HTMLImageElement|null){if(done)return;done=true;clearTimeout(timer);signal.removeEventListener('abort',abort);logo.onload=null;logo.onerror=null;resolve(image)}
    const abort=()=>{logo.src='';finish(null)};
    const timer=window.setTimeout(abort,2500);
    logo.onload=()=>finish(logo.naturalWidth&&logo.naturalHeight?logo:null);
    logo.onerror=()=>finish(null);
    signal.addEventListener('abort',abort,{once:true});
    logo.src=(import.meta.env.BASE_URL||'/')+'images/brand/hounigo-logo-on-dark.png';
  })
}
export interface StudioBranding { enabled:boolean; logo?:HTMLImageElement|null }
export function createStudioTimeline(rows:Located[],map:StudioMap,short:boolean,branding:StudioBranding={enabled:true}) {
  const points:Point[]=[];
  for(const row of rows) points.push({x:unwrapLongitude(row.coordinate.lng,points.at(-1)?.x??row.coordinate.lng),y:geoY(row.coordinate.lat)});
  const labels=rows.map((r,i)=>displayLabel(r,rows.slice(0,i)));
  const countries=rows.map(r=>identifyCountry(map,r.coordinate));
  const steps=points.slice(1).map((b,i)=>{
    const a=points[i],dist=Math.hypot(b.x-a.x,b.y-a.y);
    // Do not magnify a regional satellite mosaic to street-map scale.
    const scale=clamp(210/Math.max(3,Math.abs(b.x-a.x),Math.abs(b.y-a.y)*.65),2.6,64);
    const moveDuration=dist<.012?180:clamp((short?400:650)+Math.log1p(dist)*150,250,1800);
    const holdDuration=labels[i+1]?(short?820:1050):0;
    return {duration:moveDuration+holdDuration,moveDuration,holdDuration,scale};
  });
  const hold=branding.enabled?1550:1100;
  const fixed=1100+hold+steps.reduce((s,p)=>s+p.holdDuration,0);
  const movement=steps.reduce((s,p)=>s+p.moveDuration,0);
  // A 91-point story should not take 90 seconds to preview. Preserve readable
  // arrival labels; very long trips may exceed the target rather than hide them.
  const budget=Math.max(steps.length*205,(short?57000:85000)-fixed);
  const factor=Math.min(1,budget/Math.max(1,movement));
  for(const step of steps){
    step.moveDuration=Math.max(180,step.moveDuration*factor);
    step.duration=step.moveDuration+step.holdDuration;
  }
  const duration=1100+steps.reduce((s,p)=>s+p.duration,0)+hold;
  let cursor=0;
  const motion=steps.map((step,i)=>{
    const start=cursor;cursor+=step.duration;
    const a=points[i],b=points[i+1];
    return {start,center:start+step.duration/2,logScale:Math.log(step.scale),bearing:Math.atan2(b.y-a.y,b.x-a.x),
      passIn:i>0&&!labels[i]&&rows[i].mode===rows[i+1].mode,
      passOut:i<steps.length-1&&!labels[i+1]&&rows[i+1].mode===rows[i+2].mode};
  });
  return {rows,points,labels,countries,steps,motion,duration,branding,hold};
}
export type Timeline=ReturnType<typeof createStudioTimeline>;
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
const ease=(t:number)=>t*t*(3-2*t);
const angleMix=(a:number,b:number,t:number)=>a+Math.atan2(Math.sin(b-a),Math.cos(b-a))*t;
/** Pure deterministic sampling: preview, seek and export use the same motion,
 * never a frame-count accumulator. Pass-through points retain speed; stops
 * decelerate. Zoom is continuously blended in logarithmic scale. */
export function sampleStudioMotion(timeline:Timeline,ms:number){
  const {points,steps,motion,duration}=timeline;
  const t=clamp(ms,0,duration),travel=Math.max(0,t-1100);
  let i=0;
  while(i<steps.length-1&&travel>=motion[i+1].start)i++;
  const seg=steps[i],m=motion[i],a=points[i],b=points[i+1];
  const elapsed=travel-m.start,u=clamp(elapsed/Math.max(120,seg.moveDuration),0,1);
  // Cubic Hermite with unit tangent at pass-through boundaries preserves
  // monotonic travel on the exact line, unlike easing to zero at every pin.
  const fraction=ease(u)+(m.passIn?u*(1-u)*(1-u):0)-(m.passOut?u*u*(1-u):0);
  const x=mix(a.x,b.x,fraction),y=mix(a.y,b.y,fraction);
  function logAt(time:number){
    if(time<=motion[0].center)return motion[0].logScale;
    for(let k=1;k<motion.length;k++)if(time<=motion[k].center){
      const prev=motion[k-1],next=motion[k];
      return mix(prev.logScale,next.logScale,ease(clamp((time-prev.center)/(next.center-prev.center),0,1)));
    }
    return motion[motion.length-1].logScale;
  }
  // Symmetric time-domain smoothing avoids a sharp scale jump on tiny legs.
  const scale=Math.exp((logAt(travel-500)+2*logAt(travel-250)+3*logAt(travel)+2*logAt(travel+250)+logAt(travel+500))/9);
  let heading=m.bearing;
  if(m.passIn&&u<.25)heading=angleMix(angleMix(motion[i-1].bearing,m.bearing,.5),m.bearing,ease(u/.25));
  if(m.passOut&&u>.75)heading=angleMix(m.bearing,angleMix(m.bearing,motion[i+1].bearing,.5),ease((u-.75)/.25));
  return {t,i,x,y,scale,heading,arrived:u>=1};
}
function text(ctx:CanvasRenderingContext2D,value:string,x:number,y:number,size:number,color:string,weight=600,maxWidth=310){
  ctx.fillStyle=color;ctx.font=weight+' '+size+'px system-ui, sans-serif';ctx.fillText(value,x,y,maxWidth);
}
function box(ctx:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,r:number,fill:string){
  ctx.fillStyle=fill;ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill();
}
function vehicle(ctx:CanvasRenderingContext2D,x:number,y:number,angle:number,mode:StudioMode){
  ctx.save();ctx.translate(x,y);ctx.rotate(angle);
  const gradient=(top:string,bottom:string)=>{const g=ctx.createLinearGradient(0,-8,0,8);g.addColorStop(0,top);g.addColorStop(.52,top);g.addColorStop(1,bottom);return g;};
  const shape=(d:string,fill:string|CanvasGradient,stroke?:string)=>{const p=new Path2D(d);ctx.fillStyle=fill;ctx.fill(p);if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=.6;ctx.stroke(p);}};
  ctx.fillStyle='#06131b70';ctx.beginPath();ctx.ellipse(0,3,mode==='volo'?17:13,8,0,0,Math.PI*2);ctx.fill();
  if(mode==='volo'){
    shape('M-16 -1.5 L-5 -2.6 -9 -12 -6 -13 3 -3 12 -2 Q17 0 12 2 L3 3 -6 13 -9 12 -5 2.6 -16 1.5 -19 6 -21 5 -19 0 -21 -5 -19 -6 Z',gradient('#ffffff','#aabcc6'),'#344e5f');
    shape('M6 -1.5 Q10 -2 12 0 Q10 2 6 1.5Z','#34596c');shape('M-6 -5.3 L-2 -4.1 -3 -2.8 -7 -3.2 Z','#849ba5');shape('M-7 3.2 L-3 2.8 -2 4.1 -6 5.3 Z','#849ba5');
  }else if(mode==='traghetto'){
    shape('M-13 -6 Q6 -7 15 0 Q6 7 -13 6 L-15 3 -15 -3 Z',gradient('#edf4f2','#a5b7c5'),'#3f5969');
    shape('M-10 -4.7 H5 L10 0 5 4.7 H-10 Z','#e0e5e1');
    shape('M-8 -3.5 H3 L6 0 3 3.5 H-8 Z',gradient('#48748b','#213c52'));
    box(ctx,-4,-1.7,6,3.4,1,'#e7ebea');box(ctx,-9,-1.1,2.4,2.2,0.6,'#ef8254');
  }else if(mode==='treno'||mode==='metro'){
    shape('M-15 -5.5 H10 Q15 -3 15 0 Q15 3 10 5.5 H-15Z',gradient('#f9f4e3','#a7b3b0'),'#263b44');
    box(ctx,-12,-3.9,19,7.8,1,'#465f71');box(ctx,8,-3.6,4,7.2,1.3,'#9cc1d1');
    for(let i=-10;i<6;i+=4){box(ctx,i,-3.5,2.8,2.5,.4,'#b2d8e6');box(ctx,i,1,2.8,2.5,.4,'#b2d8e6');}
  }else{
    const van=mode==='camper',len=van?31:24,w=van?14:12;
    for(const side of [-1,1])for(const front of [-1,1]){
      box(ctx,front*(len/2-5)-2,side*(w/2)-1.5,4,3.1,.9,'#171f25');
    }
    const color=van?'#f8f2de':mode==='taxi'?'#f0ca55':'#bdc9ce';
    shape(`M${-len/2} ${-w/2+2} Q${-len/2} ${-w/2} ${-len/2+3} ${-w/2} H${len/2-6} Q${len/2} ${-w/2+1} ${len/2} 0 Q${len/2} ${w/2-1} ${len/2-6} ${w/2} H${-len/2+3} Q${-len/2} ${w/2} ${-len/2} ${w/2-2} Z`,gradient(color,van?'#b7b6aa':'#596c77'),'#263d48');
    if(van){box(ctx,-12,-4.8,17,9.6,2,'#ede7d7');box(ctx,-12,-5.7,17,2,1,'#e49a42');box(ctx,-12,3.7,17,2,1,'#d68133');box(ctx,-8,-2.8,7.5,5.6,1,'#fff9eb');}
    else {shape('M-8 -3.8 H3 L6 0 3 3.8 H-8 L-10 0Z',gradient('#3b5968','#183442'));box(ctx,-7,-2.4,7,4.8,1.2,color);}
    shape(`M${len/2-8} -4 L${len/2-3} -2.7 L${len/2-2} 0 L${len/2-3} 2.7 L${len/2-8} 4 Z`,gradient('#6d9bb2','#263d49'));
    box(ctx,len/2-2.7,-3.7,1.7,1.5,.4,'#fff2bb');box(ctx,len/2-2.7,2.2,1.7,1.5,.4,'#fff2bb');box(ctx,-len/2+.5,-3.7,1.4,1.7,.3,'#d96a56');box(ctx,-len/2+.5,2,1.4,1.7,.3,'#d96a56');
  }
  ctx.restore();
}
function raster(ctx:CanvasRenderingContext2D,image:HTMLImageElement,x:number,y:number,w:number,h:number,left:number,top:number,right:number,bottom:number){
  const a=Math.max(x,left),b=Math.max(y,top),c=Math.min(x+w,right),d=Math.min(y+h,bottom);
  if(c<=a||d<=b)return;
  ctx.drawImage(image,(a-x)/w*image.naturalWidth,(b-y)/h*image.naturalHeight,(c-a)/w*image.naturalWidth,(d-b)/h*image.naturalHeight,a,b,c-a,d-b);
}
export function drawStudioFrame(canvas:HTMLCanvasElement,map:StudioMap,timeline:Timeline,ms:number){
  const context=canvas.getContext('2d'); if(!context)return;
  const ctx:CanvasRenderingContext2D=context;
  const {rows,points,labels,countries,duration,branding,hold}=timeline;
  const {t,i,x,y,scale,heading,arrived}=sampleStudioMotion(timeline,ms);
  const centerX=x,centerY=y,screen=(p:Point)=>({x:180+(p.x-centerX)*scale,y:330+(p.y-centerY)*scale});
  const sx=canvas.width/360,sy=canvas.height/640;
  ctx.setTransform(sx,0,0,sy,0,0);
  const ocean=ctx.createLinearGradient(0,0,360,640);ocean.addColorStop(0,'#1c4051');ocean.addColorStop(1,'#102637');ctx.fillStyle=ocean;ctx.fillRect(0,0,360,640);
  ctx.save();ctx.translate(180,330);ctx.scale(scale,scale);ctx.translate(-centerX,-centerY);
  const halfW=190/scale,halfH=335/scale;
  if(map.earth){
    ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='medium';
    const left=centerX-halfW,top=centerY-halfH,right=centerX+halfW,bottom=centerY+halfH;
    const wrap=Math.round(centerX/360);
    for(let k=wrap-1;k<=wrap+1;k++){
      raster(ctx,map.earth,-180+k*360,-90,360,180,left,top,right,bottom);
      if(scale>6){ctx.globalAlpha=ease(clamp((scale-6)/5,0,1));for(const tile of map.detail||[])raster(ctx,tile.image,-180+tile.x*90+k*360,-90+tile.y*45,90,45,left,top,right,bottom);ctx.globalAlpha=1;}
    }
  }else{
  ctx.fillStyle='#849f89';ctx.strokeStyle='#acc2a0';ctx.lineWidth=.55/scale;
  for(const shape of map.shapes){
    const wrap=360*Math.round((centerX-(shape.minX+shape.maxX)/2)/360);
    if(shape.maxX+wrap<centerX-halfW||shape.minX+wrap>centerX+halfW||shape.maxY<centerY-halfH||shape.minY>centerY+halfH)continue;
    ctx.save();ctx.translate(wrap,0);ctx.fill(shape.path,'evenodd');ctx.stroke(shape.path);ctx.restore();
  }}
  ctx.restore();
  ctx.lineJoin='round';ctx.lineCap='round';
  // Completed legs are quieter than the active segment, and air/sea legs
  // use their own dash pattern. The vehicle follows the same line exactly.
  for(let j=0;j<=i;j++){
    const a=screen(points[j]), b=screen(j===i?{x,y}:points[j+1]);
    const mode=rows[j+1].mode, active=j===i, waterOrAir=mode==='volo'||mode==='traghetto';
    if(Math.hypot(a.x-b.x,a.y-b.y)<.15)continue;
    ctx.save();
    ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);
    ctx.strokeStyle=active?'#101e32dd':'#101e3280';ctx.lineWidth=active?5:3.6;ctx.stroke();
    ctx.setLineDash(waterOrAir?(mode==='volo'?[7,4]:[2,4]):[]);
    ctx.strokeStyle=active?(waterOrAir?'#b6e8ff':'#ffcf82'):(waterOrAir?'#abd4e0c0':'#f0c58db0');
    ctx.lineWidth=active?2.7:1.8;ctx.stroke();ctx.restore();
  }
  // Distinct reached places only. Named nights get a readable pin, other
  // reached waypoints get a tiny checkpoint. Never display a premature name.
  const shown:Point[]=[];
  const lastReached=i+Number(arrived);
  const namedReached=points.slice(0,lastReached+1).filter((_,k)=>labels[k]||rows[k].id.startsWith('night:')).map(screen);
  for(let j=lastReached;j>=0;j--){
    const p=screen(points[j]);
    if(p.x<6||p.x>354||p.y<10||p.y>630)continue;
    // Keep a named overnight pin even if a nearby unlabeled checkpoint was reached.
    if(!labels[j]&&!rows[j].id.startsWith('night:')&&namedReached.some(q=>Math.hypot(q.x-p.x,q.y-p.y)<11))continue;
    if(shown.some(q=>Math.hypot(q.x-p.x,q.y-p.y)<11))continue;
    shown.push(p);
    if(labels[j]||rows[j].id.startsWith('night:')){
      // A persistent white waypoint, like the approved video. Its center is
      // the actual reached coordinate; it never floats away from the route.
      ctx.beginPath();ctx.arc(p.x,p.y,5,0,Math.PI*2);
      ctx.fillStyle='#fffaf0';ctx.fill();ctx.strokeStyle='#21313c';ctx.lineWidth=1.6;ctx.stroke();
      ctx.beginPath();ctx.arc(p.x,p.y,2,0,Math.PI*2);ctx.fillStyle='#e7aa55';ctx.fill();
    }else{
      ctx.beginPath();ctx.arc(p.x,p.y,2.4,0,Math.PI*2);ctx.fillStyle='#d7e6eb';ctx.fill();ctx.strokeStyle='#24404d';ctx.lineWidth=1;ctx.stroke();
    }
  }
  const starting=t<1100,active=starting?0:arrived?i+1:i;
  const mode=rows[i+1].mode;
  // The same angle-baked 3D vehicle sprites as the approved video reference,
  // compressed into tiny offline atlases. These are representative models, not
  // a claim to know the actual vehicle of another traveller.
  const key:RenderedMode|undefined=renderedModes.find(m=>m===mode);
  const sprite=key?map.vehicles?.[key]:undefined;
  if(starting||mode==='altro'||mode==='transfer'){
    // Unknown modality is an honest neutral location marker, not a fictional car.
    ctx.beginPath();ctx.arc(180,330,7,0,Math.PI*2);ctx.fillStyle='#132838bb';ctx.fill();ctx.strokeStyle='#ffcf80';ctx.lineWidth=2;ctx.stroke();
    ctx.beginPath();ctx.arc(180,330,2.4,0,Math.PI*2);ctx.fillStyle='#fff4d8';ctx.fill();
  }else if(sprite){
    const q=(Math.round((-heading-Math.PI/2)*180/Math.PI/5)%72+72)%72;
    const size=key==='camper'?70:key==='traghetto'?65:62;
    ctx.save();ctx.fillStyle='#08162160';ctx.beginPath();ctx.ellipse(180,334,size*.23,size*.12,heading,0,Math.PI*2);ctx.fill();
    ctx.drawImage(sprite,(q%12)*96,Math.floor(q/12)*96,96,96,180-size/2,330-size/2,size,size);ctx.restore();
  }else{
    ctx.save();ctx.translate(180,330);ctx.scale(.82,.82);vehicle(ctx,0,0,heading,mode);ctx.restore();
  }
  const label=starting?labels[0]:arrived?labels[i+1]:'';
  if(label){
    // Model 1.0: the arrival badge is above the vehicle, pinned to the
    // reached coordinate. Render it last so a 3D sprite can never hide it.
    // The thin stem points to the true route position; the white marker
    // remains there after the temporary destination name disappears.
    ctx.save();
    ctx.strokeStyle='#172633a0';ctx.lineWidth=3.2;
    ctx.beginPath();ctx.moveTo(180,306);ctx.lineTo(180,330);ctx.stroke();
    ctx.strokeStyle='#fffaf0';ctx.lineWidth=1.3;
    ctx.beginPath();ctx.moveTo(180,306);ctx.lineTo(180,330);ctx.stroke();
    ctx.beginPath();ctx.arc(180,330,3.8,0,Math.PI*2);
    ctx.fillStyle='#fffaf0';ctx.fill();ctx.strokeStyle='#24323c';ctx.lineWidth=1.25;ctx.stroke();
    ctx.font='bold 17px system-ui';const width=Math.min(322,ctx.measureText(label).width+26);
    ctx.shadowColor='#08162180';ctx.shadowBlur=6;ctx.shadowOffsetY=3;
    box(ctx,180-width/2,269,width,31,9,'#fffaf0');
    ctx.beginPath();ctx.moveTo(174,299);ctx.lineTo(180,307);ctx.lineTo(186,299);ctx.closePath();ctx.fill();
    ctx.shadowColor='transparent';
    text(ctx,label,180-width/2+13,290,17,'#162939',700,width-26);
    ctx.restore();
  }
  // Keep the logo inside the vertical Story safe area rather than flush to the edge.
  // The artwork has a transparent canvas; use its actual visible bounds.
  const head=ctx.createLinearGradient(0,0,0,176);head.addColorStop(0,'#122839ed');head.addColorStop(.5,'#122839df');head.addColorStop(1,'#12283900');ctx.fillStyle=head;ctx.fillRect(0,0,360,176);
  if(branding.enabled){
    if(branding.logo){
      const im=branding.logo;
      ctx.drawImage(im,im.naturalWidth*78/1024,im.naturalHeight*60/342,im.naturalWidth*875/1024,im.naturalHeight*232/342,24,68,137,137*232/875);
    }else text(ctx,'hounigo',24,96,29,'#fff9ee',800);

  }
  const country=countries.slice(0,active+1).reverse().find(Boolean)||'';
  if(country)text(ctx,country,24,branding.enabled?138:101,30,'#fff9ee',750);
  const foot=ctx.createLinearGradient(0,490,0,640);foot.addColorStop(0,'#12283900');foot.addColorStop(1,'#12283999');ctx.fillStyle=foot;ctx.fillRect(0,490,360,150);
  box(ctx,22,555,316,28,12,'#102737eb');
  const [,month,day]=rows[active].date.split('-');
  const dateLabel=Number(day)+' '+(['GEN','FEB','MAR','APR','MAG','GIU','LUG','AGO','SET','OTT','NOV','DIC'][Number(month)-1]||'');
  text(ctx,dateLabel,32,573,11,'#fff7e6',700);
  ctx.textAlign='right';text(ctx,starting?'PARTENZA':modes[mode].toUpperCase(),328,573,11,'#ffbc64',800,160);ctx.textAlign='left';
  box(ctx,22,590,316,2.4,1.2,'#ffffff80');box(ctx,22,590,316*t/duration,2.4,1.2,'#ffbc64');
  if(t>duration-hold+80){
    const top=branding.enabled?443:477;
    box(ctx,18,top,324,branding.enabled?83:45,12,'#162939ed');
    if(branding.enabled){
      text(ctx,'Crea il tuo viaggio',30,top+26,20,'#fff7e6',800);
      text(ctx,'con HouniGo',30,top+47,14,'#fac98c',700);
    }
    // Map/data attribution remains in the unbranded export.
    text(ctx,map.earth?'NASA Earth Observatory · Natural Earth':'Natural Earth · Percorso indicativo',30,top+(branding.enabled?64:19),10,'#e2e8de',500);
    text(ctx,'Percorso indicativo · GeoNames · OurAirports · © OpenStreetMap',30,top+(branding.enabled?76:34),9,'#cbd5dc',500);
  }
}
