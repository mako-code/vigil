import _sodium from 'libsodium-wrappers';
await _sodium.ready;
const s = _sodium;
const hex = (b) => Buffer.from(b).toString('hex');
const out = { made_with: `libsodium ${s.sodium_version_string()} (libsodium-wrappers 0.7.15)`, vectors: [] };
const cases = [
  ['', 1, 2],
  ['a', 3, 4],
  ['hunter2', 5, 6],
  ['{"v":"s3cr3t","run_id":"4821","aud":"https://vigil.example.com"}', 7, 8],
  ['x'.repeat(63), 9, 10],
  ['y'.repeat(64), 11, 12],
  ['z'.repeat(65), 13, 14],
  ['ünïcödé ✓ 秘密', 15, 16],
  ['A'.repeat(300), 17, 18],
];
for (const [text, a, b] of cases) {
  const rk = s.crypto_box_seed_keypair(new Uint8Array(32).fill(a));
  const ek = s.crypto_box_seed_keypair(new Uint8Array(32).fill(b));
  const m = new TextEncoder().encode(text);
  const both = new Uint8Array(64);
  both.set(ek.publicKey, 0);
  both.set(rk.publicKey, 32);
  const nonce = s.crypto_generichash(24, both);
  const c = s.crypto_box_easy(m, nonce, rk.publicKey, ek.privateKey);
  const box = new Uint8Array(32 + c.length);
  box.set(ek.publicKey, 0);
  box.set(c, 32);
  // what libsodium itself opens as a sealed box
  const opened = s.crypto_box_seal_open(box, rk.publicKey, rk.privateKey);
  if (hex(opened) !== hex(m)) throw new Error('libsodium did not open its own box');
  // and one it sealed by itself (its own one-time key), for the open half
  const own = s.crypto_box_seal(m, rk.publicKey);
  out.vectors.push({
    plain: hex(m),
    recipient_public: hex(rk.publicKey),
    recipient_private: hex(rk.privateKey),
    ephemeral_public: hex(ek.publicKey),
    ephemeral_private: hex(ek.privateKey),
    nonce: hex(nonce),
    box: hex(box),
    sealed_by_libsodium: hex(own),
  });
}
console.log(JSON.stringify(out, null, 1));
