/**
 * 画布模型调用统一错误结构
 * - adapter 抛错时可附带业务错误码，前端按码做差异化展示（如配额、鉴权、网络、服务异常等）
 * - 没有 code 的原生 Error 仍可正常被上层捕获（code 取空，message 取原 err.message）
 */
export class CanvasModelError extends Error {
  /** 业务错误码（无码时为空字符串） */
  code: string
  /** 错误分类：供 UI 决定图标/样式（默认 'unknown'） */
  category: 'auth' | 'quota' | 'network' | 'service' | 'cancelled' | 'unknown'

  constructor(message: string, code = '', category: CanvasModelError['category'] = 'unknown') {
    super(message)
    this.name = 'CanvasModelError'
    this.code = code
    this.category = category
  }
}

/** 把任意异常归一为 CanvasModelError，保留原始 message，并尽量提取 code/category */
export function toModelError(err: unknown): CanvasModelError {
  if (err instanceof CanvasModelError) return err
  const anyErr = err as { code?: unknown; category?: unknown; message?: unknown } | null | undefined
  const message = (anyErr?.message as string) || (typeof err === 'string' ? err : '生成失败')
  const code = typeof anyErr?.code === 'string' ? anyErr!.code : ''
  const cat = (anyErr?.category as CanvasModelError['category']) || 'unknown'
  return new CanvasModelError(message, code, cat)
}
