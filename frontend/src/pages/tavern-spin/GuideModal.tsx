import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import s from './GuideModal.module.css'
export default function GuideModal({onClose}:{onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null)
 useEffect(()=>{
  const previous=document.activeElement as HTMLElement|null
  const overflow=document.body.style.overflow
  document.body.style.overflow='hidden'
  dialog.current?.showModal()
  return()=>{document.body.style.overflow=overflow;dialog.current?.close();previous?.focus()}
 },[])
 return createPortal(<dialog ref={dialog} className={s.dialog} aria-labelledby="tavern-guide-title" onCancel={e=>{e.preventDefault();onClose()}} onClick={e=>{if(e.target===e.currentTarget){const r=e.currentTarget.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)onClose()}}}>
  <div className={s.scroll}>
   <button className={s.close} onClick={onClose} aria-label="Close guide" autoFocus>×</button>
   <div className={s.paper}>
    <p className={s.eyebrow}>THE TAVERN GUIDE</p>
    <h2 id="tavern-guide-title">How it works</h2>
    <p className={s.intro}>Hold $WHEEL. Take a turn.<br/>Try your luck for HYPE.</p>
    <div className={s.ornament} aria-hidden="true">◆ ━━━━━ ◆ ━━━━━ ◆</div>
    <ol className={s.steps}>
     <li><h3>Check your address</h3><p>Enter your Elysium address and check eligibility. Your address must hold the minimum required $WHEEL balance. No wallet connection is needed.</p></li>
     <li><h3>Take your turn</h3><p>Eligible addresses can spin once every 10 minutes. The relay submits your spin and covers the gas. The timer shows when your next turn is ready.</p></li>
     <li><h3>Receive your reward</h3><p>If you win, the vault sends HYPE directly to your entered address. No claim transaction is needed. Some slices award no prize.</p></li>
    </ol>
    <aside className={s.note}><strong>A note from the tavern keeper</strong><p>The pool must have enough available HYPE to cover the largest prize. If settlement is pending, use “Retry settlement” to complete your recorded spin.</p></aside>
    <p className={s.footer}>Fortune favors a turn. Prizes are not guaranteed.</p>
   </div>
  </div>
 </dialog>,document.body)
}
