import { useEffect, useRef, useState } from 'react'
import { createPublicClient, decodeEventLog, getAddress, isAddress, http, parseAbiItem, parseEventLogs, toEventSelector, formatUnits, type Address, type Hex } from 'viem'
import { elysium, elysiumRpcUrl } from '../../chain'
import { amount } from './useTavernWheel'
import s from './RecentClaims.module.css'
const publicClient=createPublicClient({chain:elysium,transport:http(elysiumRpcUrl)})
const rawVault=import.meta.env.VITE_GIFT_VAULT_ADDRESS
const giftVaultAddress=rawVault&&isAddress(rawVault)?getAddress(rawVault):undefined
const vaultDeployBlockText=import.meta.env.VITE_GIFT_VAULT_DEPLOY_BLOCK?.trim()
const claimsExplorerApiUrl=(import.meta.env.VITE_GIFT_EXPLORER_API_URL?.trim()||'https://elyscan.fun/api/rpc').replace(/\/$/,'')
const prizeClaimedEvent=parseAbiItem('event PrizeClaimed(address indexed account, uint256 amount)')
const prizeClaimedTopic=toEventSelector(prizeClaimedEvent)
type ClaimRow={account:Address;amount:bigint;timestamp:bigint;transactionHash:Hex;logIndex:number}
const displayAddress=(value:Address)=>`${value.slice(0,8)}…${value.slice(-6)}`
function withDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now()
  if (remaining <= 0) return Promise.reject(new Error('Recent claims request timed out.'))
  let timeoutId = 0
  const timeout = new Promise<T>((_, reject) => {
    timeoutId = window.setTimeout(() => reject(new Error('Recent claims request timed out.')), remaining)
  })
  return Promise.race([promise, timeout]).finally(() => window.clearTimeout(timeoutId))
}

function formatTimeAgo(timestamp: bigint, nowMs: number) {
  const elapsedSeconds = Math.max(0, Math.floor(nowMs / 1000 - Number(timestamp)))
  const units = [
    ['year', 31_536_000],
    ['month', 2_592_000],
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
    ['second', 1],
  ] as const

  for (const [unit, secondsPerUnit] of units) {
    const count = Math.floor(elapsedSeconds / secondsPerUnit)
    if (count >= 1) return `${count} ${unit}${count === 1 ? '' : 's'} ago`
  }
  return 'just now'
}

export default function RecentClaims({refreshVersion}:{refreshVersion:number}){
 const [claimRows,setClaimRows]=useState<ClaimRow[]>([])
 const [claimsLoading,setClaimsLoading]=useState(false)
 const [claimsError,setClaimsError]=useState('')
 const [claimsScanLimited,setClaimsScanLimited]=useState(false)
 const [claimsNow,setClaimsNow]=useState(Date.now())
 const [hypeUsdPrice,setHypeUsdPrice]=useState<number|null>(null)
 const loading=useRef(false)
  useEffect(() => {
    let active = true
    let controller: AbortController | undefined

    const updateHypePrice = async () => {
      controller?.abort()
      controller = new AbortController()
      try {
        const response = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=hyperliquid&vs_currencies=usd', { signal: controller.signal })
        if (!response.ok) throw new Error(`Price API returned ${response.status}`)
        const data = await response.json() as { hyperliquid?: { usd?: number } }
        const price = data.hyperliquid?.usd
        if (active && typeof price === 'number' && Number.isFinite(price) && price > 0) setHypeUsdPrice(price)
      } catch (error) {
        if (active && !(error instanceof DOMException && error.name === 'AbortError')) {
          console.warn('Could not update the HYPE/USD price:', error)
        }
      }
    }

    void updateHypePrice()
    const interval = window.setInterval(() => void updateHypePrice(), 60_000)
    return () => {
      active = false
      window.clearInterval(interval)
      controller?.abort()
    }
  }, [])
  const refreshClaims = async (payoutTxHash?: Hex) => {
    if (loading.current) return
    if (!giftVaultAddress) {
      setClaimRows([])
      setClaimsScanLimited(false)
      setClaimsError('Set VITE_GIFT_VAULT_ADDRESS to load claim history.')
      return
    }
    if (!vaultDeployBlockText || !/^\d+$/.test(vaultDeployBlockText)) {
      setClaimRows([])
      setClaimsScanLimited(false)
      setClaimsError('Set VITE_GIFT_VAULT_DEPLOY_BLOCK to load claim history.')
      return
    }
    loading.current=true
    setClaimsLoading(true)
    setClaimsError('')
    setClaimsScanLimited(false)
    const deadline = Date.now() + 60_000
    try {
      const firstBlock = BigInt(vaultDeployBlockText)
      let endBlock = await withDeadline(publicClient.getBlockNumber(), deadline)
      if (endBlock < firstBlock) {
        setClaimRows([])
        return
      }
      const maxLookbackBlocks = 1_000_000n
      const scanStartBlock = endBlock - firstBlock + 1n > maxLookbackBlocks ? endBlock - maxLookbackBlocks + 1n : firstBlock
      setClaimsScanLimited(scanStartBlock > firstBlock)
      const logs: Array<ClaimRow & { blockNumber: bigint }> = []
      let confirmedPayout: (ClaimRow & { blockNumber: bigint }) | undefined
      if (payoutTxHash) {
        const receipt = await withDeadline(publicClient.getTransactionReceipt({ hash: payoutTxHash }), deadline)
        const [claimEvent] = parseEventLogs({ abi: [prizeClaimedEvent], eventName: 'PrizeClaimed', logs: receipt.logs, strict: false })
        if (receipt.status === 'success' && claimEvent?.args.account && claimEvent.args.amount !== undefined) {
          confirmedPayout = {
            account: claimEvent.args.account,
            amount: claimEvent.args.amount,
            timestamp: 0n,
            transactionHash: receipt.transactionHash,
            logIndex: claimEvent.logIndex ?? 0,
            blockNumber: receipt.blockNumber,
          }
        }
      }
      while (endBlock >= scanStartBlock && logs.length < 10) {
        const ranges: Array<{ fromBlock: bigint; toBlock: bigint }> = []
        for (let index = 0; index < 20 && endBlock >= scanStartBlock; index += 1) {
          const fromBlock = endBlock - scanStartBlock + 1n > 1000n ? endBlock - 999n : scanStartBlock
          ranges.push({ fromBlock, toBlock: endBlock })
          endBlock = fromBlock - 1n
        }
        const requests = ranges.map(({ fromBlock, toBlock }, id) => ({
          jsonrpc: '2.0',
          id,
          method: 'eth_getLogs',
          params: [{
            address: giftVaultAddress,
            topics: [prizeClaimedTopic],
            fromBlock: `0x${fromBlock.toString(16)}`,
            toBlock: `0x${toBlock.toString(16)}`,
          }],
        }))
        const response = await withDeadline(fetch(claimsExplorerApiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requests),
        }), deadline)
        if (!response.ok) throw new Error(`Claims history RPC returned HTTP ${response.status}.`)
        const results = await withDeadline(response.json() as Promise<Array<{
          error?: { message?: string }
          result?: Array<{ address: Address; blockNumber: Hex; blockTimestamp?: Hex; data: Hex; logIndex: Hex; topics: Hex[]; transactionHash: Hex }>
        }>>, deadline)
        for (const item of results) {
          if (item.error) throw new Error(item.error.message ?? 'Claims history query failed.')
          for (const log of item.result ?? []) {
            const decoded = decodeEventLog({ abi: [prizeClaimedEvent], data: log.data, topics: log.topics as [Hex, ...Hex[]], strict: false })
            if (decoded.eventName !== 'PrizeClaimed' || !decoded.args.account || decoded.args.amount === undefined) continue
            logs.push({
              account: decoded.args.account,
              amount: decoded.args.amount,
              timestamp: log.blockTimestamp ? BigInt(log.blockTimestamp) : 0n,
              transactionHash: log.transactionHash,
              logIndex: Number(BigInt(log.logIndex)),
              blockNumber: BigInt(log.blockNumber),
            })
          }
        }
      }
      const recent: Array<ClaimRow & { blockNumber: bigint }> = logs
      if (confirmedPayout && !recent.some((claim) => claim.transactionHash === confirmedPayout!.transactionHash && claim.logIndex === confirmedPayout!.logIndex)) recent.push(confirmedPayout)
      recent.sort((a, b) => {
        const blockOrder = b.blockNumber - a.blockNumber
        return blockOrder === 0n ? b.logIndex - a.logIndex : blockOrder > 0n ? 1 : -1
      })
      recent.splice(10)
      const timestamps = new Map<bigint, bigint>()
      for (const claim of recent) if (claim.timestamp > 0n) timestamps.set(claim.blockNumber, claim.timestamp)
      await withDeadline(Promise.all([...new Set(recent.filter((log) => log.timestamp === 0n).map((log) => log.blockNumber))].map(async (blockNumber) => {
        const block = await publicClient.getBlock({ blockNumber })
        timestamps.set(blockNumber, block.timestamp)
      })), deadline)
      setClaimRows(recent.map((log) => ({ account: log.account, amount: log.amount, timestamp: timestamps.get(log.blockNumber) ?? 0n, transactionHash: log.transactionHash, logIndex: log.logIndex })))
    } catch (error) {
      console.error('Recent claims request failed:', error)
      setClaimsError('Could not load recent claims. The Elysium RPC may be temporarily unavailable. Try again shortly.')
    } finally {
      loading.current=false
      setClaimsLoading(false)
    }
  }


 useEffect(()=>{void refreshClaims()},[refreshVersion])
 useEffect(()=>{const t=setInterval(()=>setClaimsNow(Date.now()),30000);return()=>clearInterval(t)},[])
 return (      <section className={s.claimsSection} id="claims">
        <div className="section-heading claims-heading"><div><p className="section-kicker">COMMUNITY REWARDS</p><h2>Recent <span className="gradient-text">claims.</span></h2></div><button className="claims-refresh" type="button" onClick={() => void refreshClaims()} disabled={claimsLoading}>{claimsLoading ? 'Loading…' : 'Refresh claims ↻'}</button></div>
        <div className="claims-card glass-card">
          <div className="claims-caption"><span>Successful vault payouts</span><span>{hypeUsdPrice === null ? 'USD estimate unavailable' : `USD estimate · 1 HYPE ≈ $${hypeUsdPrice.toLocaleString(undefined, { maximumFractionDigits: 4 })}`}</span></div>
          <div className="claims-scroll"><table className="claims-table"><thead><tr><th>Wallet</th><th>Amount</th><th>USD value</th><th>Claimed</th></tr></thead><tbody>
            {claimRows.map((claim, index) => {
              const hypeAmount = Number(formatUnits(claim.amount, 18))
              const usdValue = hypeUsdPrice === null ? null : hypeAmount * hypeUsdPrice
              return <tr key={`${claim.account}-${claim.timestamp}-${index}`}><td><a className="claim-address mono" href={`${elysium.blockExplorers.default.url}/address/${claim.account}`} target="_blank" rel="noreferrer" title={claim.account}>{displayAddress(claim.account)} <span>↗</span></a></td><td>{amount(claim.amount)} HYPE</td><td>{usdValue === null ? '—' : `$${usdValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`}</td><td title={new Date(Number(claim.timestamp) * 1000).toLocaleString()}>{formatTimeAgo(claim.timestamp, claimsNow)}</td></tr>
            })}
          </tbody></table></div>
          {claimsLoading && claimRows.length === 0 && <p className="claims-message">Loading recent claims from the vault…</p>}
          {!claimsLoading && !claimsError && claimRows.length === 0 && <p className="claims-message">{claimsScanLimited ? 'No claims found in the recent scan window.' : 'No claims have been recorded yet.'}</p>}
          {claimsError && <p className="claims-message">{claimsError}</p>}
        </div>
      </section>

)
}
