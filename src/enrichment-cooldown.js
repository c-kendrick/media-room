export function formatEnrichmentCooldown(seconds) {
  const totalSeconds = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(totalSeconds / 60);
  const remainder = totalSeconds % 60;
  return minutes ? `${minutes}m ${String(remainder).padStart(2, '0')}s` : `${remainder}s`;
}

export function enrichmentCooldownRemaining(deadline, now) {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}
