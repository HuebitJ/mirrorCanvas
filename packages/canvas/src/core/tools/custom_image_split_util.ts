/**
 * 图像宫格切分纯工具函数（不依赖 Vue / manager，供上层调用）。
 * 将一张图片按 rows×cols 切成若干子图，返回按行优先排列的子图列表。
 * 每个子图按统一的目标宽度导出，并保持原图等分比例，避免输出原图尺寸过大。
 */

export interface SplitPiece {
  /** 子图 dataURL */
  dataUrl: string
  /** 子图展示宽度（像素） */
  width: number
  /** 子图展示高度（像素） */
  height: number
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片加载失败'))
    img.src = src
  })
}

/**
 * 将图片切成 rows×cols 个子图。
 * @param src 图片地址（URL 或 dataURL）
 * @param rows 行数
 * @param cols 列数
 * @param totalWidth 拼合后整体的目标宽度（像素），每块宽度 = totalWidth / cols，高度按原图等分比例自动计算
 * @returns 子图列表（按行优先），彼此间保持原图等分比例，可无缝拼合为原图比例，且整体尺寸约等于 totalWidth×totalWidth*高/宽
 */
export async function splitImageIntoGrid(
  src: string,
  rows: number,
  cols: number,
  totalWidth = 480
): Promise<SplitPiece[]> {
  const img = await loadImage(src)
  const sourcePieceW = img.naturalWidth / cols
  const sourcePieceH = img.naturalHeight / rows
  if (sourcePieceW < 1 || sourcePieceH < 1) {
    throw new Error('切分过于密集，请减少切分数量')
  }
  // 子图宽高比 = 原图等分块的比例，所有子图一致，拼合后整体比例等于原图
  const ratio = sourcePieceW / sourcePieceH
  // 以整体目标宽度为基准，反算每块宽高，保证切得越多整体也不变大
  const outW = Math.max(1, Math.floor(totalWidth / cols))
  const outH = Math.max(1, Math.round(outW / ratio))

  const result: SplitPiece[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const canvas = document.createElement('canvas')
      canvas.width = outW
      canvas.height = outH
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, c * sourcePieceW, r * sourcePieceH, sourcePieceW, sourcePieceH, 0, 0, outW, outH)
      result.push({ dataUrl: canvas.toDataURL('image/png'), width: outW, height: outH })
    }
  }
  return result
}
