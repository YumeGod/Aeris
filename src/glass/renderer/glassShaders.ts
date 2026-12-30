import light from '../shaders/glassLight.glsl?raw'
import controls from '../shaders/glassControls.glsl?raw'

// Both programs provide their own environment map and the pane behind the
// controls. Curvature, edge flex, dispersion and tint have a single source.
export const glassShaders = light + '\n' + controls + '\n'

const vertex = `
  attribute vec2 position;
  varying vec2 uv;
  void main(){
    uv=.5+position*vec2(.5,-.5);
    gl_Position=vec4(position,0.,1.);
  }`

// Queue both stages and the link before querying any status. A synchronous
// compile-status check here would stall the first frame of the transition.
export function linkGlass(gl: WebGLRenderingContext, fragment: string) {
  const program = gl.createProgram()
  if (!program) throw Error('WebGL program unavailable')
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)
    if (!shader) {
      gl.deleteProgram(program)
      throw Error('Shader unavailable')
    }
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.bindAttribLocation(program, 0, 'position')
  gl.linkProgram(program)
  return program
}

export function checkGlass(gl: WebGLRenderingContext, program: WebGLProgram) {
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw Error(gl.getProgramInfoLog(program) || 'Glass shader link failed')
  }
}
