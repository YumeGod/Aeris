// PDF.js reads these on demand, including the character maps for Chinese PDFs.
import { cp, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')))
const output = fileURLToPath(new URL('../public/pdfjs/', import.meta.url))
await mkdir(output, { recursive: true })
await Promise.all(
  ['cmaps', 'standard_fonts', 'wasm', 'iccs', 'LICENSE', 'legacy/build/pdf.worker.min.mjs'].map((file) =>
    cp(join(root, file), join(output, file), { recursive: true }),
  ),
)
