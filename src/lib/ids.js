import { randomBytes } from 'node:crypto';

/** A random id the browser may see: 16 bytes, hex. Never a row number, so ids can't be guessed or counted. */
export const publicId = () => randomBytes(16).toString('hex');

const SHOP_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O or 1/I, so it reads well over the phone
/** A shop ID like SH-7K3Q9P. */
export function shopCode() {
  const b = randomBytes(6);
  return `SH-${[...b].map((x) => SHOP_ALPHABET[x % 32]).join('')}`;
}
