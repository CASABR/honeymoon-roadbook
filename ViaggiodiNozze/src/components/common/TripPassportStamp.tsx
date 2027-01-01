import {useEffect,useRef} from 'react';

// Original, optically simplified linework. Each stamp has a distinct route
// silhouette so the levels remain distinguishable without relying on colour.
const stamps = {
  0: {paper:'#f8e9cf',ink:'#88431f',rim:'M12 9 51 7 55 54 11 56 8 13Z',route:'M17 44h12V20h15v22l-15 2m4-13h2'},
  15: {paper:'#e0f0d8',ink:'#305549',rim:'M32 6 55 19v27L32 58 9 45V19Z',route:'M17 42c8 2 7-14 15-14 5 0 4 9 10 8l5-3m-6-3 6 3-2 6M22 21l5 4m15-7-7 5'},
  40: {paper:'#e4eefb',ink:'#284871',rim:'M10 15 36 7l19 11-2 33-27 6-17-10Z',route:'M17 43 23 25l12-5 12 6-4 17-11 5-15-5Zm6-18 5 15 7-20m-7 20 15 3'},
  80: {paper:'#f4dce6',ink:'#802d52',rim:'M9 10 50 8l6 12-4 34-40 2-5-13Z',route:'M16 45h11c13 0 18-11 16-22m-5 4 5-7 6 6M27 45c5-14-10-10-9-23m-4 5 4-6 5 5'},
  150: {paper:'#fce7a6',ink:'#64431d',rim:'M32 6 51 12l6 18-5 20-20 8-20-8-5-20 6-18Z',route:'M17 44c0-16 13-22 19-17s-5 13-7 5 12-16 18-11m-7 1 7-1 1 7'},
} as const;
export type RankThreshold = keyof typeof stamps;

export default function TripPassportStamp({threshold,className,reveal=false}:{threshold:RankThreshold;className?:string;reveal?:boolean}) {
  const stamp=stamps[threshold];
  const art=useRef<SVGSVGElement>(null);
  useEffect(()=>{
    if(!reveal || !art.current?.animate) return;
    const preference=window.matchMedia('(prefers-reduced-motion: reduce)');
    if(preference.matches)return;
    const motion=art.current.animate([
      {transform:'scale(1.10) rotate(-5deg)',opacity:0.78},
      {transform:'scale(0.99) rotate(0deg)',opacity:1,offset:0.72},
      {transform:'scale(1) rotate(0deg)',opacity:1},
    ],{duration:270,easing:'cubic-bezier(.16,1,.3,1)'});
    const cancel=()=>{if(preference.matches)motion.cancel();};
    preference.addEventListener?.('change',cancel);
    return ()=>{motion.cancel();preference.removeEventListener?.('change',cancel);};
  },[reveal,threshold]);
  return <svg ref={art} data-testid="hounigo-level-stamp" data-level={threshold} viewBox="0 0 64 64" className={className} aria-hidden="true" focusable="false">
    <g transform="rotate(-5 32 32)" stroke={stamp.ink} fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d={stamp.rim} fill={stamp.paper} strokeWidth="2"/>
      <path d={stamp.rim} transform="translate(5.1 5.1) scale(.84)" opacity=".55" strokeDasharray="1 2.4" strokeWidth="1.25"/>
      <path d={stamp.route} strokeWidth="2.55"/>
    </g>
  </svg>;
}
