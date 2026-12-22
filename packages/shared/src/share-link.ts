export const MAX_SHARE_BYTES = 64 * 1024;

function encode(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/(?<!=)=+$/, '');
}

/** The recipient reads 12 bytes of nonce, then the ciphertext and GCM tag. Only the URL fragment carries the key. */
export async function encryptShare(value: string) {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(value));
  const bytes = new Uint8Array(iv.length + body.byteLength);
  bytes.set(iv);
  bytes.set(new Uint8Array(body), iv.length);
  return { ciphertext: encode(bytes), fragment: encode(new Uint8Array(await crypto.subtle.exportKey('raw', key))) };
}
