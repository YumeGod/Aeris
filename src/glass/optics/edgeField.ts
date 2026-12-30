// Only geometry is rasterized. R/G encode the direction and bend of a ray through
// the rolled edge, B controls how far the clearer rim blends into the frosted body.
export function edgeField(width: number, height: number, radius: number) {
  if (!(width > 0 && height > 0 && radius >= 3)) return
  radius = Math.min(radius, width / 2, height / 2)
  const ratio = Math.min(1, 600 / Math.max(width, height))
  const w = Math.ceil(width * ratio)
  const h = Math.ceil(height * ratio)
  const pixels = new Uint8ClampedArray(w * h * 4)
  const band = Math.min(radius * 0.7, Math.max(6, Math.min(11, radius * 0.35)))
  const bend = (sine: number) => Math.tan(Math.asin(sine) - Math.asin(sine / 1.45))
  const gain = 127.5 / bend(0.94)
  for (let j = 0; j < h; j++) {
    const y = ((j + 0.5) / h - 0.5) * height
    const dy = Math.max(0, Math.abs(y) - height / 2 + radius)
    for (let i = 0; i < w; i++) {
      const x = ((i + 0.5) / w - 0.5) * width
      const dx = Math.max(0, Math.abs(x) - width / 2 + radius)
      if (!dx && !dy) continue
      const distance = Math.hypot(dx, dy)
      const depth = radius - distance
      if (depth >= band || depth < -2) continue
      const t = 1 - Math.max(0, depth) / band
      const amount = (gain * bend(0.94 * t)) / distance
      const p = 4 * (j * w + i)
      pixels[p] = 127.5 - Math.sign(x) * dx * amount
      pixels[p + 1] = 127.5 - Math.sign(y) * dy * amount
      pixels[p + 2] = 255 * t * t * (3 - 2 * t)
      pixels[p + 3] = 255
    }
  }
  return { pixels, width: w, height: h, scale: band * 2.5 }
}
