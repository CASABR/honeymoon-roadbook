import { drawStudioFrame, type StudioMap, type Timeline } from './studioRenderer';
export function supportedStudioMime():string|null {
  if(typeof MediaRecorder==='undefined'||typeof HTMLCanvasElement==='undefined'||!HTMLCanvasElement.prototype.captureStream)return null;
  return ['video/mp4;codecs=avc1.420028','video/mp4','video/webm;codecs=vp8','video/webm'].find(t=>MediaRecorder.isTypeSupported(t))||null;
}
export function exportStudio(map:StudioMap,timeline:Timeline,width:720|1080,onProgress:(value:number)=>void,signal:AbortSignal):Promise<Blob>{
  return new Promise((resolve,reject)=>{
    const mime=supportedStudioMime();
    if(!mime||signal.aborted){reject(new Error('Esportazione non supportata o annullata.'));return}
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=width*16/9;
    drawStudioFrame(canvas,map,timeline,0);
    let stream:MediaStream|undefined,recorder:MediaRecorder|undefined,raf=0,timer=0,done=false;
    const chunks:Blob[]=[];
    const cleanup=()=>{cancelAnimationFrame(raf);clearTimeout(timer);stream?.getTracks().forEach(t=>t.stop());signal.removeEventListener('abort',cancel);document.removeEventListener('visibilitychange',hidden);canvas.width=0;canvas.height=0;};
    const fail=(message:string)=>{if(done)return;done=true;try{if(recorder?.state!=='inactive')recorder?.stop()}catch{}cleanup();reject(new Error(message))};
    const cancel=()=>fail('Esportazione annullata.');
    const hidden=()=>{if(document.hidden)fail('Esportazione interrotta: lascia Studio aperto e riprova.')};
    try{
      stream=canvas.captureStream(30);
      recorder=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:width===720?1_800_000:3_500_000});
      const active=recorder;
      active.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
      active.onerror=()=>fail('Il dispositivo non è riuscito a codificare il video.');
      active.onstop=()=>{if(done)return;done=true;const blob=new Blob(chunks,{type:active.mimeType||mime});cleanup();if(!blob.size)reject(new Error('Video vuoto. Riprova con 720p.'));else resolve(blob)};
      signal.addEventListener('abort',cancel,{once:true});document.addEventListener('visibilitychange',hidden);
      active.start(1000);
      // Absolute frame indices avoid the old 24fps threshold drifting down
      // to ~20fps on a 60Hz display. Throttle React progress separately.
      const begin=performance.now();let lastFrame=-1,lastProgress=-250;
      const frame=(now:number)=>{if(done)return;const t=Math.min(timeline.duration,now-begin),index=Math.floor(t*30/1000);
        if(index>lastFrame||t===timeline.duration){drawStudioFrame(canvas,map,timeline,t===timeline.duration?t:index*1000/30);lastFrame=index;}
        if(t-lastProgress>=250||t===timeline.duration){onProgress(t/timeline.duration);lastProgress=t;}
        if(t<timeline.duration)raf=requestAnimationFrame(frame);else if(active.state!=='inactive')active.stop()};

      raf=requestAnimationFrame(frame);
      timer=window.setTimeout(()=>fail('Esportazione troppo lenta. Riprova con 720p.'),timeline.duration+8000);
    }catch{fail('Questo formato non può essere esportato sul dispositivo.')}
  });
}
