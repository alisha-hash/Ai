// Draws Cue's icon (a glowing blue orb) as PNGs, no image tools needed.
// icon.png is 1024px: installers need at least 512px for macOS, 256px for Windows.
// Run: npm run icon
const fs = require("node:fs")
const path = require("node:path")
const zlib = require("node:zlib")

function crc32(buf) {
  let c = ~0
  for (const byte of buf) {
    c ^= byte
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, "ascii"), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

function drawIcon(size) {
  const rows = []
  const c = (size - 1) / 2
  const outer = size * 0.47
  const mix = (a, b, t) => Math.round(a + (b - a) * t)
  for (let y = 0; y < size; y++) {
    const row = [0] // filter: none
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c)
      const alpha = Math.max(0, Math.min(1, outer - d + 0.5)) // soft edge
      // Deep navy core, bright blue rim, with a highlight toward the top-left.
      const t = Math.min(1, d / outer)
      const rim = Math.pow(t, 3)
      const hl = Math.max(0, 1 - Math.hypot(x - c * 0.6, y - c * 0.55) / (outer * 0.9)) * 0.6
      const r = Math.min(255, mix(10, 120, rim) + 160 * hl)
      const g = Math.min(255, mix(40, 185, rim) + 170 * hl)
      const b = Math.min(255, mix(120, 255, rim) + 120 * hl)
      row.push(r, g, b, Math.round(255 * alpha))
    }
    rows.push(Buffer.from(row))
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

const out = path.join(__dirname, "..", "assets")
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(path.join(out, "tray.png"), drawIcon(16))
fs.writeFileSync(path.join(out, "tray@2x.png"), drawIcon(32))
fs.writeFileSync(path.join(out, "icon.png"), drawIcon(1024))
console.log("Wrote assets/tray.png, tray@2x.png, icon.png")
