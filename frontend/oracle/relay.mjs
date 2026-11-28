import { createServer } from 'node:http'
import { randomInt } from 'node:crypto'
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  isAddress,
  parseAbi,
  parseEventLogs,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

const chainId = Number(process.env.ORACLE_CHAIN_ID ?? 99901)

const chain = defineChain({
  id: chainId,
  name: chainId === 99801 ? 'Elysium Testnet' : 'Elysium',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: [process.env.ORACLE_RPC_URL ?? 'https://rpc.elysium.kinetiq.xyz'] } },
})

const rpcUrl = process.env.ORACLE_RPC_URL ?? 'https://rpc.elysium.kinetiq.xyz'
const privateKey = process.env.ORACLE_PRIVATE_KEY
const giftTokenAddress = process.env.GIFT_TOKEN_ADDRESS
const vaultAddress = process.env.GIFT_VAULT_ADDRESS
const adapterAddress = process.env.RANDOMNESS_ADAPTER_ADDRESS
const allowedOrigin = process.env.ORACLE_ALLOWED_ORIGIN ?? 'http://localhost:5173'
const port = Number(process.env.PORT ?? process.env.ORACLE_PORT ?? 8787)
const topPrizeWeight = Number(process.env.ORACLE_TOP_PRIZE_WEIGHT ?? 1)
const otherPrizeWeight = Number(process.env.ORACLE_OTHER_PRIZE_WEIGHT ?? 20)

if (!privateKey || !giftTokenAddress || !vaultAddress || !adapterAddress) {
  throw new Error('Set ORACLE_PRIVATE_KEY, GIFT_TOKEN_ADDRESS, GIFT_VAULT_ADDRESS, and RANDOMNESS_ADAPTER_ADDRESS.')
}
if (![giftTokenAddress, vaultAddress, adapterAddress].every(isAddress)) {
  throw new Error('GIFT_TOKEN_ADDRESS, GIFT_VAULT_ADDRESS, and RANDOMNESS_ADAPTER_ADDRESS must be valid addresses.')
}
if (!Number.isSafeInteger(topPrizeWeight) || topPrizeWeight < 1 || !Number.isSafeInteger(otherPrizeWeight) || otherPrizeWeight <= topPrizeWeight) {
  throw new Error('Set ORACLE_TOP_PRIZE_WEIGHT and ORACLE_OTHER_PRIZE_WEIGHT to positive integers, with the top-prize weight lower than the other-prize weight.')
}

const account = privateKeyToAccount(privateKey)
const publicClient = createPublicClient({ chain, transport: http(rpcUrl) })
const walletClient = createWalletClient({ account, chain, transport: http(rpcUrl) })
const configuredVault = getAddress(vaultAddress)
const configuredToken = getAddress(giftTokenAddress)
const configuredAdapter = getAddress(adapterAddress)

const vaultAbi = parseAbi([
  'event SpinRequested(address indexed account, uint256 indexed requestId)',
  'function availablePoolBalance() view returns (uint256)',
  'function claimable(address account) view returns (uint256)',
  'function claimFor(address account)',
  'function hasPendingSpin(address account) view returns (bool)',
  'function lastSpinAt(address account) view returns (uint256)',
  'function maxPrizeAmount() view returns (uint256)',
  'function minimumHold() view returns (uint256)',
  'function paused() view returns (bool)',
  'function requesterById(uint256 requestId) view returns (address)',
  'function requestedPrizeIndex(uint256 requestId) view returns (uint8)',
  'function prizeAmounts(uint256 index) view returns (uint256)',
  'function COOLDOWN() view returns (uint256)',
])
const tokenAbi = parseAbi(['function balanceOf(address account) view returns (uint256)'])
const adapterAbi = parseAbi([
  'function requestSpinFor(address account, uint8 prizeIndex) returns (uint256 requestId)',
  'function fulfill(uint256 requestId, address winner, uint256 prizeIndex, uint256 prizeAmount)',
])

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': allowedOrigin,
    'Vary': 'Origin',
  })
  response.end(JSON.stringify(payload))
}

async function resolvePending({ requestId, winner, prizeIndex }) {
  const id = BigInt(requestId)
  const accountAddress = getAddress(winner)
  const pendingWinner = await publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'requesterById', args: [id] })
  let fulfillmentHash
  let prizeAmount = 0n
  if (pendingWinner.toLowerCase() === accountAddress.toLowerCase()) {
    const [requestedIndex, configuredPrize] = await Promise.all([
      publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'requestedPrizeIndex', args: [id] }),
      publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'prizeAmounts', args: [BigInt(prizeIndex)] }),
    ])
    if (requestedIndex !== prizeIndex) throw new Error('Prize index does not match the pending spin.')
    prizeAmount = configuredPrize
    fulfillmentHash = await walletClient.writeContract({
      address: configuredAdapter,
      abi: adapterAbi,
      functionName: 'fulfill',
      args: [id, accountAddress, BigInt(prizeIndex), prizeAmount],
    })
    const receipt = await publicClient.waitForTransactionReceipt({ hash: fulfillmentHash })
    if (receipt.status !== 'success') throw new Error('Oracle fulfillment transaction reverted.')
  } else if (pendingWinner !== '0x0000000000000000000000000000000000000000') {
    throw new Error('This address does not own the pending spin.')
  }

  const credited = await publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'claimable', args: [accountAddress] })
  let payoutHash
  if (credited > 0n) {
    payoutHash = await walletClient.writeContract({
      address: configuredVault,
      abi: vaultAbi,
      functionName: 'claimFor',
      args: [accountAddress],
    })
    const payoutReceipt = await publicClient.waitForTransactionReceipt({ hash: payoutHash })
    if (payoutReceipt.status !== 'success') throw new Error('Automatic HYPE payout reverted.')
    prizeAmount = credited
  }
  return {
    resolved: true,
    fulfillmentTxHash: fulfillmentHash,
    payoutTxHash: payoutHash,
    prizeAmount: prizeAmount.toString(),
    prizeIndex,
  }
}

async function validateAddressSpin(accountAddress) {
  const [balance, minimumHold, lastSpinAt, pending, paused, availablePoolBalance, maxPrizeAmount, block] = await Promise.all([
    publicClient.readContract({ address: configuredToken, abi: tokenAbi, functionName: 'balanceOf', args: [accountAddress] }),
    publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'minimumHold' }),
    publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'lastSpinAt', args: [accountAddress] }),
    publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'hasPendingSpin', args: [accountAddress] }),
    publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'paused' }),
    publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'availablePoolBalance' }),
    publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'maxPrizeAmount' }),
    publicClient.getBlock({ blockTag: 'latest' }),
  ])
  if (paused) throw new Error('The reward vault is paused.')
  if (balance < minimumHold) throw new Error('This address does not meet the $WHEEL holding requirement.')
  if (pending) throw new Error('A spin for this address is already being resolved.')
  const cooldown = await publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'COOLDOWN' })
  if (block.timestamp < lastSpinAt + cooldown) throw new Error('This address is still in its 10-minute cooldown.')
  if (maxPrizeAmount === 0n || availablePoolBalance < maxPrizeAmount) throw new Error('The reward pool cannot cover a spin right now.')
}

async function drawPrizeIndex() {
  const prizes = await Promise.all(Array.from({ length: 8 }, (_, index) => publicClient.readContract({
    address: configuredVault,
    abi: vaultAbi,
    functionName: 'prizeAmounts',
    args: [BigInt(index)],
  })))
  const highestPrize = prizes.reduce((highest, amount) => amount > highest ? amount : highest, 0n)
  const weights = prizes.map((amount) => amount === highestPrize && highestPrize > 0n ? topPrizeWeight : otherPrizeWeight)
  const ticket = randomInt(weights.reduce((sum, weight) => sum + weight, 0))
  let cumulativeWeight = 0
  return weights.findIndex((weight) => {
    cumulativeWeight += weight
    return ticket < cumulativeWeight
  })
}

async function readBody(request) {
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > 8_192) throw new Error('Request body is too large.')
  }
  return JSON.parse(body)
}

const server = createServer(async (request, response) => {
  const origin = request.headers.origin
  if (origin && origin !== allowedOrigin) return sendJson(response, 403, { error: 'Origin not allowed.' })

  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'Access-Control-Allow-Origin': allowedOrigin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
      'Vary': 'Origin',
    })
    return response.end()
  }

  if (request.method !== 'POST' || !['/spin', '/resolve'].includes(request.url)) {
    return sendJson(response, 404, { error: 'Not found.' })
  }

  try {
    const body = await readBody(request)
    if (!isAddress(body.wallet ?? body.winner)) {
      return sendJson(response, 400, { error: 'Invalid wallet address.' })
    }

    if (request.url === '/resolve') {
      if (!Number.isInteger(body.prizeIndex) || body.prizeIndex < 0 || body.prizeIndex > 7) return sendJson(response, 400, { error: 'Invalid prize index.' })
      if (!/^\d+$/.test(String(body.requestId))) return sendJson(response, 400, { error: 'Invalid request id.' })
      const result = await resolvePending({ requestId: body.requestId, winner: body.winner, prizeIndex: body.prizeIndex })
      return sendJson(response, 200, result)
    }

    const accountAddress = getAddress(body.wallet)
    await validateAddressSpin(accountAddress)
    const prizeIndex = await drawPrizeIndex()

    const spinHash = await walletClient.writeContract({
      address: configuredAdapter,
      abi: adapterAbi,
      functionName: 'requestSpinFor',
      args: [accountAddress, prizeIndex],
    })
    const spinReceipt = await publicClient.waitForTransactionReceipt({ hash: spinHash })
    if (spinReceipt.status !== 'success') return sendJson(response, 502, { error: 'Sponsored spin transaction reverted.' })
    const [spinEvent] = parseEventLogs({ abi: vaultAbi, eventName: 'SpinRequested', logs: spinReceipt.logs })
    if (!spinEvent) return sendJson(response, 502, { error: 'Sponsored transaction emitted no spin request.' })
    const requestId = spinEvent.args.requestId.toString()
    try {
      const result = await resolvePending({ requestId, winner: accountAddress, prizeIndex })
      return sendJson(response, 200, { ...result, requestId, spinTxHash: spinHash })
    } catch (error) {
      return sendJson(response, 202, { requestId, winner: accountAddress, prizeIndex, spinTxHash: spinHash, error: error instanceof Error ? error.message : 'Spin result is pending oracle resolution.' })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Oracle relay failed.'
    return sendJson(response, 500, { error: message })
  }
})

server.listen(port, '0.0.0.0', () => {
  console.log(`Oracle relay listening on port ${port}; signer ${account.address}`)
})
