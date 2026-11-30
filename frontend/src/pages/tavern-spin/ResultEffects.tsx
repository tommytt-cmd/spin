import { useEffect, useState, type CSSProperties } from 'react'
import s from './TavernSpinPage.module.css'
export default function ResultEffects({outcome}:{outcome:'win'|'miss'|'pending'|'error'|null}){
 const [visible,setVisible]=useState(false)
 useEffect(()=>{setVisible(outcome==='win');if(outcome!=='win')return;const timer=setTimeout(()=>setVisible(false),6000);return()=>clearTimeout(timer)},[outcome])
 if(!visible)return null
 return <div className={s.celebration} aria-hidden="true">{Array.from({length:32},(_,i)=><i key={i} style={{'--x':`${(i*37)%100}%`,'--delay':`${(i%8)*.14}s`,'--drift':`${(i%2?1:-1)*(30+i*4)}px`,'--turn':`${i*47}deg`,'--confetti': ['#f5d66e','#78d3c0','#e99955','#f2f0ca'][i%4]} as CSSProperties}>{i%5===0?'✦':''}</i>)}<span className={s.rewardBurst}>✦</span></div>
}
