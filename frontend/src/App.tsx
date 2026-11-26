import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { createPublicClient, createWalletClient, custom, formatUnits, getAddress, http, isAddress, parseAbiItem, type Address } from 'viem'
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
const vaultDeployBlockText = import.meta.env.VITE_GIFT_VAULT_DEPLOY_BLOCK?.trim()
const hypeUsdPriceText = import.meta.env.VITE_HYPE_USD_PRICE?.trim()
const hypeUsdPrice = hypeUsdPriceText && Number.isFinite(Number(hypeUsdPriceText)) && Number(hypeUsdPriceText) > 0 ? Number(hypeUsdPriceText) : null
const prizeClaimedEvent = parseAbiItem('event PrizeClaimed(address indexed account, uint256 amount)')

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
type ClaimRow = { account: Address; amount: bigint; timestamp: bigint }

const spinAuthorizationTypes = {
  SpinAuthorization: [
    { name: 'wallet', type: 'address' },
    { name: 'prizeIndex', type: 'uint8' },
    { name: 'lastSpinAt', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const

function getConfiguredAddress(value: string | undefined): Address | undefined {
  return value && isAddress(value) ? getAddress(value) : undefined
}

async function switchToElysium(provider: NonNullable<Window['ethereum']>) {
  const client = createWalletClient({ chain: elysium, transport: custom(provider) })
  try {
    await client.switchChain({ id: elysium.id })
  } catch (error) {
    if ((error as { code?: number }).code !== 4902) throw error
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId: `0x${elysium.id.toString(16)}`,
        chainName: elysium.name,
        nativeCurrency: elysium.nativeCurrency,
        rpcUrls: elysium.rpcUrls.default.http,
        blockExplorerUrls: [elysium.blockExplorers.default.url],
      }],
    })
    await client.switchChain({ id: elysium.id })
  }
}

function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = seconds % 60
  return `${minutes}m ${remainingSeconds.toString().padStart(2, '0')}s`
}

function formatPrize(amount: bigint) {
  return formatUnits(amount, 18).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '')
}

function displayAddress(address: Address | undefined) {
  return address ? `${address.slice(0, 8)}…${address.slice(-6)}` : 'Not configured'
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
  return fallback
}

function App() {
  const [wallet, setWallet] = useState<Address | null>(null)
  const [snapshot, setSnapshot] = useState<EligibilitySnapshot | null>(null)
  const [checking, setChecking] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [claiming, setClaiming] = useState(false)
  const [poolStatus, setPoolStatus] = useState<PoolStatus | null>(null)
  const [wheelPrizes, setWheelPrizes] = useState<bigint[]>(() => Array<bigint>(prizeCount).fill(0n))
  const [wheelRotation, setWheelRotation] = useState(0)
  const [wheelSpinning, setWheelSpinning] = useState(false)
  const [spinOutcome, setSpinOutcome] = useState<'win' | 'miss' | null>(null)
  const [resultPrizeAmount, setResultPrizeAmount] = useState<bigint | null>(null)
  const [toastVisible, setToastVisible] = useState(false)
  const [claimToastVisible, setClaimToastVisible] = useState(false)
  const [claimedAmount, setClaimedAmount] = useState<bigint | null>(null)
  const [poolLoading, setPoolLoading] = useState(false)
  const [claimRows, setClaimRows] = useState<ClaimRow[]>([])
  const [claimsLoading, setClaimsLoading] = useState(false)
  const [claimsError, setClaimsError] = useState('')
  const [notice, setNotice] = useState('')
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
      if (!quiet) setNotice('Connect your Elysium wallet to check eligibility.')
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
        else if (balance < minimumHold) setNotice('This wallet does not currently meet the $GIFT holding requirement.')
        else if (remainingSeconds > 0) setNotice(`Your next spin is available in ${formatDuration(remainingSeconds)}.`)
        else if (maxPrizeAmount === 0n) setNotice('The vault prize table is not configured yet.')
        else if (availablePoolBalance < maxPrizeAmount) setNotice('The available vault balance is below the largest prize. Spins are paused until it is funded.')
        else setNotice('Eligible! Your wallet has a spin available.')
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

  const refreshClaims = async () => {
    if (!giftVaultAddress) {
      setClaimRows([])
      setClaimsError('Set VITE_GIFT_VAULT_ADDRESS to load claim history.')
      return
    }
    if (!vaultDeployBlockText || !/^\d+$/.test(vaultDeployBlockText)) {
      setClaimRows([])
      setClaimsError('Set VITE_GIFT_VAULT_DEPLOY_BLOCK to load claim history.')
      return
    }
    setClaimsLoading(true)
    setClaimsError('')
    try {
      const firstBlock = BigInt(vaultDeployBlockText)
      let endBlock = await publicClient.getBlockNumber()
      if (endBlock < firstBlock) {
        setClaimRows([])
        return
      }
      // This RPC's free tier caps eth_getLogs at a 10-block inclusive range.
      const chunkSize = 10n
      const logs: Awaited<ReturnType<typeof publicClient.getLogs<typeof prizeClaimedEvent>>> = []
      while (endBlock >= firstBlock && logs.length < 10) {
        const ranges: Array<{ fromBlock: bigint; toBlock: bigint }> = []
        for (let index = 0; index < 8 && endBlock >= firstBlock; index += 1) {
          const fromBlock = endBlock - firstBlock + 1n > chunkSize ? endBlock - chunkSize + 1n : firstBlock
          ranges.push({ fromBlock, toBlock: endBlock })
          endBlock = fromBlock - 1n
        }
        const batches = await Promise.all(ranges.map(({ fromBlock, toBlock }) => publicClient.getLogs({ address: giftVaultAddress, event: prizeClaimedEvent, fromBlock, toBlock })))
        for (const batch of batches) logs.push(...batch)
      }
      logs.sort((a, b) => {
        const blockOrder = (b.blockNumber ?? 0n) - (a.blockNumber ?? 0n)
        return blockOrder === 0n ? Number((b.logIndex ?? 0) - (a.logIndex ?? 0)) : Number(blockOrder)
      })
      const recent = logs.slice(0, 10).filter((log) => log.args.account && log.args.amount !== undefined && log.blockNumber !== null)
      const timestamps = new Map<bigint, bigint>()
      await Promise.all([...new Set(recent.map((log) => log.blockNumber!))].map(async (blockNumber) => {
        const block = await publicClient.getBlock({ blockNumber })
        timestamps.set(blockNumber, block.timestamp)
      }))
      setClaimRows(recent.map((log) => ({ account: log.args.account!, amount: log.args.amount!, timestamp: timestamps.get(log.blockNumber!) ?? 0n })))
    } catch (error) {
      console.error('Recent claims request failed:', error)
      setClaimsError('Could not load recent claims. The Elysium RPC may be temporarily unavailable. Try again shortly.')
    } finally {
      setClaimsLoading(false)
    }
  }

  const connectWallet = async () => {
    const provider = window.ethereum
    if (!provider) {
      setNotice('No browser wallet found. Install or open an EVM wallet to continue.')
      return
    }
    try {
      await switchToElysium(provider)
      const walletClient = createWalletClient({ chain: elysium, transport: custom(provider) })
      const [account] = await walletClient.requestAddresses()
      const normalizedAccount = getAddress(account)
      setWallet(normalizedAccount)
      setSnapshot(null)
      setNotice('Wallet connected. Checking $GIFT balance and spin status…')
      await checkEligibility(normalizedAccount)
    } catch (error) {
      setNotice(friendlyError(error, 'Wallet connection was not completed. Check your wallet and try again.'))
    }
  }

  const disconnectWallet = () => {
    setWallet(null)
    setSnapshot(null)
    setNotice('Wallet disconnected from this page.')
  }

  const copyAddress = async (address: Address | undefined, label: string) => {
    if (!address) {
      setNotice(`Set ${label === 'token' ? 'VITE_GIFT_TOKEN_ADDRESS' : 'VITE_GIFT_VAULT_ADDRESS'} to enable copying.`)
      return
    }
    try {
      await navigator.clipboard.writeText(address)
      setNotice(`${label === 'token' ? '$GIFT token' : 'Reward vault'} address copied.`)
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
    const result = await response.json() as { txHash?: `0x${string}`; error?: string }
    if (!response.ok || !result.txHash) throw new Error(result.error ?? 'The oracle did not submit the spin result.')
    setNotice('Oracle submitted the result. Waiting for the vault to credit any HYPE prize…')
    await publicClient.waitForTransactionReceipt({ hash: result.txHash })
    localStorage.removeItem('gift-pending-oracle-submission')
    setOracleSubmission(null)
  }

  const retryOracleSubmission = async () => {
    if (!oracleSubmission || oracleSubmission.winner !== wallet) return
    setSubmitting(true)
    try {
      await submitOracleOutcome(oracleSubmission)
      await checkEligibility(wallet, true)
      setNotice('Spin resolved successfully. Eligibility and claimable HYPE have been refreshed.')
    } catch (error) {
      setNotice(friendlyError(error, 'The reward result could not be submitted. Try again shortly.'))
    } finally {
      setSubmitting(false)
    }
  }

  const spin = async () => {
    if (!wallet || !giftVaultAddress || !canSpin || !window.ethereum) return
    setSubmitting(true)
    setSpinOutcome(null)
    setResultPrizeAmount(null)
    try {
      await switchToElysium(window.ethereum)
      const walletClient = createWalletClient({ account: wallet, chain: elysium, transport: custom(window.ethereum) })
      if (!oracleApiUrl) throw new Error('VITE_ORACLE_API_URL is not configured to submit the sponsored spin.')

      const randomByte = crypto.getRandomValues(new Uint8Array(1))[0]
      const prizeIndex = randomByte % prizeCount
      const [lastSpinAt, block] = await Promise.all([
        publicClient.readContract({ address: giftVaultAddress, abi: giftVaultAbi, functionName: 'lastSpinAt', args: [wallet] }),
        publicClient.getBlock({ blockTag: 'latest' }),
      ])
      const deadline = block.timestamp + 180n
      setNotice('Sign the spin authorization message in your wallet. This is not a transaction and uses no wallet gas.')
      const signature = await walletClient.signTypedData({
        account: wallet,
        domain: { name: 'GiftRewardVault', version: '1', chainId: elysium.id, verifyingContract: giftVaultAddress },
        types: spinAuthorizationTypes,
        primaryType: 'SpinAuthorization',
        message: { wallet, prizeIndex, lastSpinAt, deadline },
      })

      setWheelSpinning(true)
      setWheelRotation((current) => {
        const currentAngle = ((current % 360) + 360) % 360
        const targetAngle = (360 - (prizeIndex * 45 + 22.5)) % 360
        const extraAngle = (targetAngle - currentAngle + 360) % 360
        return current + 360 * 6 + extraAngle
      })
      setNotice('Your wheel is spinning. The oracle is submitting the result and covering gas…')
      const spinAnimation = new Promise((resolve) => window.setTimeout(resolve, 4300))
      const response = await fetch(`${oracleApiUrl.replace(/\/$/, '')}/spin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wallet, prizeIndex, lastSpinAt: lastSpinAt.toString(), deadline: deadline.toString(), signature }),
      })
      const result = await response.json() as { requestId?: string; winner?: Address; prizeIndex?: number; txHash?: `0x${string}`; error?: string }
      await spinAnimation
      setWheelSpinning(false)
      if (!response.ok && response.status !== 202) throw new Error(result.error ?? 'The sponsored spin could not be submitted.')
      const won = wheelPrizes[prizeIndex] > 0n
      setSpinOutcome(won ? 'win' : 'miss')
      setResultPrizeAmount(wheelPrizes[prizeIndex])
      if (response.status === 202 && result.requestId && result.winner) {
        const submission = { requestId: result.requestId, winner: result.winner, prizeIndex }
        localStorage.setItem('gift-pending-oracle-submission', JSON.stringify(submission))
        setOracleSubmission(submission)
        setNotice('The wheel result is recorded, but reward settlement is pending. Retry in a moment.')
      } else {
        setNotice(won ? `Congratulations! ${formatPrize(wheelPrizes[prizeIndex])} HYPE has been credited to your vault balance.` : 'No prize this time. Your next free spin is available in 10 minutes.')
        localStorage.removeItem('gift-pending-oracle-submission')
        setOracleSubmission(null)
      }
      await checkEligibility(wallet, true)
    } catch (error) {
      setWheelSpinning(false)
      setSpinOutcome(null)
      await checkEligibility(wallet, true)
      setNotice(friendlyError(error, 'The spin could not be completed. Check your wallet connection and try again.'))
    } finally {
      setSubmitting(false)
    }
  }

  const claimPrize = async () => {
    if (!wallet || !giftVaultAddress || !window.ethereum) return
    const amount = snapshot?.claimable ?? 0n
    setClaiming(true)
    try {
      await switchToElysium(window.ethereum)
      const walletClient = createWalletClient({ account: wallet, chain: elysium, transport: custom(window.ethereum) })
      setNotice('Confirm the HYPE claim in your wallet…')
      const hash = await walletClient.writeContract({ account: wallet, address: giftVaultAddress, abi: giftVaultAbi, functionName: 'claim' })
      await publicClient.waitForTransactionReceipt({ hash })
      setToastVisible(false)
      setClaimedAmount(amount)
      setClaimToastVisible(true)
      setNotice('HYPE reward claimed successfully.')
      await checkEligibility(wallet)
      await refreshClaims()
    } catch (error) {
      setNotice(friendlyError(error, 'The HYPE claim could not be completed. Check your wallet and try again.'))
    } finally {
      setClaiming(false)
    }
  }

  useEffect(() => {
    if (!spinOutcome) {
      setToastVisible(false)
      return
    }
    setToastVisible(true)
    const timeout = window.setTimeout(() => setToastVisible(false), 6000)
    return () => window.clearTimeout(timeout)
  }, [spinOutcome])

  useEffect(() => {
    if (!claimToastVisible) return
    const timeout = window.setTimeout(() => setClaimToastVisible(false), 6000)
    return () => window.clearTimeout(timeout)
  }, [claimToastVisible])

  useEffect(() => {
    const provider = window.ethereum
    if (!provider) return
    const onAccountsChanged = (accounts: Address[]) => {
      const account = accounts[0] ? getAddress(accounts[0]) : null
      setWallet(account)
      setSnapshot(null)
      setNotice(account ? 'Wallet changed. Check eligibility for this account.' : 'Wallet disconnected from this page.')
      if (account) void checkEligibility(account)
    }
    provider.on('accountsChanged', onAccountsChanged)
    return () => { provider.removeListener('accountsChanged', onAccountsChanged) }
  }, [])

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
      : snapshot.pending ? oracleSubmission?.winner === wallet && notice ? notice : 'Your spin is being resolved by the oracle.'
        : !eligible ? 'This wallet does not meet the $GIFT holding requirement.'
          : snapshot.remainingSeconds > 0 ? `Your next spin is available in ${formatDuration(snapshot.remainingSeconds)}.`
            : snapshot.maxPrizeAmount === 0n ? 'The vault prize table is not configured yet.'
              : snapshot.availablePoolBalance < snapshot.maxPrizeAmount ? `Pool needs at least ${formatUnits(snapshot.maxPrizeAmount, 18)} HYPE available for the largest prize.`
                : !oracleApiUrl ? 'The spin oracle relay is not configured.'
                : 'Eligible! Your wallet has a spin available.'
    : notice

  return (
    <main className="relative isolate overflow-hidden">
      <div className="ambient ambient-one" /><div className="ambient ambient-two" />
      <header className="topbar shell mx-auto flex w-[min(1120px,calc(100%-64px))] items-center justify-between max-[640px]:w-[calc(100%-36px)]">
        <a href="#top" className="brand" aria-label="$GIFT home"><span className="brand-mark">G</span><span>$GIFT<span className="brand-period">.</span></span></a>
        <nav className="nav-links"><a href="#pool">Reward pool</a><a href="#wheel">Spin</a><a href="#token">Token</a><a href="#buy">How to buy</a></nav>
        <div className="top-actions">{/*<span className="network"><i /> {elysium.name.toUpperCase()}</span><button className="sound-button" onClick={() => setSound(!sound)} aria-label="Toggle sound">{sound ? '♫' : '♪'} <span>{sound ? 'Sound on' : 'Sound off'}</span></button>*/}<a className="nav-cta" href="#wheel">Play now <span>↗</span></a></div>
      </header>

      <section className="hero shell mx-auto grid w-[min(1120px,calc(100%-64px))] grid-cols-2 items-center max-[640px]:w-[calc(100%-36px)] max-[640px]:grid-cols-1" id="top">
        <div className="hero-copy">
          <div className="eyebrow"><span className="eyebrow-dot" /> Free spins for $GIFT holders</div>
          <h1>A little $GIFT.<br />A little <span className="gradient-text">luck.</span></h1>
          <p className="hero-lede">Hold the token, check your eligibility, and spin for a chance to win HYPE.</p>
          <div className="hero-actions"><a className="button-primary" href="#wheel">Jump to the wheel <span>↓</span></a><span className="free-note"><span>•</span> 100% free spins</span></div>
          <div className="feature-list"><span><b>01</b> Instant wallet check</span><span><b>02</b> One spin every 10 min</span><span><b>03</b> Direct vault rewards</span></div>
        </div>
        <div className="hero-art" aria-label="Glowing gift box illustration" role="img">
          <div className="orbit orbit-a" /><div className="orbit orbit-b" />
          <div className="gift-glow" /><div className="gift-box"><div className="gift-lid" /><div className="gift-body"><div className="gift-ribbon" /></div><div className="gift-bow bow-left" /><div className="gift-bow bow-right" /></div>
          <span className="float-chip chip-one">✦ <small>GOOD LUCK</small></span><span className="float-chip chip-two">$GIFT <small>COMMUNITY REWARDS</small></span>
          <div className="art-caption"><span className="pulse-dot" /> A spin could be your next little win</div>
        </div>
        <div className="scroll-cue"><span /> SCROLL TO EXPLORE</div>
      </section>

      <section className="pool-section shell mx-auto grid w-[min(1120px,calc(100%-64px))] grid-cols-[1.6fr_.8fr] gap-[18px] max-[640px]:w-[calc(100%-36px)] max-[640px]:grid-cols-1" id="pool">
        <div className="pool-card glass-card">
          <div className="pool-label"><span className="status-live"><i /> LIVE VAULT BALANCE</span><span className="mono muted">ELYSIUM · HYPE</span></div>
          <div className="pool-main"><div><p className="section-kicker">Community reward pool</p><div className="pool-amount">{poolStatus ? formatUnits(poolStatus.poolBalance, 18) : '—'} <span>HYPE</span></div><p className="pool-usd">{poolStatus ? `Available for spins: ${formatUnits(poolStatus.availablePoolBalance, 18)} HYPE · Largest prize: ${formatUnits(poolStatus.maxPrizeAmount, 18)} HYPE` : giftVaultAddress ? poolLoading ? 'Fetching live balance from Elysium…' : 'Vault balance unavailable' : 'Set VITE_GIFT_VAULT_ADDRESS to read the live pool'}</p></div><button className="refresh-button" onClick={() => { void refreshPool(true); if (wallet) void checkEligibility(wallet, true) }} disabled={poolLoading} aria-label="Refresh pool balance">{poolLoading ? '…' : '↻'}</button></div>
          <div className="pool-bottom"><span>Balance refreshes every 15 seconds and on demand.</span><span className="vault-status"><i />{poolStatus ? poolStatus.maxPrizeAmount === 0n ? 'Prize table not set' : poolStatus.availablePoolBalance >= poolStatus.maxPrizeAmount ? 'Covers largest prize' : 'Needs more HYPE' : 'Waiting for vault'}</span></div>
        </div>
        <div className="pool-aside"><p>Good things happen<br />when we spin together.</p><span className="aside-small">COMMUNITY FIRST, ALWAYS</span></div>
      </section>

      <section className="wheel-section shell mx-auto w-[min(1120px,calc(100%-64px))] max-[640px]:w-[calc(100%-36px)]" id="wheel">
        <div className="section-heading"><div><p className="section-kicker">YOUR MOMENT</p><h2>Ready when <span className="gradient-text">you are.</span></h2></div><span className="cooldown-pill"><span>◷</span> 1 spin / 10 minutes</span></div>
        <div className="game-grid grid grid-cols-2 gap-[18px] max-[640px]:grid-cols-1">
          <div className="wheel-card glass-card">
            <div className="wheel-topline"><span>THE $GIFT WHEEL</span><span className="mono muted">ELYSIUM · #01</span></div>
            <div className="wheel-stage"><div className="wheel-pointer" /> <div className={`wheel${wheelSpinning ? ' wheel-spinning' : ''}`} style={{ transform: `rotate(${wheelRotation}deg)` }}><div className="wheel-labels">{wheelPrizes.map((amount, i) => <span key={`slice-${i}`} style={{ transform: `rotate(${i * 45 + 22.5}deg)` }}>{amount === 0n ? retryLabels[(i - 1) % retryLabels.length] : `${formatPrize(amount)} HYPE`}</span>)}</div><div className="wheel-center"><span>G</span></div></div>{spinOutcome === 'win' && <div className="celebration-bubbles" aria-hidden="true">{Array.from({ length: 18 }, (_, i) => <span key={`cheer-${i}`} className="cheer-bubble" style={{ left: `${(i * 37) % 100}%`, animationDelay: `${(i % 6) * 0.11}s` }}>{['🎉', 'HYPE', '🎊', '$'][i % 4]}</span>)}</div>}</div>
            <p className="wheel-caption">Eight slices. One lucky moment.</p>
            <button className="button-primary spin-button spin-card-button" onClick={() => void spin()} disabled={!canSpin || submitting}>{submitting ? 'Spinning…' : snapshot?.pending ? 'Spin resolving…' : snapshot && snapshot.remainingSeconds > 0 ? `Available in ${formatDuration(snapshot.remainingSeconds)}` : 'Spin the wheel'} <span>→</span></button>
          </div>
          <div className="play-card glass-card">
            <div className="play-step"><span>STEP 01</span><span className="step-line" /><span>CONNECT & CHECK</span></div>
            <h3>First, connect<br />your <span className="gradient-text">wallet.</span></h3>
            <p className="play-description">We’ll read your $GIFT balance and the vault’s cooldown directly from Elysium.</p>
            {wallet ? <div className="connected-wallet"><div><span className="wallet-connected-dot" /> CONNECTED ON ELYSIUM</div><strong>{wallet.slice(0, 6)}…{wallet.slice(-4)}</strong><button onClick={disconnectWallet} type="button">DISCONNECT</button></div> : <button className="button-primary connect-button" onClick={connectWallet}>Connect Elysium wallet <span>↗</span></button>}
            {!giftTokenAddress || !giftVaultAddress || !oracleApiUrl ? <p className="config-notice">Add VITE_GIFT_TOKEN_ADDRESS, VITE_GIFT_VAULT_ADDRESS, and VITE_ORACLE_API_URL to enable spins and on-chain checks.</p> : <>
              <button className="button-secondary check-button" onClick={() => void checkEligibility()} disabled={!wallet || checking}>{checking ? 'Reading Elysium…' : 'Refresh eligibility'} <span>↻</span></button>
              {snapshot && <div className="eligibility-stats"><div><span>$GIFT BALANCE</span><strong>{formatUnits(snapshot.balance, snapshot.tokenDecimals)}</strong></div><div><span>MINIMUM HOLD</span><strong>{formatUnits(snapshot.minimumHold, snapshot.tokenDecimals)} $GIFT</strong></div><div><span>SPIN STATUS</span><strong>{snapshot.pending ? 'Resolving' : snapshot.remainingSeconds > 0 ? formatDuration(snapshot.remainingSeconds) : 'Available'}</strong></div></div>}
              {eligibilityMessage && <div className={`notice ${canSpin ? 'notice-success' : ''}`} role="status"><span>{canSpin ? '✓' : 'ⓘ'}</span>{eligibilityMessage}</div>}
              {oracleSubmission && oracleSubmission.winner === wallet && <button className="button-secondary check-button" onClick={() => void retryOracleSubmission()} disabled={submitting}>{submitting ? 'Submitting result…' : 'Retry oracle submission'} <span>↻</span></button>}
            </>}
            <div className="play-divider" />
            {snapshot && snapshot.claimable > 0n && <button className="claim-button" onClick={() => void claimPrize()} disabled={claiming}>{claiming ? 'Claiming HYPE…' : `Claim ${formatUnits(snapshot.claimable, 18)} HYPE`}</button>}
            <p className="play-fineprint">Your wallet authorizes each spin with a message signature. The oracle covers spin gas; prize claims are on-chain transactions.</p>
          </div>
        </div>
        {spinOutcome && toastVisible && createPortal(<div className={`spin-toast ${spinOutcome}`} role="status" aria-live="polite"><span>{spinOutcome === 'win' ? <>🎉 Nice spin! <strong>{formatPrize(resultPrizeAmount ?? 0n)} HYPE</strong> is yours.</> : <><span className="sorry-bounce" aria-hidden="true">🙁</span> No luck this time. <strong>Your next spin is in 10 minutes.</strong></>}</span><button className="toast-dismiss" type="button" onClick={() => setToastVisible(false)} aria-label="Dismiss spin result">×</button></div>, document.body)}
        {claimToastVisible && createPortal(<div className="spin-toast win" role="status" aria-live="polite"><span>Claim successful. <strong>{formatPrize(claimedAmount ?? 0n)} HYPE</strong> has been sent to your wallet.</span><button className="toast-dismiss" type="button" onClick={() => setClaimToastVisible(false)} aria-label="Dismiss claim confirmation">×</button></div>, document.body)}
        <p className="game-disclaimer">The browser selects a wheel slice and the oracle reports it. The vault validates the pending wallet and configured prize before crediting HYPE; the browser result is not independently verifiable.</p>
      </section>
      
      <section className="claims-section shell mx-auto w-[min(1120px,calc(100%-64px))] max-[640px]:w-[calc(100%-36px)]" id="claims">
        <div className="section-heading claims-heading"><div><p className="section-kicker">COMMUNITY REWARDS</p><h2>Recent <span className="gradient-text">claims.</span></h2></div><button className="claims-refresh" type="button" onClick={() => void refreshClaims()} disabled={claimsLoading}>{claimsLoading ? 'Loading…' : 'Refresh claims ↻'}</button></div>
        <div className="claims-card glass-card">
          <div className="claims-caption"><span>Successful vault payouts</span><span>{hypeUsdPrice ? `USD estimate · 1 HYPE = $${hypeUsdPrice.toLocaleString()}` : 'USD estimate not configured'}</span></div>
          <div className="claims-scroll"><table className="claims-table"><thead><tr><th>Wallet</th><th>Amount</th><th>USD value</th><th>Claimed</th></tr></thead><tbody>
            {claimRows.map((claim, index) => {
              const hypeAmount = Number(formatUnits(claim.amount, 18))
              const usdValue = hypeUsdPrice === null ? null : hypeAmount * hypeUsdPrice
              return <tr key={`${claim.account}-${claim.timestamp}-${index}`}><td><a className="claim-address mono" href={`${elysium.blockExplorers.default.url}/address/${claim.account}`} target="_blank" rel="noreferrer" title={claim.account}>{displayAddress(claim.account)} <span>↗</span></a></td><td>{formatPrize(claim.amount)} HYPE</td><td>{usdValue === null ? '—' : `$${usdValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`}</td><td>{new Date(Number(claim.timestamp) * 1000).toLocaleString()}</td></tr>
            })}
          </tbody></table></div>
          {claimsLoading && claimRows.length === 0 && <p className="claims-message">Loading recent claims from the vault…</p>}
          {!claimsLoading && !claimsError && claimRows.length === 0 && <p className="claims-message">No claims have been recorded yet.</p>}
          {claimsError && <p className="claims-message">{claimsError}</p>}
        </div>
      </section>

      <section className="token-section shell mx-auto grid w-[min(1120px,calc(100%-64px))] grid-cols-[.75fr_1.25fr] items-center gap-[95px] max-[640px]:w-[calc(100%-36px)] max-[640px]:grid-cols-1" id="token">
        <div className="token-intro"><p className="section-kicker">THE TOKEN</p><h2>Made for the<br /><span className="gradient-text">community.</span></h2><p>$GIFT is a community token on Elysium. Hold it to join the fun and take part in the rewards experience.</p><a className="text-link" href={elysium.blockExplorers.default.url} target="_blank" rel="noreferrer">Explore Elyscan <span>↗</span></a></div>
        <div className="token-details glass-card"><div className="detail-row"><span>TOKEN</span><strong>$GIFT <small>ERC-20</small></strong></div><div className="detail-row"><span>NETWORK</span><strong><i className="network-dot" /> {elysium.name}</strong></div><div className="detail-row"><span>NATIVE ASSET</span><strong>HYPE</strong></div><div className="detail-row"><span>TOKEN CONTRACT</span><strong className="address-row"><span title={giftTokenAddress}>{displayAddress(giftTokenAddress)}</span><button aria-label="Copy token address" onClick={() => void copyAddress(giftTokenAddress, 'token')}>⧉</button></strong></div><div className="detail-row"><span>REWARD VAULT</span><strong className="address-row"><span title={giftVaultAddress}>{displayAddress(giftVaultAddress)}</span><button aria-label="Copy vault address" onClick={() => void copyAddress(giftVaultAddress, 'vault')}>⧉</button></strong></div><div className="token-stats"><div><span>MINIMUM HOLD</span><strong>{giftMinimumHold ? `${giftMinimumHold} $GIFT` : 'Not configured'}</strong></div><div><span>TOTAL SUPPLY</span><strong>{giftTotalSupply ? `${giftTotalSupply} $GIFT` : 'Not configured'}</strong></div></div><div className="details-foot"><span>Chain ID {elysium.id} · HYPE gas</span><span className="status-live"><i /> ELYSIUM</span></div></div>
      </section>

      <section className="buy-section shell mx-auto w-[min(1120px,calc(100%-64px))] max-[640px]:w-[calc(100%-36px)]" id="buy">
        <div className="section-heading"><div><p className="section-kicker">NEW TO $GIFT?</p><h2>Four steps to <span className="gradient-text">your first spin.</span></h2></div><span className="buy-side-note">You bring the wallet.<br />We’ll bring the wheel.</span></div>
        <div className="steps-grid grid grid-cols-4 gap-3 max-[900px]:grid-cols-2">{[
          ['01', 'Create a wallet', `Use an EVM-compatible wallet and add ${elysium.name} (chain ID ${elysium.id}).`],
          ['02', 'Add HYPE', 'Bridge HYPE to Elysium to cover gas and your token swap.'],
          ['03', 'Swap for $GIFT', 'Use an Elysium DEX to exchange HYPE for $GIFT.'],
          ['04', 'Check & spin', 'Connect your wallet above and let the vault check your balance and cooldown.'],
        ].map(([num, title, copy]) => <article className="step-card glass-card" key={num}><div className="step-card-top"><span>{num}</span><span className="step-arrow">↗</span></div><h3>{title}</h3><p>{copy}</p></article>)}</div>
      </section>

      <footer className="footer shell mx-auto flex w-[min(1120px,calc(100%-64px))] items-center justify-between max-[640px]:w-[calc(100%-36px)]"><a href="#top" className="brand"><span className="brand-mark">G</span><span>$GIFT<span className="brand-period">.</span></span></a><span>Built for the Elysium community</span><span className="mono">{elysium.name.toUpperCase()} · {elysium.id}</span></footer>
    </main>
  )
}

export default App
