type WriteFloat = {
  (x: number): void
  (x: number, y: number): void
  (x: number, y: number, z: number, w: number): void
}

// WebGL retains each uniform until the program is linked again. Bind once
// per program, not per layer: the foreground and inbox reuse several slots.
// Compare exact values so even the last fraction of a ripple is preserved.
export function bindFloat(gl: WebGLRenderingContext, program: WebGLProgram, name: string): WriteFloat {
  const location = gl.getUniformLocation(program, name)
  let a: number, b: number | undefined, c: number | undefined, d: number | undefined
  return (x: number, y?: number, z?: number, w?: number) => {
    if (location === null || (x === a && y === b && z === c && w === d)) return
    if (y === undefined) gl.uniform1f(location, x)
    else if (z === undefined) gl.uniform2f(location, x, y)
    else gl.uniform4f(location, x, y, z, w!)
    a = x
    b = y
    c = z
    d = w
  }
}
