import { friendlySpinError } from './spinMessages'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPublicClient, formatUnits, getAddress, http, isAddress, type Address } from 'viem'
import { elysium, elysiumRpcUrl } from '../../chain'
import { giftTokenAbi, giftVaultAbi } from '../../contracts'
const client = createPublicClient({ chain: elysium, transport: http(elysiumRpcUrl) })
const configured = (value?: string) => value && isAddress(value) ? getAddress(value) : undefined
const token = configured(import.meta.env.VITE_GIFT_TOKEN_ADDRESS)
const vault = configured(import.meta.env.VITE_GIFT_VAULT_ADDRESS)
const relay = import.meta.env.VITE_ORACLE_API_URL?.trim().replace(/\/$/, '')
const pendingKey = 'gift-pending-oracle-submission'
type Pending = { requestId: string; winner: Address; prizeIndex: number }
type Snapshot = { pool: bigint; available: bigint; max: bigint; balance: bigint; minimum: bigint; decimals: number; endsAt: number; paused: boolean; pending: boolean }
export const amount = (value: bigint) => formatUnits(value, 18).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '')
export const duration = (seconds: number) => `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`
export function useTavernWheel(){
 const [address,setAddress]=useState(''),[snapshot,setSnapshot]=useState<Snapshot|null>(null),[prizes,setPrizes]=useState<bigint[]>([]),[rotation,setRotation]=useState(0),[busy,setBusy]=useState(false),[spinning,setSpinning]=useState(false),[checking,setChecking]=useState(false),[message,setMessage]=useState(''),[pending,setPending]=useState<Pending|null>(null),[now,setNow]=useState(Date.now())
 useEffect(()=>{
  if(!message)return
  const timer=setTimeout(()=>setMessage(''),6000)
  return()=>clearTimeout(timer)
 },[message])
 const [claimsVersion,setClaimsVersion]=useState(0)
 const [outcome,setOutcome]=useState<'win'|'miss'|'pending'|'error'|null>(null)
 const locked=useRef(false),revision=useRef(0)
 const wallet=isAddress(address)?getAddress(address):undefined
 useEffect(()=>{try{const p=JSON.parse(localStorage.getItem(pendingKey)||'null');if(p&&/^\d+$/.test(p.requestId)&&isAddress(p.winner)&&Number.isInteger(p.prizeIndex)&&p.prizeIndex>=0&&p.prizeIndex<8)setPending(p)}catch{/* Ignore malformed stored data. */}},[])
 useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(t)},[])
 const refresh=useCallback(async()=>{
  const version=revision.current
  if(!vault||!token){setMessage('Configure the token and reward vault to enable live spins.');return}
  setChecking(true)
  try{
   const [pool,available,max,paused,values,account,minimum,decimals]=await Promise.all([
    client.getBalance({address:vault}),client.readContract({address:vault,abi:giftVaultAbi,functionName:'availablePoolBalance'}),client.readContract({address:vault,abi:giftVaultAbi,functionName:'maxPrizeAmount'}),client.readContract({address:vault,abi:giftVaultAbi,functionName:'paused'}),Promise.all(Array.from({length:8},(_,i)=>client.readContract({address:vault,abi:giftVaultAbi,functionName:'prizeAmounts',args:[BigInt(i)]}))),
    wallet?Promise.all([client.readContract({address:token,abi:giftTokenAbi,functionName:'balanceOf',args:[wallet]}),client.readContract({address:vault,abi:giftVaultAbi,functionName:'minimumHold'}),client.readContract({address:token,abi:giftTokenAbi,functionName:'decimals'}),client.readContract({address:vault,abi:giftVaultAbi,functionName:'lastSpinAt',args:[wallet]}),client.readContract({address:vault,abi:giftVaultAbi,functionName:'hasPendingSpin',args:[wallet]}),client.getBlock({blockTag:'latest'})]):null,
    client.readContract({address:vault,abi:giftVaultAbi,functionName:'minimumHold'}),client.readContract({address:token,abi:giftTokenAbi,functionName:'decimals'}),
   ])
   if(version!==revision.current)return
   const remaining=account?Math.max(0,Number(account[3])+600-Number(account[5].timestamp)):0
   setPrizes(values);setSnapshot({pool,available,max,paused,balance:account?.[0]??0n,minimum,decimals,endsAt:Date.now()+remaining*1000,pending:account?.[4]??false})
  }catch{if(version===revision.current){setSnapshot(null);setMessage('Live data is unavailable. Refresh to try again.')}}finally{if(version===revision.current)setChecking(false)}
 },[wallet])
 useEffect(()=>{revision.current++;setSnapshot(null);void refresh();const t=setInterval(()=>void refresh(),15000);return()=>{revision.current++;clearInterval(t)}},[refresh])
 const remaining=snapshot?Math.max(0,Math.ceil((snapshot.endsAt-now)/1000)):0
 const awaitingSettlement=!!wallet&&(snapshot?.pending===true||pending?.winner===wallet)
 const reason=!wallet?'Enter an Elysium address.':!relay?'Spin relay is not configured.':!snapshot?'Check address eligibility.':snapshot.paused?'The reward vault is paused.':awaitingSettlement?'A spin is awaiting settlement.':snapshot.balance<snapshot.minimum?'This address needs more $WHEEL.':remaining?`Next spin in ${duration(remaining)}.`:snapshot.max===0n?'Prize table is not configured.':snapshot.available<snapshot.max?'The pool cannot cover the largest prize.':'Ready to spin · once every 10 minutes.'
 const canSpin=!!wallet&&!!relay&&!!snapshot&&!snapshot.paused&&!snapshot.pending&&snapshot.balance>=snapshot.minimum&&!remaining&&snapshot.max>0n&&snapshot.available>=snapshot.max&&!(pending?.winner===wallet)
 async function submit(retry=false){
  if(locked.current||!wallet||!relay||(!retry&&!canSpin)||retry&&!awaitingSettlement)return
  locked.current=true;setOutcome(null);setBusy(true);setMessage(retry?'Completing your reward. Please wait…':'Preparing your spin…')
  const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),45000)
  try{
   let submission=pending?.winner===wallet?pending:null
   if(retry&&!submission){
    if(!vault)throw new Error('Vault unavailable')
    const deploy=import.meta.env.VITE_GIFT_VAULT_DEPLOY_BLOCK?.trim()
    const logs=await client.getLogs({address:vault,event:giftVaultAbi[0],args:{account:wallet},fromBlock:deploy&&/^\d+$/.test(deploy)?BigInt(deploy):0n,toBlock:'latest'})
    const request=logs[logs.length-1]?.args.requestId
    if(request===undefined)throw new Error('Pending request unavailable')
    const [owner,index]=await Promise.all([
     client.readContract({address:vault,abi:[{type:'function',name:'requesterById',stateMutability:'view',inputs:[{name:'requestId',type:'uint256'}],outputs:[{name:'account',type:'address'}]}] as const,functionName:'requesterById',args:[request]}),
     client.readContract({address:vault,abi:giftVaultAbi,functionName:'requestedPrizeIndex',args:[request]}),
    ])
    if(getAddress(owner)!==wallet)throw new Error('Pending request unavailable')
    submission={requestId:request.toString(),winner:wallet,prizeIndex:index}
    localStorage.setItem(pendingKey,JSON.stringify(submission));setPending(submission)
   }
   const response=await fetch(`${relay}/${retry?'resolve':'spin'}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(retry?submission:{wallet}),signal:controller.signal})
   const result=await response.json()
   if(!response.ok&&response.status!==202)throw new Error(result.error||'The relay could not complete this spin.')
   if(!retry){
    if(!Number.isInteger(result.prizeIndex)||result.prizeIndex<0||result.prizeIndex>=8)throw new Error('Invalid wheel result from relay.')
    if(response.status===202){
     if(!/^\d+$/.test(String(result.requestId))||!isAddress(result.winner)||getAddress(result.winner)!==wallet)throw new Error('Invalid pending settlement from relay.')
     const p={requestId:String(result.requestId),winner:wallet,prizeIndex:result.prizeIndex};localStorage.setItem(pendingKey,JSON.stringify(p));setPending(p)
    }
    setMessage('The wheel is spinning. Good luck!');setSpinning(true);setRotation(current=>current+3240+((360-result.prizeIndex*45-current%360)%360+360)%360)
    await new Promise(resolve=>setTimeout(resolve,8200));setSpinning(false)
   }
   if(response.status===202||retry&&!result.resolved){setOutcome('pending');setMessage('Settlement pending. Retry settlement shortly.');return}
   const won=BigInt(result.prizeAmount??'0')
   setOutcome(won>0n?'win':'miss')
   localStorage.removeItem(pendingKey);setPending(null)
   if(won>0n)setClaimsVersion(v=>v+1)
   setMessage(won>0n?`${amount(won)} HYPE sent to ${wallet.slice(0,6)}…${wallet.slice(-4)}.`:'No prize this time. Try again in 10 minutes.')
  }catch(error){setOutcome('error');setMessage(friendlySpinError(error,controller.signal.aborted))}finally{clearTimeout(timeout);setSpinning(false);setBusy(false);locked.current=false;void refresh()}
 }
 return {awaitingSettlement,outcome,claimsVersion,address,setAddress,snapshot,prizes,rotation,busy,spinning,checking,message,setMessage,remaining,reason,canSpin,refresh,submit,canRetry:!!wallet&&pending?.winner===wallet}
}
