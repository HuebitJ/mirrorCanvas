/**
 * 画布媒体图片降采样缓存。
 *
 * 大量大图节点时，若直接把原始分辨率位图交给 Leafer Image，每张图都会全分辨率常驻解码内存，
 * 平移/缩放时整场景光栅化也会因超大位图而卡顿掉帧。本模块把源图的解码结果降采样为与显示尺寸
 * 匹配的低内存 dataURL 并缓存，显著降低内存占用与每帧光栅成本；对无法跨域绘制（canvas 被污染）
 * 或过小的图自动回退到原始 URL。
 */

import { isProbeableMediaUrl, isCrossOriginMediaUrl, resolveMediaUrl } from './hbcanvas-media-utils'

/** 降采样/加载回退时优先用已解析地址（blob/直链），无则回退原地址 */
function resolvedOrTarget(target: string, fallback: string): string {
  return target || fallback
}

/** 缓存项：记录该结果的清晰度，供不同显示尺寸的请求按需复用/升级 */
interface ThumbEntry {
  /** 生成结果时使用的降采样最长边；0 = 原图直出（未降采样），-1 = 加载失败（空串） */
  dim: number
  /** 降采样 dataURL 或原图地址；空串表示加载失败 */
  out: string
}

const thumbCache = new Map<string, ThumbEntry>()
const pending = new Map<string, Promise<string>>()

/** 按「目标尺寸 + 源地址」拼 pending key（同一张图不同目标尺寸需要各自解码，避免互相复用低清结果） */
function pendingKeyOf(src: string, maxDim: number): string {
  return `${maxDim}|${src}`
}

/** 降采样解码并发上限。媒体多来自 CDN 缓存、可靠性高，放宽并发以加快批量加载；同步解码走主线程，保留一定上限防过度卡顿 */
const MAX_CONCURRENT = 12

let loadQueue: Array<() => void> = []
let activeLoads = 0

function pump(): void {
  while (activeLoads < MAX_CONCURRENT && loadQueue.length) {
    const run = loadQueue.shift()!
    activeLoads++
    run()
  }
}

/**
 * 获取 src 的降采样 dataURL。maxDim 限制目标位图的最长边像素。
 * - 已缓存且清晰度足够（原图直出 / 缓存维度 >= maxDim）：直接返回
 * - 已缓存但清晰度不足（同一张图先被小缩略图加载过）：按更大目标重新降采样，避免大节点被拉伸模糊
 * - 进行中（同目标尺寸）：复用同一 Promise
 * - 源图小于 maxDim 或跨域绘制失败：回退返回原 src
 */
export function getDownscaledImageSource(src: string, maxDim = 1280): Promise<string> {
  const hit = thumbCache.get(src)
  // 失败结果（''）与「清晰度已满足」的结果直接命中，避免坏链反复请求、也避免重复解码
  if (hit && (hit.out === '' || hit.dim === 0 || hit.dim >= maxDim)) {
    return Promise.resolve(hit.out)
  }
  const pKey = pendingKeyOf(src, maxDim)
  const pend = pending.get(pKey)
  if (pend) return pend

  const p = new Promise<string>(resolve => {
    const run = async () => {
      try {
        // 先解析 302/跨域/签名 URL（复用 resolveMediaUrl 的 blob 缓存+并发去重）。
        // 封面/缩略图都当作图片处理：多个节点同一代理地址只 fetch 一次，
        // 清云端缓存后避免每个节点各自再 new Image 跟随多次跳转，显著加快批量加载。
        let target = src
        if (isProbeableMediaUrl(src)) {
          try {
            target = await resolveMediaUrl(src, 'image')
          } catch {
            // 解析失败保持原地址，交给 Image 自身加载
          }
        }
        const img = new Image()
        let settled = false
        const done = (out: string, dim: number) => {
          if (settled) return
          settled = true
          const prev = thumbCache.get(src)
          if (out === '') {
            // 失败结果只在没有成功缓存时写入，避免一次瞬时失败覆盖掉可用图片
            if (!prev || !prev.out) thumbCache.set(src, { dim: -1, out: '' })
          } else if (!prev || !prev.out || (prev.dim !== 0 && dim > prev.dim)) {
            // 保留更清晰的结果：原图直出（dim=0）不再被降采样结果覆盖
            thumbCache.set(src, { dim, out })
          }
          activeLoads--
          pump()
          pending.delete(pKey)
          resolve(out)
        }
        img.onload = () => {
          try {
            const w = img.naturalWidth
            const h = img.naturalHeight
            // 空图/无有效尺寸：视为加载成功但内容为空，返回空串作为"无图"信号
            if (!w || !h) return done('', -1)
            // 不做任何降采样 / canvas 重编码：原图直出交给 Leafer 绘制。
            // 之前的「按显示尺寸降采样 + webp 有损重编码」在 2K/4K 图上会明显发虚
            // （重编码有损 + 高分屏/放大查看时被二次拉伸），这里只做一次可用性校验，
            // 绘制时由浏览器自带的图像缩放处理，清晰度最高。
            return done(resolvedOrTarget(target, src), 0)
          } catch {
            return done(resolvedOrTarget(target, src), 0)
          }
        }
        // 加载失败（坏链/破图/空源）：返回空串作为失败信号，调用方回退占位图标
        img.onerror = () => done('', -1)
        img.src = target
        // 兜底：若加载长时间不回调（如网络挂起/资源异常），避免整个降采样队列永久卡死。
        // 慢图不判定失败：交回已解析地址让 Leafer 自行加载；settled 守卫防止与 onload/onerror 重复回调
        setTimeout(() => {
          if (settled) return
          done(resolvedOrTarget(target, src), 0)
        }, 6000)
      } catch {
        // 极端情况下兜底，绝不让节点永远空白
        activeLoads--
        pump()
        pending.delete(pKey)
        resolve('')
      }
    }
    loadQueue.push(run)
    pump()
  })
  pending.set(pKey, p)
  return p
}

/**
 * 仅当缓存项是**加载失败结果**（空串）时才使其失效；已成功降采样的缩略图保留复用。
 *
 * 背景：「应用为当前」回切历史版本时若把可用缩略图一并清掉，会强制重新拉取；
 * 而历史版本地址常是跨域原始地址（Trae 沙箱中止跨域媒体）或已过期的签名地址，
 * 重新拉取必然失败 → 卡片只剩占位图标（表现为"封面切换不生效"）。
 * 正确做法是：失败项必须清（否则永远命中失败缓存），成功项保留（避免无谓重拉）。
 */
export function invalidateFailedImageCache(src?: string): void {
  const srcOfPendingKey = (k: string) => k.slice(k.indexOf('|') + 1)
  if (!src) {
    for (const [k, v] of thumbCache) if (!v.out) thumbCache.delete(k)
    for (const k of pending.keys()) if (!thumbCache.get(srcOfPendingKey(k))?.out) pending.delete(k)
    return
  }
  // 缓存里是失败结果（空串）或压根没有成功结果时才清
  if (!thumbCache.get(src)?.out) {
    thumbCache.delete(src)
    // 同一源图可能挂有多个目标尺寸的进行中请求，一并丢弃，避免它们回写失败结果
    for (const k of pending.keys()) if (srcOfPendingKey(k) === src) pending.delete(k)
  }
}

/**
 * 仅当视频首帧缓存为失败结果（空串）时才失效。语义同 invalidateFailedImageCache。
 */
export function invalidateFailedPosterCache(src?: string): void {
  if (!src) {
    for (const [k, v] of posterCache) if (!v) posterCache.delete(k)
    for (const k of posterPending.keys()) if (!posterCache.get(k)) posterPending.delete(k)
    posterFailedAt.clear()
    return
  }
  if (!posterCache.get(src)) {
    posterCache.delete(src)
    posterPending.delete(src)
    posterFailedAt.delete(src)
  }
}

/**
 * 加载图片源并附带可用性结果。调用方据 ok 决定显示真实图片还是回退占位图标。
 * 失败（坏链接 / 空图 / 超时）时 ok=false 且 src 为空串，避免把坏 URL 直接交给
 * Leafer Image 再次出现破图。
 */
export function resolveImageSource(src: string, maxDim = 1280): Promise<{ ok: boolean; src: string }> {
  return getDownscaledImageSource(src, maxDim).then(s => ({
    ok: s !== '',
    src: s
  }))
}

/**
 * 依据显示尺寸 + 设备像素比计算合理的降采样目标最长边。
 * 让位图在屏幕上足够清晰，同时用上限封顶，避免超大图无谓加大内存与光栅成本。
 * 上限从 1536 提到 2048：1088×1920 / 1440×2560 这类竖图节点在高分屏下按 1536 降采样后
 * 再放大绘制会明显发虚，2048 可覆盖常见 2K 竖图不被缩小。
 */
export function computeImageTarget(width: number, height: number): number {
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  const target = Math.ceil(Math.max(width, height) * Math.min(dpr, 2))
  return Math.min(Math.max(target, 256), 2048)
}

/* -------------------- 视频首帧提取 -------------------- */

const posterCache = new Map<string, string>()
const posterPending = new Map<string, Promise<string>>()
/** 取帧失败时间戳（负缓存）：只短期抑制重试，避免一次瞬时失败导致会话内永久黑屏 */
const posterFailedAt = new Map<string, number>()
const POSTER_FAIL_RETRY_MS = 30_000

/**
 * 提取视频 URL 的首帧画面，返回降采样 dataURL（带缓存与并发去重）。
 * 用于视频节点 / 视频融合节点等需要把视频地址当缩略图展示的场景——视频文件不是图片，
 * 直接交给 Leafer Image 加载必然失败，且会把整段视频当图片下载（浪费流量、拖慢其它媒体加载）。
 *
 * 关键点：
 *  - 先把地址交给 resolveMediaUrl 解析：同源代理地址（会 302 到跨域直链）会被转成本地 blob，
 *    视频元素与画布同源，首帧才能 drawImage + toDataURL 正常导出；同一地址的解析结果与
 *    MediaController 共享（resolveMediaUrl 内部有缓存），不会重复下载
 *  - 解析后仍是跨域地址（大视频/未知体积走直链兜底）时，再用 forceBlob 解析一次：
 *    只有同源 blob 才能 drawImage + toDataURL，否则画布被污染、首帧必然取不到
 *  - 仍跨域才放弃（返回空串，交由帧画布在播放时实时绘制）
 *  - 失败只做短时负缓存，避免一次瞬时超时把节点封面永久钉成空白
 *  - 不设置 crossOrigin：跨域时避免因缺少 CORS 头而整段加载失败
 */
export function getVideoPosterSource(src: string, maxDim = 640): Promise<string> {
  if (!src) return Promise.resolve('')
  if (posterCache.has(src)) return Promise.resolve(posterCache.get(src) ?? '')
  // 失败结果只做短时负缓存：永久缓存会让一次瞬时超时把节点封面钉死为空白（换设备冷缓存时必现）
  const failedAt = posterFailedAt.get(src)
  if (failedAt && Date.now() - failedAt < POSTER_FAIL_RETRY_MS) return Promise.resolve('')
  const pend = posterPending.get(src)
  if (pend) return pend

  const p = (async (): Promise<string> => {
    let out = ''
    try {
      let target = src
      if (isProbeableMediaUrl(src)) {
        try {
          target = await resolveMediaUrl(src, 'video')
        } catch {
          target = src
        }
      }
      // 解析后仍是跨域地址（大视频/未知体积走了直链兜底）：再用 forceBlob 解析一次。
      // 跨域视频 drawImage 会污染画布，toDataURL 必抛错 → 只能拿到空封面（表现为黑屏）。
      if (isCrossOriginMediaUrl(target)) {
        try {
          target = await resolveMediaUrl(src, 'video', { forceBlob: true })
        } catch {
          target = src
        }
      }
      if (!isCrossOriginMediaUrl(target)) {
        out = await extractPosterFrame(target, maxDim)
      }
      // 仍为跨域直链时，再以 crossOrigin='anonymous' 取一次帧：
      // 服务端返回 CORS 头即可成功；没有 CORS 头时 drawImage/toDataURL 会被拦下（返回空串），
      // 与产品端 video-cover 的「同源截帧 → 匿名跨域截帧」两级兜底保持一致。
      if (!out && isCrossOriginMediaUrl(target)) {
        out = await extractPosterFrame(target, maxDim, true)
      }
    } catch {
      out = ''
    }
    if (out) {
      posterCache.set(src, out)
      posterFailedAt.delete(src)
    } else {
      posterFailedAt.set(src, Date.now())
    }
    return out
  })()
  posterPending.set(src, p)
  void p.finally(() => posterPending.delete(src))
  return p
}

/** 读取视频首帧位图并降采样为 dataURL（同源地址可安全绘制与导出；crossOrigin=true 用于尝试匿名跨域取帧） */
function extractPosterFrame(src: string, maxDim: number, crossOrigin = false): Promise<string> {
  return new Promise<string>(resolve => {
    const video = document.createElement('video')
    // 必须 auto：只用 metadata 时浏览器通常停在 readyState=1，loadeddata 不触发，
    // 取帧只能等超时失败（换设备冷缓存时表现为视频节点黑屏）。
    video.preload = 'auto'
    video.muted = true
    video.playsInline = true
    // 必须在赋 src 之前设置：匿名跨域取帧依赖服务端 CORS 头
    if (crossOrigin) video.crossOrigin = 'anonymous'
    let settled = false
    const finish = (out: string) => {
      if (settled) return
      settled = true
      video.onloadedmetadata = null
      video.onloadeddata = null
      video.onseeked = null
      video.onerror = null
      video.removeAttribute('src')
      video.load()
      resolve(out)
    }
    const draw = () => {
      try {
        const w = video.videoWidth
        const h = video.videoHeight
        if (!w || !h) return finish('')
        const scale = Math.min(1, maxDim / Math.max(w, h))
        const tw = Math.max(1, Math.round(w * scale))
        const th = Math.max(1, Math.round(h * scale))
        const canvas = document.createElement('canvas')
        canvas.width = tw
        canvas.height = th
        const ctx = canvas.getContext('2d')
        if (!ctx) return finish('')
        ctx.drawImage(video, 0, 0, tw, th)
        finish(canvas.toDataURL('image/webp', 0.85))
      } catch {
        // 画布被污染 / 解码失败：返回空串，调用方保留占位
        finish('')
      }
    }
    // 元数据就绪后主动 seek 一小段：既保证首帧已解码到渲染器，也能驱动 seeked 回调，
    // 不依赖可能永不触发的 loadeddata。
    video.onloadedmetadata = () => {
      const dur = video.duration
      try {
        video.currentTime = Number.isFinite(dur) && dur > 0 ? Math.min(0.1, dur / 2) : 0.1
      } catch {
        // 无索引容器 seek 会抛错：交给 loadeddata 直接绘制当前帧
      }
    }
    video.onloadeddata = draw
    video.onseeked = draw
    video.onerror = () => finish('')
    // 兜底：网络异常/解码卡住时不无限等待
    setTimeout(() => finish(''), 10000)
    video.src = src
  })
}