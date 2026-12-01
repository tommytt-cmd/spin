import type { CSSProperties } from 'react'
import s from './TavernAtmosphere.module.css'
export default function TavernAtmosphere(){
 return <div className={s.atmosphere} aria-hidden="true">
  <div className={s.flamePlane}>
   <span className={`${s.flame} ${s.leftFlame}`}><span/></span>
   <span className={`${s.flame} ${s.rightFlame}`}><span/></span>
  </div>
  <div className={s.candleGlow}/><div className={s.windowLight}/>
  {Array.from({length:26},(_,i)=><i key={i} className={i%4===0?s.ember:s.dust} style={{'--left':`${(i*37+7)%100}%`,'--top':`${(i*23+12)%100}%`,'--duration':`${i%4===0?8+i%5:15+i%9}s`,'--delay':`${-i*2.3}s`,'--drift':`${(i%2?1:-1)*(25+i*3)}px`,'--size':`${i%4===0?3:2+i%3}px`} as CSSProperties}/>)}
 </div>
}
