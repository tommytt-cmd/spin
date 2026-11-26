import { defineChain } from 'viem'

const chainId = Number(import.meta.env.VITE_CHAIN_ID ?? 99901)
const rpcUrl = import.meta.env.VITE_ELYSIUM_RPC_URL?.trim() || 'https://rpc.elysium.kinetiq.xyz'

if (!Number.isSafeInteger(chainId) || chainId <= 0) {
  throw new Error('VITE_CHAIN_ID must be a positive integer.')
}

export const elysium = defineChain({
  id: chainId,
  name: chainId === 99801 ? 'Elysium Testnet' : 'Elysium',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } },
  blockExplorers: { default: { name: 'Elyscan', url: 'https://elyscan.live' } },
})

export const elysiumRpcUrl = rpcUrl
