/**
 * 媒体 URL 302 跳转解析工具
 *
 * 上传返回的媒体地址（如 /api/Common/CosFetch?bucket=...&prefix=...&key=...）是后端代理地址，
 * 访问时可能 302 跳转到 COS 签名直链。直接作为 <img>/<video>/Leafer Image 的 src 时可能因：
 *  - 跳转后的直链为跨域资源 → 画布/截帧/裁剪被污染（canvas tainted），取帧、导出报错
 *  - 302 响应被浏览器缓存 → 旧签名过期 → COS 返回错误
 *  - 代理传输不稳定 → 媒体加载失败
 * 导致图像/视频/音频节点内容异常。
 *
 * 处理策略（对「同源代理地址」做一次 fetch 跟随跳转，redirect: follow）：
 *  - 成功且发生跳转：图片/音频/小体积视频转成同源 blob objectURL（彻底规避 302 + 跨域 + 签名问题）；
 *    大体积视频用跳转后的最新直链（签名最新，跨域播放不受限），并取消响应体避免整包下载
 *  - 成功且未跳转：同源直连内容，无需处理，原样返回
 *  - 失败（如跳转目标跨域且未配置 CORS）：返回带时间戳 cache-buster 的原地址，
 *    强制浏览器绕过缓存的旧 302，向后端重新换取新签名
 *
 * 结果按原 URL 缓存（blob objectURL 会话内稳定）；直链签名会过期，不缓存。
 */
import { ref, watch, type Ref } from 'vue'
import type { NodeKind } from './hbcanvas-types'

/** 视频转 blob 的体积上限（超过则用跳转后的直链，避免大文件整包进内存） */
const VIDEO_BLOB_MAX_BYTES = 64 * 1024 * 1024

/**
 * 单次解析超时，覆盖 fetch 与响应体读取的完整过程。
 * 请求挂起时及时中止，避免 MediaController 的并发加载槽位被永久占用。
 */
const RESOLVE_TIMEOUT_MS = 12_000

/**
 * 使某个原地址的解析缓存失效（blob 地址已死 / 签名过期 / 加载失败重试前调用）。
 * 不传参则清空全部。
 */
export function invalidateResolveCache(url?: string): void {
  if (!url) {
    resolveCache.clear()
    inflight.clear()
    return
  }
  resolveCache.delete(url)
  inflight.delete(url)
}

/** 原 URL → 解析结果缓存（blob objectURL / 同源未跳转原地址） */
const resolveCache = new Map<string, string>()
/** 原 URL → 进行中的解析 Promise（去重并发请求） */
const inflight = new Map<string, Promise<string>>()

/** 是否为跨域绝对地址（blob:/data:/相对路径都视为同源） */
export function isCrossOriginMediaUrl(url: string): boolean {
  if (!url) return false
  if (url.startsWith('blob:') || url.startsWith('data:')) return false
  try {
    const u = new URL(url, window.location.href)
    return u.protocol.startsWith('http') && u.origin !== window.location.origin
  } catch {
    return false
  }
}

/**
 * 是否需要探测解析：
 *  - blob:/data: 已同源可直接加载，无需处理
 *  - 跨域 http(s) 直链：fetch 探测同样受 CORS 限制，探测无意义
 *  - 同源（相对路径 / 同源绝对地址）：可能是会 302 的代理地址，需要解析
 */
export function isProbeableMediaUrl(url: string): boolean {
  if (!url) return false
  if (url.startsWith('blob:') || url.startsWith('data:')) return false
  if (url.startsWith('http') && isCrossOriginMediaUrl(url)) return false
  return true
}

/** 追加时间戳参数，强制浏览器绕过缓存的旧 302 响应（重新向后端换取新签名） */
function withCacheBuster(url: string): string {
  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}_mc_ts=${Date.now()}`
}

export interface ResolveMediaUrlOptions {
  /** 强制转 blob（视频裁剪/取帧等需要同源 canvas 操作的场景）。默认大视频用直链 */
  forceBlob?: boolean
}

async function doResolve(
  url: string,
  kind: NodeKind,
  options: ResolveMediaUrlOptions = {}
): Promise<string> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller
    ? window.setTimeout(() => controller.abort(), RESOLVE_TIMEOUT_MS)
    : undefined
  try {
    let res: Response
    try {
      res = await fetch(url, {
        redirect: 'follow',
        cache: 'no-store',
        signal: controller?.signal
      })
    } catch {
      // 跳转目标跨域且未配置 CORS → 无法读取响应体；退回原地址 + cache-buster
      return withCacheBuster(url)
    }
    // 未发生跳转：同源直连内容，直接使用
    if (!res.redirected) {
      // forceBlob（字幕烧录/视频裁剪需操作同源 canvas）：即使未发生 302 跳转，
      // 也把响应体转成本地 blob objectURL——避免「跨域但已配置 CORS」的直链资源
      // 因未被转 blob 而仍以跨域直链加载，导致 captureStream 画布污染 / video 加载失败。
      // 读取失败时退回原地址，交由上层按跨域处理。
      if (options.forceBlob) {
        try {
          const blob = await res.blob()
          if (blob.size > 0) return URL.createObjectURL(blob)
        } catch {
          // 读取失败，退回原地址
        }
      }
      return url
    }

    // 发生了 302 → 优先转 blob（同源 objectURL，规避跨域污染与签名过期）
    const isVideo = kind === 'video'
    const contentLength = Number(res.headers.get('content-length') || 0)
    const blobable =
      options.forceBlob || !isVideo || (contentLength > 0 && contentLength <= VIDEO_BLOB_MAX_BYTES)
    if (blobable) {
      try {
        const blob = await res.blob()
        if (blob.size > 0) return URL.createObjectURL(blob)
      } catch {
        // 读取失败，走直链兜底
      }
    }
    // 大视频 / blob 失败：取消响应体流避免整包下载，改用跳转后的最新直链（跨域播放不受限）
    try {
      res.body?.cancel()
    } catch {
      // ignore
    }
    return res.url
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * 解析媒体 URL：返回可直接用于 <img>/<video>/Leafer Image 的地址。
 *  - 解析为 blob / 同源未跳转：结果稳定，缓存复用
 *  - 解析为直链（签名会过期）：不缓存，每次加载重新解析
 *  - 解析失败：返回带时间戳的 cache-buster 原地址（不缓存）
 */
export async function resolveMediaUrl(
  url: string,
  kind: NodeKind,
  options: ResolveMediaUrlOptions = {}
): Promise<string> {
  // 跨域地址默认不做探测（未配置 CORS 时 fetch 必然失败，探测无意义）；
  // 但需要同源 blob 的场景（forceBlob：字幕烧录/视频裁剪等要操作 canvas 的能力）例外——
  // 尝试 fetch 转 blob，服务器返回 CORS 允许头即可成功，彻底规避画布污染导致的 captureStream 失败；
  // 失败时 doResolve 内部会优雅退回原地址。
  if (!isProbeableMediaUrl(url) && !(options.forceBlob && isCrossOriginMediaUrl(url))) return url
  const cached = resolveCache.get(url)
  if (cached) return cached
  const pending = inflight.get(url)
  if (pending) return pending
  const task = doResolve(url, kind, options)
  inflight.set(url, task)
  try {
    const resolved = await task
    // 失效后可能已有新任务接管同一地址，旧任务不得回填缓存
    if (inflight.get(url) === task && (resolved.startsWith('blob:') || resolved === url)) {
      resolveCache.set(url, resolved)
    }
    return resolved
  } finally {
    // 仅删除当前任务，避免旧任务误删新任务的 inflight 记录
    if (inflight.get(url) === task) inflight.delete(url)
  }
}

/**
 * 组合式：把「节点 mediaUrl / 封面」解析为可直接绑定到 src 的响应式地址。
 * 解析完成前返回原地址（不阻塞渲染），解析完成后自动切换为稳定地址。
 */
export function useResolvedMediaUrl(
  source: Ref<string | null | undefined>,
  kind: NodeKind,
  options: ResolveMediaUrlOptions = {}
): Ref<string | undefined> {
  const resolved = ref<string | undefined>()
  watch(
    source,
    async val => {
      resolved.value = val ?? undefined
      if (!val) return
      const r = await resolveMediaUrl(val, kind, options)
      // 防止解析期间 URL 已被切换导致串台
      if (source.value === val) resolved.value = r
    },
    { immediate: true }
  )
  return resolved
}
