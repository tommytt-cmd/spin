import TavernAtmosphere from './TavernAtmosphere'
import { useState } from 'react'
import GuideModal from './GuideModal'
import ResultEffects from './ResultEffects'
import RecentClaims from './RecentClaims'
import PrizeWheel from './PrizeWheel'
import { amount, duration, useTavernWheel } from './useTavernWheel'
import s from './TavernSpinPage.module.css'
export default function TavernSpinPage(){
 const w=useTavernWheel()
 const [guideOpen,setGuideOpen]=useState(false)
 return <main className={s.page}><div className={s.stage}><TavernAtmosphere/><header className={s.hud} aria-label="Player resources">
 <div className={s.profile}><svg viewBox="0 0 100 100" role="img" aria-label="#WHEEL logo"><defs><linearGradient id="wheelBadge" x2="1" y2="1"><stop stopColor="#c7d9bd"/><stop offset="1" stopColor="#2f6a72"/></linearGradient></defs><circle cx="50" cy="50" r="46" fill="url(#wheelBadge)" stroke="#e7e5c0" strokeWidth="5"/><circle cx="50" cy="49" r="32" fill="#c29345" stroke="#593a23" strokeWidth="5"/>{Array.from({length:8},(_,i)=><path key={i} d="M50 19 A30 30 0 0 1 71.21 27.79 L50 49Z" transform={`rotate(${i*45} 50 49)`} fill={i%2?'#b93838':'#e8d6a4'} stroke="#674c2b" strokeWidth="1.5"/>)}<circle cx="50" cy="49" r="9" fill="#8fb6b6" stroke="#e1dfba" strokeWidth="2"/><path d="m45 12 10 0-5 13Z" fill="#e9d690" stroke="#675331" strokeWidth="1.5"/></svg><span className={s.name}>#WHEEL</span></div>
 <div className={s.liveStats}><div className={s.liveBar} aria-label="Pool balance"><i style={{width:w.snapshot?`${w.snapshot.max>0n?Math.min(100,Number(w.snapshot.available*100n/w.snapshot.max)):0}%`:'0%'}}/><b>POOL</b><span>{w.snapshot?`${amount(w.snapshot.pool)} HYPE`:'—'}</span></div><div className={s.liveBar} aria-label="Spin time left"><i style={{width:w.snapshot?`${100-w.remaining/6}%`:'0%',background:'#dcbf2d'}}/><b>NEXT SPIN</b><span>{w.snapshot&&/^0x[0-9a-fA-F]{40}$/.test(w.address)?w.remaining?duration(w.remaining):'READY':'—'}</span></div><small>{w.snapshot?`Available: ${amount(w.snapshot.available)} HYPE`:'Loading pool…'}</small></div></header>
 <button className={s.help} aria-label="How to play" onClick={()=>setGuideOpen(true)} aria-haspopup="dialog"><span aria-hidden="true">?</span><span className={s.helpLabel}>How it works</span></button><button className={s.back} aria-label="Back" onClick={()=>w.setMessage('You are at the fortune wheel.')}>➦</button>
 <section className={`${s.wheel} ${w.outcome==='win'?s.wheelWin:''}`} aria-label="Fortune wheel"><PrizeWheel rotation={w.rotation} prizes={w.prizes}/><ResultEffects outcome={w.outcome}/></section><svg className={s.pointer} viewBox="0 0 40 80" aria-hidden="true"><path d="M20 2 37 33 20 78 3 33Z" fill="#6c959b" stroke="#b7beb0" strokeWidth="2"/><path d="M20 2v76L3 33Z" fill="#8eb2b2"/><path d="m20 2 17 31-10 9Z" fill="#487981"/></svg>
 <section className={s.controls} aria-label="Spin controls"><label className={s.addressLabel} htmlFor="holder-address">#WHEEL HOLDER ADDRESS</label><input id="holder-address" className={s.addressInput} placeholder="0x…" value={w.address} disabled={w.busy} onChange={e=>w.setAddress(e.target.value.trim())} spellCheck={false}/><p className={s.eligibility} role="status">{w.reason}</p><div className={s.buttons}><button onClick={()=>void w.refresh()} disabled={w.checking||w.busy}>{w.checking?'CHECKING…':'CHECK ADDRESS'}</button><button onClick={()=>void w.submit()} disabled={!w.canSpin||w.busy}>{w.busy?w.spinning?'SPINNING…':'PROCESSING…':'SPIN THE WHEEL'}</button></div>{w.canRetry&&<button className={s.retry} onClick={()=>void w.submit(true)} disabled={w.busy}>Retry settlement</button>}</section>
 {w.message&&<div className={`${s.toast} ${w.outcome?s[w.outcome]:''}`} role="status"><span className={s.resultIcon} aria-hidden="true">{w.outcome==='win'?'✦':w.outcome==='miss'?'☹':w.outcome==='pending'?'◷':w.outcome==='error'?'!':'ⓘ'}</span><span>{w.outcome==='win'&&<strong className={s.resultTitle}>LUCK IS ON YOUR SIDE!</strong>}{w.outcome==='miss'&&<strong className={s.resultTitle}>SO CLOSE!</strong>}{w.message}</span><button aria-label="Dismiss message" onClick={()=>w.setMessage('')}>×</button></div>}
 </div>
 <RecentClaims refreshVersion={w.claimsVersion}/>
 {guideOpen&&<GuideModal onClose={()=>setGuideOpen(false)}/>}
 </main>
}
