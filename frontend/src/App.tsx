import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { createPublicClient, decodeEventLog, formatUnits, getAddress, http, isAddress, parseAbiItem, parseEventLogs, toEventSelector, type Address, type Hex } from 'viem'
import { elysium, elysiumRpcUrl } from './chain'
import { giftTokenAbi, giftVaultAbi } from './contracts'

const cooldownSeconds = 10 * 60
const prizeCount = 8
const retryLabels = ['TRY AGAIN', 'NO LUCK', 'SO CLOSE', 'SPIN AGAIN'] as const
const publicClient = createPublicClient({ chain: elysium, transport: http(elysiumRpcUrl) })
const giftTokenAddress = getConfiguredAddress(import.meta.env.VITE_GIFT_TOKEN_ADDRESS)
const giftVaultAddress = getConfiguredAddress(import.meta.env.VITE_GIFT_VAULT_ADDRESS)
const giftMinimumHold = import.meta.env.VITE_GIFT_MINIMUM_HOLD?.trim()
const giftTotalSupply = import.meta.env.VITE_GIFT_TOTAL_SUPPLY?.trim()
const oracleApiUrl = import.meta.env.VITE_ORACLE_API_URL?.trim()
const claimsExplorerApiUrl = (import.meta.env.VITE_GIFT_EXPLORER_API_URL?.trim() || 'https://elyscan.fun/api/rpc').replace(/\/$/, '')
const vaultDeployBlockText = import.meta.env.VITE_GIFT_VAULT_DEPLOY_BLOCK?.trim()
const prizeClaimedEvent = parseAbiItem('event PrizeClaimed(address indexed account, uint256 amount)')
const prizeClaimedTopic = toEventSelector(prizeClaimedEvent)

type EligibilitySnapshot = {
  balance: bigint
  minimumHold: bigint
  tokenDecimals: number
  remainingSeconds: number
  pending: boolean
  vaultPaused: boolean
  claimable: bigint
  poolBalance: bigint
  availablePoolBalance: bigint
  maxPrizeAmount: bigint
}

type PoolStatus = Pick<EligibilitySnapshot, 'poolBalance' | 'availablePoolBalance' | 'maxPrizeAmount'>
type OracleSubmission = { requestId: string; winner: Address; prizeIndex: number }
type ClaimRow = { account: Address; amount: bigint; timestamp: bigint; transactionHash: Hex; logIndex: number }

function WheelLogo() {
  return <svg className="wheel-logo" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
    <circle cx="12" cy="12" r="9.2" />
    <path d="M12 2.8v7m0 4.4v7M2.8 12h7m4.4 0h7M5.5 5.5l5 5m3 3 5 5m0-13-5 5m-3 3-5 5" />
    <circle className="wheel-logo-hub" cx="12" cy="12" r="2.1" />
  </svg>
}

function getConfiguredAddress(value: string | undefined): Address | undefined {
  return value && isAddress(value) ? getAddress(value) : undefined
}

function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = seconds % 60
  return `${minutes}m ${remainingSeconds.toString().padStart(2, '0')}s`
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

function formatPrize(amount: bigint) {
  return formatUnits(amount, 18).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '')
}

function formatTokenAmount(amount: bigint, decimals: number) {
  const [integer, fraction = ''] = formatUnits(amount, decimals).split('.')
  const groupedInteger = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const trimmedFraction = fraction.replace(/0+$/, '')
  return trimmedFraction ? `${groupedInteger}.${trimmedFraction}` : groupedInteger
}

function displayAddress(address: Address | undefined) {
  return address ? `${address.slice(0, 8)}…${address.slice(-6)}` : 'Not configured'
}

function withDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now()
  if (remaining <= 0) return Promise.reject(new Error('Recent claims request timed out.'))
  let timeoutId = 0
  const timeout = new Promise<T>((_, reject) => {
    timeoutId = window.setTimeout(() => reject(new Error('Recent claims request timed out.')), remaining)
  })
  return Promise.race([promise, timeout]).finally(() => window.clearTimeout(timeoutId))
}

function displayRelayUrl() {
  if (!oracleApiUrl) return 'not configured'
  try {
    const url = new URL(oracleApiUrl)
    return `${url.origin}${url.pathname.replace(/\/$/, '')}`
  } catch {
    return oracleApiUrl.split(/[?#]/, 1)[0]
  }
}

function friendlyError(error: unknown, fallback: string) {
  console.error('Frontend action failed:', error)
  let current = error
  const codes: number[] = []
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (typeof current === 'object' && 'code' in current && typeof current.code === 'number') codes.push(current.code)
    current = typeof current === 'object' && 'cause' in current ? current.cause : null
  }
  if (codes.includes(4001)) return 'Request cancelled in your wallet.'
  if (codes.includes(4902)) return `Add ${elysium.name} to your wallet and try again.`
  if (codes.includes(-32002)) return 'Check your wallet. It already has a request waiting for approval.'
  const message = error instanceof Error ? error.message.toLowerCase() : ''
  if (message.includes('user rejected') || message.includes('user denied')) return 'Request cancelled in your wallet.'
  if (message.includes('insufficient funds')) return 'Your wallet needs more HYPE to cover the transaction gas.'
  if (message.includes('vault is paused') || message.includes('notpaused')) return 'The reward vault is paused. Please try again after it is reopened.'
  if (message.includes('holding requirement') || message.includes('does not meet')) return 'This address does not meet the $WHEEL holding requirement.'
  if (message.includes('already being resolved') || message.includes('pending spin')) return 'A spin for this address is already being resolved. Refresh eligibility in a moment.'
  if (message.includes('cooldown')) return 'This address is still in its 10-minute cooldown. Refresh eligibility to see the remaining time.'
  if (message.includes('reward pool cannot cover') || message.includes('selected prize is not currently available')) return 'The reward pool cannot cover this spin right now. Please try again after it is funded.'
  if (message.includes('failed to fetch') || message.includes('networkerror') || message.includes('load failed')) return `Could not reach the relay at ${displayRelayUrl()}. Check that the URL is correct and the relay is online, then try again.`
  if (message.includes('execution reverted') || message.includes('rpc error') || message.includes('nonce')) return 'The relay could not submit the spin transaction. Check the relay service logs and signer balance.'
  if (message.includes('unexpected token') || message.includes('json')) return 'The spin relay returned an invalid response. Check that the deployed relay is running the current version.'
  return fallback
}

function App() {
  const [claimsNow, setClaimsNow] = useState(() => Date.now())
  const [hypeUsdPrice, setHypeUsdPrice] = useState<number | null>(null)
  const [wallet, setWallet] = useState<Address | null>(null)
  const [addressInput, setAddressInput] = useState('')
  const [snapshot, setSnapshot] = useState<EligibilitySnapshot | null>(null)
  const [checking, setChecking] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [poolStatus, setPoolStatus] = useState<PoolStatus | null>(null)
  const [wheelPrizes, setWheelPrizes] = useState<bigint[]>(() => Array<bigint>(prizeCount).fill(0n))
  const [wheelRotation, setWheelRotation] = useState(0)
  const [wheelSpinning, setWheelSpinning] = useState(false)
  const [spinOutcome, setSpinOutcome] = useState<'win' | 'miss' | 'pending' | 'error' | null>(null)
  const [resultPrizeAmount, setResultPrizeAmount] = useState<bigint | null>(null)
  const [toastVisible, setToastVisible] = useState(false)
  const [poolLoading, setPoolLoading] = useState(false)
  const [claimRows, setClaimRows] = useState<ClaimRow[]>([])
  const [claimsLoading, setClaimsLoading] = useState(false)
  const [claimsError, setClaimsError] = useState('')
  const [claimsScanLimited, setClaimsScanLimited] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const interval = window.setInterval(() => setClaimsNow(Date.now()), 30_000)
    return () => window.clearInterval(interval)
  }, [])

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
  const [oracleSubmission, setOracleSubmission] = useState<OracleSubmission | null>(() => {
    try {
      const stored = localStorage.getItem('gift-pending-oracle-submission')
      if (!stored) return null
      const value = JSON.parse(stored) as OracleSubmission
      return /^\d+$/.test(value.requestId) && isAddress(value.winner) && Number.isInteger(value.prizeIndex) && value.prizeIndex >= 0 && value.prizeIndex < 8
        ? { ...value, winner: getAddress(value.winner) }
        : null
    } catch {
      return null
    }
  })

  const checkEligibility = async (account: Address | null = wallet, quiet = false) => {
    if (!account) {
      if (!quiet) setNotice('Enter an Elysium wallet address to check eligibility.')
      return
    }
    if (!giftTokenAddress || !giftVaultAddress) {
      setSnapshot(null)
      if (!quiet) setNotice('Set VITE_GIFT_TOKEN_ADDRESS and VITE_GIFT_VAULT_ADDRESS to enable on-chain checks.')
      return
    }

    if (!quiet) setChecking(true)
    try {
      const [reads, poolBalance, availablePoolBalance, maxPrizeAmount, prizeAmounts] = await Promise.all([
        Promise.all([
          publicClient.readContract({ address: giftTokenAddress, abi: giftTokenAbi, functionName: 'balanceOf', args: [account] }),
          publicClient.readContract({ address: giftVaultAddress, abi: giftVaultAbi, functionName: 'minimumHold' }),
          publicClient.readContract({ address: giftTokenAddress, abi: giftTokenAbi, functionName: 'decimals' }),
          publicClient.readContract({ address: giftVaultAddress, abi: giftVaultAbi, functionName: 'lastSpinAt', args: [account] }),
          publicClient.readContract({ address: giftVaultAddress, abi: giftVaultAbi, functionName: 'hasPendingSpin', args: [account] }),
          publicClient.readContract({ address: giftVaultAddress, abi: giftVaultAbi, functionName: 'paused' }),
          publicClient.readContract({ address: giftVaultAddress, abi: giftVaultAbi, functionName: 'claimable', args: [account] }),
          publicClient.getBlock({ blockTag: 'latest' }),
        ]),
        publicClient.getBalance({ address: giftVaultAddress }),
        publicClient.readContract({ address: giftVaultAddress, abi: giftVaultAbi, functionName: 'availablePoolBalance' }),
        publicClient.readContract({ address: giftVaultAddress, abi: giftVaultAbi, functionName: 'maxPrizeAmount' }),
        Promise.all(Array.from({ length: prizeCount }, (_, index) => publicClient.readContract({ address: giftVaultAddress, abi: giftVaultAbi, functionName: 'prizeAmounts', args: [BigInt(index)] }))),
      ])
      const [balance, minimumHold, tokenDecimals, lastSpinAt, pending, vaultPaused, claimable, block] = reads
      const cooldownEndsAt = lastSpinAt + BigInt(cooldownSeconds)
      const remainingSeconds = Number(cooldownEndsAt > block.timestamp ? cooldownEndsAt - block.timestamp : 0n)
      const nextSnapshot = { balance, minimumHold, tokenDecimals, remainingSeconds, pending, vaultPaused, claimable, poolBalance, availablePoolBalance, maxPrizeAmount }
      setSnapshot(nextSnapshot)
      setPoolStatus({ poolBalance, availablePoolBalance, maxPrizeAmount })
      setWheelPrizes(prizeAmounts)
      if (!quiet) {
        if (vaultPaused) setNotice('The reward vault is paused. Please check again later.')
        else if (pending) setNotice('Your spin is being resolved. This may take a little while.')
        else if (balance < minimumHold) setNotice('This address does not currently meet the $WHEEL holding requirement.')
        else if (remainingSeconds > 0) setNotice(`Your next spin is available in ${formatDuration(remainingSeconds)}.`)
        else if (maxPrizeAmount === 0n) setNotice('The vault prize table is not configured yet.')
        else if (availablePoolBalance < maxPrizeAmount) setNotice('The available vault balance is below the largest prize. Spins are paused until it is funded.')
        else setNotice('Eligible! This address has a spin available.')
      }
    } catch (error) {
      setSnapshot(null)
      if (!quiet) setNotice(friendlyError(error, 'Could not check eligibility. The Elysium network may be temporarily unavailable.'))
    } finally {
      if (!quiet) setChecking(false)
    }
  }

  const refreshPool = async (showStatus = false) => {
    if (!giftVaultAddress) {
      setPoolStatus(null)
      if (showStatus) setNotice('Set VITE_GIFT_VAULT_ADDRESS to read the live pool balance.')
      return
    }
    setPoolLoading(true)
    try {
      const [poolBalance, availablePoolBalance, maxPrizeAmount, prizeAmounts] = await Promise.all([
        publicClient.getBalance({ address: giftVaultAddress }),
        publicClient.readContract({ address: giftVaultAddress, abi: giftVaultAbi, functionName: 'availablePoolBalance' }),
        publicClient.readContract({ address: giftVaultAddress, abi: giftVaultAbi, functionName: 'maxPrizeAmount' }),
        Promise.all(Array.from({ length: prizeCount }, (_, index) => publicClient.readContract({ address: giftVaultAddress, abi: giftVaultAbi, functionName: 'prizeAmounts', args: [BigInt(index)] }))),
      ])
      setPoolStatus({ poolBalance, availablePoolBalance, maxPrizeAmount })
      setWheelPrizes(prizeAmounts)
      if (showStatus) setNotice('Live Elysium vault balance refreshed.')
    } catch (error) {
      setPoolStatus(null)
      if (showStatus) setNotice(friendlyError(error, 'Could not refresh the reward pool. The Elysium network may be temporarily unavailable.'))
    } finally {
      setPoolLoading(false)
    }
  }

  const refreshClaims = async (payoutTxHash?: Hex) => {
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
      setClaimsLoading(false)
    }
  }

  const checkAddress = async () => {
    const enteredAddress = addressInput.trim()
    if (!isAddress(enteredAddress)) {
      setNotice('Enter a valid Elysium wallet address.')
      setSnapshot(null)
      setWallet(null)
      return
    }
    const account = getAddress(enteredAddress)
    setWallet(account)
    setSnapshot(null)
    setNotice('Checking $WHEEL balance and spin status on Elysium…')
    await checkEligibility(account)
  }

  const clearAddress = () => {
    setAddressInput('')
    setWallet(null)
    setSnapshot(null)
    setNotice('Enter an Elysium wallet address to check eligibility.')
  }

  const pasteAddress = async () => {
    try {
      if (!navigator.clipboard?.readText) throw new Error('Clipboard access is unavailable.')
      const pastedAddress = (await navigator.clipboard.readText()).trim()
      if (!pastedAddress) {
        setNotice('Your clipboard is empty. Copy a wallet address, then try again.')
        return
      }
      setAddressInput(pastedAddress)
      setWallet(null)
      setSnapshot(null)
      setNotice('Address pasted. Check eligibility when ready.')
    } catch {
      setNotice('Could not read the clipboard. Allow clipboard access or paste the address manually.')
    }
  }

  const copyAddress = async (address: Address | undefined, label: string) => {
    if (!address) {
      setNotice(`Set ${label === 'token' ? 'VITE_GIFT_TOKEN_ADDRESS' : 'VITE_GIFT_VAULT_ADDRESS'} to enable copying.`)
      return
    }
    try {
      await navigator.clipboard.writeText(address)
      setNotice(`${label === 'token' ? '$WHEEL token' : 'Reward vault'} address copied.`)
    } catch {
      setNotice('Clipboard access is unavailable in this browser.')
    }
  }

  const submitOracleOutcome = async (submission: OracleSubmission) => {
    if (!oracleApiUrl) throw new Error('VITE_ORACLE_API_URL is not configured.')
    const response = await fetch(`${oracleApiUrl.replace(/\/$/, '')}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(submission),
    })
    const result = await response.json() as { resolved?: boolean; prizeAmount?: string; payoutTxHash?: Hex; error?: string }
    if (!response.ok || !result.resolved) throw new Error(result.error ?? 'The oracle did not complete the spin payout.')
    localStorage.removeItem('gift-pending-oracle-submission')
    setOracleSubmission(null)
    return result
  }

  const retryOracleSubmission = async () => {
    if (!oracleSubmission || oracleSubmission.winner !== wallet) return
    setSubmitting(true)
    try {
      const result = await submitOracleOutcome(oracleSubmission)
      await checkEligibility(wallet, true)
      const amount = BigInt(result.prizeAmount ?? '0')
      if (amount > 0n) {
        setResultPrizeAmount(amount)
        setSpinOutcome('win')
        setNotice(`${formatPrize(amount)} HYPE has been sent to ${displayAddress(wallet)}.`)
        await refreshClaims(result.payoutTxHash)
      } else {
        setSpinOutcome('miss')
        setNotice('Spin resolved. No HYPE prize was won this time.')
      }
    } catch (error) {
      setNotice(friendlyError(error, 'The reward result could not be submitted. Try again shortly.'))
    } finally {
      setSubmitting(false)
    }
  }

  const spin = async () => {
    if (!wallet || !giftVaultAddress || !canSpin) return
    setSubmitting(true)
    setSpinOutcome(null)
    setResultPrizeAmount(null)
    const requestController = new AbortController()
    const requestTimeout = window.setTimeout(() => requestController.abort(), 45_000)
    try {
      if (!oracleApiUrl) throw new Error('VITE_ORACLE_API_URL is not configured to submit the sponsored spin.')

      setNotice('The relay is checking eligibility and drawing a prize…')
      const response = await fetch(`${oracleApiUrl.replace(/\/$/, '')}/spin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wallet }),
        signal: requestController.signal,
      })
      const result = await response.json() as { requestId?: string; winner?: Address; prizeIndex?: number; prizeAmount?: string; resolved?: boolean; payoutTxHash?: `0x${string}`; error?: string }
      if (!response.ok && response.status !== 202) throw new Error(result.error ?? 'The sponsored spin could not be submitted.')
      const prizeIndex = result.prizeIndex
      if (!Number.isInteger(prizeIndex) || prizeIndex! < 0 || prizeIndex! >= prizeCount) throw new Error('The relay returned an invalid wheel result.')
      setWheelSpinning(true)
      setWheelRotation((current) => {
        const currentAngle = ((current % 360) + 360) % 360
        const targetAngle = (360 - (prizeIndex! * 45 + 22.5)) % 360
        const extraAngle = (targetAngle - currentAngle + 360) % 360
        return current + 360 * 9 + extraAngle
      })
      setNotice('The wheel is spinning. Good luck!')
      await new Promise((resolve) => window.setTimeout(resolve, 8200))
      setWheelSpinning(false)
      const won = BigInt(result.prizeAmount ?? '0') > 0n
      setSpinOutcome(response.status === 202 ? null : won ? 'win' : 'miss')
      setResultPrizeAmount(wheelPrizes[prizeIndex!])
      if (response.status === 202 && result.requestId && result.winner) {
        const submission = { requestId: result.requestId, winner: result.winner, prizeIndex: prizeIndex! }
        localStorage.setItem('gift-pending-oracle-submission', JSON.stringify(submission))
        setOracleSubmission(submission)
        setSpinOutcome('pending')
        setNotice('The wheel result is recorded, but reward settlement is pending. Retry in a moment.')
      } else {
        setNotice(won ? `Congratulations! ${formatPrize(BigInt(result.prizeAmount ?? '0'))} HYPE has been sent to ${displayAddress(wallet)}.` : 'No prize this time. This address can spin again in 10 minutes.')
        localStorage.removeItem('gift-pending-oracle-submission')
        setOracleSubmission(null)
        if (won) void refreshClaims(result.payoutTxHash)
      }
      void checkEligibility(wallet, true)
    } catch (error) {
      setWheelSpinning(false)
      setSpinOutcome('error')
      setSnapshot(null)
      if (requestController.signal.aborted) {
        setNotice(`The relay at ${displayRelayUrl()} took too long to respond. Refresh eligibility before trying again; the request may still be processing.`)
      } else {
        setNotice(friendlyError(error, `${error}The spin could not be completed. Refresh eligibility before trying again.`))
      }
      void checkEligibility(wallet, true)
    } finally {
      window.clearTimeout(requestTimeout)
      setSubmitting(false)
    }
  }

  useEffect(() => {
    if (!spinOutcome) {
      setToastVisible(false)
      return
    }
    setToastVisible(true)
    if (spinOutcome === 'pending') return
    const timeout = window.setTimeout(() => setToastVisible(false), 6000)
    return () => window.clearTimeout(timeout)
  }, [spinOutcome])

  useEffect(() => {
    if (!wallet || !snapshot || snapshot.remainingSeconds === 0) return
    const timer = window.setInterval(() => {
      setSnapshot((current) => current ? { ...current, remainingSeconds: Math.max(0, current.remainingSeconds - 1) } : null)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [wallet, snapshot?.remainingSeconds])

  useEffect(() => {
    if (!wallet || !snapshot?.pending) return
    const timer = window.setInterval(() => { void checkEligibility(wallet, true) }, 10_000)
    return () => window.clearInterval(timer)
  }, [wallet, snapshot?.pending])

  useEffect(() => {
    const refresh = () => {
      void refreshPool()
      if (wallet) void checkEligibility(wallet, true)
    }
    refresh()
    const timer = window.setInterval(refresh, 15_000)
    return () => window.clearInterval(timer)
  }, [wallet])

  useEffect(() => {
    void refreshClaims()
  }, [])

  const canSpin = Boolean(wallet && snapshot && oracleApiUrl && !snapshot.vaultPaused && !snapshot.pending && snapshot.balance >= snapshot.minimumHold && snapshot.remainingSeconds === 0 && snapshot.maxPrizeAmount > 0n && snapshot.availablePoolBalance >= snapshot.maxPrizeAmount)
  const eligible = Boolean(snapshot && snapshot.balance >= snapshot.minimumHold)
  const eligibilityMessage = snapshot
    ? snapshot.vaultPaused ? 'The reward vault is paused.'
      : snapshot.pending ? oracleSubmission?.winner === wallet && notice ? notice : 'This address’s spin is being resolved by the relay.'
        : !eligible ? 'This address does not meet the $WHEEL holding requirement.'
          : snapshot.remainingSeconds > 0 ? `Your next spin is available in ${formatDuration(snapshot.remainingSeconds)}.`
            : snapshot.maxPrizeAmount === 0n ? 'The vault prize table is not configured yet.'
              : snapshot.availablePoolBalance < snapshot.maxPrizeAmount ? `Pool needs at least ${formatUnits(snapshot.maxPrizeAmount, 18)} HYPE available for the largest prize.`
                : !oracleApiUrl ? 'The spin oracle relay is not configured.'
                : 'Eligible! This address has a spin available.'
    : notice

  return (
    <main className="relative isolate overflow-hidden">
      <div className="ambient ambient-one" /><div className="ambient ambient-two" />
      <header className="topbar shell mx-auto flex w-[min(1120px,calc(100%-64px))] items-center justify-between max-[640px]:w-[calc(100%-36px)]">
        <a href="#top" className="brand" aria-label="$WHEEL home"><span className="brand-mark"><WheelLogo /></span><span>$WHEEL<span className="brand-period">.</span></span></a>
        <nav className="nav-links"><a href="#pool">Reward pool</a><a href="#wheel">Spin</a><a href="#token">Token</a><a href="#buy">How to buy</a></nav>
        <div className="top-actions">{/*<span className="network"><i /> {elysium.name.toUpperCase()}</span><button className="sound-button" onClick={() => setSound(!sound)} aria-label="Toggle sound">{sound ? '♫' : '♪'} <span>{sound ? 'Sound on' : 'Sound off'}</span></button>*/}<a className="nav-cta" href="#wheel">Play now <span>↗</span></a></div>
      </header>

      <section className="hero shell mx-auto grid w-[min(1120px,calc(100%-64px))] grid-cols-2 items-center max-[640px]:w-[calc(100%-36px)] max-[640px]:grid-cols-1" id="top">
        <div className="hero-copy">
          <div className="eyebrow"><span className="eyebrow-dot" /> ELYSIUM · HOLDER REWARDS</div>
          <h1>Put your<br />$WHEEL to <span className="gradient-text">work.</span></h1>
          <p className="hero-lede">Check a holder address, review the prize slots, and spin for HYPE. Winners are paid directly by the vault.</p>
          <div className="hero-actions"><a className="button-primary" href="#wheel">Enter the draw <span>↘</span></a><span className="free-note"><span>•</span> One spin every 10 minutes</span></div>
        </div>
        <div className="hero-pool" id="pool">
          <div className="pool-label"><span className="status-live"><i /> LIVE VAULT</span><button className="refresh-button" onClick={() => { void refreshPool(true); if (wallet) void checkEligibility(wallet, true) }} disabled={poolLoading} aria-label="Refresh pool balance">{poolLoading ? '…' : '↻'}</button></div>
          <p className="hero-pool-label">AVAILABLE POOL BALANCE</p>
          <div className="hero-pool-amount">{poolStatus ? formatUnits(poolStatus.poolBalance, 18) : '—'} <span>HYPE</span></div>
          <p className="pool-usd">{poolStatus ? `Available for spins: ${formatUnits(poolStatus.availablePoolBalance, 18)} HYPE` : giftVaultAddress ? poolLoading ? 'Fetching live balance…' : 'Vault balance unavailable' : 'Set VITE_GIFT_VAULT_ADDRESS to read the live pool'}</p>
          <div className="hero-pool-meta"><div><span>TOP PRIZE</span><strong>{poolStatus ? `${formatUnits(poolStatus.maxPrizeAmount, 18)} HYPE` : '—'}</strong></div><div><span>POOL STATUS</span><strong className="vault-status"><i />{poolStatus ? poolStatus.maxPrizeAmount === 0n ? 'Not configured' : poolStatus.availablePoolBalance >= poolStatus.maxPrizeAmount ? 'Ready' : 'Needs funding' : 'Connecting'}</strong></div></div>
        </div>
      </section>

      <section className="wheel-section shell mx-auto w-[min(1120px,calc(100%-64px))] max-[640px]:w-[calc(100%-36px)]" id="wheel">
        <div className="section-heading"><div><p className="section-kicker">SPIN TERMINAL · 01</p><h2>Check in. <span className="gradient-text">Take a turn.</span></h2></div><span className="cooldown-pill"><span>◷</span> 1 spin / 10 minutes</span></div>
        <div className="game-grid grid grid-cols-2 gap-[18px] max-[640px]:grid-cols-1">
          <div className="play-card glass-card">
            <div className="play-step"><span>01</span><span className="step-line" /><span>HOLDER CHECK</span></div>
            <h3>Enter a<br />wallet <span className="gradient-text">address.</span></h3>
            <p className="play-description">No wallet connection needed. We check the entered address’s $WHEEL balance and spin cooldown on Elysium.</p>
            <label className="address-input-label" htmlFor="eligible-address">ELYSIUM WALLET ADDRESS</label>
            <div className="address-input-row"><input id="eligible-address" className="eligible-address-input" value={addressInput} onChange={(event) => { setAddressInput(event.target.value); setWallet(null); setSnapshot(null); setNotice('') }} onKeyDown={(event) => { if (event.key === 'Enter') void checkAddress() }} placeholder="0x…" autoComplete="off" spellCheck={false} disabled={submitting} /><button className="button-secondary address-paste" onClick={() => void pasteAddress()} type="button" disabled={submitting}>Paste</button></div>
            <div className="address-actions"><button className="button-primary connect-button" onClick={() => void checkAddress()} disabled={checking || submitting}>{checking ? 'Checking address…' : 'Check eligibility'} <span>↗</span></button>{wallet && <button className="address-clear" onClick={clearAddress} type="button" disabled={submitting}>CLEAR</button>}</div>
            {!giftTokenAddress || !giftVaultAddress || !oracleApiUrl ? <p className="config-notice">Add VITE_GIFT_TOKEN_ADDRESS, VITE_GIFT_VAULT_ADDRESS, and VITE_ORACLE_API_URL to enable spins and on-chain checks.</p> : <>
              {wallet && <button className="button-secondary check-button" onClick={() => void checkEligibility()} disabled={checking}>{checking ? 'Reading Elysium…' : 'Refresh eligibility'} <span>↻</span></button>}
              {snapshot && <div className="eligibility-stats"><div><span>$WHEEL BALANCE</span><strong>{formatTokenAmount(snapshot.balance, snapshot.tokenDecimals)}</strong></div><div><span>MINIMUM HOLD</span><strong>{formatTokenAmount(snapshot.minimumHold, snapshot.tokenDecimals)} $WHEEL</strong></div><div><span>SPIN STATUS</span><strong>{snapshot.pending ? 'Resolving' : snapshot.remainingSeconds > 0 ? formatDuration(snapshot.remainingSeconds) : 'Available'}</strong></div></div>}
              {eligibilityMessage && <div className={`notice ${canSpin ? 'notice-success' : ''}`} role="status"><span>{canSpin ? '✓' : 'ⓘ'}</span>{eligibilityMessage}</div>}
              {oracleSubmission && oracleSubmission.winner === wallet && <button className="button-secondary check-button" onClick={() => void retryOracleSubmission()} disabled={submitting}>{submitting ? 'Submitting result…' : 'Retry oracle submission'} <span>↻</span></button>}
            </>}
            <div className="play-divider" />
            <p className="play-fineprint">The relay submits the spin and sends any HYPE prize directly to the entered address. No wallet transaction is needed.</p>
          </div>
          <div className="wheel-card glass-card">
            <div className="wheel-topline"><span>PRIZE SELECTOR</span><span className="mono muted">8 OUTCOMES</span></div>
            <div className={`wheel-stage${wheelSpinning ? ' wheel-stage-spinning' : ''}`}><div className="wheel-pointer" /> <div className={`wheel${wheelSpinning ? ' wheel-spinning' : ''}`} style={{ transform: `rotate(${wheelRotation}deg)` }}><div className="wheel-labels">{wheelPrizes.map((amount, i) => { const angle = (i * 45 + 22.5) * Math.PI / 180; let textAngle = i * 45 - 67.5; if (textAngle > 90) textAngle -= 180; if (textAngle <= -90) textAngle += 180; return <span key={`slice-${i}`} style={{ left: `${50 + Math.sin(angle) * 34}%`, top: `${50 - Math.cos(angle) * 34}%`, transform: `translate(-50%, -50%) rotate(${textAngle}deg)` }}>{amount === 0n ? retryLabels[(i - 1) % retryLabels.length] : `${formatPrize(amount)} HYPE`}</span> })}</div><div className="wheel-center"><WheelLogo /></div></div>{spinOutcome === 'win' && <div className="celebration-bubbles" aria-hidden="true">{Array.from({ length: 18 }, (_, i) => <span key={`cheer-${i}`} className="cheer-bubble" style={{ left: `${(i * 37) % 100}%`, animationDelay: `${(i % 6) * 0.11}s` }}>{['🎉', 'HYPE', '🎊', '$'][i % 4]}</span>)}</div>}</div>
            <p className="wheel-caption">Eight slices. One lucky moment.</p>
            <button className="button-primary spin-button spin-card-button" onClick={() => void spin()} disabled={!canSpin || submitting}>{submitting ? wheelSpinning ? 'Spinning…' : 'Resolving…' : snapshot?.pending ? 'Spin resolving…' : snapshot && snapshot.remainingSeconds > 0 ? `Available in ${formatDuration(snapshot.remainingSeconds)}` : 'Spin the wheel'} <span>→</span></button>
          </div>
        </div>
        {spinOutcome && toastVisible && createPortal(<div className={`spin-toast ${spinOutcome}`} role="status" aria-live="polite"><span>{spinOutcome === 'win' ? <>🎉 Nice spin! <strong>{formatPrize(resultPrizeAmount ?? 0n)} HYPE</strong> was sent to {displayAddress(wallet ?? undefined)}.</> : spinOutcome === 'miss' ? <><span className="sorry-bounce" aria-hidden="true">🙁</span> No luck this time. <strong>This address can spin again in 10 minutes.</strong></> : spinOutcome === 'pending' ? oracleSubmission ? <>Spin submitted. Oracle settlement is pending. Use <strong>Retry oracle submission</strong> when available.</> : <>The wheel has stopped. Waiting for the relay to confirm your result…</> : notice}</span><button className="toast-dismiss" type="button" onClick={() => setToastVisible(false)} aria-label="Dismiss spin result">×</button></div>, document.body)}
        
      </section>
      
      <section className="claims-section shell mx-auto w-[min(1120px,calc(100%-64px))] max-[640px]:w-[calc(100%-36px)]" id="claims">
        <div className="section-heading claims-heading"><div><p className="section-kicker">COMMUNITY REWARDS</p><h2>Recent <span className="gradient-text">claims.</span></h2></div><button className="claims-refresh" type="button" onClick={() => void refreshClaims()} disabled={claimsLoading}>{claimsLoading ? 'Loading…' : 'Refresh claims ↻'}</button></div>
        <div className="claims-card glass-card">
          <div className="claims-caption"><span>Successful vault payouts</span><span>{hypeUsdPrice === null ? 'USD estimate unavailable' : `USD estimate · 1 HYPE ≈ $${hypeUsdPrice.toLocaleString(undefined, { maximumFractionDigits: 4 })}`}</span></div>
          <div className="claims-scroll"><table className="claims-table"><thead><tr><th>Wallet</th><th>Amount</th><th>USD value</th><th>Claimed</th></tr></thead><tbody>
            {claimRows.map((claim, index) => {
              const hypeAmount = Number(formatUnits(claim.amount, 18))
              const usdValue = hypeUsdPrice === null ? null : hypeAmount * hypeUsdPrice
              return <tr key={`${claim.account}-${claim.timestamp}-${index}`}><td><a className="claim-address mono" href={`${elysium.blockExplorers.default.url}/address/${claim.account}`} target="_blank" rel="noreferrer" title={claim.account}>{displayAddress(claim.account)} <span>↗</span></a></td><td>{formatPrize(claim.amount)} HYPE</td><td>{usdValue === null ? '—' : `$${usdValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`}</td><td title={new Date(Number(claim.timestamp) * 1000).toLocaleString()}>{formatTimeAgo(claim.timestamp, claimsNow)}</td></tr>
            })}
          </tbody></table></div>
          {claimsLoading && claimRows.length === 0 && <p className="claims-message">Loading recent claims from the vault…</p>}
          {!claimsLoading && !claimsError && claimRows.length === 0 && <p className="claims-message">{claimsScanLimited ? 'No claims found in the recent scan window.' : 'No claims have been recorded yet.'}</p>}
          {claimsError && <p className="claims-message">{claimsError}</p>}
        </div>
      </section>

      <section className="token-section shell mx-auto grid w-[min(1120px,calc(100%-64px))] grid-cols-[.75fr_1.25fr] items-center gap-[95px] max-[640px]:w-[calc(100%-36px)] max-[640px]:grid-cols-1" id="token">
        <div className="token-intro glass-card">
          <p className="section-kicker">THE TOKEN · ELYSIUM</p>
          <h2>$WHEEL holders can take part<br className="token-heading-break" /> in HYPE rewards.</h2>
          <p className="token-intro-description">Trading fees fund the shared reward vault. Eligible holders can enter their Elysium address, check the current prize pool, and spin once every ten minutes.</p>
          <a className="text-link" href={elysium.blockExplorers.default.url} target="_blank" rel="noreferrer">Explore Elysium <span>↗</span></a>
        </div>
        <div className="token-details glass-card"><div className="detail-row"><span>TOKEN</span><strong>$WHEEL <small>ERC-20</small></strong></div><div className="detail-row"><span>NETWORK</span><strong><i className="network-dot" /> {elysium.name}</strong></div><div className="detail-row"><span>NATIVE ASSET</span><strong>HYPE</strong></div><div className="detail-row"><span>TOKEN CONTRACT</span><strong className="address-row"><span title={giftTokenAddress}>{displayAddress(giftTokenAddress)}</span><button aria-label="Copy token address" onClick={() => void copyAddress(giftTokenAddress, 'token')}>⧉</button></strong></div><div className="detail-row"><span>REWARD VAULT</span><strong className="address-row"><span title={giftVaultAddress}>{displayAddress(giftVaultAddress)}</span><button aria-label="Copy vault address" onClick={() => void copyAddress(giftVaultAddress, 'vault')}>⧉</button></strong></div><div className="token-stats"><div><span>MINIMUM HOLD</span><strong>{giftMinimumHold ? `${giftMinimumHold} $WHEEL` : 'Not configured'}</strong></div><div><span>TOTAL SUPPLY</span><strong>{giftTotalSupply ? `${giftTotalSupply} $WHEEL` : 'Not configured'}</strong></div></div><div className="details-foot"><span>Chain ID {elysium.id} · HYPE gas</span><span className="status-live"><i /> ELYSIUM</span></div></div>
      </section>

      <section className="buy-section shell mx-auto w-[min(1120px,calc(100%-64px))] max-[640px]:w-[calc(100%-36px)]" id="buy">
        <div className="section-heading"><div><p className="section-kicker">NEW TO $WHEEL?</p><h2>Hold $WHEEL.<br /><span className="gradient-text">Spin for HYPE.</span></h2></div><span className="buy-side-note">A quick guide from<br />wallet to first spin.</span></div>
        <div className="rewards-explainer glass-card"><p className="section-kicker">HOW TO JOIN</p><p className="rewards-intro">$WHEEL is a community token on {elysium.name}. Trading fees from $WHEEL fund the reward vault, which holds HYPE for the prize pool. To get started, create an Elysium-compatible wallet, fund it with HYPE, then swap for $WHEEL on an Elysium DEX. Enter that wallet address here to check eligibility and spin.</p><div className="reward-facts"><div><strong>01 <span>Hold</span></strong><p>Keep at least {giftMinimumHold ? `${giftMinimumHold} $WHEEL` : 'the configured minimum'} in an Elysium wallet. The vault checks the address’s balance.</p></div><div><strong>02 <span>Spin</span></strong><p>Eligible addresses can spin once every 10 minutes. The relay submits the spin and covers its gas.</p></div><div><strong>03 <span>Receive</span></strong><p>When a spin wins, the vault sends HYPE straight to the entered address. No wallet connection or claim transaction is needed. A spin can also land on a no-prize slice.</p></div></div></div>
      </section>

      <footer className="footer shell mx-auto flex w-[min(1120px,calc(100%-64px))] items-center justify-between max-[640px]:w-[calc(100%-36px)]"><a href="#top" className="brand"><span className="brand-mark"><WheelLogo /></span><span>$WHEEL<span className="brand-period">.</span></span></a><span>Built for the $WHEEL holders community. Wheel Spins are for fun; prizes are not guaranteed.</span><span className="mono">{elysium.name.toUpperCase()} · {elysium.id}</span></footer>
    </main>
  )
}

export default App
