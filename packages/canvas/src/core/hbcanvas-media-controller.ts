import { resolveMediaUrl, invalidateResolveCache } from './hbcanvas-media-utils'

/**
 * MediaController —— 媒体播放后端
 *
 * 集中管理每个视频/音频节点对应的隐藏 HTML <video>/<audio> 元素与播放状态。
 * 它独立于 Leafer 渲染层，负责真正的媒体播放、seek、音量控制，并通过状态事件
 * 通知上层（NodeMediaUI）刷新画布上的自定义控件。
 *
 * 设计要点：
 *  - 隐藏媒体元素挂载到 document.body（视频用视口内不可见定位以保证帧解码不被节流）
 *  - 状态（isPlaying/currentTime/duration/volume）随媒体事件实时更新并 emit
 *  - 跨节点重渲染存活：NodeMediaUI 会在重渲染后重建并重新订阅，状态不丢失
 *  - 懒加载：register 只创建元素不加载；requestLoad 才加入加载队列；
 *    releaseLoad 暂停并释放资源。避免 100 个视频同时加载
 *  - 并发限流：视频加载通过队列控制，最多 MAX_CONCURRENT_LOADS 个同时加载，
 *    避免大量并发请求导致浏览器中止连接（ERR_ABORTED）
 *  - 首帧解码：loadedmetadata 后 seek 到 0.01 强制解码首帧；
 *    loadeddata / requestVideoFrameCallback 作为备份触发，确保首帧可绘制
 */
export interface MediaState {
  isPlaying: boolean
  currentTime: number
  duration: number
  volume: number
  muted: boolean
  ready: boolean
  /** 首帧已解码可绘制（readyState >= 2 或 rVFC 回调） */
  hasFrame: boolean
}

export type MediaStateListener = (nodeId: string, state: MediaState) => void

const DEFAULT_STATE: MediaState = {
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  volume: 1,
  muted: false,
  ready: false,
  hasFrame: false
}

function formatTime(t: number): string {
  if (!isFinite(t) || t < 0) t = 0
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

export class MediaController {
  private media = new Map<string, HTMLMediaElement>()
  private states = new Map<string, MediaState>()
  private listeners = new Set<MediaStateListener>()

  /** 存储 url（懒加载：register 时记录，requestLoad 时使用） */
  private urlMap = new Map<string, { url: string; kind: 'video' | 'audio' }>()
  /** 已注册但尚未请求加载的节点（懒加载待命） */
  private pendingLoad = new Set<string>()
  /** 已请求加载（在队列中 / 加载中 / 已加载） */
  private loaded = new Set<string>()
  /**
   * 待补播的节点：用户点击播放时媒体尚未就绪（无 src / 未解码），
   * 直接 play() 会被拒绝且之后不会自动播放（首次点击无反应的根因）。
   * 挂起请求，等当前代次 loadedmetadata / loadeddata 后补播。
   */
  private pendingPlay = new Set<string>()

  /** 视频加载队列：控制并发数，避免浏览器中止连接；代次用于丢弃过期任务 */
  private loadQueue: { nodeId: string; url: string; generation: number }[] = []
  /** 占用并发槽位的节点集合（Set 保证重复释放安全，不会把并发上限算漏） */
  private activeLoadIds = new Set<string>()
  private readonly MAX_CONCURRENT_LOADS = 8
  /** 单个媒体的加载超时：请求卡住（既不 loadedmetadata 也不 error）时归还槽位，
   *  否则槽位被永久占用，后续视频节点永远排不到加载（表现为一直黑屏） */
  private readonly LOAD_TIMEOUT_MS = 20000
  private loadTimers = new Map<string, number>()
  /** 节点当前加载代次；全局递增种子保证同一节点重建后也不会复用旧代次 */
  private loadGenerations = new Map<string, number>()
  private generationSeed = 0
  /** 加载类事件随任务绑定，作废旧任务时同步解绑 */
  private loadEventCleanups = new Map<string, () => void>()
  /**
   * 每个节点已自动重试加载的次数。
   * 首次加载失败（代理瞬时异常 / 签名过期 / blob 失效）时清缓存重试一次；
   * 仍失败则停止，避免死循环，同时通过 console.warn 暴露具体错误码便于排查。
   */
  private retryCount = new Map<string, number>()
  private readonly MAX_AUTO_RETRY = 1

  /**
   * 注册节点媒体：创建隐藏元素但**不立即加载**（懒加载）。
   * 调用 requestLoad 后才加入加载队列开始加载。
   * 已存在且 url 不变时跳过；url 变化时更新待加载 url。
   */
  register(nodeId: string, url: string, kind: 'video' | 'audio'): void {
    const existing = this.urlMap.get(nodeId)
    if (existing && existing.url === url) return // url 未变，无需重新注册
    // 地址变化先作废旧任务，避免旧解析、事件或定时器回写到新地址
    this.invalidateLoad(nodeId)
    this.pendingPlay.delete(nodeId)
    this.urlMap.set(nodeId, { url, kind })
    // 地址变更视为全新加载：允许重新自动重试
    this.retryCount.delete(nodeId)

    const el = this.media.get(nodeId)
    if (el) {
      // 元素已存在（url 变化）：先重置状态（hasFrame=false）再 pause，
      // 防止 pause 事件触发 applyState → scheduleDraw → clearRect 清空画布帧
      this.states.set(nodeId, { ...DEFAULT_STATE })
      el.pause()
      el.removeAttribute('src')
      el.load()
      this.loaded.delete(nodeId)
      this.pendingLoad.add(nodeId)
      return
    }

    // 创建新元素（不赋 src，不调用 load）
    const newEl = kind === 'video' ? document.createElement('video') : document.createElement('audio')
    newEl.preload = 'metadata'
    if (kind === 'video') {
      ;(newEl as HTMLVideoElement).playsInline = true
    }
    if (kind === 'video') {
      // 视口内不可见定位：避免浏览器节流离屏视频帧解码。
      // 不用 left:-9999px（会被判定为离屏而节流），
      // 改用 top:0;left:0;opacity:0;z-index:-1 保持元素在视口内。
      newEl.style.cssText = 'position:fixed;top:0;left:0;width:2px;height:2px;opacity:0;pointer-events:none;z-index:-1;'
    } else {
      newEl.style.cssText = 'display:none;'
    }
    document.body.appendChild(newEl)
    this.media.set(nodeId, newEl)
    this.states.set(nodeId, { ...DEFAULT_STATE })
    this.bindMediaEvents(nodeId, newEl)
    this.pendingLoad.add(nodeId)
  }

  /**
   * 请求加载媒体（懒加载触发）：将待加载节点加入队列。
   * 已加载或加载中的节点跳过。
   */
  requestLoad(nodeId: string): void {
    if (this.loaded.has(nodeId)) return
    if (!this.pendingLoad.has(nodeId)) return
    const info = this.urlMap.get(nodeId)
    const generation = this.loadGenerations.get(nodeId)
    if (!info || generation === undefined) return
    this.pendingLoad.delete(nodeId)
    this.loaded.add(nodeId)
    this.loadQueue.push({ nodeId, url: info.url, generation })
    this.processLoadQueue()
  }

  /**
   * 释放加载（节点不可见时调用）：
   *  - 从队列移除待加载项
   *  - 暂停播放
   *  - 移除 src 释放网络/内存资源
   *  - 标记为待重新加载（下次可见时 requestLoad 重新加载）
   * 画布上已绘制的帧不会被清除。
   */
  releaseLoad(nodeId: string): void {
    // 先作废旧任务并归还槽位，再重置元素，避免重置过程触发旧加载回调
    this.invalidateLoad(nodeId)
    this.pendingPlay.delete(nodeId)
    // 先标记 hasFrame=false，防止 el.pause() 同步触发 pause 事件 →
    // applyState → scheduleDraw → drawVideoFrame 在 readyState 降下来前
    // 执行 clearRect 清空画布帧（竞态条件）
    this.updateState(nodeId, { hasFrame: false, isPlaying: false })
    const el = this.media.get(nodeId)
    if (el) {
      el.pause()
      el.removeAttribute('src')
      el.load()
    }
    this.loaded.delete(nodeId)
    this.pendingLoad.add(nodeId)
  }

  /** 作废旧加载任务：旧队列、事件、定时器和异步回写均不得影响下一代 */
  private invalidateLoad(nodeId: string): number {
    this.loadQueue = this.loadQueue.filter(q => q.nodeId !== nodeId)
    this.loadEventCleanups.get(nodeId)?.()
    this.loadEventCleanups.delete(nodeId)
    const generation = ++this.generationSeed
    this.loadGenerations.set(nodeId, generation)
    this.onLoadDone(nodeId)
    return generation
  }

  private isCurrentLoad(
    nodeId: string,
    el: HTMLMediaElement,
    originalUrl: string,
    generation: number
  ): boolean {
    return (
      this.loadGenerations.get(nodeId) === generation &&
      this.media.get(nodeId) === el &&
      this.urlMap.get(nodeId)?.url === originalUrl
    )
  }

  /** 处理加载队列：最多同时加载 MAX_CONCURRENT_LOADS 个视频 */
  private processLoadQueue(): void {
    while (this.activeLoadIds.size < this.MAX_CONCURRENT_LOADS && this.loadQueue.length > 0) {
      const item = this.loadQueue.shift()!
      const el = this.media.get(item.nodeId)
      if (!el || !this.isCurrentLoad(item.nodeId, el, item.url, item.generation)) continue
      this.activeLoadIds.add(item.nodeId)
      void this.startLoad(item.nodeId, el, item.url, item.generation)
    }
  }

  /**
   * 加载单个媒体：先解析 URL（302 跳转 → blob/最新直链），再赋给元素。
   * 地址变化、释放或注销都会推进代次，过期任务完成后只能安静退出。
   */
  private async startLoad(
    nodeId: string,
    el: HTMLMediaElement,
    originalUrl: string,
    generation: number
  ): Promise<void> {
    if (!this.isCurrentLoad(nodeId, el, originalUrl, generation)) {
      this.onLoadDone(nodeId, generation)
      return
    }
    let src = originalUrl
    try {
      src = await resolveMediaUrl(originalUrl, el.tagName === 'VIDEO' ? 'video' : 'audio')
    } catch (err) {
      // 解析失败保持原地址（媒体元素自身仍可跟随 302 加载）
      if (this.isCurrentLoad(nodeId, el, originalUrl, generation)) {
        console.warn('[media] 媒体地址解析失败，回退原地址', { nodeId, url: originalUrl, err })
      }
    }
    if (!this.isCurrentLoad(nodeId, el, originalUrl, generation)) {
      this.onLoadDone(nodeId, generation)
      return
    }
    // 加载事件携带本代次；必须在赋值 src 前绑定，避免错过同步状态变化
    this.bindLoadEvents(nodeId, el, originalUrl, generation)
    el.src = src
    el.load()
    if (!this.isCurrentLoad(nodeId, el, originalUrl, generation)) return
    // 加载超时必须在赋值 src 之后开始计时：解析耗时不应挤占媒体自身的加载时间。
    this.clearLoadTimer(nodeId)
    this.loadTimers.set(
      nodeId,
      window.setTimeout(() => {
        if (!this.isCurrentLoad(nodeId, el, originalUrl, generation)) return
        this.loadTimers.delete(nodeId)
        if (el.readyState < 1) {
          this.handleLoadError(nodeId, el, generation, 'timeout')
        }
      }, this.LOAD_TIMEOUT_MS)
    )
  }

  /**
   * 加载失败处理：打印可定位的错误信息，并按需自动重试一次。
   * 跨设备/二次打开时的失败多为「地址本身不可用」（本机 blob、过期签名、代理瞬时异常），
   * 清掉该地址的解析缓存后重试一次通常可恢复；仍失败则保留错误日志供排查。
   */
  private handleLoadError(
    nodeId: string,
    el: HTMLMediaElement,
    generation: number,
    reason: 'error' | 'timeout' = 'error'
  ): void {
    const info = this.urlMap.get(nodeId)
    if (!info || !this.isCurrentLoad(nodeId, el, info.url, generation)) return
    const mediaError = (el as HTMLMediaElement & { error?: MediaError | null }).error
    console.warn('[media] 媒体加载失败', {
      nodeId,
      reason,
      src: el.src,
      kind: el.tagName.toLowerCase(),
      url: info.url,
      code: mediaError?.code ?? null,
      message: mediaError?.message ?? '',
      networkState: el.networkState,
      attempt: (this.retryCount.get(nodeId) ?? 0) + 1
    })
    this.updateState(nodeId, { hasFrame: false, ready: false, isPlaying: false })

    const tried = this.retryCount.get(nodeId) ?? 0
    if (tried >= this.MAX_AUTO_RETRY) {
      this.onLoadDone(nodeId, generation)
      return
    }
    this.retryCount.set(nodeId, tried + 1)
    this.loaded.delete(nodeId)
    // 清掉可能已失效的解析缓存（blob 已死 / 签名过期）
    invalidateResolveCache(info.url)
    // 立即作废旧任务并解绑其事件，防止延迟重试期间重复触发错误处理
    const retryGeneration = this.invalidateLoad(nodeId)
    window.setTimeout(() => {
      const cur = this.urlMap.get(nodeId)
      if (
        !cur ||
        cur.url !== info.url ||
        this.media.get(nodeId) !== el ||
        this.loadGenerations.get(nodeId) !== retryGeneration ||
        this.loaded.has(nodeId)
      ) {
        return
      }
      this.loaded.add(nodeId)
      this.loadQueue.push({ nodeId, url: info.url, generation: retryGeneration })
      this.processLoadQueue()
    }, 600)
  }

  /** 标记一个媒体加载结束：旧代次不得清理新代次的定时器或并发槽位 */
  private onLoadDone(nodeId: string, generation?: number): void {
    if (generation !== undefined && this.loadGenerations.get(nodeId) !== generation) return
    this.clearLoadTimer(nodeId)
    if (!this.activeLoadIds.delete(nodeId)) return
    this.processLoadQueue()
  }

  /** 清理指定节点的加载超时定时器 */
  private clearLoadTimer(nodeId: string): void {
    const timer = this.loadTimers.get(nodeId)
    if (timer === undefined) return
    clearTimeout(timer)
    this.loadTimers.delete(nodeId)
  }

  /** 注销节点媒体：先失效任务，再暂停并移除隐藏元素 */
  unregister(nodeId: string): void {
    const el = this.media.get(nodeId)
    this.invalidateLoad(nodeId)
    // 先从状态表中移除，后续 pause/load 的异步事件便不能再回写已注销节点
    this.media.delete(nodeId)
    this.loadGenerations.delete(nodeId)
    this.urlMap.delete(nodeId)
    this.pendingLoad.delete(nodeId)
    this.loaded.delete(nodeId)
    this.pendingPlay.delete(nodeId)
    this.retryCount.delete(nodeId)
    this.states.delete(nodeId)
    if (el) {
      el.pause()
      el.removeAttribute('src')
      el.load()
      el.remove()
    }
  }

  isRegistered(nodeId: string): boolean {
    return this.media.has(nodeId)
  }

  /** 当前仍持有媒体元素的全部节点，用于全量重建后的差量清理 */
  getRegisteredIds(): string[] {
    return [...this.media.keys()]
  }

  /** 是否已请求加载（在队列中 / 加载中 / 已加载） */
  isLoaded(nodeId: string): boolean {
    return this.loaded.has(nodeId)
  }

  /** 获取底层媒体元素（供视频帧绘制使用） */
  getMedia(nodeId: string): HTMLMediaElement | undefined {
    return this.media.get(nodeId)
  }

  getState(nodeId: string): MediaState {
    return this.states.get(nodeId) ?? { ...DEFAULT_STATE }
  }

  play(nodeId: string): void {
    const el = this.media.get(nodeId)
    if (!el) return
    // 媒体尚未加载 / 尚未可播（无 src、readyState 不足）：挂起播放请求，
    // 等当前代次 loadedmetadata / loadeddata 后补播，避免play() 直接被拒绝导致首次点击无反应
    if (!this.loaded.has(nodeId) || el.readyState < 1) {
      this.pendingPlay.add(nodeId)
      this.requestLoad(nodeId)
      return
    }
    this.pendingPlay.delete(nodeId)
    void el.play().catch(() => {
      // 自动播放被拦截：标记为未播放，等待用户手动点击
      if (this.media.get(nodeId) === el) this.updateState(nodeId, { isPlaying: false })
    })
  }

  /** 媒体就绪后补播挂起的播放请求（仅当前元素与当前代次生效） */
  private flushPendingPlay(nodeId: string, el: HTMLMediaElement): void {
    if (!this.pendingPlay.has(nodeId)) return
    if (this.media.get(nodeId) !== el || el.readyState < 1) return
    this.pendingPlay.delete(nodeId)
    void el.play().catch(() => {
      if (this.media.get(nodeId) === el) this.updateState(nodeId, { isPlaying: false })
    })
  }

  pause(nodeId: string): void {
    this.media.get(nodeId)?.pause()
  }

  toggle(nodeId: string): void {
    const el = this.media.get(nodeId)
    if (!el) return
    if (el.paused) this.play(nodeId)
    else el.pause()
  }

  /** 按比例（0~1）seek */
  seekByRatio(nodeId: string, ratio: number): void {
    const el = this.media.get(nodeId)
    if (!el || !isFinite(el.duration) || el.duration <= 0) return
    const t = Math.max(0, Math.min(1, ratio)) * el.duration
    el.currentTime = t
    this.updateState(nodeId, { currentTime: t })
  }

  setVolume(nodeId: string, vol: number): void {
    const el = this.media.get(nodeId)
    if (!el) return
    const v = Math.max(0, Math.min(1, vol))
    el.volume = v
    el.muted = v === 0
    this.updateState(nodeId, { volume: v, muted: v === 0 })
  }

  toggleMute(nodeId: string): void {
    const el = this.media.get(nodeId)
    if (!el) return
    const muted = !el.muted
    el.muted = muted
    this.updateState(nodeId, { muted })
  }

  onStateChange(listener: MediaStateListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** 停止所有播放（如切换场景时） */
  pauseAll(): void {
    this.media.forEach(el => el.pause())
  }

  // -------------------- 内部 --------------------

  /** 加载事件只服务于当前代次，作废时统一解绑并取消帧回调 */
  private bindLoadEvents(
    nodeId: string,
    el: HTMLMediaElement,
    originalUrl: string,
    generation: number
  ): void {
    this.loadEventCleanups.get(nodeId)?.()
    const video = el as HTMLMediaElement & {
      requestVideoFrameCallback?: (callback: () => void) => number
      cancelVideoFrameCallback?: (handle: number) => void
    }
    let frameCallbackId: number | null = null
    const isCurrent = () => this.isCurrentLoad(nodeId, el, originalUrl, generation)

    const onLoadedMetadata = () => {
      if (!isCurrent()) return
      this.updateState(nodeId, { duration: el.duration || 0, ready: true })
      // 视频加载元数据后 seek 到 0.01，强制浏览器解码首帧
      if (el.tagName === 'VIDEO' && el.readyState < 2) {
        try {
          el.currentTime = 0.01
        } catch {
          // 某些环境 seek 可能抛错，忽略
        }
      }
      this.onLoadDone(nodeId, generation)
      // 用户点击播放时媒体尚未就绪：元数据就绪即补播
      this.flushPendingPlay(nodeId, el)

      if (typeof video.requestVideoFrameCallback === 'function') {
        try {
          frameCallbackId = video.requestVideoFrameCallback(() => {
            frameCallbackId = null
            if (!isCurrent()) return
            this.updateState(nodeId, { hasFrame: true, ready: true })
          })
        } catch {
          // rVFC 不可用时忽略，依赖 loadeddata 兜底
        }
      }
    }
    const onLoadedData = () => {
      if (!isCurrent()) return
      this.updateState(nodeId, { hasFrame: true })
      this.flushPendingPlay(nodeId, el)
    }
    const onError = () => {
      if (!isCurrent()) return
      this.handleLoadError(nodeId, el, generation)
    }

    el.addEventListener('loadedmetadata', onLoadedMetadata)
    el.addEventListener('loadeddata', onLoadedData)
    el.addEventListener('error', onError)
    this.loadEventCleanups.set(nodeId, () => {
      el.removeEventListener('loadedmetadata', onLoadedMetadata)
      el.removeEventListener('loadeddata', onLoadedData)
      el.removeEventListener('error', onError)
      if (frameCallbackId !== null && typeof video.cancelVideoFrameCallback === 'function') {
        try {
          video.cancelVideoFrameCallback(frameCallbackId)
        } catch {
          // 回调已执行或元素已释放时无需再取消
        }
      }
      frameCallbackId = null
    })
  }

  private bindMediaEvents(nodeId: string, el: HTMLMediaElement): void {
    const isCurrent = () => this.media.get(nodeId) === el
    const onPlay = () => {
      if (isCurrent()) this.updateState(nodeId, { isPlaying: true })
    }
    const onPause = () => {
      if (isCurrent()) this.updateState(nodeId, { isPlaying: false })
    }
    const onTime = () => {
      if (isCurrent()) this.updateState(nodeId, { currentTime: el.currentTime })
    }
    // 播放结束：复位到首帧，让画布显示首帧图像（而非停在最后一帧）
    const onEnded = () => {
      if (!isCurrent()) return
      try {
        el.currentTime = 0
      } catch {
        // 某些环境 seek 可能抛错，忽略
      }
      this.updateState(nodeId, { isPlaying: false, currentTime: 0 })
    }
    // seek 完成后同步 currentTime：结束复位、暂停拖动进度条都会触发，
    // 上层据此重绘当前帧（首帧 / scrub 位置）
    const onSeeked = () => {
      if (!isCurrent()) return
      const patch: Partial<MediaState> = { currentTime: el.currentTime }
      if (el.tagName === 'VIDEO' && el.readyState >= 2) {
        patch.hasFrame = true
      }
      this.updateState(nodeId, patch)
    }
    const onVol = () => {
      if (isCurrent()) this.updateState(nodeId, { volume: el.volume, muted: el.muted })
    }
    el.addEventListener('play', onPlay)
    el.addEventListener('playing', onPlay)
    el.addEventListener('pause', onPause)
    el.addEventListener('timeupdate', onTime)
    el.addEventListener('ended', onEnded)
    el.addEventListener('seeked', onSeeked)
    el.addEventListener('volumechange', onVol)
  }

  private updateState(nodeId: string, patch: Partial<MediaState>): void {
    if (!this.media.has(nodeId)) return
    const prev = this.states.get(nodeId) ?? { ...DEFAULT_STATE }
    const next = { ...prev, ...patch }
    this.states.set(nodeId, next)
    this.listeners.forEach(fn => fn(nodeId, next))
  }
}

export { formatTime }
