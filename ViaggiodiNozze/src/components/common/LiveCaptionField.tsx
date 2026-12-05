/** Common caption field used by every public LIVE photo/card composer. */
export default function LiveCaptionField({value,onChange,disabled=false,maxLength=900}:{
  value:string;onChange:(value:string)=>void;disabled?:boolean;maxLength?:number;
}){
  return <label className="block min-w-0 text-xs font-bold">Didascalia pubblica (facoltativa)
    <textarea rows={3} maxLength={maxLength} value={value} disabled={disabled}
      onChange={event=>onChange(event.target.value)} placeholder="Racconta questo momento…"
      className="mt-2 block w-full min-w-0 rounded-xl border border-slate-300 bg-transparent p-3 text-base dark:border-slate-700" />
  </label>;
}
