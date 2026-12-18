/**
 * 画布 GIF 动图播放调度。
 *
 * 背景：图片节点由 Leafer Image 绘制，只有画布发生变更才会重绘，Leafer 本身也不推进动图帧，
 * 因此 GIF 节点在画布上只显示首帧。这里用**单个** rAF 调度器，对可见视口内的 GIF 节点
 * 每帧触发一次节点重绘，浏览器解码器会自行推进帧。
 *
 * 约束：
 *  - 全局单 rAF：无订阅者立即停止，避免空转耗电；
 *  - 仅驱动视口内的节点，且并发上限 8 个（超出按注册顺序排队，其余显示首帧）；
 *  - 支持暂停/继续（暂停即不再驱动该节点，画布停在当前帧）。
 */

/** 同一时刻最多驱动的 GIF 数量（防止大画布多动图掉帧） */
const MAX_ACTIVE = 8
/** 可见性检查节流（毫秒）：避免每帧都做世界→屏幕坐标换算 */
const VISIBILITY_CHECK_INTERVAL = 250

interface GifEntry {
  /** 触发节点重绘（Leafer 每帧 drawImage 当前帧 → 动图自然推进） */
  requestRender: () => void
  /** 是否处于画布可见视口内 */
  isVisible: () => boolean
  /** 用户手动暂停 */
  paused: boolean
  /** 注销时的清理回调（关闭解码器等） */
  dispose?: () => void
}

const entries = new Map<string, GifEntry>()
/**
 * 用户暂停的节点 id。
 * 与 entries 分离：节点重建（先 unregister 再 register）后暂停态仍需保留，
 * 否则一改主题/撤销就自动恢复播放，按钮文案也会跳回「暂停」。
 */
const pausedIds = new Set<string>()
const visibility = new Map<string, boolean>()
let rafId: number | null = null
let lastVisibilityCheck = 0
/** 上次真正驱动重绘的时间：GIF 帧率通常 10~20fps，节流到 ~30fps 足够且避免每帧重建离屏快照 */
let lastRenderTime = 0
/** 最小重绘间隔（毫秒） */
const MIN_RENDER_INTERVAL = 32

/** 是否 GIF：data URL、路径扩展名，或代理地址 query 里任一取值以 .gif 结尾（CosFetch / cos-media 等） */
export function isGifSource(src?: string | null): boolean {
  if (!src) return false
  if (/^data:image\/gif/i.test(src)) return true
  const noHash = src.split('#')[0]
  // ① 常规路径：https://…/a.gif?x=1
  if (/\.gif(\?|$)/i.test(noHash)) return true
  // ② 同源代理：/api/Common/CosFetch?bucket=…&key=xxx.gif
  //    /cos-media?u=https%3A%2F%2F…%2Fxxx.gif
  const q = noHash.indexOf('?')
  if (q === -1) return false
  const params = new URLSearchParams(noHash.slice(q + 1))
  for (const value of params.values()) {
    // key/fileName/url/u 等任一取值（含被编码的完整地址）以 .gif 结尾即视为 GIF
    const plain = value.split('?')[0].split('#')[0]
    if (/\.gif$/i.test(plain)) return true
  }
  return false
}

/** 节流刷新各节点的可见性 */
function checkVisibility(now: number): void {
  if (now - lastVisibilityCheck < VISIBILITY_CHECK_INTERVAL) return
  lastVisibilityCheck = now
  entries.forEach((entry, id) => {
    let visible = false
    try {
      visible = entry.isVisible()
    } catch {
      visible = false
    }
    visibility.set(id, visible)
  })
}

function tick(now: number): void {
  if (entries.size === 0) {
    rafId = null
    return
  }
  checkVisibility(now)
  if (now - lastRenderTime >= MIN_RENDER_INTERVAL) {
    lastRenderTime = now
    let budget = MAX_ACTIVE
    entries.forEach((entry, id) => {
      if (budget <= 0 || entry.paused || !visibility.get(id)) return
      budget--
      try {
        entry.requestRender()
      } catch {
        // 单个节点重绘异常不应打断整体调度
      }
    })
  }
  rafId = requestAnimationFrame(tick)
}

function ensureRunning(): void {
  if (rafId !== null) return
  lastVisibilityCheck = 0
  lastRenderTime = 0
  rafId = requestAnimationFrame(tick)
}

/** 注册/更新一个 GIF 节点（节点重建后需重新注册；暂停态按节点 id 保留） */
export function registerGifNode(
  id: string,
  opts: { requestRender: () => void; isVisible: () => boolean; dispose?: () => void }
): void {
  entries.set(id, {
    requestRender: opts.requestRender,
    isVisible: opts.isVisible,
    paused: pausedIds.has(id),
    dispose: opts.dispose
  })
  visibility.delete(id)
  ensureRunning()
}

/** 注销节点（节点删除/重建时调用）；无剩余订阅者时停止 rAF */
export function unregisterGifNode(id: string): void {
  const entry = entries.get(id)
  entries.delete(id)
  visibility.delete(id)
  try {
    entry?.dispose?.()
  } catch {
    // 清理失败不影响调度器停止
  }
  if (entries.size === 0 && rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
}

/** 设置暂停/继续 */
export function setGifNodePaused(id: string, paused: boolean): void {
  if (paused) pausedIds.add(id)
  else pausedIds.delete(id)
  const entry = entries.get(id)
  if (!entry) return
  entry.paused = paused
  if (!paused) ensureRunning()
}

/** 该节点当前是否被用户暂停（节点重建时用于恢复按钮文案） */
export function isGifNodePaused(id: string): boolean {
  return pausedIds.has(id)
}
