export function friendlySpinError(error: unknown, timedOut = false): string {
  if (timedOut) return 'Your spin is taking longer than usual. Check your spin status before trying again.'
  const message = error instanceof Error ? error.message.toLowerCase() : ''
  if (message.includes('holding requirement') || message.includes('ineligible')) return 'This address needs more $WHEEL before it can spin.'
  if (message.includes('cooldown')) return 'Your next turn is not ready yet. Please wait for the timer.'
  if (message.includes('already being resolved') || message.includes('pending spin')) return 'Your previous spin is still being completed. Please check again shortly.'
  if (message.includes('paused')) return 'Spins are temporarily paused. Please come back shortly.'
  if (message.includes('cannot cover') || message.includes('selected prize is not currently available')) return 'The reward pool needs a refill before you can spin. Please check back later.'
  return 'We couldn’t complete your spin right now. Check your spin status and try again shortly.'
}
