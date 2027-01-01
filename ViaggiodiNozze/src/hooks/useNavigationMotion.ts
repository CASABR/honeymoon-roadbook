import { useLayoutEffect, useRef, type RefObject } from 'react';

/** A single accent glides between already-rendered buttons. Only the accent
 * is transformed: the dock, button hitboxes and viewport anchors stay put. */
export function useSlidingMenuIndicator(scope: string, selected: string) {
  const container = useRef<HTMLElement>(null);
  const indicator = useRef<HTMLSpanElement>(null);
  const previous = useRef<{ scope: string; selected: string; rect: string } | null>(null);
  useLayoutEffect(() => {
    const host = container.current, pill = indicator.current;
    if (!host || !pill) return;
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const button = host.querySelector<HTMLElement>('[data-menu-selected="true"]');
    if (!button) { host.removeAttribute('data-menu-indicator-ready'); previous.current = null; return; }
    const measure = (animate: boolean) => {
      const x=button.offsetLeft, y=button.offsetTop, w=button.offsetWidth, h=button.offsetHeight;
      if (!w || !h || !host.offsetWidth) {
        host.removeAttribute('data-menu-indicator-ready'); previous.current=null; return;
      }
      const rect=[x,y,w,h].join(',');
      const old=previous.current;
      const changed=old?.scope===scope && old.selected!==selected;
      if (old?.scope===scope && old.selected===selected && old.rect===rect) return;
      host.dataset.menuGlide=String(animate && Boolean(changed) && !preference.matches);
      pill.style.setProperty('--pill-x',x+'px');
      pill.style.setProperty('--pill-y',y+'px');
      pill.style.setProperty('--pill-w',w+'px');
      pill.style.setProperty('--pill-h',h+'px');
      host.dataset.menuIndicatorReady='true';
      previous.current={scope,selected,rect};
    };
    measure(true);
    const resize=()=>measure(false);
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(resize);
    observer?.observe(host);observer?.observe(button);
    window.addEventListener('resize',resize,{passive:true});
    const reduce=()=>{ if(preference.matches)host.dataset.menuGlide='false'; };
    preference.addEventListener?.('change',reduce);
    return ()=>{observer?.disconnect();window.removeEventListener('resize',resize);preference.removeEventListener?.('change',reduce)};
  },[scope,selected]);
  return {container,indicator};
}

/** An entering view fades in immediately; no exit overlay, timeout, layout
 * transform or remount. A heading can move 4px without affecting fixed sheets.
 * On login/trip changes there is no transition between private workspaces. */
export function useSectionReveal(ref: RefObject<HTMLElement | null>, section: string, scope: string) {
  const previous=useRef<{section:string;scope:string}|null>(null);
  useLayoutEffect(()=>{
    const old=previous.current;previous.current={section,scope};
    const host=ref.current;
    if(!host||!old||old.scope!==scope||old.section===section||typeof host.animate!=='function')return;
    const preference=window.matchMedia('(prefers-reduced-motion: reduce)');
    if(preference.matches||document.querySelector('[role="dialog"][aria-modal="true"]'))return;
    // LIVE uses display:contents on desktop. Animate its real, visible
    // children without inserting a wrapper or modifying its scroll panel.
    const targets=getComputedStyle(host).display==='contents'
      ?Array.from(host.children).filter((el):el is HTMLElement=>el instanceof HTMLElement&&el.getClientRects().length>0&&getComputedStyle(el).position!=='fixed').slice(0,4)
      :[host];
    if(!targets.length)return;
    const options={duration:190,easing:'cubic-bezier(.2,.75,.2,1)',fill:'none' as const};
    const animations=targets.map(el=>el.animate([{opacity:.78},{opacity:1}],options));
    const heading=targets.map(el=>el.querySelector<HTMLElement>('h1,h2')).find(el=>el&&el.getClientRects().length>0);
    if(heading&&!heading.querySelector('button,select,input,[role="dialog"]')){
      animations.push(heading.animate([{transform:'translateX(4px)'},{transform:'translateX(0px)'}],options));
    }
    host.dataset.navReveal='running';
    let cancelled=false;
    const finish=()=>{if(!cancelled)delete host.dataset.navReveal};
    void Promise.allSettled(animations.map(a=>a.finished)).then(finish);
    const cancel=()=>{finish();cancelled=true;animations.forEach(a=>a.cancel())};
    const reduce=()=>{if(preference.matches)cancel()};
    host.addEventListener('pointerdown',cancel,{once:true,passive:true});
    host.addEventListener('focusin',cancel,{once:true});
    preference.addEventListener?.('change',reduce);
    return ()=>{host.removeEventListener('pointerdown',cancel);host.removeEventListener('focusin',cancel);preference.removeEventListener?.('change',reduce);cancel()};
  },[ref,section,scope]);
}
