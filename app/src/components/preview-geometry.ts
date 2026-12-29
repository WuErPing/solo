/** Shrink factor so an image never overflows its container. */
export function fitScale(naturalWidthPx: number, containerWidthPx: number): number {
  if (containerWidthPx <= 0 || naturalWidthPx <= containerWidthPx) {
    return 1;
  }
  return containerWidthPx / naturalWidthPx;
}


// Android draws SvgXml into an ARGB bitmap before applying outer transforms.
// Bound physical pixels even for tiny markup with a huge declared viewBox.
export function boundedScale(width: number, height: number, density: number, preferred = 1) {
  return Math.min(
    preferred,
    3072 / (density * Math.max(width, height)),
    Math.sqrt(3_000_000 / (width * height)) / density,
  );
}
