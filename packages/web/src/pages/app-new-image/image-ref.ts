/** An image as two fields, its name and its tag, and as the one reference the app runs. */
import { imageRefAsWritten } from '@vigil/shared';

/** the image names a digest (`name@sha256:…`): exactly one image, whatever a tag says */
export const hasDigest = (image: string) => image.includes('@');

/** `nginx:1.29` → ['nginx', '1.29']; `localhost:5000/app` keeps its port; a digest stays in the name (shared's reading) */
export function splitRef(ref: string): [string, string] {
  const p = imageRefAsWritten(ref.trim());
  return p.digest || !p.repository || p.tag === undefined ? [ref.trim(), ''] : [p.repository, p.tag];
}

/** the reference to run: the name with its tag, or a name with a digest as it is written */
export const joinRef = (image: string, tag: string) => (hasDigest(image) || !tag.trim() ? image.trim() : `${image.trim()}:${tag.trim()}`);
