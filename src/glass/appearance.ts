import type { Preferences } from '../domain/model.ts'

export const skyPhotos = {
  glow: 'after-rain.png',
  mist: 'rain-veil.jpg',
  dusk: 'evening-tide.jpg',
}

export function skyCrop(width: number, height: number) {
  const cover = width / height / (16 / 9)
  return [Math.min(1, cover), Math.min(1, 1 / cover)] as const
}

// The original clear endpoint (opacity .3, no diffusion) is at 80/20.
// Beyond it, remove the remaining dye and bring out transmitted detail.
// CSS offsets reduce the base tint and blur of layered controls as well.
export function glassMaterial({ transparency, blur }: Pick<Preferences, 'transparency' | 'blur'>) {
  const film = (80 - transparency) / .8
  const diffusion = (blur - 20) / .8
  return {
    opacity: .3 + film * (film < 0 ? .012 : .028),
    veil: film / 170,
    frost: diffusion * (diffusion < 0 ? .04 : .05),
    blurPx: diffusion * .16,
  }
}
