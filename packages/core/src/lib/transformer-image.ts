/** Decode uploaded bytes directly in both Node and browsers. URL inputs in Node
 * are treated as filesystem paths by Transformers.js, including data/blob URLs.
 */
export async function transformerImage(blob: Blob) {
  const { RawImage } = await import('@wyreup/transformers');
  return RawImage.fromBlob(blob);
}
