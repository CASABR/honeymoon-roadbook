import type { Coordinate } from '../../types';
import { displayLabel, modes, type StudioMode, type StudioStop } from './studioModel';
type Ring = number[];
type Country = [string, Ring[][]];
export interface StudioMap { countries: Country[]; shapes: {path:Path2D; minX:number;maxX:number;minY:number;maxY:number}[] }
type Located = StudioStop & {coordinate: Coordinate};
type Point = {x:number;y:number};
const clamp = (n:number,min:number,max:number)=>Math.max(min,Math.min(max,n));
const mercator = (lat:number)=>-180/Math.PI*Math.log(Math.tan(Math.PI/4+clamp(lat,-85,85)*Math.PI/360));
export const unwrapLongitude = (lng:number,ref:number)=>lng+360*Math.round((ref-lng)/360);
export async function loadStudioMap(signal:AbortSignal): Promise<StudioMap> {
  const response=await fetch(import.meta.env.BASE_URL+'studio-world.json.gz',{signal});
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
        const x=ring[i],y=mercator(ring[i+1]);
        minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
        if(i===0)path.moveTo(x,y);else path.lineTo(x,y);
      }
      path.closePath();
    }
    shapes.push({path,minX,maxX,minY,maxY});
  }
  return {countries,shapes};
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
  for(const row of rows) points.push({x:unwrapLongitude(row.coordinate.lng,points.at(-1)?.x??row.coordinate.lng),y:mercator(row.coordinate.lat)});
  const labels=rows.map((r,i)=>displayLabel(r,rows.slice(0,i)));
  const countries=rows.map(r=>identifyCountry(map,r.coordinate));
  const steps=points.slice(1).map((b,i)=>{
    const a=points[i],dist=Math.hypot(b.x-a.x,b.y-a.y);
    const scale=clamp(245/Math.max(.38,Math.abs(b.x-a.x),Math.abs(b.y-a.y)*.65),3,420);
    return {duration:clamp((short?700:1050)+Math.log1p(dist)*160,650,2100)+(labels[i+1]?(short?380:650):100),scale};
  });
  const sum=steps.reduce((s,p)=>s+p.duration,0);
  const factor=Math.min(1,(short?88000:118000)/sum);
  for(const step of steps)step.duration=Math.max(500,step.duration*factor);
  const hold=branding.enabled?1550:1100;
  const duration=1100+steps.reduce((s,p)=>s+p.duration,0)+hold;
  return {rows,points,labels,countries,steps,duration,branding,hold};
}
export type Timeline=ReturnType<typeof createStudioTimeline>;
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
const ease=(t:number)=>t*t*(3-2*t);
function text(ctx:CanvasRenderingContext2D,value:string,x:number,y:number,size:number,color:string,weight=600,maxWidth=310){
  ctx.fillStyle=color;ctx.font=weight+' '+size+'px system-ui, sans-serif';ctx.fillText(value,x,y,maxWidth);
}
function box(ctx:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,r:number,fill:string){
  ctx.fillStyle=fill;ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill();
}
function vehicle(ctx:CanvasRenderingContext2D,x:number,y:number,angle:number,mode:StudioMode){
  ctx.save();ctx.translate(x,y);ctx.rotate(angle);ctx.shadowColor='#17203366';ctx.shadowBlur=5;ctx.shadowOffsetY=3;
  const polygon=(pts:number[][],color:string)=>{ctx.beginPath();ctx.moveTo(pts[0][0],pts[0][1]);pts.slice(1).forEach(p=>ctx.lineTo(p[0],p[1]));ctx.closePath();ctx.fillStyle=color;ctx.fill()};
  if(mode==='volo'){
    polygon([[-15,-2],[-2,-3],[-8,-14],[-4,-14],[5,-3],[13,-2],[17,0],[13,2],[5,3],[-4,14],[-8,14],[-2,3],[-15,2],[-17,7],[-19,7],[-18,0],[-19,-7],[-17,-7]],'#f7fafc');
    ctx.shadowBlur=0;box(ctx,8,-1.7,4,3.4,1,'#335973');
  }else if(mode==='traghetto'){
    polygon([[-15,-7],[6,-7],[15,0],[6,7],[-15,7]],'#f7fafc');ctx.shadowBlur=0;box(ctx,-9,-5,15,10,2,'#345e76');box(ctx,-5,-3,8,6,1,'#d7e5df');
  }else{
    const van=mode==='camper', train=mode==='treno'||mode==='metro', len=van||train?31:22;
    box(ctx,-len/2,-7,len,14,4,van?'#f7f5eb':train?'#f1e7a5':'#e7ebee');
    ctx.shadowBlur=0;ctx.shadowOffsetY=0;
    for(const k of [-1,1]){box(ctx,-len/2+3,k*7-1.6,5,3.2,1,'#29323a');box(ctx,len/2-8,k*7-1.6,5,3.2,1,'#29323a')}
    box(ctx,len/2-9,-5,5,10,2,'#47677c');box(ctx,-len/2+3,-5,Math.max(4,len-16),10,2,van?'#e7a24f':'#9cb9be');
    if(van){box(ctx,-len/2+4,-3,10,6,2,'#f9f4e3')}
  }
  ctx.restore();
}
export function drawStudioFrame(canvas:HTMLCanvasElement,map:StudioMap,timeline:Timeline,ms:number){
  const context=canvas.getContext('2d'); if(!context)return;
  const ctx:CanvasRenderingContext2D=context;
  const {rows,points,steps,labels,countries,duration,branding,hold}=timeline;
  const t=clamp(ms,0,duration);let i=0,elapsed=Math.max(0,t-1100);
  while(i<steps.length-1 && elapsed>=steps[i].duration){elapsed-=steps[i].duration;i++}
  const seg=steps[i],a=points[i],b=points[i+1],moving=clamp(elapsed/Math.max(180,seg.duration-(labels[i+1]?Math.min(400,seg.duration*.4):100)),0,1);
  const fraction=ease(moving),arrived=moving>=1;
  const x=mix(a.x,b.x,fraction),y=mix(a.y,b.y,fraction);
  const prevScale=steps[Math.max(0,i-1)].scale;
  const scale=mix(prevScale,seg.scale,ease(clamp(elapsed/Math.min(450,seg.duration*.35),0,1)));
  const centerX=x,centerY=y,screen=(p:Point)=>({x:180+(p.x-centerX)*scale,y:330+(p.y-centerY)*scale});
  const sx=canvas.width/360,sy=canvas.height/640;
  ctx.setTransform(sx,0,0,sy,0,0);
  const ocean=ctx.createLinearGradient(0,0,360,640);ocean.addColorStop(0,'#1c4051');ocean.addColorStop(1,'#102637');ctx.fillStyle=ocean;ctx.fillRect(0,0,360,640);
  ctx.save();ctx.translate(180,330);ctx.scale(scale,scale);ctx.translate(-centerX,-centerY);
  const halfW=190/scale,halfH=335/scale;
  ctx.fillStyle='#849f89';ctx.strokeStyle='#acc2a0';ctx.lineWidth=.55/scale;
  for(const shape of map.shapes){
    const wrap=360*Math.round((centerX-(shape.minX+shape.maxX)/2)/360);
    if(shape.maxX+wrap<centerX-halfW||shape.minX+wrap>centerX+halfW||shape.maxY<centerY-halfH||shape.minY>centerY+halfH)continue;
    ctx.save();ctx.translate(wrap,0);ctx.fill(shape.path,'evenodd');ctx.stroke(shape.path);ctx.restore();
  }
  ctx.restore();
  ctx.lineJoin='round';ctx.lineCap='round';
  // Retain every completed segment and follow exactly the same indicative line as the vehicle.
  function routeLine(end:Point,color:string,width:number){
    ctx.beginPath();points.slice(0,i+1).forEach((p,index)=>{const s=screen(p);if(index===0)ctx.moveTo(s.x,s.y);else ctx.lineTo(s.x,s.y)});
    const s=screen(end);ctx.lineTo(s.x,s.y);ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();
  }
  routeLine({x,y},'#203b43b0',5);routeLine({x,y},'#ffbc64',2.4);
  for(let j=0;j<=i+Number(arrived);j++)if(labels[j]){
    const p=screen(points[j]);ctx.beginPath();ctx.arc(p.x,p.y,3.3,0,Math.PI*2);ctx.fillStyle='#fff0cc';ctx.fill();ctx.strokeStyle='#8c5c37';ctx.lineWidth=1.2;ctx.stroke();
  }
  const starting=t<1100,active=starting?0:arrived?i+1:i;
  const mode=rows[i+1].mode;
  vehicle(ctx,180,330,Math.atan2(b.y-a.y,b.x-a.x),mode);
  const label=starting?labels[0]:arrived?labels[i+1]:'';
  if(label){
    ctx.font='bold 17px system-ui';const width=Math.min(322,ctx.measureText(label).width+30);
    box(ctx,180-width/2,360,width,39,12,'#fffaf0');
    text(ctx,label,180-width/2+15,385,17,'#162939',700,width-30);
  }
  // Keep the logo inside the vertical Story safe area rather than flush to the edge.
  // The artwork has a transparent canvas; use its actual visible bounds.
  const head=ctx.createLinearGradient(0,0,0,176);head.addColorStop(0,'#122839ed');head.addColorStop(.5,'#122839df');head.addColorStop(1,'#12283900');ctx.fillStyle=head;ctx.fillRect(0,0,360,176);
  if(branding.enabled){
    if(branding.logo){
      const im=branding.logo;
      ctx.drawImage(im,im.naturalWidth*78/1024,im.naturalHeight*60/342,im.naturalWidth*875/1024,im.naturalHeight*232/342,24,68,137,137*232/875);
    }else text(ctx,'hounigo',24,96,29,'#fff9ee',800);
    text(ctx,'STUDIO',178,94,11,'#fac98c',750,98);
  }
  const country=countries[active]||'';
  if(country)text(ctx,country,24,branding.enabled?138:101,30,'#fff9ee',750);
  const foot=ctx.createLinearGradient(0,525,0,640);foot.addColorStop(0,'#12283900');foot.addColorStop(1,'#122839f5');ctx.fillStyle=foot;ctx.fillRect(0,525,360,115);
  text(ctx,rows[active].date.split('-').reverse().join(' · '),24,573,13,'#fff7e6');
  text(ctx,modes[mode],24,597,13,'#e2e8de');
  box(ctx,24,611,312,4,2,'#ffffff33');box(ctx,24,611,312*t/duration,4,2,'#ffbc64');
  if(t>duration-hold+80){
    const top=branding.enabled?443:477;
    box(ctx,18,top,324,branding.enabled?83:45,12,'#162939ed');
    if(branding.enabled){
      text(ctx,'Crea il tuo viaggio',30,top+26,20,'#fff7e6',800);
      text(ctx,'con HouniGo',30,top+47,14,'#fac98c',700);
    }
    // Map/data attribution remains in the unbranded export.
    text(ctx,'Natural Earth · Percorso indicativo',30,top+(branding.enabled?64:19),10,'#e2e8de',500);
    text(ctx,'GeoNames · OurAirports · © OpenStreetMap',30,top+(branding.enabled?76:34),9,'#cbd5dc',500);
  }
}
