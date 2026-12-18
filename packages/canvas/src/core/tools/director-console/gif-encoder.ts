/**
 * 极简 GIF89a 编码器（导演台「导出 GIF 动图」用）。
 * - 无任何第三方依赖，离线可用。
 * - 流程：RGBA 像素 → 全局 256 色调色板索引 → 标准 LZW 压缩 → 组装 GIF 帧。
 * - 调色板采用固定 6×6×6 立方体裁剪 + 灰阶补齐，配合 32×32×32 查找表快速就近映射。
 */

/** 全局调色板大小（6^3=216 彩色 + 40 灰阶 = 256） */
const PALETTE_SIZE = 256

/** 构造固定 256 色调色板：6×6×6 RGB 立方体 + 40 级灰阶 */
function buildPalette(): Uint8Array {
  const pal = new Uint8Array(PALETTE_SIZE * 3)
  const cubeLevels = [0, 51, 102, 153, 204, 255]
  let idx = 0
  for (const r of cubeLevels) {
    for (const g of cubeLevels) {
      for (const b of cubeLevels) {
        if (idx >= 216) break
        pal[idx * 3] = r
        pal[idx * 3 + 1] = g
        pal[idx * 3 + 2] = b
        idx++
      }
      if (idx >= 216) break
    }
    if (idx >= 216) break
  }
  // 补齐灰阶到 256 色
  for (let i = 0; i < 40 && idx < PALETTE_SIZE; i++) {
    const v = Math.round((i / 39) * 255)
    pal[idx * 3] = v
    pal[idx * 3 + 1] = v
    pal[idx * 3 + 2] = v
    idx++
  }
  return pal
}

/** 32×32×32 颜色查找表：每个 5bit 桶提前算出距离最近的调色板索引，加速逐像素映射 */
function buildLUT(pal: Uint8Array): Uint16Array {
  const lut = new Uint16Array(32 * 32 * 32)
  for (let ri = 0; ri < 32; ri++) {
    for (let gi = 0; gi < 32; gi++) {
      for (let bi = 0; bi < 32; bi++) {
        const r = ri * 8 + 4
        const g = gi * 8 + 4
        const b = bi * 8 + 4
        let best = 0
        let bestD = Infinity
        for (let p = 0; p < PALETTE_SIZE; p++) {
          const dr = r - pal[p * 3]
          const dg = g - pal[p * 3 + 1]
          const db = b - pal[p * 3 + 2]
          const d = dr * dr + dg * dg + db * db
          if (d < bestD) {
            bestD = d
            best = p
          }
        }
        lut[(ri << 10) | (gi << 5) | bi] = best
      }
    }
  }
  return lut
}

/** LSB-first 位写入器（GIF LZW 码流） */
class BitWriter {
  private out: number[] = []
  private cur = 0
  private nbits = 0

  write(code: number, n: number): void {
    for (let i = 0; i < n; i++) {
      this.cur |= ((code >> i) & 1) << this.nbits
      this.nbits++
      if (this.nbits === 8) {
        this.out.push(this.cur & 255)
        this.cur = 0
        this.nbits = 0
      }
    }
  }

  flush(): number[] {
    if (this.nbits > 0) {
      this.out.push(this.cur & 255)
      this.cur = 0
      this.nbits = 0
    }
    return this.out
  }
}

/** GIF 标准 LZW 压缩，返回压缩后的字节流 */
function lzwEncode(indices: Uint8Array, minCodeSize: number): number[] {
  const clear = 1 << minCodeSize
  const eoi = clear + 1
  let codeSize = minCodeSize + 1
  let next = eoi + 1
  const dict = new Map<number, number>() // key = (prefix<<8)|byte
  const w = new BitWriter()
  w.write(clear, codeSize)
  let prefix = indices[0]
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i]
    const key = (prefix << 8) | k
    const got = dict.get(key)
    if (got !== undefined) {
      prefix = got
    } else {
      w.write(prefix, codeSize)
      if (next < 4096) dict.set(key, next)
      next++
      if (next >= 4096) {
        w.write(clear, codeSize)
        dict.clear()
        codeSize = minCodeSize + 1
        next = eoi + 1
      } else if (next === 1 << codeSize) {
        codeSize++
      }
      prefix = k
    }
  }
  w.write(prefix, codeSize)
  w.write(eoi, codeSize)
  return w.flush()
}

/** GIF89a 编码器：逐帧 ADDRGBA，最后输出完整文件字节 */
export class GifEncoder {
  private brain: number[] = []
  private width: number
  private height: number
  private palette: Uint8Array
  private lut: Uint16Array
  private readonly minCodeSize = 8

  constructor(width: number, height: number) {
    this.width = Math.max(1, Math.floor(width))
    this.height = Math.max(1, Math.floor(height))
    this.palette = buildPalette()
    this.lut = buildLUT(this.palette)
    // 文件头 GIF89a
    this.push(0x47, 0x49, 0x46, 0x38, 0x39, 0x61)
    this.u16(this.width)
    this.u16(this.height)
    // packed: GCT(1) | colorRes(7) | sort(0) | size(7=256色)
    this.push(0xf7, 0x00, 0x00)
    // 全局色表
    for (let i = 0; i < this.palette.length; i++) this.push(this.palette[i])
  }

  /** 追加一帧。rgba 为 width*height*4 的 RGBA 像素；delayMs 为本帧停留毫秒 */
  addFrame(rgba: Uint8ClampedArray | Uint8Array, delayMs: number): void {
    const indices = this.quantize(rgba)
    const comp = lzwEncode(indices, this.minCodeSize)
    // 图像控制扩展：disposal=1(不处理)，无透明
    this.push(0x21, 0xf9, 0x04)
    this.push(0x04)
    this.u16(Math.max(1, Math.min(65535, Math.round(delayMs / 10)))) // 厘秒
    this.push(0x00, 0x00)
    // 图像描述符
    this.push(0x2c)
    this.u16(0)
    this.u16(0)
    this.u16(this.width)
    this.u16(this.height)
    this.push(0x00) // 无局部色表
    this.push(this.minCodeSize)
    // 数据子块
    let i = 0
    while (i < comp.length) {
      const n = Math.min(255, comp.length - i)
      this.push(n)
      for (let j = 0; j < n; j++) this.push(comp[i + j])
      i += n
    }
    this.push(0x00)
  }

  /** 输出完整 GIF 文件字节（含结尾 0x3B） */
  toUint8Array(): Uint8Array<ArrayBuffer> {
    const bytes = this.brain.concat([0x3b])
    const out = new Uint8Array(bytes.length)
    out.set(bytes)
    return out
  }

  private quantize(rgba: Uint8ClampedArray | Uint8Array): Uint8Array {
    const n = this.width * this.height
    const idx = new Uint8Array(n)
    const lut = this.lut
    for (let i = 0; i < n; i++) {
      const r = rgba[i * 4]
      const g = rgba[i * 4 + 1]
      const b = rgba[i * 4 + 2]
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
      idx[i] = lut[key]
    }
    return idx
  }

  private u16(v: number): void {
    this.push(v & 255, (v >> 8) & 255)
  }

  private push(...b: number[]): void {
    for (const x of b) this.brain.push(x & 255)
  }
}