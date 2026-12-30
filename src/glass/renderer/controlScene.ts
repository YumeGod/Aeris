import { defaultBackground } from '../../domain/model.ts'
import { skyPhotos } from '../appearance.ts'
import { controlRole, refractionPower } from '../optics/controlOptics.ts'
import { bindDrops } from '../optics/menuLens.ts'
import { checkGlass, glassShaders, linkGlass } from './glassShaders.ts'
import { bindGlassTriangle, mipmapGlassTexture } from './glassBuffers.ts'
import fragment from '../shaders/login.frag?raw'

// Includes the two corner tools even on the largest server form.
export const capacity = 12
const formShader = [
  '#define LENS_COUNT ' + capacity,
  '#define FIELD_ROLE ' + controlRole.field + '.0',
  '#define ACTION_ROLE ' + controlRole.action + '.0',
  '#define EMBLEM_ROLE ' + controlRole.emblem + '.0',
  glassShaders, fragment,
].join('\n')

function surfaceContext(canvas: HTMLCanvasElement, overlay: boolean) {
  return canvas.getContext('webgl', {
    alpha: overlay, premultipliedAlpha: false, antialias: false, depth: false, powerPreference: 'low-power',
  })
}

type Pending = {
  gl: WebGLRenderingContext
  parallel: KHR_parallel_shader_compile | null
  program: WebGLProgram
}
const preparing = new WeakMap<HTMLCanvasElement, Pending>()

function prepare(canvas: HTMLCanvasElement, gl: WebGLRenderingContext, workspace = false) {
  const parallel = gl.getExtension('KHR_parallel_shader_compile')
  const program = linkGlass(gl, workspace ? '#define WORKSPACE\n' + formShader : formShader)
  const pending = { gl, parallel, program }
  preparing.set(canvas, pending)
  return pending
}

// Only consume the pending link when the driver has finished. Both a warm
// canvas and an attached dialog may arrive here with the same pending link.
function linked(canvas: HTMLCanvasElement, { gl, parallel, program }: Pending) {
  if (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) return
  preparing.delete(canvas)
  return program
}

export function photoSource(background: string) {
  const photo = background === 'mist' || background === 'glow' || background === 'dusk' ? background : defaultBackground
  return import.meta.env.BASE_URL + skyPhotos[photo]
}

// Compile and upload only public textures on one spare canvas. A popup
// opened during warmup can claim the pending program without waiting.
export function warmLayer(canvas: HTMLCanvasElement, background: string = defaultBackground) {
  const gl = surfaceContext(canvas, true)
  if (!gl || gl.isContextLost()) return
  const pending = prepare(canvas, gl)
  const sky = new Image(), water = new Image()
  const ready = () => {
    if (document.hidden || canvas.isConnected || preparing.get(canvas) !== pending || gl.isContextLost()) return
    if (!sky.naturalWidth || !water.complete) return
    const program = linked(canvas, pending)
    if (!program) {
      requestAnimationFrame(ready)
      return
    }
    try {
      const scene = build(gl, program, sky, water.naturalWidth ? water : sky, background, true)
      cached.set(canvas, { background, scene })
    } catch {
      // The actual dialog still has the regular initialization and CSS fallback.
    }
  }
  sky.onload = water.onload = water.onerror = ready
  sky.src = photoSource(background)
  water.src = import.meta.env.BASE_URL + 'aurora.svg'
}

function build(gl: WebGLRenderingContext, program: WebGLProgram, sky: HTMLImageElement, water: HTMLImageElement,
  background: string, overlay: boolean) {
  const buffer = gl.createBuffer()
  const paneFrame = gl.createFramebuffer()
  const paneTexture = gl.createTexture()
  const textures: WebGLTexture[] = []
  const dispose = () => {
    textures.forEach(t => gl.deleteTexture(t))
    gl.deleteFramebuffer(paneFrame)
    gl.deleteTexture(paneTexture)
    gl.deleteBuffer(buffer)
    gl.useProgram(null)
    gl.deleteProgram(program)
  }
  try {
    if (!buffer || !paneFrame || !paneTexture) throw Error('WebGL initialization failed')
    checkGlass(gl, program)
    gl.useProgram(program)
    bindGlassTriangle(gl, buffer)
    const uniform = (name: string) => gl.getUniformLocation(program, name)
    gl.uniform1f(uniform('power'), refractionPower)
    const region = uniform('readRegion')
    gl.uniform1i(uniform('overlay'), +overlay)
    const edge = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 2048)
    // WebGL 1 requires power-of-two textures for the sky mipmaps.
    function uploadImage(unit: number, image: HTMLImageElement) {
      const upload = document.createElement('canvas')
      upload.width = Math.min(edge, overlay ? 512 : unit === 0 ? 2048 : 1024)
      upload.height = upload.width / 2
      const context = upload.getContext('2d')
      if (!context) throw Error('Texture upload unavailable')
      context.drawImage(image, 0, 0, upload.width, upload.height)
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, textures[unit])
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, upload)
      upload.width = upload.height = 1
      mipmapGlassTexture(gl)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    }
    function setSky(name: string, image: HTMLImageElement) {
      gl.uniform1f(uniform('aurora'), +(name === 'aurora'))
      gl.uniform1f(uniform('plain'), +(name === 'plain' || name === 'wallpaper'))
      gl.uniform2f(uniform('palette'), +(name === 'mist'), +(name === 'dusk'))
      uploadImage(0, image)
      gl.activeTexture(gl.TEXTURE2)
    }
    for (const name of ['scenery', 'water']) {
      const texture = gl.createTexture()
      if (!texture) throw Error('Texture unavailable')
      gl.uniform1i(uniform(name), textures.length)
      textures.push(texture)
    }
    uploadImage(1, water)
    setSky(background, sky)
    gl.bindTexture(gl.TEXTURE_2D, paneTexture)
    for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    const below = uniform('below'), controlsPass = uniform('controlsPass')
    let width = 0, height = 0
    function render(w: number, h: number, scale: number) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, paneFrame)
      if (width !== w || height !== h) {
        width = w
        height = h
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, paneTexture, 0)
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null)
          return false
        }
      }
      // Let the moving pane adapt independently. The second pass keeps
      // the small field rims and the button highlights at display density.
      const pw = Math.max(1, Math.round(w * scale)), ph = Math.max(1, Math.round(h * scale))
      gl.viewport(0, 0, pw, ph)
      gl.uniform4f(region, pw / w, ph / h, (pw - .5) / w, (ph - .5) / h)
      // Never bind the active render target as a sampler in the first pass.
      gl.uniform1i(below, 0)
      gl.uniform1i(controlsPass, 0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
      gl.uniform1i(below, 2)
      gl.uniform1i(controlsPass, 1)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      return true
    }
    return {
      setSky, glint: uniform('glintGain'), limits: uniform('limits[0]'),
      drops: bindDrops(gl, program), innerDrop: uniform('innerDrop'),
      dispose, render, size: uniform('size'), crop: uniform('skyCrop'), gaze: uniform('gaze'), night: uniform('night'), dpr: uniform('dpr'),
      pointer: uniform('pointer'), slip: uniform('slip'), presence: uniform('presence'),
      tilt: uniform('tilt'), waveCenter: uniform('waveCenter'), travel: uniform('travel'), impact: uniform('impact'),
      shell: uniform('shell'), pane: uniform('pane'), flow: uniform('flow'), bounds: uniform('bounds'),
      toolBounds: uniform('toolBounds'),
      wing: uniform('wing'), wingPane: uniform('wingPane'), sides: uniform('sides[0]'), dropSides: uniform('dropSides'),
      lenses: uniform('lenses[0]'), profiles: uniform('profiles[0]'), count: uniform('count'),
    }
  } catch (err) {
    dispose()
    throw err
  }
}

export type ControlScene = ReturnType<typeof build>

// A released surface keeps only the renderer and two public environment maps.
// Pointer history, form geometry and event listeners belong to the old host.
const cached = new WeakMap<HTMLCanvasElement, { background: string; scene: ControlScene }>()

export function disposeLayer(layer: HTMLCanvasElement) {
  const pending = preparing.get(layer)
  pending?.gl.deleteProgram(pending.program)
  preparing.delete(layer)
  cached.get(layer)?.scene.dispose()
  cached.delete(layer)
}

export function controlLayer(canvas: HTMLCanvasElement, overlay: boolean, workspace: boolean) {
  const gl = surfaceContext(canvas, overlay)
  if (!gl) return
  return {
    gl,
    initialize(sky: HTMLImageElement, water: HTMLImageElement, background: string) {
      const pending = preparing.get(canvas) ?? prepare(canvas, gl, workspace)
      const program = linked(canvas, pending)
      if (program) return build(gl, program, sky, water.naturalWidth ? water : sky, background, overlay)
    },
    contextLost() {
      preparing.delete(canvas)
    },
    take(background: string) {
      const saved = cached.get(canvas)
      if (!saved) return
      if (saved.background === background && !gl.isContextLost() && gl.getParameter(gl.CURRENT_PROGRAM)) {
        cached.delete(canvas)
        return saved.scene
      }
      disposeLayer(canvas)
    },
    retain(background: string, scene: ControlScene) {
      cached.set(canvas, { background, scene })
    },
  }
}
