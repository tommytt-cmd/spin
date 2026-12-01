import { useEffect, useRef } from 'react'
import { amount } from './useTavernWheel'
export function GameIcon({ kind }: { kind: string }) {
  return <svg viewBox="0 0 64 64" aria-hidden="true">
    {kind === 'coins' ? <g fill="#f6cc29" stroke="#a37918" strokeWidth="2">{[40,32,24].map((y,i)=><g key={y}><path d={`M${12+i*3} ${y}v8c0 8 37 8 37 0v-8`}/><ellipse cx={30+i*3} cy={y} rx="18" ry="6" fill="#ffdf43"/></g>)}</g> :
    kind === 'retry' ? <g fill="none" stroke="#bac9bd" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round"><path d="M48 23a20 20 0 1 0 2 20"/><path d="M48 10v15H33"/></g> :
    kind === 'unknown' ? <g fill="#aebbb2"><circle cx="18" cy="32" r="4"/><circle cx="32" cy="32" r="4"/><circle cx="46" cy="32" r="4"/></g> :
    kind === 'gem'  || kind === 'green' ? <g stroke={kind==='gem'?'#7d175f':'#325920'} strokeWidth="2"><path d="M15 12 43 8 57 30 40 53 15 49 6 29Z" fill={kind==='gem'?'#ce169b':'#72c345'}/><path d="m15 12 8 20 20-24-5 28 19-6-17 23-2-17-23 13 8-17-17-3Z" fill={kind==='gem'?'#ed43bd':'#c0ee77'}/><path d="m23 32 15 4 2 17Z" fill={kind==='gem'?'#8b126a':'#498b25'}/></g> :
    kind === 'scroll' ? <g stroke="#b87d2a" strokeWidth="2"><path d="m14 12 37 25-8 20-31-28Z" fill="#f4d383"/><path d="m14 12 10 4-8 15-9-5Z" fill="#ffe8a3"/><path d="m43 35 12 2-3 19-9 1-8-9Z" fill="#edbb55"/><path d="m22 24 15 11m-19-4 12 9" stroke="#d69c46"/></g> :
    kind === 'key' ? <g stroke="#135960" strokeWidth="3" fill="#72c9d3"><path d="m12 26 8-9 9 7-4 9 26 0v9h-7v-5h-8v5h-7v-7l-10 2Z"/><circle cx="20" cy="27" r="3" fill="#e8ca79"/></g> :
    kind === 'hero' ? <g><path d="m9 47 19-26 28-10-18 28-20 16Z" fill="#c9d5d4"/><path d="m12 14 13 4 23 29-8 8-22-30Z" fill="#ccac6d"/><path d="m23 36 10-9 13 7-4 15-12 2-11-7Z" fill="#7b438a"/><path d="m31 26 2-13 8 13 12-4-8 11" fill="#eee8c8"/></g> :
    kind === 'ticket' ? <path d="m10 14 11-5 7 10 7-6 7 10 10-1 5 16-10 4-3 12-13-7-9 7-7-11-10-2 6-12-5-7 10-4Z" fill="#ffdf66" stroke="#b98c2c" strokeWidth="3"/> :
    kind === 'token' ? <g fill="#b18b28" stroke="#665120" strokeWidth="3"><path d="m31 8 12 6 11 17-7 16-17 9-16-12-4-18 10-13Z"/><path d="m30 20 12 8-4 14-13 1-5-13 10-4 5 6-5 5" fill="none"/></g> :
    kind === 'home' ? <g><path d="m3 40 24-22 32 17-23 23Z" fill="#708340"/><path d="m17 33 17-15 16 17-17 12Z" fill="#d4d9b9"/><path d="m23 33 10-23 8 22-10 7Z" fill="#f2e7bb"/><path d="m30 11 4-9 3 10M13 47l20-9 18 6-19 10" fill="#8ac5cf"/></g> :
    kind === 'skull' ? <g fill="#e7b58a"><path d="M15 27C11-2 54-3 50 27l-7 15-1 14-8-4-8 5-2-15Z"/><path d="m21 28 8 5-4 9-6-7m21-8-7 6 5 8 6-9m-13 7-4 8h9Z" fill="#4c3429"/></g> :
    kind === 'swords' ? <g stroke="#c4c6bb" strokeWidth="8"><path d="m11 8 39 42M53 8 15 49"/><path d="m7 43 17 15m17-15 16 13" stroke="#e3bd36"/><path d="m13 51-6 8m43-9 7 8" stroke="#6c4924"/></g> :
    kind === 'quest' ? <path d="M21 9h24l7 9v25l-9 8 9 10H36l-8-11h-9l-9-9V20Zm4 10v22h14V19Z" fill="#f0c13c"/> :
    kind === 'shop' ? <g><path d="M12 10h41v8H12Z" fill="#d5b762"/><path d="m20 18-5 36 34 5-2-40" fill="#037ea9"/><path d="m20 35 22-2v17H21Z" fill="#a27c28"/><path d="M22 27q10-14 20 0" fill="none" stroke="#caab49" strokeWidth="5"/></g> :
    <g fill="#e2d6ad"><path d="M9 8h46v33H36L23 52V41H9Z" fill="#917b61"/>{[20,32,44].map(x=><circle key={x} cx={x} cy="25" r="4"/>)}<path d="m13 59 7-15 6 15m12 0 8-15 6 15" fill="#6a7833"/></g>}
  </svg>
}

const slots = Array.from({length:8},(_,i)=>i)
const point=(r:number,a:number)=>[200+r*Math.cos(a*Math.PI/180),200+r*Math.sin(a*Math.PI/180)]
export default function PrizeWheel({rotation,prizes}:{rotation:number;prizes:bigint[]}) {
 const rotor=useRef<SVGGElement>(null)
 const pointer=useRef<SVGGElement>(null)
 useEffect(()=>{
  if(window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
  let frame=0,previous=performance.now(),deflection=0,velocity=0
  const started=previous
  function tick(time:number){
   const dt=Math.min((time-previous)/1000,.032);previous=time
   if(!rotor.current||!pointer.current)return
   // Read the rendered rotor, including its actual CSS easing and deceleration.
   const matrix=new DOMMatrixReadOnly(getComputedStyle(rotor.current).transform)
   const degrees=Math.atan2(matrix.b,matrix.a)*180/Math.PI
   // Pins lie on segment boundaries: 22.5 degrees from each prize center.
   const distance=((degrees%45)+45)%45-22.5
   if(Math.abs(distance)<6){
    const pushed=-21*Math.sin((distance+6)/12*Math.PI)
    if(pushed<deflection){deflection=pushed;velocity=-30}
   }
   // Once the pin clears, the pointer springs back with a small damped rebound.
   velocity+=(-380*deflection-25*velocity)*dt
   deflection+=velocity*dt
   pointer.current.setAttribute('transform',`rotate(${deflection} 20 5)`)
   if(time-started<9000||Math.abs(deflection)>.05||Math.abs(velocity)>.05)frame=requestAnimationFrame(tick)
   else pointer.current.setAttribute('transform','rotate(0 20 5)')
  }
  frame=requestAnimationFrame(tick)
  return()=>{cancelAnimationFrame(frame);pointer.current?.setAttribute('transform','rotate(0 20 5)')}
 },[rotation])
 return <svg viewBox="0 0 400 430" role="img" aria-label="Eight prize wooden fortune wheel">
 <defs><linearGradient id="wood" x2="1" y2="1"><stop stopColor="#ba7131"/><stop offset=".45" stopColor="#77421f"/><stop offset="1" stopColor="#b47736"/></linearGradient><linearGradient id="hub"><stop stopColor="#955020"/><stop offset="1" stopColor="#713e1d"/></linearGradient></defs>
 <g ref={rotor} style={{transform:`rotate(${rotation}deg)`,transformOrigin:'200px 200px',transition:'transform 8.2s cubic-bezier(.12,.65,.13,1)'}}>
 <circle cx="200" cy="207" r="188" fill="#38271a"/><path d={Array.from({length:32},(_,i)=>`${i?'L':'M'}${point(188,i*11.25).join(' ')}`).join(' ')+'Z'} fill="url(#wood)" stroke="#57301c" strokeWidth="7"/>
 {Array.from({length:24},(_,i)=>{const a=i*15;return <path key={i} d={`M${point(173,a)} L${point(188,a)}`} stroke={i%2?'#d2944b':'#522e19'} strokeWidth="3"/>})}
 <circle cx="200" cy="200" r="169" fill="#312b20" stroke="#d0aa62" strokeWidth="4"/>
 {slots.map(i=>{const a=-112.5+i*45,b=a+45;const p=point(165,a),q=point(165,b),u=point(96,b),v=point(96,a);const pos=point(132,-90+i*45);return <g key={i} data-prize-kind={prizes[i]===undefined?'unknown':prizes[i]>0n?'hype':'retry'}><title>{prizes[i]===undefined?'Prize loading':prizes[i]>0n?`${amount(prizes[i])} HYPE`:'No prize — try again'}</title><path d={`M${p} A165 165 0 0 1 ${q} L${u} A96 96 0 0 0 ${v}Z`} fill={i%2?'#c92436':'#d8d6b7'} stroke="#695633" strokeWidth="4"/><g transform={`translate(${pos[0]} ${pos[1]}) rotate(${i*45})`}><rect x="-17" y="-26" width="34" height="32" rx="4" fill="#172d2c" stroke={i%2?'#efce66':'#77b4bb'} strokeWidth="2"/><svg x="-14" y="-25" width="28" height="28"><GameIcon kind={prizes[i]===undefined?'unknown':prizes[i]>0n?'coins':'retry'}/></svg><text x="0" y="20" textAnchor="middle" fill="#fffbe0" stroke="#302820" strokeWidth="2" paintOrder="stroke" fontSize="10" fontFamily="Arial" fontWeight="bold" textLength="58" lengthAdjust="spacingAndGlyphs">{prizes[i]===undefined?"—":prizes[i]===0n?["TRY AGAIN","NO LUCK","SO CLOSE","SPIN AGAIN"][Math.floor(i/2)%4]:`${amount(prizes[i])} HYPE`}</text></g></g>})}
 {slots.map(i=>{const p=point(162,-112.5+i*45);return <g key={i} transform={`translate(${p})`}><circle r="7" fill="#9ac2bd" stroke="#567b79"/><path d="M-3 0h6M0-3v6" stroke="#688e8a" strokeWidth="1.5"/></g>})}
 <circle cx="200" cy="200" r="98" fill="#51361c" stroke="#ac7839" strokeWidth="5"/><path d="M200 108 241 116 273 145 290 188 286 231 262 267 223 288 180 289 140 267 115 231 111 187 128 147 160 119Z" fill="url(#hub)" stroke="#30291d" strokeWidth="6"/>
 <path d="M161 120v162m40-173v178m42-166v158" stroke="#492e1b" strokeWidth="2" opacity=".7"/><path d="M166 122v156m38-165v170" stroke="#c0803c" opacity=".4"/>
 <path d="m178 184 9-13 22-5 16 14 6 23-13 18-23 3-17-16Z" fill="#302e25" transform="translate(3 6)"/><path d="m176 181 11-13 20-4 15 13 6 23-14 17-22 2-15-15Z" fill="#8fb6b6" stroke="#b8d2c6" strokeWidth="2"/><path d="m207 164 15 13 6 23-14 17-9-24Z" fill="#688a8d"/><circle cx="201" cy="188" r="9" fill="#aacac8"/><path d="m197 184 8 8m0-8-8 8" stroke="#638d91" strokeWidth="2"/>
 </g>
 <g transform="translate(180 -35)" aria-hidden="true"><g ref={pointer}>
 <path d="M20 2 37 33 20 78 3 33Z" fill="#6c959b" stroke="#b7beb0" strokeWidth="2"/>
 <path d="M20 2v76L3 33Z" fill="#8eb2b2"/><path d="m20 2 17 31-10 9Z" fill="#487981"/>
 </g></g></svg>
}
