import {useEffect, type RefObject} from 'react';

/** A single decorative layer, never the text or the scrolling container.
 * The resting crop remains exactly as the traveller selected it. */
export function useCoverParallax(ref:RefObject<HTMLDivElement|null>,hasPhoto:boolean) {
  useEffect(()=>{
    const cover=ref.current;
    if(!cover||!hasPhoto||typeof IntersectionObserver==='undefined'||typeof window.matchMedia!=='function')return;
    const media=window.matchMedia('(prefers-reduced-motion: reduce)');
    const pane=cover.closest<HTMLElement>('[data-main-scroll-container][data-view-mode="desktop"]');
    const scrollTarget=pane||window;
    let visible=false, listening=false, frame=0, height=cover.clientHeight;
    let previous=-1;
    const reset=()=>{
      previous=-1;
      cover.removeAttribute('data-cover-parallax-active');
      cover.style.removeProperty('--hounigo-cover-shift');
      cover.style.removeProperty('--hounigo-cover-scale');
    };
    const update=()=>{
      frame=0;
      if(!visible||media.matches||document.hidden){reset();return;}
      const offset=Math.min(6,Math.max(0,(pane?.scrollTop??window.scrollY)*.10));
      if(offset===previous)return;
      previous=offset;
      if(offset<.1){reset();return;}
      cover.style.setProperty('--hounigo-cover-shift',offset.toFixed(2)+'px');
      // Keep the decorative layer large enough to cover the exposed edge.
      cover.style.setProperty('--hounigo-cover-scale',String(1+2.2*offset/Math.max(48,height)));
      cover.setAttribute('data-cover-parallax-active','true');
    };
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(update);};
    const reconcile=()=>{
      const next=visible&&!media.matches&&!document.hidden;
      if(next&&!listening){scrollTarget.addEventListener('scroll',schedule,{passive:true});listening=true;}
      if(!next){if(listening)scrollTarget.removeEventListener('scroll',schedule);listening=false;cancelAnimationFrame(frame);frame=0;reset();}
      else schedule();
    };
    const observer=new IntersectionObserver(entries=>{visible=!!entries[0]?.isIntersecting;reconcile();},{root:pane});
    observer.observe(cover);
    const resize=typeof ResizeObserver==='undefined'?null:new ResizeObserver(()=>{height=cover.clientHeight;previous=-1;if(listening)schedule();});
    resize?.observe(cover);
    media.addEventListener?.('change',reconcile);
    document.addEventListener('visibilitychange',reconcile);
    return ()=>{
      observer.disconnect();resize?.disconnect();cancelAnimationFrame(frame);
      if(listening)scrollTarget.removeEventListener('scroll',schedule);
      media.removeEventListener?.('change',reconcile);
      document.removeEventListener('visibilitychange',reconcile);reset();
    };
  },[ref,hasPhoto]);
}
