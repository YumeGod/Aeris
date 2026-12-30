import { bindDrops, type menuLens } from '../optics/menuLens.ts'
import { refractionPower } from '../optics/controlOptics.ts'
import { bindGlassTriangle } from './glassBuffers.ts'
import { bindFloat } from './glassUniform.ts'
import { checkGlass, glassShaders, linkGlass } from './glassShaders.ts'
import type { frameBudget } from './frameBudget.ts'
import fragment from '../shaders/glass.frag?raw'

type GL = WebGLRenderingContext
type Drop = ReturnType<ReturnType<typeof menuLens>['step']>
interface Frame {
  t: number
  ratio: number
  moving: boolean
  covered: boolean
  editor: boolean
  modal: boolean
  panelOpacity: number
  foreground: boolean
  frontDrops: Drop
  commandDrops: Drop
}

const floatNames = [
  'readRegion', 'aurora', 'skyCrop', 'shell', 'searchBox', 'composeBox',
  'sendBox', 'insertBox', 'listViewport', 'rowFlow', 'lastFlow', 'fieldFlow',
  'rowPhase', 'lastPhase', 'fieldPhase', 'searchLight', 'photoRatio', 'photoMix',
  'palette', 'gaze', 'slip', 'panelAlpha', 'controlAlpha', 'opacity',
  'size', 'dpr', 'night', 'plain', 'power', 'frost',
  'lift', 'pointer', 'presence', 'front', 'stack', 'rail',
  'selectRow', 'detailBox', 'detailLight', 'folderBox', 'headerBox', 'inboxAlpha',
  'emptyIcon', 'listAction', 'rowActions', 'shortcutBox', 'shortcutAlpha', 'actionLight',
  'chosen', 'glide', 'glideAlpha', 'lensShape', 'lensClip', 'lensPull',
  'tilt', 'waveCenter', 'impact', 'glintGain', 'travel', 'relief',
  'fluid', 'ripple', 'bond', 'rounding', 'neck', 'recovery',
  'echo', 'tailGain',
] as const

function bindMailbox(gl: GL, program: WebGLProgram) {
  const uniforms = {} as Record<typeof floatNames[number], ReturnType<typeof bindFloat>>
  for (const k of floatNames) uniforms[k] = bindFloat(gl, program, k)
  const sampler = (name: string) => gl.getUniformLocation(program, name)
  const samplers = {
    below: sampler('below'), wallpaper: sampler('wallpaper'),
    layer: sampler('layer'), finalLayer: sampler('finalLayer'),
    scenery: sampler('scenery'), waterLight: sampler('waterLight'),
    rainVeil: sampler('rainVeil'), eveningTide: sampler('eveningTide'),
  }
  return {
    uniforms: { ...uniforms, ...samplers },
    drops: bindDrops(gl, program), messages: bindDrops(gl, program, 'mail'), utilities: bindDrops(gl, program, 'rail'),
  }
}

export type MailBindings = ReturnType<typeof bindMailbox>

// Queue both links before checking either. When there is no login card
// covering the inbox the renderer can finish immediately.
export function prepareMailbox(gl: GL) {
  const parallel = gl.getExtension('KHR_parallel_shader_compile')
  const program = linkGlass(gl, glassShaders + fragment)
  const present = linkGlass(gl, `precision highp float;
      varying vec2 uv;
      uniform vec4 region;
      uniform sampler2D image;
      void main(){
        vec2 st=min(vec2(uv.x,1.-uv.y)*region.xy,region.zw);
        vec3 c=texture2D(image,st).rgb;
        float grain=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*42283.36);
        gl_FragColor=vec4(c+(grain-.5)*.007,1.);
      }`)
  return {
    program, present,
    pending: () => parallel && (!gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR) ||
      !gl.getProgramParameter(present, parallel.COMPLETION_STATUS_KHR)),
    destroy() {
      gl.deleteProgram(present)
      gl.deleteProgram(program)
    },
  }
}

export function createMailScene(gl: GL, canvas: HTMLCanvasElement,
  { program, present }: ReturnType<typeof prepareMailbox>, budget: ReturnType<typeof frameBudget>) {
  checkGlass(gl, program)
  checkGlass(gl, present)
  const bindings = bindMailbox(gl, program)
  const region = gl.getUniformLocation(present, 'region')
  gl.useProgram(program)
  const U = bindings.uniforms
  gl.uniform1i(U.below, 0)
  gl.uniform1i(U.wallpaper, 1)
  U.power(refractionPower)
  U.lift(1)
  U.relief(1)
  U.fluid(1)
  U.rounding(1)
  const buffer = gl.createBuffer()
  bindGlassTriangle(gl, buffer)
  const buffers = [0, 1].map(() => {
    const map = gl.createTexture(),
      target = gl.createFramebuffer()
    gl.bindTexture(gl.TEXTURE_2D, map)
    for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE)
    for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, key, gl.LINEAR)
    return { map, target }
  })

  function resize(width: number, height: number, ratio: number) {
    let complete = true
    canvas.width = Math.max(1, Math.round(width * ratio))
    canvas.height = Math.max(1, Math.round(height * ratio))
    gl.activeTexture(gl.TEXTURE0)
    for (const item of buffers) {
      gl.bindTexture(gl.TEXTURE_2D, item.map)
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        canvas.width,
        canvas.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      )
      gl.bindFramebuffer(gl.FRAMEBUFFER, item.target)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, item.map, 0)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) complete = false
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.bindTexture(gl.TEXTURE_2D, null)
    return complete
  }

  function paint({ t, ratio, moving, covered, editor, modal, panelOpacity, foreground, frontDrops, commandDrops }: Frame) {
    // No reader or toolbar in the closed inbox. A single-pane reader
    // likewise has neither a list nor a dock. Skip these passes in pairs
    // to preserve the ping-pong buffer order while a pane opens/closes.
    // With no foreground controls the reader can finish the image
    // itself. Keep the same grain, without a fullscreen copy pass.
    const finalLayer = panelOpacity === 0 ? 2 : foreground ? 4 : 3
    // Keep the canvas and both textures allocated at full detail. Only
    // shrink the area shaded in motion. A final linear sample fills the
    // display, with grain still locked to display pixels. On the last
    // frame the normal full-resolution path needs no extra pass.
    const W = canvas.width, H = canvas.height
    // Relative cost of the extra overlapping layers. Keep one density
    // across the whole reader even as individual toolbar lenses appear.
    const paneCost = covered || finalLayer === 2 ? 1 : editor ? 1.88 : 1.46
    const cost = paneCost + (modal ? .8 : 0)
    const scale = moving ? budget.scale(t, W * H, cost) : 1
    const w = Math.max(1, Math.round(W * scale)), h = Math.max(1, Math.round(H * scale))
    const scaled = w !== W || h !== H
    gl.viewport(0, 0, w, h)
    U.readRegion(w / W, h / H, (w - .5) / W, (h - .5) / H)
    U.dpr(ratio * scale)
    gl.uniform1i(U.finalLayer, scaled ? -1 : finalLayer)
    for (let j = 0; j <= finalLayer; j++) {
      if (covered && (j === 1 || j === 2)) continue
      if (j === 4) {
        bindings.drops(frontDrops)
        // Layer 2 has consumed the utility pair. Reuse its uniforms here
        // without displacing a focused composer field or copied address.
        bindings.utilities(commandDrops)
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, !scaled && j === finalLayer ? null : buffers[j % 2].target)
      gl.bindTexture(gl.TEXTURE_2D, buffers[(j + 1) % 2].map)
      gl.uniform1i(U.layer, j)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    if (scaled) {
      gl.useProgram(present)
      gl.viewport(0, 0, W, H)
      gl.uniform4f(region, w / W, h / H, (w - .5) / W, (h - .5) / H)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.bindTexture(gl.TEXTURE_2D, buffers[finalLayer % 2].map)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.useProgram(program)
    }
  }

  function destroy() {
    for (const b of buffers) {
      gl.deleteFramebuffer(b.target)
      gl.deleteTexture(b.map)
    }
    gl.deleteBuffer(buffer)
  }
  return { bindings, resize, paint, destroy }
}
