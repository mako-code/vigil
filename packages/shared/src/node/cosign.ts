/**
 * Checking an image's cosign signature against a public key, with nothing but Node's crypto (no cosign binary).
 *
 * Two forms, as cosign writes them next to an image in its registry:
 *  - a sigstore bundle (cosign 3, and 2 with --new-bundle-format): an OCI artifact of type
 *    application/vnd.dev.sigstore.bundle.v0.3+json whose subject is the image, found through the registry's referrers
 *    (or the `sha256-<hex>` tag cosign falls back to). Its layer is the bundle: a DSSE envelope whose payload is an
 *    in-toto statement naming the image's digest, signed over DSSE's PAE;
 *  - the older simple signing: the tag `sha256-<hex>.sig`, a manifest whose layers are the payload
 *    (`critical.image.docker-manifest-digest`), each with its signature in the annotation
 *    `dev.cosignproject.cosign/signature`.
 * Either way the signature must verify with the key AND the signed payload must name the very digest checked, so a
 * signature of another image (or another release) never passes.
 *
 * Release signatures are made with `--tlog-upload=false` (nothing sent to a transparency log), so there is no log entry
 * to check: the key alone is the trust, as `cosign verify --key cosign.pub --insecure-ignore-tlog=true` does.
 */
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';

const BUNDLE_TYPE = 'application/vnd.dev.sigstore.bundle.v0.3+json';
const SIG_ANNOTATION = 'dev.cosignproject.cosign/signature';

/**
 * At most this many referrers and signature layers are read for one image (a release has one or two): a registry that
 * lists thousands never keeps a check asking for hours.
 */
export const MAX_SIGNATURES = 16;

export type SignatureVerdict = { ok: true; how: string } | { ok: false; why: string };

function publicKey(pem: string | KeyObject): KeyObject {
  return typeof pem === 'string' ? createPublicKey(pem) : pem;
}

/** cosign's key hint: the SHA-256 of the key's DER form, base64 */
export function keyHint(pem: string | KeyObject): string {
  return createHash('sha256')
    .update(publicKey(pem).export({ type: 'spki', format: 'der' }))
    .digest('base64');
}

/** DSSE's pre-authentication encoding of a payload */
export function pae(payloadType: string, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from(`DSSEv1 ${Buffer.byteLength(payloadType)} ${payloadType} ${payload.length} `), payload]);
}

const sigOk = (data: Buffer, key: KeyObject, sig: Buffer) => {
  try {
    // ECDSA (cosign's default P-256 keys) and RSA keys sign SHA-256; Ed25519 signs the data itself
    return key.asymmetricKeyType === 'ed25519' ? verify(null, data, key, sig) : verify('sha256', data, key, sig);
  } catch {
    return false;
  }
};

const hex = (digest: string) => /^sha256:([0-9a-f]{64})$/.exec(digest)?.[1];

/** A sigstore bundle (its JSON) signs `digest` with `key`. */
export function verifyBundle(bundleJson: string, digest: string, key: string | KeyObject): SignatureVerdict {
  const want = hex(digest);
  if (!want) return { ok: false, why: `${digest} is not a sha256 digest` };
  let b: { dsseEnvelope?: { payload?: string; payloadType?: string; signatures?: { sig?: string }[] } };
  try {
    b = JSON.parse(bundleJson);
  } catch {
    return { ok: false, why: 'the signature bundle is not JSON' };
  }
  const e = b.dsseEnvelope;
  if (!e?.payload || !e.payloadType || !Array.isArray(e.signatures) || !e.signatures.length)
    return { ok: false, why: 'the bundle holds no signed envelope' };
  const payload = Buffer.from(e.payload, 'base64');
  const k = publicKey(key);
  if (!e.signatures.some((s) => typeof s.sig === 'string' && sigOk(pae(e.payloadType!, payload), k, Buffer.from(s.sig, 'base64'))))
    return { ok: false, why: 'its signature does not verify with the key' };
  let st: { subject?: { digest?: { sha256?: string } }[] };
  try {
    st = JSON.parse(payload.toString('utf8'));
  } catch {
    return { ok: false, why: 'the signed statement is not JSON' };
  }
  if (!(st.subject ?? []).some((s) => s.digest?.sha256 === want)) return { ok: false, why: 'the signature is for another image' };
  return { ok: true, how: 'a sigstore bundle signed with the key' };
}

/** A simple-signing payload and its signature (base64) sign `digest` with `key`. */
export function verifySimpleSigning(payload: Buffer, sigB64: string, digest: string, key: string | KeyObject): SignatureVerdict {
  if (!sigOk(payload, publicKey(key), Buffer.from(sigB64, 'base64')))
    return { ok: false, why: 'its signature does not verify with the key' };
  let p: { critical?: { image?: { 'docker-manifest-digest'?: string } } };
  try {
    p = JSON.parse(payload.toString('utf8'));
  } catch {
    return { ok: false, why: 'the signed payload is not JSON' };
  }
  if (p.critical?.image?.['docker-manifest-digest'] !== digest) return { ok: false, why: 'the signature is for another image' };
  return { ok: true, how: 'a simple signing signature made with the key' };
}

/** What a registry gives the check: manifests by digest or tag, blobs by digest (undefined when it has none). */
export interface SignatureSource {
  /** the referrers of a digest (the API, else the `sha256-<hex>` tag's index); [] when none */
  referrers(digest: string): Promise<{ digest: string; artifactType?: string }[]>;
  manifest(ref: string): Promise<
    | {
        layers?: { digest: string; mediaType?: string; annotations?: Record<string, string> }[];
        artifactType?: string;
        config?: { mediaType?: string };
      }
    | undefined
  >;
  blob(digest: string): Promise<Buffer>;
}

/**
 * Whether the image at `digest` carries a signature `key` made. `signed: false` means the registry holds no signature
 * for it at all (an unsigned image); a signature that is there but does not verify is `signed: true, ok: false`.
 */
export async function checkSignature(
  src: SignatureSource,
  digest: string,
  key: string | KeyObject,
): Promise<{ signed: boolean; ok: boolean; detail: string }> {
  const h = hex(digest);
  if (!h) return { signed: false, ok: false, detail: `${digest} is not a sha256 digest` };
  const failures: string[] = [];
  // the new bundle form
  const bundles = (await src.referrers(digest)).filter((r) => !r.artifactType || r.artifactType === BUNDLE_TYPE);
  for (const r of bundles.slice(0, MAX_SIGNATURES)) {
    const m = await src.manifest(r.digest);
    const layer = m?.layers?.find((l) => l.mediaType === BUNDLE_TYPE);
    if (!layer) continue;
    const v = verifyBundle((await src.blob(layer.digest)).toString('utf8'), digest, key);
    if (v.ok) return { signed: true, ok: true, detail: v.how };
    failures.push(v.why);
  }
  // the older simple signing form
  const sig = await src.manifest(`sha256-${h}.sig`);
  for (const l of (sig?.layers ?? []).slice(0, MAX_SIGNATURES)) {
    const s = l.annotations?.[SIG_ANNOTATION];
    if (!s) continue;
    const v = verifySimpleSigning(await src.blob(l.digest), s, digest, key);
    if (v.ok) return { signed: true, ok: true, detail: v.how };
    failures.push(v.why);
  }
  if (!failures.length) return { signed: false, ok: false, detail: 'the registry holds no signature for it' };
  return { signed: true, ok: false, detail: [...new Set(failures)].join('; ') };
}
