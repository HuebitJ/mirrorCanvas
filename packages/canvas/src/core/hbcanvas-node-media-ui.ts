/**
 * NodeMediaUI —— 节点内媒体播放控件
 *
 * 负责把 MediaController 的播放状态同步到画布上每个视频/音频节点的控件栏，
 * 并处理用户在控件栏上的交互（播放/暂停、进度条 seek/scrub、静音切换）。
 *
 * 设计要点：
 *  - 控件栏的透明 hit Rect（hittable:true）直接拦截点击，NodeMediaUI 在其上
 *    绑定 tap / pointer.down 事件，通过 stopPropagation 阻止冒泡到节点 group
 *  - 进度条 scrub：pointer.down 时临时禁用 group.draggable 防止节点被拖动，
 *    window 级 pointermove 实时 seek，pointerup 恢复；drag.start/drag 作兜底
 *  - 视频帧：使用单一共享 RAF 循环，每帧只绘制「正在播放 + 视口可见」的视频节点，
 *    暂停时只绘制一次当前帧，避免 100 个独立 RAF 导致帧率崩溃
 *  - 跨重绘存活：节点 rebuild/repaint 时 unmount 保留媒体元素，
 *    re-render 后 mount 重新绑定 UI，播放状态不丢失
 */
import type { Leafer, Group, Rect, Text, Path, Canvas as LeaferCanvas } from 'leafer-ui'
import { MediaController, formatTime } from './hbcanvas-media-controller'
import { CANVAS_Z_INDEX } from './hbcanvas-z-index'
import type { MediaState } from './hbcanvas-media-controller'
import type { CanvasNodeData } from './hbcanvas-types'
import {
  PLAY_PATH,
  PAUSE_PATH,
  VOLUME_PATH,
  MUTE_PATH,
  PROGRESS_X,
  PROGRESS_WIDTH,
  CAMERA_BTN_X,
  CAMERA_BTN_Y,
  CAMERA_BTN_SIZE,
  CONTROL_BAR_HEIGHT,
  getControlBarScale,
  UNIFIED_CARD_SIZE,
  MEDIA_ROLE_KEY,
  MediaRole
} from './hbcanvas-node-definitions'

interface MediaUIEntry {
  nodeId: string
  group: Group
  kind: 'video' | 'audio'
  /** 媒体 url（懒加载：mount 时记录，可见时 requestLoad） */
  mediaUrl: string
  /** 是否已请求加载（懒加载标记） */
  mediaLoaded: boolean
  /** 控件视觉元素引用（按 data.role 查找） */
  playIcon: Path | null
  progressFill: Rect | null
  progressKnob: Rect | null
  timeText: Text | null
  volumeIcon: Path | null
  videoCanvas: LeaferCanvas | null
  cover: { visible: (v: boolean) => void } | null
  /** 透明命中层引用 */
  playHit: Rect | null
  progressHit: Rect | null
  volumeHit: Rect | null
  /** 交互状态 */
  isScrubbing: boolean
  scrubOriginX: number
  scrubOriginY: number
  /** 节点世界坐标缓存（用于视口可见性判断） */
  worldX: number
  worldY: number
  /** 节点尺寸缓存（用于可见性判断） */
  worldW: number
  worldH: number
  /** 状态变更订阅取消函数 */
  unsubState: (() => void) | null
  /** bound handlers（用于解绑） */
  onPlayTap: (e: unknown) => void
  onVolumeTap: (e: unknown) => void
  onProgressTap: (e: unknown) => void
  onProgressDown: (e: unknown) => void
  onDragStart: (e: unknown) => void
  onDrag: (e: unknown) => void
  onDragEnd: (e: unknown) => void
  onScrubMove: (e: PointerEvent) => void
  onScrubUp: (e: PointerEvent) => void
  /** 相机取帧按钮（仅视频节点） */
  cameraHit: Rect | null
  onCameraEnter: (e: unknown) => void
  onCameraLeave: (e: unknown) => void
  onCameraTap: (e: unknown) => void
  /** 控件栏 group（用于 group 级 pointer.move 坐标命中检测相机 hover，真实浏览器唯一可靠机制） */
  controlBar: Group | null
  onControlMove: (e: unknown) => void
  onControlLeave: (e: unknown) => void
  /** hover 取帧菜单 */
  menuEl: HTMLDivElement | null
  menuHideTimer: number | null
  /** 上次绘制到画布的媒体时间点（播放态据此去重，避免同一帧重复 paint 触发整场景重绘） */
  lastDrawnTime: number
  /** 帧绘制异常只打印一次，避免播放中每帧刷屏 */
  drawErrorLogged: boolean
}

export class NodeMediaUI {
  private media: MediaController
  private getLeafer: () => Leafer | null
  /** 相机取帧：先出占位图像节点（加载遮罩），返回新节点 id */
  private onCreateImageNode: (sourceNodeId: string) => string
  /** 相机取帧：截图/上传完成后回调写回数据（成功写 mediaUrl，失败显示错误遮罩） */
  private onFillImageNode: (nodeId: string, dataUrl: string, errorMsg?: string) => void
  /** 外部上传接口（可选）：配置后相机取帧优先上传返回 URL，否则回退本地 dataURL */
  private uploadFile?: (file: File, kind: string) => Promise<string | null>
  /** 统一坐标转换（世界->客户端）注入自 manager，保证与其它浮层（面板等）定位一致 */
  private worldToClient: (x: number, y: number) => { x: number; y: number } | null
  private entries = new Map<string, MediaUIEntry>()
  /** 共享 RAF id（所有正在播放的视频共用一个循环） */
  private sharedRafId: number | null = null
  /** 上次播放帧绘制的墙钟时间（用于把绘制限流到约 30fps） */
  private lastFrameDrawTs = 0
  /** 待绘制首帧集合（批量合并多个视频同时就绪时的绘制请求，避免突发阻塞） */
  private pendingDraws = new Set<string>()
  /** 批量绘制 RAF id */
  private pendingDrawRaf: number | null = null

  constructor(config: {
    media: MediaController
    getLeafer: () => Leafer | null
    worldToClient?: (x: number, y: number) => { x: number; y: number } | null
    onCreateImageNode?: (sourceNodeId: string) => string
    onFillImageNode?: (nodeId: string, dataUrl: string, errorMsg?: string) => void
    uploadFile?: (file: File, kind: string) => Promise<string | null>
  }) {
    this.media = config.media
    this.getLeafer = config.getLeafer
    this.worldToClient =
      config.worldToClient ??
      // 兜底：与 operations.worldToClient 主路径一致的简易实现（世界坐标 -> 客户端坐标）
      ((x: number, y: number) => {
        const leafer = config.getLeafer()
        if (!leafer) return null
        const scale = typeof leafer.scale === 'number' ? leafer.scale : 1
        const worldX = x * scale + (leafer.x ?? 0)
        const worldY = y * scale + (leafer.y ?? 0)
        const view = (leafer as unknown as { view?: HTMLElement | null }).view
        if (view && typeof view.getBoundingClientRect === 'function') {
          const rect = view.getBoundingClientRect()
          if (Number.isFinite(rect.left) && Number.isFinite(rect.top)) return { x: worldX + rect.left, y: worldY + rect.top }
        }
        return { x: worldX, y: worldY }
      })
    this.onCreateImageNode = config.onCreateImageNode ?? (() => '')
    this.onFillImageNode = config.onFillImageNode ?? (() => {})
    this.uploadFile = config.uploadFile
  }

  /**
   * 挂载：在已渲染的媒体节点 group 上查找控件元素、注册媒体、绑定交互、订阅状态。
   * 跨重绘存活：若媒体已注册（url 不变），不会重建 <video>/<audio> 元素。
   */
  mount(node: CanvasNodeData, group: Group): void {
    const kind = node.kind === 'audio' ? 'audio' : 'video'
    if (kind !== 'video' && kind !== 'audio') return
    if (!node.mediaUrl) return

    // 若已有旧 entry（重绘场景），先清理 UI 绑定（保留媒体元素）
    if (this.entries.has(node.id)) {
      this.unmount(node.id)
    }

    // 注册媒体元素（已注册则跳过，保留播放状态）。懒加载：仅创建元素不加载。
    this.media.register(node.id, node.mediaUrl, kind)

    // 查找视觉元素
    const playIcon = this.findByRole<Path>(group, MediaRole.playIcon)
    const progressFill = this.findByRole<Rect>(group, MediaRole.progressFill)
    const progressKnob = this.findByRole<Rect>(group, MediaRole.progressKnob)
    const timeText = this.findByRole<Text>(group, MediaRole.timeText)
    const volumeIcon = this.findByRole<Path>(group, MediaRole.volumeIcon)
    const videoCanvas = kind === 'video' ? this.findByRole<LeaferCanvas>(group, MediaRole.videoCanvas) : null
    const coverEl = kind === 'video' ? this.findByRole<any>(group, 'cover') : null

    // 查找透明命中层
    const playHit = this.findByRole<Rect>(group, MediaRole.playHit)
    const progressHit = this.findByRole<Rect>(group, MediaRole.progressHit)
    const volumeHit = this.findByRole<Rect>(group, MediaRole.volumeHit)
    const cameraHit = kind === 'video' ? this.findByRole<Rect>(group, MediaRole.cameraHit) : null

    const entry: MediaUIEntry = {
      nodeId: node.id,
      group,
      kind,
      mediaUrl: node.mediaUrl,
      mediaLoaded: this.media.isLoaded(node.id),
      playIcon,
      progressFill,
      progressKnob,
      timeText,
      volumeIcon,
      videoCanvas,
      cover: coverEl
        ? {
            visible: (v: boolean) => {
              ;(coverEl as unknown as { visible: boolean }).visible = v
            }
          }
        : null,
      playHit,
      progressHit,
      volumeHit,
      isScrubbing: false,
      scrubOriginX: 0,
      scrubOriginY: 0,
      worldX: node.x,
      worldY: node.y,
      worldW: node.width,
      worldH: node.height,
      unsubState: null,
      onPlayTap: () => {},
      onVolumeTap: () => {},
      onProgressTap: () => {},
      onProgressDown: () => {},
      onDragStart: () => {},
      onDrag: () => {},
      onDragEnd: () => {},
      onScrubMove: () => {},
      onScrubUp: () => {},
      cameraHit,
      onCameraEnter: () => {},
      onCameraLeave: () => {},
      onCameraTap: () => {},
      controlBar: null,
      onControlMove: () => {},
      onControlLeave: () => {},
      menuEl: null,
      menuHideTimer: null,
      lastDrawnTime: -1,
      drawErrorLogged: false
    }

    // ---- 绑定交互（直接在 hit Rect 上绑定，stopPropagation 阻止冒泡到节点 group） ----
    entry.onPlayTap = (e: unknown) => {
      this.stopPropagation(e)
      this.media.toggle(node.id)
    }
    entry.onVolumeTap = (e: unknown) => {
      this.stopPropagation(e)
      this.media.toggleMute(node.id)
    }
    entry.onProgressTap = (e: unknown) => {
      this.stopPropagation(e)
      const ratio = this.getRatioFromEvent(e, entry.progressHit)
      if (ratio !== null) this.media.seekByRatio(node.id, ratio)
    }
    entry.onProgressDown = (e: unknown) => {
      this.stopPropagation(e)
      this.startScrub(node.id, entry, e)
    }
    // drag 兜底（draggable=false 可能未生效）
    entry.onDragStart = (e: unknown) => this.handleDragStart(node.id, entry, e)
    entry.onDrag = (e: unknown) => this.handleDrag(node.id, entry, e)
    entry.onDragEnd = () => this.handleDragEnd(entry)
    entry.onScrubMove = (e: PointerEvent) => this.handleScrubMove(node.id, entry, e)
    entry.onScrubUp = () => this.handleScrubUp(entry)
    entry.onCameraEnter = (e: unknown) => {
      this.stopPropagation(e)
      this.showCameraMenu(entry)
    }
    entry.onCameraLeave = (e: unknown) => {
      this.stopPropagation(e)
      this.scheduleCameraMenuHide(entry)
    }
    // 相机按钮 tap：点击切换菜单（可靠兜底）
    entry.onCameraTap = (e: unknown) => {
      this.stopPropagation(e)
      if (entry.menuEl) this.hideCameraMenu(entry)
      else this.showCameraMenu(entry)
    }
    // 控件栏 group 级 pointer.move：坐标命中相机区域显示菜单（真实浏览器唯一可靠 hover 机制）
    entry.controlBar = this.findByRole<Group>(group, MediaRole.controlBar)
    entry.onControlMove = (e: unknown) => {
      const local = this.clientToGroupLocal(e, entry.controlBar)
      const hit = !!(
        local &&
        local.x >= CAMERA_BTN_X &&
        local.x <= CAMERA_BTN_X + CAMERA_BTN_SIZE &&
        local.y >= CAMERA_BTN_Y &&
        local.y <= CAMERA_BTN_Y + CAMERA_BTN_SIZE
      )
      this.stopPropagation(e)
      if (hit) {
        this.showCameraMenu(entry)
      } else if (local) {
        // 仅在能取得坐标且确实移出相机区域时才延迟隐藏；local 为 null 时保持现状
        this.scheduleCameraMenuHide(entry)
      }
    }
    entry.onControlLeave = (e: unknown) => {
      this.stopPropagation(e)
      this.scheduleCameraMenuHide(entry)
    }

    if (playHit) playHit.on('tap', entry.onPlayTap as any)
    if (volumeHit) volumeHit.on('tap', entry.onVolumeTap as any)
    if (progressHit) {
      progressHit.on('tap', entry.onProgressTap as any)
      progressHit.on('pointer.down', entry.onProgressDown as any)
    }
    if (cameraHit) {
      cameraHit.on('pointer.enter', entry.onCameraEnter as any)
      cameraHit.on('pointer.leave', entry.onCameraLeave as any)
      cameraHit.on('tap', entry.onCameraTap as any)
    }
    if (entry.controlBar) {
      entry.controlBar.on('pointer.move', entry.onControlMove as any)
      entry.controlBar.on('pointer.leave', entry.onControlLeave as any)
    }
    // group 级 drag 兜底（scrub 时重置位置）
    group.on('drag.start', entry.onDragStart as any)
    group.on('drag', entry.onDrag as any)
    group.on('drag.end', entry.onDragEnd as any)

    // ---- 订阅状态变更 ----
    entry.unsubState = this.media.onStateChange((id, state) => {
      if (id === node.id) this.applyState(entry, state)
    })

    // ---- 应用初始状态 ----
    this.applyState(entry, this.media.getState(node.id))

    this.entries.set(node.id, entry)

    // ---- 懒加载：仅可见节点请求加载媒体，避免 100 个视频同时加载 ----
    if (!entry.mediaLoaded && this.isNodeVisible(entry)) {
      this.media.requestLoad(node.id)
      entry.mediaLoaded = true
    }
  }

  /** 卸载：解绑事件、取消订阅。保留媒体元素（跨重绘存活）。 */
  unmount(nodeId: string): void {
    const entry = this.entries.get(nodeId)
    if (!entry) return
    entry.unsubState?.()
    entry.unsubState = null
    try {
      entry.playHit?.off('tap', entry.onPlayTap as any)
      entry.volumeHit?.off('tap', entry.onVolumeTap as any)
      entry.progressHit?.off('tap', entry.onProgressTap as any)
      entry.progressHit?.off('pointer.down', entry.onProgressDown as any)
      entry.cameraHit?.off('pointer.enter', entry.onCameraEnter as any)
      entry.cameraHit?.off('pointer.leave', entry.onCameraLeave as any)
      entry.cameraHit?.off('tap', entry.onCameraTap as any)
      entry.controlBar?.off('pointer.move', entry.onControlMove as any)
      entry.controlBar?.off('pointer.leave', entry.onControlLeave as any)
      entry.group.off('drag.start', entry.onDragStart as any)
      entry.group.off('drag', entry.onDrag as any)
      entry.group.off('drag.end', entry.onDragEnd as any)
    } catch {
      // Leafer off 可能不支持函数引用，忽略
    }
    this.hideCameraMenu(entry)
    window.removeEventListener('pointermove', entry.onScrubMove)
    window.removeEventListener('pointerup', entry.onScrubUp)
    // 恢复 draggable（防止 scrub 中被禁用后未恢复）
    ;(entry.group as unknown as { draggable: boolean }).draggable = true
    // 从待绘制集合中移除
    this.pendingDraws.delete(nodeId)
    this.entries.delete(nodeId)
    // 若没有正在播放的视频了，停止共享 RAF
    this.checkSharedLoop()
  }

  /** 永久销毁节点媒体：卸载 UI + 注销媒体元素 */
  destroyNodeMedia(nodeId: string): void {
    this.unmount(nodeId)
    this.media.unregister(nodeId)
  }

  /** 销毁所有：卸载全部 + 注销全部媒体 */
  destroy(): void {
    for (const id of [...this.entries.keys()]) {
      this.unmount(id)
      this.media.unregister(id)
    }
    this.entries.clear()
    this.pendingDraws.clear()
    if (this.pendingDrawRaf !== null) {
      cancelAnimationFrame(this.pendingDrawRaf)
      this.pendingDrawRaf = null
    }
    this.stopSharedLoop()
  }

  /** 更新节点世界坐标缓存（拖拽后调用，保持可见性判断准确） */
  updateNodePosition(nodeId: string, x: number, y: number): void {
    const entry = this.entries.get(nodeId)
    if (entry) {
      entry.worldX = x
      entry.worldY = y
    }
  }

  /**
   * 视口变化后刷新懒加载状态（平移/缩放后由 CanvasManager 调用）。
   * 仅加载新进入视口的未加载节点，**不释放**已加载节点：
   *  - 释放会导致画布帧丢失（releaseLoad 的 pause 事件触发 applyState →
   *    drawVideoFrame 在 src 移除前执行 clearRect 清空画布）
   *  - 已加载的视频保留 src，画布帧不丢失，平移回来立即可见
   * 初始加载仍只加载视口内可见节点，解决页面切换 FPS 暴跌问题。
   */
  updateVisibility(): void {
    for (const entry of this.entries.values()) {
      if (!entry.mediaLoaded && this.isNodeVisible(entry)) {
        this.media.requestLoad(entry.nodeId)
        entry.mediaLoaded = true
      }
    }
  }

  // -------------------- 共享视频帧循环 --------------------

  /** 确保共享 RAF 循环正在运行 */
  private ensureSharedLoop(): void {
    if (this.sharedRafId !== null) return
    const loop = () => {
      this.drawPlayingVideoFrames()
      // 若仍有正在播放的视频，继续循环；否则停止
      if (this.hasPlayingVideo()) {
        this.sharedRafId = requestAnimationFrame(loop)
      } else {
        this.sharedRafId = null
      }
    }
    this.sharedRafId = requestAnimationFrame(loop)
  }

  /** 停止共享 RAF 循环 */
  private stopSharedLoop(): void {
    if (this.sharedRafId !== null) {
      cancelAnimationFrame(this.sharedRafId)
      this.sharedRafId = null
    }
  }

  /** 检查是否需要继续共享循环；若无播放视频则停止 */
  private checkSharedLoop(): void {
    if (!this.hasPlayingVideo()) {
      this.stopSharedLoop()
    }
  }

  /** 是否有正在播放的视频节点 */
  private hasPlayingVideo(): boolean {
    for (const entry of this.entries.values()) {
      if (entry.kind === 'video') {
        const state = this.media.getState(entry.nodeId)
        if (state.isPlaying) return true
      }
    }
    return false
  }

  /** 每帧绘制所有正在播放且视口可见的视频帧 */
  private drawPlayingVideoFrames(): void {
    // 播放帧绘制限流到约 30fps：每个视频帧都会触发一次 Leafer 重绘，
    // 60fps 全速重绘在 Edge 上容易与视频解码的 GPU 缓冲抢时序（表现为画布色块/花屏），
    // 同时也会明显抬高多视频同时播放时的整场景重绘压力。
    const now = performance.now()
    if (now - this.lastFrameDrawTs < 1000 / 30) return
    this.lastFrameDrawTs = now
    for (const entry of this.entries.values()) {
      if (entry.kind !== 'video' || !entry.videoCanvas) continue
      const state = this.media.getState(entry.nodeId)
      if (!state.isPlaying) continue
      // 视口可见性裁剪：跳过视口外的节点
      if (!this.isNodeVisible(entry)) continue
      this.drawVideoFrame(entry)
    }
  }

  /**
   * 判断节点是否在当前视口可见。
   * 通过 leafer 的 transform（x/y/scale）和容器尺寸计算世界坐标视口边界，
   * 与节点世界坐标做 AABB 相交测试。
   */
  private isNodeVisible(entry: MediaUIEntry): boolean {
    const leafer = this.getLeafer()
    if (!leafer) return true // 无法判断时默认可见
    const scale = (leafer as unknown as { scale: number }).scale ?? 1
    if (scale <= 0) return true
    const lx = (leafer as unknown as { x: number }).x ?? 0
    const ly = (leafer as unknown as { y: number }).y ?? 0
    const lw = (leafer as unknown as { width: number }).width ?? 0
    const lh = (leafer as unknown as { height: number }).height ?? 0
    // 世界坐标视口边界
    const worldLeft = -lx / scale
    const worldTop = -ly / scale
    const worldRight = worldLeft + lw / scale
    const worldBottom = worldTop + lh / scale
    // 节点世界坐标 + 尺寸
    const nx = entry.worldX
    const ny = entry.worldY
    const nw = entry.worldW || 480
    const nh = entry.worldH || 300
    // AABB 相交测试（含 100px 边距，避免刚进入视口时闪烁）
    const margin = 100
    return (
      nx < worldRight + margin &&
      nx + nw > worldLeft - margin &&
      ny < worldBottom + margin &&
      ny + nh > worldTop - margin
    )
  }

  // -------------------- 交互处理 --------------------

  /**
   * 阻止事件冒泡到节点 group（防止触发节点选中/拖拽）。
   * Leafer 事件没有 stopPropagation 方法，使用其原生 stop()：
   *  - stop() 置 event.isStop=true，emitEvent 在该 leaf 处理后立即返回 true，
   *    外层冒泡循环据此退出，祖先（controlBar / nodeGroup）不再收到事件。
   */
  private stopPropagation(e: unknown): void {
    try {
      const ev = e as { stop?: () => void; stopNow?: () => void }
      ev.stop?.()
    } catch {
      // ignore
    }
  }

  /** 从 tap 事件计算进度条 seek 比例（0~1） */
  private getRatioFromEvent(e: unknown, progressHit: Rect | null): number | null {
    if (!progressHit) return null
    try {
      const ev = e as { getBoxPoint?: (el: unknown) => { x: number; y: number } }
      if (typeof ev.getBoxPoint === 'function') {
        const pt = ev.getBoxPoint(progressHit)
        return pt.x / PROGRESS_WIDTH
      }
    } catch {
      // ignore
    }
    return null
  }

  /** 开始 scrub：禁用拖拽，初始 seek，添加 window 监听 */
  private startScrub(nodeId: string, entry: MediaUIEntry, e: unknown): void {
    entry.isScrubbing = true
    entry.scrubOriginX = (entry.group as unknown as { x: number }).x ?? 0
    entry.scrubOriginY = (entry.group as unknown as { y: number }).y ?? 0
    // 禁用拖拽，防止节点跟随移动
    ;(entry.group as unknown as { draggable: boolean }).draggable = false
    // 初始 seek
    const ratio = this.getRatioFromEvent(e, entry.progressHit)
    if (ratio !== null) this.media.seekByRatio(nodeId, ratio)
    // 监听 window 级 pointermove/up
    window.addEventListener('pointermove', entry.onScrubMove)
    window.addEventListener('pointerup', entry.onScrubUp)
  }

  /** scrub 中（window pointermove）：根据 pointer 世界坐标计算 seek 比例 */
  private handleScrubMove(nodeId: string, entry: MediaUIEntry, e: PointerEvent): void {
    if (!entry.isScrubbing) return
    const localX = this.clientToLocalX(e.clientX, e.clientY, entry.group)
    if (localX === null) return
    const ratio = (localX - PROGRESS_X) / PROGRESS_WIDTH
    this.media.seekByRatio(nodeId, ratio)
  }

  /** scrub 结束（window pointerup）：恢复 draggable，移除 window 监听 */
  private handleScrubUp(entry: MediaUIEntry): void {
    if (!entry.isScrubbing) return
    entry.isScrubbing = false
    ;(entry.group as unknown as { draggable: boolean }).draggable = true
    window.removeEventListener('pointermove', entry.onScrubMove)
    window.removeEventListener('pointerup', entry.onScrubUp)
  }

  /**
   * drag.start 兜底：若 pointer.down 的 draggable=false 未阻止拖拽启动，
   * 在 drag.start 中记录原始位置，用于后续 drag 时重置。
   */
  private handleDragStart(_nodeId: string, entry: MediaUIEntry, _e: unknown): void {
    if (entry.isScrubbing) {
      entry.scrubOriginX = (entry.group as unknown as { x: number }).x ?? 0
      entry.scrubOriginY = (entry.group as unknown as { y: number }).y ?? 0
    }
  }

  /**
   * drag 兜底：若 draggable=false 未生效（Leafer 仍启动了拖拽），
   * 在 drag 事件中重置 group 位置到原始坐标，并按 pointer 位置 seek。
   */
  private handleDrag(nodeId: string, entry: MediaUIEntry, e: unknown): void {
    if (!entry.isScrubbing) return
    // 重置位置（Leafer drag 已移动 group，这里拉回原位）
    ;(entry.group as unknown as { x: number }).x = entry.scrubOriginX
    ;(entry.group as unknown as { y: number }).y = entry.scrubOriginY
    // 按 pointer 位置 seek
    const localX = this.getLocalXFromEvent(e, entry.group)
    if (localX !== null) {
      const ratio = (localX - PROGRESS_X) / PROGRESS_WIDTH
      this.media.seekByRatio(nodeId, ratio)
    }
  }

  private handleDragEnd(entry: MediaUIEntry): void {
    if (entry.isScrubbing) {
      ;(entry.group as unknown as { x: number }).x = entry.scrubOriginX
      ;(entry.group as unknown as { y: number }).y = entry.scrubOriginY
      entry.isScrubbing = false
      ;(entry.group as unknown as { draggable: boolean }).draggable = true
      window.removeEventListener('pointermove', entry.onScrubMove)
      window.removeEventListener('pointerup', entry.onScrubUp)
    }
  }

  // -------------------- 状态同步 --------------------

  /** 将 MediaState 同步到控件 UI */
  private applyState(entry: MediaUIEntry, state: MediaState): void {
    // 播放/暂停图标
    if (entry.playIcon) {
      ;(entry.playIcon as unknown as { path: string }).path = state.isPlaying
        ? PAUSE_PATH
        : PLAY_PATH
    }
    // 音量/静音图标
    if (entry.volumeIcon) {
      ;(entry.volumeIcon as unknown as { path: string }).path = state.muted
        ? MUTE_PATH
        : VOLUME_PATH
    }
    // 进度条
    const ratio = state.duration > 0 ? state.currentTime / state.duration : 0
    const clampedRatio = Math.max(0, Math.min(1, ratio))
    const fillW = clampedRatio * PROGRESS_WIDTH
    if (entry.progressFill) {
      ;(entry.progressFill as unknown as { width: number }).width = fillW
    }
    if (entry.progressKnob) {
      ;(entry.progressKnob as unknown as { x: number }).x = PROGRESS_X + fillW - 4
      ;(entry.progressKnob as unknown as { visible: boolean }).visible =
        state.ready && state.duration > 0
    }
    // 时间文字
    if (entry.timeText) {
      ;(entry.timeText as unknown as { text: string }).text = `${formatTime(
        state.currentTime
      )}/${formatTime(state.duration)}`
    }
    // 视频封面：首次播放时隐藏
    if (entry.cover && state.isPlaying) {
      entry.cover.visible(false)
    }
    // 视频帧：播放时启动共享 RAF，暂停时加入批量绘制队列
    if (entry.kind === 'video') {
      if (state.isPlaying) {
        this.ensureSharedLoop()
      } else {
        // 暂停/结束时绘制当前帧（首帧 / scrub 位置）
        // 批量合并：加入 pendingDraws，由单 RAF 统一绘制，
        // 避免 100 个视频同时就绪时突发 100 次 drawImage 阻塞主线程
        if (this.isNodeVisible(entry) && state.hasFrame) {
          this.scheduleDraw(entry.nodeId)
        }
      }
    }
  }

  /** 将节点加入待绘制集合，通过单 RAF 批量绘制（合并突发请求） */
  private scheduleDraw(nodeId: string): void {
    this.pendingDraws.add(nodeId)
    if (this.pendingDrawRaf !== null) return
    this.pendingDrawRaf = requestAnimationFrame(() => {
      this.pendingDrawRaf = null
      this.flushPendingDraws()
    })
  }

  /** 批量绘制所有待绘制节点的当前帧（单帧内完成，避免阻塞） */
  private flushPendingDraws(): void {
    for (const nodeId of this.pendingDraws) {
      const entry = this.entries.get(nodeId)
      if (!entry) continue
      if (!this.isNodeVisible(entry)) continue
      // 暂停/seek 后的定位绘制：强制重绘一次，不受「同一帧去重」影响
      this.drawVideoFrame(entry, true)
    }
    this.pendingDraws.clear()
  }

  // -------------------- 视频帧绘制 --------------------

  /** 圆角矩形路径（与卡片底板 cornerRadius 一致，绘制时裁剪视频帧四角） */
  private roundedRectPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
  ): void {
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.arcTo(x + w, y, x + w, y + h, r)
    ctx.arcTo(x + w, y + h, x, y + h, r)
    ctx.arcTo(x, y + h, x, y, r)
    ctx.arcTo(x, y, x + w, y, r)
    ctx.closePath()
  }

  /** 绘制单帧：从隐藏 <video> drawImage 到 Leafer Canvas context */
  private drawVideoFrame(entry: MediaUIEntry, force = false): void {
    if (!entry.videoCanvas) return
    const video = this.media.getMedia(entry.nodeId) as HTMLVideoElement | undefined
    if (!video || video.readyState < 2) return
    // 未拿到有效解码尺寸前不画：此时 drawImage 会写入未初始化缓冲，Edge 上会出现整块色斑
    if (!video.videoWidth || !video.videoHeight) return
    // seek 期间画布缓冲可能只解出一部分（Edge 上会表现为色块/花屏），一律跳过；
    // seeked 后 applyState → scheduleDraw（force 绘制）会再画一次完整帧
    if (video.seeking) return
    // 播放态按媒体时间去重：同一帧不重复 paint，避免每帧触发 Leafer 整场景重绘
    if (!force && Math.abs(video.currentTime - entry.lastDrawnTime) < 1e-3) return
    try {
      const ctx = (entry.videoCanvas as unknown as { context: CanvasRenderingContext2D }).context
      const w = (entry.videoCanvas as unknown as { width: number }).width ?? 480
      const h = (entry.videoCanvas as unknown as { height: number }).height ?? 300
      ctx.clearRect(0, 0, w, h)
      // 圆角裁剪：与卡片底板圆角一致，避免播放帧绘制后四角方角超出底板圆角范围
      ctx.save()
      this.roundedRectPath(ctx, 0, 0, w, h, 12)
      ctx.clip()
      // 保持宽高比，居中裁剪绘制（cover fit）
      const vw = video.videoWidth || w
      const vh = video.videoHeight || h
      const scale = Math.max(w / vw, h / vh)
      const dw = vw * scale
      const dh = vh * scale
      const dx = (w - dw) / 2
      const dy = (h - dh) / 2
      ctx.drawImage(video, dx, dy, dw, dh)
      ctx.restore()
      entry.lastDrawnTime = video.currentTime
      ;(entry.videoCanvas as unknown as { paint: () => void }).paint()
    } catch (err) {
      // 帧绘制失败（元素可能已被销毁），只记录一次便于排查
      if (!entry.drawErrorLogged) {
        entry.drawErrorLogged = true
        console.warn('[media] 视频帧绘制失败', { nodeId: entry.nodeId, err })
      }
    }
  }

  // -------------------- 相机取帧菜单 --------------------

  /** 显示 hover 取帧菜单（首帧/尾帧/当前帧），定位在节点上方 */
  private showCameraMenu(entry: MediaUIEntry): void {
    if (entry.menuHideTimer !== null) {
      clearTimeout(entry.menuHideTimer)
      entry.menuHideTimer = null
    }
    if (entry.menuEl) {
      entry.menuEl.style.display = 'block'
      this.positionCameraMenu(entry)
      return
    }
    const menu = document.createElement('div')
    menu.style.cssText =
      `position:fixed;z-index:${CANVAS_Z_INDEX.MEDIA_MENU};min-width:96px;padding:4px 0;border-radius:6px;` +
      'background:var(--mc-bg-primary,#ffffff);box-shadow:0 4px 16px rgba(0,0,0,0.18);' +
      'border:1px solid var(--mc-border-color,#e5e7eb);font-size:13px;color:var(--mc-text-primary,#1f2937);'
    const items: { label: string; frame: 'first' | 'last' | 'current' }[] = [
      { label: '首帧', frame: 'first' },
      { label: '尾帧', frame: 'last' },
      { label: '当前帧', frame: 'current' }
    ]
    for (const it of items) {
      const el = document.createElement('div')
      el.textContent = it.label
      el.style.cssText =
        'padding:6px 14px;cursor:pointer;white-space:nowrap;border-radius:4px;'
      el.addEventListener('mouseenter', () => {
        el.style.background = 'var(--mc-hover-bg, rgba(0,0,0,0.06))'
      })
      el.addEventListener('mouseleave', () => {
        el.style.background = 'transparent'
      })
      el.addEventListener('click', () => {
        this.pickFrame(entry, it.frame)
      })
      menu.appendChild(el)
    }
    // 鼠标进入菜单时取消隐藏，离开时隐藏
    menu.addEventListener('mouseenter', () => {
      if (entry.menuHideTimer !== null) {
        clearTimeout(entry.menuHideTimer)
        entry.menuHideTimer = null
      }
    })
    menu.addEventListener('mouseleave', () => this.scheduleCameraMenuHide(entry))
    document.body.appendChild(menu)
    entry.menuEl = menu
    this.positionCameraMenu(entry)
  }

  /** 定位菜单到相机按钮右侧，紧贴按钮 */
  private positionCameraMenu(entry: MediaUIEntry): void {
    const menu = entry.menuEl
    if (!menu) return
    const leafer = this.getLeafer()
    if (!leafer) return
    const menuH = menu.offsetHeight || 96
    try {
      const scale = typeof (leafer as unknown as { scale: number }).scale === 'number'
        ? (leafer as unknown as { scale: number }).scale
        : 1
      // 用节点 group 的当前存储位置（__.x/__.y），而非 mount 时缓存的 entry.worldX/Y。
      // 节点被拖拽后 entry.worldX/Y 不会更新（updateNodePosition 无人调用），
      // 而 group.__.x/__.y 与拖拽实时同步，是可信的实时位置来源。
      const gp = entry.group as unknown as { __?: { x?: number; y?: number } }
      const gx = typeof gp?.__?.x === 'number' ? gp.__.x : entry.worldX
      const gy = typeof gp?.__?.y === 'number' ? gp.__.y : entry.worldY
      // 相机按钮中心的世界坐标（state 坐标：节点左上角 + 控件栏内偏移）。
      // 控件栏随节点宽度同比缩放（见 getControlBarScale），这里必须用同一比例换算，
      // 否则节点缩小后菜单会偏离按钮。
      const barScale = getControlBarScale({ width: entry.worldW })
      const camCenterX = gx + (CAMERA_BTN_X + CAMERA_BTN_SIZE / 2) * barScale
      const barTopLocal = (entry.worldH || UNIFIED_CARD_SIZE.height) - CONTROL_BAR_HEIGHT * barScale
      const camCenterY = gy + barTopLocal + (CAMERA_BTN_Y + CAMERA_BTN_SIZE / 2) * barScale
      // 复用注入的统一世界->客户端转换，与面板等其它浮层定位一致，
      // 自动叠加视口变换（scale / leafer.x/y）与画布在页面中的偏移。
      const pt = this.worldToClient(camCenterX, camCenterY)
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return
      // 紧贴按钮右侧：左缘 = 按钮右缘 + 8px，垂直居中对齐按钮
      const left = pt.x + (CAMERA_BTN_SIZE * barScale * scale) / 2 + 8
      const top = pt.y - menuH / 2
      menu.style.left = `${Math.max(4, left)}px`
      menu.style.top = `${Math.max(4, top)}px`
    } catch {
      // 定位失败则忽略
    }
  }

  /**
   * 重定位所有正在显示的菜单。
   * 供 manager 在画布缩放/平移/自适应等视口变化时调用，使已弹出的菜单实时咬住按钮。
   */
  repositionMenus(): void {
    this.entries.forEach(entry => {
      if (entry.menuEl) this.positionCameraMenu(entry)
    })
  }

  /** 延迟隐藏菜单（鼠标移出相机时，允许移入菜单） */
  private scheduleCameraMenuHide(entry: MediaUIEntry): void {
    if (entry.menuHideTimer !== null) clearTimeout(entry.menuHideTimer)
    entry.menuHideTimer = window.setTimeout(() => this.hideCameraMenu(entry), 200)
  }

  /** 隐藏并移除菜单 */
  private hideCameraMenu(entry: MediaUIEntry): void {
    if (entry.menuHideTimer !== null) {
      clearTimeout(entry.menuHideTimer)
      entry.menuHideTimer = null
    }
    if (entry.menuEl) {
      entry.menuEl.remove()
      entry.menuEl = null
    }
  }

  /** 点击菜单项：捕获对应帧并生成图像节点 */
  private pickFrame(entry: MediaUIEntry, frame: 'first' | 'last' | 'current'): void {
    this.hideCameraMenu(entry)
    void this.captureFrameAndCreate(entry, frame)
  }

  private async captureFrameAndCreate(entry: MediaUIEntry, frame: 'first' | 'last' | 'current'): Promise<void> {
    const video = this.media.getMedia(entry.nodeId) as HTMLVideoElement | undefined
    if (!video || video.videoWidth === 0) {
      this.media.requestLoad(entry.nodeId)
      return
    }
    // 先出占位图像节点（生成 loading 遮罩），随后截图/上传再回调写回数据，
    // 与裁剪/宫格切分等快捷工具的"先出节点 → loading → 回调"流程保持一致。
    const nodeId = this.onCreateImageNode(entry.nodeId)
    if (!nodeId) return
    try {
      const target =
        frame === 'first' ? 0 : frame === 'last' ? (video.duration || 0) : video.currentTime
      if (frame !== 'current' && Math.abs(video.currentTime - target) > 0.05) {
        await new Promise<void>((resolve, reject) => {
          const onSeeked = () => {
            video.removeEventListener('seeked', onSeeked)
            resolve()
          }
          video.addEventListener('seeked', onSeeked)
          const onError = () => {
            video.removeEventListener('seeked', onSeeked)
            reject(new Error('seek失败'))
          }
          video.addEventListener('error', onError, { once: true })
          try {
            video.currentTime = target
          } catch {
            reject(new Error('seek失败'))
          }
        })
      }
      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(video, 0, 0)
      const dataUrl = canvas.toDataURL('image/png')
      // 优先走外部上传接口（adapter.uploadFile），返回 URL 则用 URL；否则回退本地 dataURL
      if (this.uploadFile) {
        try {
          const blob = await new Promise<Blob | null>(resolve =>
            canvas.toBlob(b => resolve(b), 'image/png')
          )
          const url = blob ? await this.uploadFile(new File([blob], 'capture-frame.png', { type: 'image/png' }), 'image') : null
          this.onFillImageNode(nodeId, url || dataUrl)
          return
        } catch {
          // 上传失败回退本地 dataURL
        }
      }
      this.onFillImageNode(nodeId, dataUrl)
    } catch {
      // 取帧失败：占位节点转错误遮罩提示
      this.onFillImageNode(nodeId, '', '取帧失败，请重试')
    }
  }

  // -------------------- 工具方法 --------------------

  /** 按 data.role 递归查找元素 */
  private findByRole<T>(root: unknown, role: string): T | null {
    const stack: unknown[] = [root]
    while (stack.length) {
      const node = stack.pop()
      if (!node) continue
      const data = (node as { data?: Record<string, unknown> }).data
      if (data && data[MEDIA_ROLE_KEY] === role) return node as T
      const children = (node as { children?: unknown[] }).children
      if (Array.isArray(children)) {
        for (const child of children) stack.push(child)
      }
    }
    return null
  }

  /**
   * 将 client 坐标转换为 group 局部 x 坐标。
   * 通过 leafer.getWorldPointByClient 获取世界坐标，再减去 group 的世界位置。
   */
  private clientToLocalX(clientX: number, clientY: number, group: Group): number | null {
    const leafer = this.getLeafer()
    if (!leafer) return null
    try {
      const worldPoint = (leafer as unknown as {
        getWorldPointByClient: (p: { clientX: number; clientY: number }) => { x: number; y: number }
      }).getWorldPointByClient({ clientX, clientY })
      const groupX = (group as unknown as { x: number }).x ?? 0
      return worldPoint.x - groupX
    } catch {
      return null
    }
  }

  /**
   * 从 pointer.move 事件获取相对控件栏 group 的局部坐标。
   * 用 leafer.getWorldPointByClient + group 世界位置换算，避免依赖 e.target。
   */
  private clientToGroupLocal(e: unknown, group: Group | null): { x: number; y: number } | null {
    if (!group) return null
    const leafer = this.getLeafer()
    if (!leafer) return null
    try {
      const ev = e as { clientX?: number; clientY?: number }
      if (typeof ev.clientX !== 'number' || typeof ev.clientY !== 'number') return null
      const worldPoint = (leafer as unknown as {
        getWorldPointByClient: (p: { clientX: number; clientY: number }) => { x: number; y: number }
      }).getWorldPointByClient({ clientX: ev.clientX, clientY: ev.clientY })
      const g = group as unknown as { x: number; y: number }
      return { x: worldPoint.x - (g.x ?? 0), y: worldPoint.y - (g.y ?? 0) }
    } catch {
      return null
    }
  }

  /** 从 Leafer 事件获取 group 局部 x 坐标（用于 drag 兜底 seek） */
  private getLocalXFromEvent(e: unknown, group: Group): number | null {
    try {
      const ev = e as { getBoxPoint?: (g: unknown) => { x: number; y: number } }
      if (typeof ev.getBoxPoint === 'function') {
        return ev.getBoxPoint(group).x
      }
    } catch {
      // ignore
    }
    return null
  }
}
