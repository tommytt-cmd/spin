import { createServer } from 'node:http'
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  isAddress,
  parseAbi,
  parseEventLogs,
  recoverTypedDataAddress,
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
const vaultAddress = process.env.GIFT_VAULT_ADDRESS
const adapterAddress = process.env.RANDOMNESS_ADAPTER_ADDRESS
const allowedOrigin = process.env.ORACLE_ALLOWED_ORIGIN ?? 'http://localhost:5173'
const port = Number(process.env.PORT ?? process.env.ORACLE_PORT ?? 8787)

if (!privateKey || !vaultAddress || !adapterAddress) {
  throw new Error('Set ORACLE_PRIVATE_KEY, GIFT_VAULT_ADDRESS, and RANDOMNESS_ADAPTER_ADDRESS.')
}
if (!isAddress(vaultAddress) || !isAddress(adapterAddress)) {
  throw new Error('GIFT_VAULT_ADDRESS and RANDOMNESS_ADAPTER_ADDRESS must be valid addresses.')
}

const account = privateKeyToAccount(privateKey)
const publicClient = createPublicClient({ chain, transport: http(rpcUrl) })
const walletClient = createWalletClient({ account, chain, transport: http(rpcUrl) })
const configuredVault = getAddress(vaultAddress)
const configuredAdapter = getAddress(adapterAddress)

const vaultAbi = parseAbi([
  'event SpinRequested(address indexed account, uint256 indexed requestId)',
  'function lastSpinAt(address account) view returns (uint256)',
  'function requesterById(uint256 requestId) view returns (address)',
  'function requestedPrizeIndex(uint256 requestId) view returns (uint8)',
  'function prizeAmounts(uint256 index) view returns (uint256)',
  'function spinFor(address account, uint8 prizeIndex) returns (uint256 requestId)',
])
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

const authTypes = {
  SpinAuthorization: [
    { name: 'wallet', type: 'address' },
    { name: 'prizeIndex', type: 'uint8' },
    { name: 'lastSpinAt', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
}

const authDomain = {
  name: 'GiftRewardVault',
  version: '1',
  chainId,
  verifyingContract: configuredVault,
}

async function resolvePending({ requestId, winner, prizeIndex }) {
  const id = BigInt(requestId)
  const accountAddress = getAddress(winner)
  const [pendingWinner, requestedIndex, prizeAmount] = await Promise.all([
    publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'requesterById', args: [id] }),
    publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'requestedPrizeIndex', args: [id] }),
    publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'prizeAmounts', args: [BigInt(prizeIndex)] }),
  ])
  if (pendingWinner.toLowerCase() !== accountAddress.toLowerCase()) throw new Error('This wallet does not own that pending spin.')
  // viem decodes uint8 as a JS number, unlike uint256 values which decode as bigint.
  if (requestedIndex !== prizeIndex) throw new Error('Prize index does not match the authorized wheel result.')

  const hash = await walletClient.writeContract({
    address: configuredAdapter,
    abi: adapterAbi,
    functionName: 'fulfill',
    args: [id, accountAddress, BigInt(prizeIndex), prizeAmount],
  })
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error('Oracle fulfillment transaction reverted.')
  return { txHash: hash, prizeAmount: prizeAmount.toString(), prizeIndex }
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
    if (!Number.isInteger(body.prizeIndex) || body.prizeIndex < 0 || body.prizeIndex > 7 || !isAddress(body.wallet ?? body.winner)) {
      return sendJson(response, 400, { error: 'Invalid wallet address or prize index.' })
    }

    if (request.url === '/resolve') {
      if (!/^\d+$/.test(String(body.requestId))) return sendJson(response, 400, { error: 'Invalid request id.' })
      const result = await resolvePending({ requestId: body.requestId, winner: body.winner, prizeIndex: body.prizeIndex })
      return sendJson(response, 200, result)
    }

    const accountAddress = getAddress(body.wallet)
    if (!/^\d+$/.test(String(body.lastSpinAt)) || !/^\d+$/.test(String(body.deadline)) || typeof body.signature !== 'string') {
      return sendJson(response, 400, { error: 'Invalid spin authorization.' })
    }
    const message = {
      wallet: accountAddress,
      prizeIndex: body.prizeIndex,
      lastSpinAt: BigInt(body.lastSpinAt),
      deadline: BigInt(body.deadline),
    }
    const latestBlock = await publicClient.getBlock({ blockTag: 'latest' })
    if (message.deadline < latestBlock.timestamp || message.deadline > latestBlock.timestamp + 300n) {
      return sendJson(response, 400, { error: 'Spin authorization has expired or is too far in the future.' })
    }
    const [signer, onchainLastSpinAt] = await Promise.all([
      recoverTypedDataAddress({ domain: authDomain, types: authTypes, primaryType: 'SpinAuthorization', message, signature: body.signature }),
      publicClient.readContract({ address: configuredVault, abi: vaultAbi, functionName: 'lastSpinAt', args: [accountAddress] }),
    ])
    if (signer.toLowerCase() !== accountAddress.toLowerCase()) return sendJson(response, 401, { error: 'Signature does not authorize this wallet.' })
    if (onchainLastSpinAt !== message.lastSpinAt) return sendJson(response, 409, { error: 'Spin authorization is stale. Refresh eligibility and try again.' })

    const spinHash = await walletClient.writeContract({
      address: configuredAdapter,
      abi: adapterAbi,
      functionName: 'requestSpinFor',
      args: [accountAddress, body.prizeIndex],
    })
    const spinReceipt = await publicClient.waitForTransactionReceipt({ hash: spinHash })
    if (spinReceipt.status !== 'success') return sendJson(response, 502, { error: 'Sponsored spin transaction reverted.' })
    const [spinEvent] = parseEventLogs({ abi: vaultAbi, eventName: 'SpinRequested', logs: spinReceipt.logs })
    if (!spinEvent) return sendJson(response, 502, { error: 'Sponsored transaction emitted no spin request.' })
    const requestId = spinEvent.args.requestId.toString()
    try {
      const result = await resolvePending({ requestId, winner: accountAddress, prizeIndex: body.prizeIndex })
      return sendJson(response, 200, { ...result, requestId, spinTxHash: spinHash })
    } catch (error) {
      return sendJson(response, 202, { requestId, winner: accountAddress, prizeIndex: body.prizeIndex, spinTxHash: spinHash, error: error instanceof Error ? error.message : 'Spin result is pending oracle resolution.' })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Oracle relay failed.'
    return sendJson(response, 500, { error: message })
  }
})

server.listen(port, '0.0.0.0', () => {
  console.log(`Oracle relay listening on port ${port}; signer ${account.address}`)
})
