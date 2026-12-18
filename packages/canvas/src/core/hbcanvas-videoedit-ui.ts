/**
 * 视频编辑节点：区域框绘制 / 移动 / 缩放 / 删除交互模块。
 *
 * 与 NodeMediaUI 类似：在已渲染的视频编辑节点 group 上按 data.role 定位
 * 绘制层（veDrawLayer）、区域框容器（veRegionLayer）与切换按钮（veToggle），
 * 并在节点重建后跨重绘挂载。区域框数据以归一化坐标存于 节点.props.regionBoxes
 * （相对视频画面区，0~1）；编辑模式开关存于 节点.props.veDraw。
 *
 * 交互：
 *  - 点「绘制框」进入编辑模式（重建节点以渲染各框手柄）；
 *  - 编辑态下点画面空白拖拽可新建框（绘制层在最底，框体在上层）；
 *  - 拖动框体移动 / 右下角手柄缩放 / 右上角删除；
 *  - 拖拽/绘制期间临时禁用节点 group.draggable，避免误拖动整个节点。
 *
 * 数据提交策略：
 *  - 绘制/移动/缩放：几何就地更新 Leafer 元素（流畅），拖动结束时一次回调
 *    onPropsChange 把最新归一化列表写回 store（不重建节点）。
 *  - 删除：先移除元素再回读剩余框列表回调写回。
 *  - 切换编辑模式：回调 onToggle（同步 store 并重建节点以渲染/卸载手柄）。
 */
import { Group, Rect, Path } from 'leafer-ui'
import type { VideoEditRegionBox, VideoEditPin, VideoEditBrush, CanvasThemeColors } from './hbcanvas-types'
import {
  VIDEOEDIT_DRAW_ROLE_KEY,
  VIDEOEDIT_REGION_LAYER_ROLE_KEY,
  VIDEOEDIT_BOX_ROLE_KEY,
  VIDEOEDIT_BOX_BODY_ROLE_KEY,
  VIDEOEDIT_BOX_RESIZE_ROLE_KEY,
  VIDEOEDIT_BOX_DELETE_ROLE_KEY,
  VIDEOEDIT_TOGGLE_ROLE_KEY,
  VIDEOEDIT_PIN_TOGGLE_ROLE_KEY,
  VIDEOEDIT_PIN_LAYER_ROLE_KEY,
  VIDEOEDIT_PIN_ROLE_KEY,
  VIDEOEDIT_PIN_BODY_ROLE_KEY,
  VIDEOEDIT_PIN_DELETE_ROLE_KEY,
  VIDEOEDIT_BRUSH_TOGGLE_ROLE_KEY,
  VIDEOEDIT_BRUSH_LAYER_ROLE_KEY,
  VIDEOEDIT_BRUSH_ROLE_KEY,
  VIDEOEDIT_BRUSH_DELETE_ROLE_KEY,
  VE_BRUSH_STROKE,
  VE_MIN_BOX,
  VE_AREA_H
} from './hbcanvas-node-definitions'

type LeaferLike = {
  getWorldPointByClient: (p: { clientX: number; clientY: number }) => { x: number; y: number }
} | null

interface VideoEditEntry {
  nodeId: string
  group: Group
  regionLayer: Group | null
  drawLayer: Rect | null
  pinLayer: Group | null
  brushLayer: Group | null
  boxEls: Map<string, Group>
  pinEls: Map<string, Group>
  brushEls: Map<string, Group>
  dragMode: null | 'draw' | 'move' | 'resize' | 'pinmove' | 'brushdraw'
  activeBoxId: string | null
  activePinId: string | null
  placingPin: boolean
  dragging: boolean
  startX: number
  startY: number
  tempBox: Group | null
  tempBrushPath: Path | null
  brushPts: { x: number; y: number }[]
  onDrawDown: (e: unknown) => void
  onToggleTap: (e: unknown) => void
  onPinToggleTap: (e: unknown) => void
  onBrushToggleTap: (e: unknown) => void
  onRegionDown: (e: unknown) => void
  onRegionTap: (e: unknown) => void
  onPinDown: (e: unknown) => void
  onPinTap: (e: unknown) => void
  onBrushDown: (e: unknown) => void
  onBrushTap: (e: unknown) => void
  onWinMove: (e: PointerEvent) => void
  onWinUp: () => void
}

/** 画面区宽/高兜底 */
const AREA_W = 480
const AREA_H = VE_AREA_H

/** 构建一个临时框纯视觉 Group（虚线描边，x/y/width/height 可就地更新） */
function makeTempBox(box: VideoEditRegionBox, W: number, H: number): Group {
  const w = Math.max(2, box.w * W)
  const h = Math.max(2, box.h * H)
  const g = new Group({ x: box.x * W, y: box.y * H, width: w, height: h, hittable: false } as any)
  g.add(
    new Rect({
      x: 0,
      y: 0,
      width: w,
      height: h,
      fill: 'rgba(255,107,61,0.08)',
      stroke: '#ff6b3d',
      strokeWidth: 1.5,
      strokeDashArray: [5, 3] as any,
      cornerRadius: 2,
      hittable: false
    } as any)
  )
  return g
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
const clampEdge = (v: number, size: number): number => Math.min(Math.max(v, 0), 1 - size)

/** 把像素点序列转为 Leafer Path 的 path 字符串（折线） */
function buildBrushPath(pts: { x: number; y: number }[]): string {
  if (!pts.length) return ''
  let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`
  for (let i = 1; i < pts.length; i++) d += ` L ${pts[i].x.toFixed(2)} ${pts[i].y.toFixed(2)}`
  return d
}

/** 构建一个临时画笔路线 Path（就地更新 path 属性即可实时跟随） */
function makeTempBrushPath(points: { x: number; y: number }[], stroke: string): Path {
  const p = new Path({
    path: buildBrushPath(points),
    x: 0,
    y: 0,
    fill: 'transparent',
    stroke,
    strokeWidth: 3,
    strokeLineCap: 'round',
    strokeLineJoin: 'round',
    hittable: false
  } as any)
  return p
}

export class VideoEditRegionUI {
  private getLeafer: () => LeaferLike
  private getThemeColors: () => CanvasThemeColors
  private onPropsChange: (nodeId: string, regionBoxes: VideoEditRegionBox[]) => void
  private onPinsChange: (nodeId: string, pins: VideoEditPin[]) => void
  private onBrushesChange: (nodeId: string, brushes: VideoEditBrush[]) => void
  private onToggle: (nodeId: string, veDraw: boolean) => void
  private onPinToggle: (nodeId: string, vePin: boolean) => void
  private onBrushToggle: (nodeId: string, veBrush: boolean) => void
  private entries = new Map<string, VideoEditEntry>()

  constructor(config: {
    getLeafer: () => LeaferLike
    getThemeColors: () => CanvasThemeColors
    onPropsChange: (nodeId: string, regionBoxes: VideoEditRegionBox[]) => void
    onPinsChange: (nodeId: string, pins: VideoEditPin[]) => void
    onBrushesChange: (nodeId: string, brushes: VideoEditBrush[]) => void
    onToggle: (nodeId: string, veDraw: boolean) => void
    onPinToggle: (nodeId: string, vePin: boolean) => void
    onBrushToggle: (nodeId: string, veBrush: boolean) => void
  }) {
    this.getLeafer = config.getLeafer
    this.getThemeColors = config.getThemeColors
    this.onPropsChange = config.onPropsChange
    this.onPinsChange = config.onPinsChange
    this.onBrushesChange = config.onBrushesChange
    this.onToggle = config.onToggle
    this.onPinToggle = config.onPinToggle
    this.onBrushToggle = config.onBrushToggle
  }

  mount(node: { id: string; kind?: string; props?: Record<string, unknown> }, group: Group): void {
    this.unmount(node.id)
    if (node.kind !== 'videoedit') return

    const regionLayer = this.findByRole<Group>(group, VIDEOEDIT_REGION_LAYER_ROLE_KEY)
    const pinLayer = this.findByRole<Group>(group, VIDEOEDIT_PIN_LAYER_ROLE_KEY)
    const brushLayer = this.findByRole<Group>(group, VIDEOEDIT_BRUSH_LAYER_ROLE_KEY)
    const drawLayer = this.findByRole<Rect>(group, VIDEOEDIT_DRAW_ROLE_KEY)
    const toggle = this.findByRole<Group>(group, VIDEOEDIT_TOGGLE_ROLE_KEY)
    const pinToggle = this.findByRole<Group>(group, VIDEOEDIT_PIN_TOGGLE_ROLE_KEY)
    const brushToggle = this.findByRole<Group>(group, VIDEOEDIT_BRUSH_TOGGLE_ROLE_KEY)
    // 无画面区交互层则跳过（占位态）
    if (!regionLayer && !pinLayer && !brushLayer) return

    const entry: VideoEditEntry = {
      nodeId: node.id,
      group,
      regionLayer,
      drawLayer,
      pinLayer,
      brushLayer,
      boxEls: new Map(),
      pinEls: new Map(),
      brushEls: new Map(),
      dragMode: null,
      activeBoxId: null,
      activePinId: null,
      placingPin: false,
      dragging: false,
      startX: 0,
      startY: 0,
      tempBox: null,
      tempBrushPath: null,
      brushPts: [],
      onDrawDown: () => {},
      onToggleTap: () => {},
      onPinToggleTap: () => {},
      onBrushToggleTap: () => {},
      onRegionDown: () => {},
      onRegionTap: () => {},
      onPinDown: () => {},
      onPinTap: () => {},
      onBrushDown: () => {},
      onBrushTap: () => {},
      onWinMove: () => {},
      onWinUp: () => {}
    }

    if (regionLayer) this.collectBoxEls(entry)
    if (pinLayer) this.collectPinEls(entry)
    if (brushLayer) this.collectBrushEls(entry)

    entry.onDrawDown = (e: unknown) => this.startDraw(entry, e)
    entry.onToggleTap = (e: unknown) => this.handleToggle(entry, e)
    entry.onPinToggleTap = (e: unknown) => this.handlePinToggle(entry, e)
    entry.onBrushToggleTap = (e: unknown) => this.handleBrushToggle(entry, e)

    // 区域框容器统一分发：down 命中 body/缩放 开始移动/缩放；tap 命中删除按钮删除
    entry.onRegionDown = (e: unknown) => {
      const action = this.hitAction(e)
      if (action === 'move' || action === 'resize') this.handleBoxDown(entry, e, action)
    }
    entry.onRegionTap = (e: unknown) => {
      if (this.hitAction(e) === 'delete') this.deleteBox(entry, e)
    }
    // 标注层统一分发：down 命中 body 开始移动；tap 命中删除按钮删除
    entry.onPinDown = (e: unknown) => {
      const action = this.hitPinAction(e)
      if (action === 'move') this.handlePinDown(entry, e)
    }
    entry.onPinTap = (e: unknown) => {
      if (this.hitPinAction(e) === 'delete') this.deletePin(entry, e)
    }
    // 画笔路线层统一分发：down 命中路线元素无操作（不可移动/缩放）；tap 命中删除按钮删除
    entry.onBrushDown = (e: unknown) => {
      this.stop(e)
    }
    entry.onBrushTap = (e: unknown) => {
      if (this.hitBrushAction(e) === 'delete') this.deleteBrush(entry, e)
    }
    entry.onWinMove = (e: PointerEvent) => this.handleWindowMove(entry, e)
    entry.onWinUp = () => this.handleWindowUp(entry)

    if (drawLayer) drawLayer.on('pointer.down', entry.onDrawDown as any)
    if (toggle) toggle.on('tap', entry.onToggleTap as any)
    if (pinToggle) pinToggle.on('tap', entry.onPinToggleTap as any)
    if (brushToggle) brushToggle.on('tap', entry.onBrushToggleTap as any)
    if (regionLayer) {
      regionLayer.on('pointer.down', entry.onRegionDown as any)
      regionLayer.on('tap', entry.onRegionTap as any)
    }
    if (pinLayer) {
      pinLayer.on('pointer.down', entry.onPinDown as any)
      pinLayer.on('tap', entry.onPinTap as any)
    }
    if (brushLayer) {
      brushLayer.on('pointer.down', entry.onBrushDown as any)
      brushLayer.on('tap', entry.onBrushTap as any)
    }
    window.addEventListener('pointermove', entry.onWinMove)
    window.addEventListener('pointerup', entry.onWinUp)

    this.entries.set(node.id, entry)
  }

  unmount(nodeId: string): void {
    const entry = this.entries.get(nodeId)
    if (!entry) return
    try {
      entry.drawLayer?.off('pointer.down', entry.onDrawDown as any)
      if (entry.regionLayer) {
        entry.regionLayer.off('pointer.down', entry.onRegionDown as any)
        entry.regionLayer.off('tap', entry.onRegionTap as any)
      }
      if (entry.pinLayer) {
        entry.pinLayer.off('pointer.down', entry.onPinDown as any)
        entry.pinLayer.off('tap', entry.onPinTap as any)
      }
      if (entry.brushLayer) {
        entry.brushLayer.off('pointer.down', entry.onBrushDown as any)
        entry.brushLayer.off('tap', entry.onBrushTap as any)
      }
    } catch {
      // Leafer off 可能不支持函数引用，忽略
    }
    window.removeEventListener('pointermove', entry.onWinMove)
    window.removeEventListener('pointerup', entry.onWinUp)
    this.endDrag(entry)
    this.entries.delete(nodeId)
  }

  destroy(): void {
    for (const id of [...this.entries.keys()]) this.unmount(id)
    this.entries.clear()
  }

  // -------------------- 元素收集 / 命中 --------------------

  private collectBoxEls(entry: VideoEditEntry): void {
    entry.boxEls.clear()
    const children = (entry.regionLayer as unknown as { children?: unknown[] }).children
    if (!Array.isArray(children)) return
    for (const child of children) {
      const data = (child as { data?: Record<string, unknown> }).data
      const id = data?.[VIDEOEDIT_BOX_ROLE_KEY] as string | undefined
      if (id) entry.boxEls.set(id, child as Group)
    }
  }

  private collectPinEls(entry: VideoEditEntry): void {
    entry.pinEls.clear()
    if (!entry.pinLayer) return
    const children = (entry.pinLayer as unknown as { children?: unknown[] }).children
    if (!Array.isArray(children)) return
    for (const child of children) {
      const data = (child as { data?: Record<string, unknown> }).data
      const id = data?.[VIDEOEDIT_PIN_ROLE_KEY] as string | undefined
      if (id) entry.pinEls.set(id, child as Group)
    }
  }

  private collectBrushEls(entry: VideoEditEntry): void {
    entry.brushEls.clear()
    if (!entry.brushLayer) return
    const children = (entry.brushLayer as unknown as { children?: unknown[] }).children
    if (!Array.isArray(children)) return
    for (const child of children) {
      const data = (child as { data?: Record<string, unknown> }).data
      const id = data?.[VIDEOEDIT_BRUSH_ROLE_KEY] as string | undefined
      if (id) entry.brushEls.set(id, child as Group)
    }
  }

  private boxW(entry: VideoEditEntry): number {
    return (entry.regionLayer as unknown as { width?: number }).width ?? AREA_W
  }
  private boxH(entry: VideoEditEntry): number {
    return (entry.regionLayer as unknown as { height?: number }).height ?? AREA_H
  }
  private pinW(entry: VideoEditEntry): number {
    return (entry.pinLayer as unknown as { width?: number }).width ?? AREA_W
  }
  private pinH(entry: VideoEditEntry): number {
    return (entry.pinLayer as unknown as { height?: number }).height ?? AREA_H
  }
  private brushW(entry: VideoEditEntry): number {
    return (entry.brushLayer as unknown as { width?: number }).width ?? AREA_W
  }
  private brushH(entry: VideoEditEntry): number {
    return (entry.brushLayer as unknown as { height?: number }).height ?? AREA_H
  }
  /** 标注层当前模式：drawLayer.data.veMode 为 'box' | 'pin' | 'brush' | 'none' */
  private veMode(entry: VideoEditEntry): 'box' | 'pin' | 'brush' | 'none' {
    if (!entry.drawLayer) return 'none'
    const mode = (entry.drawLayer as unknown as { data?: Record<string, unknown> }).data?.veMode
    return mode === 'pin' ? 'pin' : mode === 'box' ? 'box' : mode === 'brush' ? 'brush' : 'none'
  }

  /** 画笔路线默认描边色：优先取宿主主题配置，回退到内置默认 */
  private themeBrushStroke(): string {
    try {
      return this.getThemeColors()?.veBrushStroke || VE_BRUSH_STROKE
    } catch {
      return VE_BRUSH_STROKE
    }
  }

  /** 命中元素 → 动作类型（标注点：body=移动，delete=删除） */
  private hitPinAction(e: unknown): 'move' | 'delete' | null {
    const target = (e as { target?: unknown }).target as { data?: Record<string, unknown> } | undefined
    if (!target?.data) return null
    if (target.data[VIDEOEDIT_PIN_BODY_ROLE_KEY] !== undefined) return 'move'
    if (target.data[VIDEOEDIT_PIN_DELETE_ROLE_KEY] !== undefined) return 'delete'
    return null
  }

  /** 命中元素 → 动作类型（画笔路线：delete=删除） */
  private hitBrushAction(e: unknown): 'delete' | null {
    const target = (e as { target?: unknown }).target as { data?: Record<string, unknown> } | undefined
    if (!target?.data) return null
    if (target.data[VIDEOEDIT_BRUSH_DELETE_ROLE_KEY] !== undefined) return 'delete'
    return null
  }

  /** 命中标注点所属 id */
  private hitPinId(e: unknown): string | null {
    const target = (e as { target?: unknown }).target as { data?: Record<string, unknown> } | undefined
    if (!target?.data) return null
    const id =
      (target.data[VIDEOEDIT_PIN_BODY_ROLE_KEY] as string | undefined) ??
      (target.data[VIDEOEDIT_PIN_DELETE_ROLE_KEY] as string | undefined) ??
      (target.data[VIDEOEDIT_PIN_ROLE_KEY] as string | undefined)
    return id ?? null
  }

  /** 命中画笔路线所属 id */
  private hitBrushId(e: unknown): string | null {
    const target = (e as { target?: unknown }).target as { data?: Record<string, unknown> } | undefined
    if (!target?.data) return null
    const id =
      (target.data[VIDEOEDIT_BRUSH_DELETE_ROLE_KEY] as string | undefined) ??
      (target.data[VIDEOEDIT_BRUSH_ROLE_KEY] as string | undefined)
    return id ?? null
  }

  /** 命中元素 → 动作类型 */
  private hitAction(e: unknown): 'move' | 'resize' | 'delete' | null {
    const target = (e as { target?: unknown }).target as { data?: Record<string, unknown> } | undefined
    if (!target?.data) return null
    if (target.data[VIDEOEDIT_BOX_BODY_ROLE_KEY] !== undefined) return 'move'
    if (target.data[VIDEOEDIT_BOX_RESIZE_ROLE_KEY] !== undefined) return 'resize'
    if (target.data[VIDEOEDIT_BOX_DELETE_ROLE_KEY] !== undefined) return 'delete'
    return null
  }

  /** 命中元素所属框 id */
  private hitBoxId(e: unknown): string | null {
    const target = (e as { target?: unknown }).target as { data?: Record<string, unknown> } | undefined
    if (!target?.data) return null
    const id =
      (target.data[VIDEOEDIT_BOX_BODY_ROLE_KEY] as string | undefined) ??
      (target.data[VIDEOEDIT_BOX_RESIZE_ROLE_KEY] as string | undefined) ??
      (target.data[VIDEOEDIT_BOX_DELETE_ROLE_KEY] as string | undefined) ??
      (target.data[VIDEOEDIT_BOX_ROLE_KEY] as string | undefined)
    return id ?? null
  }

  private stop(e: unknown): void {
    ;(e as unknown as { stop?: () => void })?.stop?.()
  }

  private localPoint(e: unknown, entry: VideoEditEntry): { x: number; y: number } | null {
    const ev = e as { clientX?: number; clientY?: number }
    if (typeof ev.clientX !== 'number' || typeof ev.clientY !== 'number') return null
    const leafer = this.getLeafer()
    if (!leafer) return null
    try {
      const wp = leafer.getWorldPointByClient({ clientX: ev.clientX, clientY: ev.clientY })
      const g = entry.group as unknown as { x?: number; y?: number }
      return { x: wp.x - (g.x ?? 0), y: wp.y - (g.y ?? 0) }
    } catch {
      return null
    }
  }

  // -------------------- 交互 --------------------

  /** 拖拽/绘制前：禁用节点拖动，防止误拖整个节点 */
  private beginDrag(entry: VideoEditEntry): void {
    entry.dragging = true
    ;(entry.group as unknown as { draggable: boolean }).draggable = false
  }

  private endDrag(entry: VideoEditEntry): void {
    if (entry.tempBox) {
      if (entry.regionLayer) this.removeChild(entry.regionLayer, entry.tempBox)
      entry.tempBox = null
    }
    if (entry.tempBrushPath) {
      if (entry.brushLayer) this.removeChild(entry.brushLayer, entry.tempBrushPath)
      entry.tempBrushPath = null
    }
    entry.brushPts = []
    entry.dragMode = null
    entry.activeBoxId = null
    entry.activePinId = null
    entry.dragging = false
    // 拖拽结束：仅当已退出所有编辑模式才恢复节点可拖拽；仍在编辑模式则保持禁用，
    // 避免绘制/标记手法间隙误拖动整个节点（build 时已按模式设置初始 draggable）。
    ;(entry.group as unknown as { draggable: boolean }).draggable = this.veMode(entry) === 'none'
  }

  private removeChild(layer: Group, child: Group | Path): void {
    try {
      ;(layer as unknown as { remove: <T>(g: T) => boolean }).remove(child)
    } catch {
      // 已移除则忽略
    }
  }

  /**
   * 空白交互层按下分发：
   *  - box 模式：拖动绘制新区域框；
   *  - pin 模式：在按下位置直接放置一个位置标记（标注点）；
   *  - brush 模式：按下开始画笔绘制路线（窗口移动收集描点）。
   */
  private startDraw(entry: VideoEditEntry, e: unknown): void {
    const local = this.localPoint(e, entry)
    if (!local) return
    if (this.veMode(entry) === 'pin') {
      this.placePin(entry, local.x, local.y)
      this.stop(e)
      return
    }
    if (this.veMode(entry) === 'brush') {
      this.startBrushDraw(entry, local.x, local.y)
      this.stop(e)
      return
    }
    this.stop(e)
    if (!entry.regionLayer) return
    this.beginDrag(entry)
    entry.dragMode = 'draw'
    entry.activeBoxId = null
    entry.startX = local.x
    entry.startY = local.y
    const W = this.boxW(entry)
    const H = this.boxH(entry)
    const temp = makeTempBox({ id: '__temp__', x: local.x / W, y: local.y / H, w: 0, h: 0 }, W, H)
    temp.x = local.x
    temp.y = local.y
    this.addChild(entry.regionLayer, temp)
    entry.tempBox = temp
  }

  /** 在指定画面区像素位置放置新的位置标记（标注点） */
  private placePin(entry: VideoEditEntry, px: number, py: number): void {
    const W = this.pinW(entry)
    const H = this.pinH(entry)
    const newPin: VideoEditPin = {
      id: this.genId(),
      x: clamp01(px / W),
      y: clamp01(py / H),
      label: ''
    }
    this.onPinsChange(entry.nodeId, [...this.readPins(entry), newPin])
    // 切出标注模式，返回正常态，避免连续放置
    if (this.veMode(entry) === 'pin') this.onPinToggle(entry.nodeId, false)
  }

  private handlePinToggle(entry: VideoEditEntry, e: unknown): void {
    this.stop(e)
    const current = this.veMode(entry) === 'pin'
    this.onPinToggle(entry.nodeId, !current)
  }

  private handleBrushToggle(entry: VideoEditEntry, e: unknown): void {
    this.stop(e)
    const current = this.veMode(entry) === 'brush'
    this.onBrushToggle(entry.nodeId, !current)
  }

  /** 画笔模式下按下：开始绘制路线，记录起点描点并挂载临时 Path */
  private startBrushDraw(entry: VideoEditEntry, px: number, py: number): void {
    if (!entry.brushLayer) return
    this.beginDrag(entry)
    entry.dragMode = 'brushdraw'
    entry.brushPts = [{ x: px, y: py }]
    const temp = makeTempBrushPath(entry.brushPts, this.themeBrushStroke())
    this.addChild(entry.brushLayer, temp)
    entry.tempBrushPath = temp
  }

  private deleteBrush(entry: VideoEditEntry, e: unknown): void {
    const brushId = this.hitBrushId(e)
    if (!brushId) return
    this.stop(e)
    const brushG = entry.brushEls.get(brushId)
    if (brushG) {
      this.removeChild(entry.brushLayer as Group, brushG)
      entry.brushEls.delete(brushId)
      this.onBrushesChange(entry.nodeId, this.readBrushes(entry))
    }
  }

  private handlePinDown(entry: VideoEditEntry, e: unknown): void {
    const pinId = this.hitPinId(e)
    if (!pinId) return
    const local = this.localPoint(e, entry)
    if (!local) return
    this.stop(e)
    this.beginDrag(entry)
    entry.dragMode = 'pinmove'
    entry.activePinId = pinId
    entry.startX = local.x
    entry.startY = local.y
  }

  private deletePin(entry: VideoEditEntry, e: unknown): void {
    const pinId = this.hitPinId(e)
    if (!pinId) return
    this.stop(e)
    const pinG = entry.pinEls.get(pinId)
    if (pinG) {
      this.removeChild(entry.pinLayer as Group, pinG)
      entry.pinEls.delete(pinId)
      this.onPinsChange(entry.nodeId, this.readPins(entry))
    }
  }

  private addChild(layer: Group, child: Group | Path): void {
    ;(layer as unknown as { add: <T>(g: T) => void }).add(child)
  }

  private resizeTemp(entry: VideoEditEntry, cx: number, cy: number): void {
    if (!entry.tempBox) return
    const W = this.boxW(entry)
    const H = this.boxH(entry)
    const x0 = clamp01(entry.startX / W)
    const y0 = clamp01(entry.startY / H)
    const nx = clamp01(cx / W)
    const ny = clamp01(cy / H)
    const lx = Math.min(x0, nx)
    const ly = Math.min(y0, ny)
    const w = Math.max(Math.abs(nx - x0), VE_MIN_BOX)
    const h = Math.max(Math.abs(ny - y0), VE_MIN_BOX)
    entry.tempBox.x = lx * W
    entry.tempBox.y = ly * H
    entry.tempBox.width = w * W
    entry.tempBox.height = h * H
  }

  private handleBoxDown(entry: VideoEditEntry, e: unknown, kind: 'move' | 'resize'): void {
    const local = this.localPoint(e, entry)
    if (!local) return
    const boxId = this.hitBoxId(e)
    if (!boxId) return
    this.stop(e)
    this.beginDrag(entry)
    entry.dragMode = kind
    entry.activeBoxId = boxId
    entry.startX = local.x
    entry.startY = local.y
  }

  private deleteBox(entry: VideoEditEntry, e: unknown): void {
    const boxId = this.hitBoxId(e)
    if (!boxId) return
    this.stop(e)
    const boxG = entry.boxEls.get(boxId)
    if (boxG && entry.regionLayer) {
      this.removeChild(entry.regionLayer, boxG)
      entry.boxEls.delete(boxId)
      // 回读剩余框写回 store
      this.onPropsChange(entry.nodeId, this.readBoxes(entry))
    }
  }

  private handleToggle(entry: VideoEditEntry, e: unknown): void {
    this.stop(e)
    // 进入/退出编辑模式：由 build 控制绘制层可见性，这里取当前态反转
    const current = entry.drawLayer ? entry.drawLayer.visible === true : false
    this.onToggle(entry.nodeId, !current)
  }

  private handleWindowMove(entry: VideoEditEntry, e: PointerEvent): void {
    if (!entry.dragging || !entry.dragMode) return
    const local = this.localPoint(e, entry)
    if (!local) return
    const W = this.boxW(entry)
    const H = this.boxH(entry)
    if (entry.dragMode === 'draw') {
      this.resizeTemp(entry, local.x, local.y)
      return
    }
    if (entry.dragMode === 'pinmove') {
      const pinId = entry.activePinId
      if (!pinId) return
      const pinG = entry.pinEls.get(pinId)
      if (!pinG) return
      const W = this.pinW(entry)
      const H = this.pinH(entry)
      pinG.x = clamp01(local.x / W) * W
      pinG.y = clamp01(local.y / H) * H
      return
    }
    if (entry.dragMode === 'brushdraw') {
      if (!entry.tempBrushPath) return
      entry.brushPts.push({ x: local.x, y: local.y })
      ;(entry.tempBrushPath as unknown as { path: string }).path = buildBrushPath(entry.brushPts)
      return
    }
    const boxId = entry.activeBoxId
    if (!boxId) return
    const boxG = entry.boxEls.get(boxId)
    if (!boxG) return

    if (entry.dragMode === 'move') {
      // startX/startY 为按下时的像素坐标；box.x/y 亦是像素坐标。
      // 归一化增量 = 当前 vs 起点的归一化值之差。
      const dx = clamp01(local.x / W) - clamp01(entry.startX / W)
      const dy = clamp01(local.y / H) - clamp01(entry.startY / H)
      const w = Math.max((boxG as unknown as { width?: number }).width ?? 0, 1) / W
      const h = Math.max((boxG as unknown as { height?: number }).height ?? 0, 1) / H
      const px = ((boxG as unknown as { x?: number }).x ?? 0) / W
      const py = ((boxG as unknown as { y?: number }).y ?? 0) / H
      boxG.x = clampEdge(px + dx, w) * W
      boxG.y = clampEdge(py + dy, h) * H
    } else if (entry.dragMode === 'resize') {
      const px = ((boxG as unknown as { x?: number }).x ?? 0) / W
      const py = ((boxG as unknown as { y?: number }).y ?? 0) / H
      const w = Math.max(clamp01(local.x / W) - px, VE_MIN_BOX)
      const h = Math.max(clamp01(local.y / H) - py, VE_MIN_BOX)
      boxG.width = w * W
      boxG.height = h * H
    }
  }

  private readBoxes(entry: VideoEditEntry): VideoEditRegionBox[] {
    const W = this.boxW(entry)
    const H = this.boxH(entry)
    const arr: VideoEditRegionBox[] = []
    for (const [id, g] of entry.boxEls) {
      const x = ((g as unknown as { x?: number }).x ?? 0) / W
      const y = ((g as unknown as { y?: number }).y ?? 0) / H
      const w = Math.max((g as unknown as { width?: number }).width ?? 0, 1) / W
      const h = Math.max((g as unknown as { height?: number }).height ?? 0, 1) / H
      arr.push({ id, x: clamp01(x), y: clamp01(y), w: clamp01(w), h: clamp01(h) })
    }
    return arr
  }

  private readPins(entry: VideoEditEntry): VideoEditPin[] {
    const W = this.pinW(entry)
    const H = this.pinH(entry)
    const arr: VideoEditPin[] = []
    for (const [id, g] of entry.pinEls) {
      const x = ((g as unknown as { x?: number }).x ?? 0) / W
      const y = ((g as unknown as { y?: number }).y ?? 0) / H
      arr.push({ id, x: clamp01(x), y: clamp01(y), label: '' })
    }
    return arr
  }

  private readBrushes(entry: VideoEditEntry): VideoEditBrush[] {
    const W = this.brushW(entry)
    const H = this.brushH(entry)
    const arr: VideoEditBrush[] = []
    for (const [id, g] of entry.brushEls) {
      // 从视觉 Group 递归收集描点，并从 Group.data 回读样式（addVideoEditBrushEl 时写入），
      // 避免删除后回写丢失自定义颜色/线宽。
      const pts = this.readBrushPtsFromEl(g, W, H)
      if (pts.length >= 2) {
        const data = (g as unknown as { data?: Record<string, unknown> }).data ?? {}
        arr.push({
          id,
          points: pts,
          color: (data.veBrushColor as string | undefined) ?? this.themeBrushStroke(),
          strokeWidth: typeof data.veBrushWidth === 'number' ? data.veBrushWidth : 3
        })
      }
    }
    return arr
  }

  /** 从 brush Group 收集归一化描点（遍历其内部 Path 的 path 字符串） */
  private readBrushPtsFromEl(g: Group, W: number, H: number): { x: number; y: number }[] {
    const out: { x: number; y: number }[] = []
    const stack: unknown[] = [g]
    while (stack.length) {
      const node = stack.pop()
      if (!node) continue
      const path = (node as { path?: unknown }).path
      if (typeof path === 'string' && path.trim().startsWith('M')) {
        const re = /([ML])\s+([\d.-]+)\s+([\d.-]+)/g
        let m: RegExpExecArray | null
        while ((m = re.exec(path)) !== null) {
          const x = parseFloat(m[2])
          const y = parseFloat(m[3])
          if (!Number.isNaN(x) && !Number.isNaN(y)) out.push({ x: clamp01(x / W), y: clamp01(y / H) })
        }
        break
      }
      const children = (node as { children?: unknown[] }).children
      if (Array.isArray(children)) {
        for (const child of children) stack.push(child)
      }
    }
    return out
  }

  private handleWindowUp(entry: VideoEditEntry): void {
    if (entry.dragMode === 'draw') {
      const W = this.boxW(entry)
      const H = this.boxH(entry)
      if (entry.tempBox) {
        const x = ((entry.tempBox as unknown as { x?: number }).x ?? 0) / W
        const y = ((entry.tempBox as unknown as { y?: number }).y ?? 0) / H
        const w = Math.max((entry.tempBox as unknown as { width?: number }).width ?? 0, 1) / W
        const h = Math.max((entry.tempBox as unknown as { height?: number }).height ?? 0, 1) / H
        const newBox: VideoEditRegionBox = {
          id: this.genId(),
          x: clampEdge(x, clamp01(w)),
          y: clampEdge(y, clamp01(h)),
          w: clamp01(w),
          h: clamp01(h)
        }
        this.onPropsChange(entry.nodeId, [...this.readBoxes(entry), { ...newBox }])
      }
    } else if (entry.dragMode === 'move' || entry.dragMode === 'resize') {
      if (entry.activeBoxId) this.onPropsChange(entry.nodeId, this.readBoxes(entry))
    } else if (entry.dragMode === 'pinmove') {
      if (entry.activePinId) this.onPinsChange(entry.nodeId, this.readPins(entry))
    } else if (entry.dragMode === 'brushdraw') {
      const W = this.brushW(entry)
      const H = this.brushH(entry)
      const pts = entry.brushPts.map(p => ({ x: clamp01(p.x / W), y: clamp01(p.y / H) }))
      // 去掉重复的相邻点
      const dedup: { x: number; y: number }[] = []
      for (const p of pts) {
        const last = dedup[dedup.length - 1]
        if (!last || Math.abs(p.x - last.x) > 0.0001 || Math.abs(p.y - last.y) > 0.0001) dedup.push(p)
      }
      if (dedup.length >= 2) {
        const newBrush: VideoEditBrush = { id: this.genId(), points: dedup, color: this.themeBrushStroke(), strokeWidth: 3 }
        // 用本次记录的描点补一条真正持久化的路线，交给构建层渲染
        this.onBrushesChange(entry.nodeId, [...this.readBrushes(entry), newBrush])
      }
    }
    this.endDrag(entry)
  }

  private genId(): string {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
    return 've_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  }

  /** 按 data[role] 递归查找元素 */
  private findByRole<T>(root: unknown, role: string): T | null {
    const stack: unknown[] = [root]
    while (stack.length) {
      const node = stack.pop()
      if (!node) continue
      const data = (node as { data?: Record<string, unknown> }).data
      // 非布尔 role：值即是命中所属 id（用于 box 元素）
      if (data && data[role] !== undefined) return node as T
      const children = (node as { children?: unknown[] }).children
      if (Array.isArray(children)) {
        for (const child of children) stack.push(child)
      }
    }
    return null
  }
}