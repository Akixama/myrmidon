// Same scheme as the Oryn bot: AES-256-GCM, with the owner bound in as associated data.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Hex } from 'viem';

export interface Sealed {
  enc: Buffer;
  iv: Buffer;
  tag: Buffer;
}

/** Accepts 32 bytes as hex or base64 (e.g. Render's generateValue). */
export function parseMasterKey(value: string): Buffer {
  const v = value.trim();
  const key = /^(0x)?[0-9a-fA-F]{64}$/.test(v) ? Buffer.from(v.replace(/^0x/, ''), 'hex') : Buffer.from(v, 'base64');
  if (key.length !== 32) throw new Error('MASTER_KEY must be 32 bytes (64 hex characters or base64)');
  return key;
}

export function seal(privateKey: Hex, masterKey: Buffer, aad: string): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', masterKey, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const enc = Buffer.concat([cipher.update(Buffer.from(privateKey.slice(2), 'hex')), cipher.final()]);
  return { enc, iv, tag: cipher.getAuthTag() };
}

export function open(s: Sealed, masterKey: Buffer, aad: string): Hex {
  const d = createDecipheriv('aes-256-gcm', masterKey, s.iv);
  d.setAAD(Buffer.from(aad, 'utf8'));
  d.setAuthTag(s.tag);
  return `0x${Buffer.concat([d.update(s.enc), d.final()]).toString('hex')}`;
}

export const devAad = (telegramId: bigint, address: string) => `launch-kit:v1:dev:${telegramId}:${address.toLowerCase()}`;
export const bundleAad = (telegramId: bigint, address: string) => `launch-kit:v1:bundle:${telegramId}:${address.toLowerCase()}`;
