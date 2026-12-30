// All glass passes use a single oversized triangle. Attribute zero is
// the position bound by linkGlass before the program is linked.
export function bindGlassTriangle(gl: WebGLRenderingContext, buffer: WebGLBuffer | null) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
}

// WebGL 1 needs a power-of-two image on the active texture unit first.
export function mipmapGlassTexture(gl: WebGLRenderingContext) {
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
}
