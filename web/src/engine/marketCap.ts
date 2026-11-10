import type { Address } from 'viem';

/** Agora's public coin feed is the same market-cap reference shown on its token page. */
export async function currentMarketCapUsd(token: Address): Promise<number> {
  const response = await fetch(`https://api.agoradex.app/api/v1/tokens/${token}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(response.status === 404 ? 'Agora has not indexed this token yet' : 'Market-cap feed is unavailable');
  const coin: unknown = await response.json();
  if (!coin || typeof coin !== 'object') throw new Error('Invalid market-cap response');
  const data = coin as Record<string, unknown>;
  if (String(data.address).toLowerCase() !== token.toLowerCase()) throw new Error('Market-cap response is for another token');
  if (data.tradable === false) throw new Error('Agora reports that this token is not tradable');
  const cap = data.marketCapUsd;
  if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0) throw new Error('Market cap is unavailable');
  return cap;
}
