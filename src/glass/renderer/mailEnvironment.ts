import { skyPhotos } from '../appearance.ts'
import { mipmapGlassTexture } from './glassBuffers.ts'
import type { MailBindings } from './mailScene.ts'

type GL = WebGLRenderingContext
type Sky = {
  file: string
  name: 'scenery' | 'waterLight' | 'rainVeil' | 'eveningTide'
  unit: number
  image: HTMLImageElement
  texture?: WebGLTexture | null
  ready?: boolean
}

function uploadEnvironment(gl: GL, sky: Sky, vector: boolean) {
  const { image, texture, unit } = sky
  gl.activeTexture(gl.TEXTURE0 + unit)
  gl.bindTexture(gl.TEXTURE_2D, texture ?? null)
  if (image.naturalWidth) {
    // Stage the SVG through a canvas even at its native size. Uploading
    // the vector image directly makes WebGL rasterize its filters
    // synchronously during the transition from login.
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    const extent = (n: number) => Math.min(limit, 2 ** Math.ceil(Math.log2(n)))
    const w = extent(image.naturalWidth), h = extent(image.naturalHeight)
    let pixels: HTMLImageElement | HTMLCanvasElement = image
    if (vector || w !== image.naturalWidth || h !== image.naturalHeight) {
      const copy = document.createElement('canvas')
      copy.width = w
      copy.height = h
      const ctx = copy.getContext('2d')
      if (ctx) {
        ctx.drawImage(image, 0, 0, w, h)
        pixels = copy
      }
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    if (pixels.width === w && pixels.height === h) {
      mipmapGlassTexture(gl)
    }
  } else
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([184, 212, 238, 255]),
    )
  gl.activeTexture(gl.TEXTURE0)
}

// The decoded images survive context loss. Texture handles are replaced
// with the new program on restore. The CSS fallback also needs the photo URL.
export function mailEnvironment(mail: HTMLElement, gl: GL | null, active: () => boolean,
  invalidate: () => void, update: (ms: number) => void) {
  // Only decode the optional landscapes when selected. The three photos
  // share a crop so their horizon stays level during a crossfade.
  const skies: Record<string, Sky> = {
    glow: { file: skyPhotos.glow, name: 'scenery', unit: 2, image: new Image() },
    aurora: { file: 'aurora.svg', name: 'waterLight', unit: 3, image: new Image() },
    mist: { file: skyPhotos.mist, name: 'rainVeil', unit: 4, image: new Image() },
    dusk: { file: skyPhotos.dusk, name: 'eveningTide', unit: 5, image: new Image() },
  }
  let photoTexture: WebGLTexture | null = null
  let photo: HTMLCanvasElement | HTMLImageElement | null = null
  let source: File | null = null
  let photoURL: string | null = null

  function initialize(uniforms: MailBindings['uniforms']) {
    if (!gl) return
    const imageTexture = (unit: number) => {
      const tex = gl.createTexture()
      gl.activeTexture(unit)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
        gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE)
      for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
        gl.texParameteri(gl.TEXTURE_2D, key, gl.LINEAR)
      gl.activeTexture(gl.TEXTURE0)
      return tex
    }
    photoTexture = imageTexture(gl.TEXTURE1)
    for (const sky of Object.values(skies)) {
      const unit = gl.TEXTURE0 + sky.unit
      sky.texture = imageTexture(unit)
      uploadEnvironment(gl, sky, sky === skies.aurora)
      gl.uniform1i(uniforms[sky.name], sky.unit)
    }
    uploadPhoto()
  }

  function uploadPhoto() {
    if (!gl || !active()) return
    invalidate()
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, photoTexture)
    if (photo) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, photo)
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    gl.activeTexture(gl.TEXTURE0)
  }
  function wallpaper(file: File | null) {
    if (source === file) return
    if (photoURL) URL.revokeObjectURL(photoURL)
    photo = null
    source = file
    photoURL = null
    mail.style.removeProperty('--photo')
    uploadPhoto()
    if (!file) return
    const image = new Image(),
      url = (photoURL = URL.createObjectURL(file))
    image.onload = () => {
      if (photoURL !== url) return
      mail.style.setProperty('--photo', 'url("' + url + '")')
      const limit = Math.min(3840, gl && active() ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : 3840)
      const scale = limit / Math.max(image.width, image.height)
      if (scale < 1) {
        photo = document.createElement('canvas')
        photo.width = Math.max(1, Math.round(image.width * scale))
        photo.height = Math.max(1, Math.round(image.height * scale))
        photo.getContext('2d')!.drawImage(image, 0, 0, photo.width, photo.height)
      } else photo = image
      uploadPhoto()
      update(650)
    }
    image.src = url
  }

  function loadSky(sky: Sky | undefined) {
    if (!gl || !sky || sky.image.src) return
    sky.image.onload = () => {
      sky.ready = true
      if (!active()) return
      uploadEnvironment(gl, sky, sky === skies.aurora)
      update(mail.hasAttribute('data-arriving') ? 0 : 780)
    }
    sky.image.src = import.meta.env.BASE_URL + sky.file
  }

  function destroy() {
    for (const sky of Object.values(skies)) {
      sky.image.onload = null
      if (sky.texture) gl?.deleteTexture(sky.texture)
    }
    if (photoTexture) gl?.deleteTexture(photoTexture)
    if (photoURL) URL.revokeObjectURL(photoURL)
    photoURL = null
  }

  return { initialize, skies, loadSky, wallpaper, get photo() { return photo }, destroy }
}
