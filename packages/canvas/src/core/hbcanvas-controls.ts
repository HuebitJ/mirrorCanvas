/**
 * 画布交互控制
 * 独立于业务数据，只负责把键盘/鼠标交互翻译为视口操作与快捷键命令：
 *  - Ctrl/Cmd + 滚轮：以鼠标为中心缩放画布
 *  - 空格 + 左键拖动：平移画布（临时禁用节点拖拽）
 *  - 快捷键：默认只绑定高频核心动作（撤销/重做/复制/保存/删除），
 *            键位全部来自设置中心（可在设置面板切换方案或自定义），
 *            低频动作（重置视图等）不占键位，改从右键菜单/左下角控件执行
 *  - 初始化时把视口居中到世界原点
 */
import type { CanvasManager } from './hbcanvas-manager'
import { MIRROR_CANVAS_CLIPBOARD_MARKER } from './hbcanvas-manager'
import type { PortInfo } from './hbcanvas-operations'
import { getSettings, eventCombo } from './hbcanvas-settings'

const MIN_SCALE = 0.1
const MAX_SCALE = 4

/**
 * 滚轮平移基础速度（世界单位/格滚轮）。
 * 屏幕平移距离 = 该值 × 当前缩放比例（随缩放成正比）：
 * 放大时每格移动更多屏幕像素、浏览放大内容更快；缩小时每格移动更少、精准控制不飘。
 */
const PAN_BASE_SPEED = 0.5

export class CanvasControls {
  private manager: CanvasManager
  private container: HTMLElement

  /** 空格是否按下（平移模式） */
  private spaceDown = false
  /** 移动工具（手型）是否启用：开启后左键拖动画布任意位置平移（持久平移模式） */
  private panToolActive = false
  /** 是否正在平移 */
  private panning = false
  /** 平移起点：屏幕坐标 + 当时的 leafer 偏移 */
  private panStart = { x: 0, y: 0, leaferX: 0, leaferY: 0 }

  /** 框选：按下时的潜在起点（屏幕坐标 + 是否加选）。null 表示未在空白处按下 */
  private marqueeStart: { clientX: number; clientY: number; additive: boolean } | null = null
  /** 是否已进入框选拖拽（移动超过阈值后置 true） */
  private marqueeing = false
  /** 框选启动阈值（像素），小于此距离视为点击，交给 tap 处理清空选中 */
  private readonly marqueeThreshold = 4

  /** 键盘快捷键是否被上层浮层临时接管（如快捷键速查面板打开时），接管期间不响应画布快捷键 */
  private keyboardSuppressed = false

  /** 连接点拖拽会话 */
  private portDrag: {
    from: PortInfo
    startClientX: number
    startClientY: number
  } | null = null

  /**
   * Alt + 点击的起点（用于重叠节点循环选择）。
   * 按下时不拦截拖拽（Alt + 拖拽仍是「拖拽复制」），抬起时若位移未超阈值才执行循环选中，
   * 因此两种 Alt 交互互不冲突。
   */
  private altClickStart: { clientX: number; clientY: number } | null = null

  // -------------------- 触屏手势（单指平移 / 双指缩放） --------------------
  /** 当前活跃指针（screen 坐标），用于双指缩放 */
  private pointers = new Map<number, { x: number; y: number }>()
  /** 双指缩放会话（null 表示未在缩放） */
  private pinch: {
    dist: number
    midX: number
    midY: number
  } | null = null
  /** 触摸单指平移（空白处拖动·屏幕坐标 + 起始 leafer 偏移） */
  private touchPan: { active: boolean; startX: number; startY: number; leaferX: number; leaferY: number } = {
    active: false,
    startX: 0,
    startY: 0,
    leaferX: 0,
    leaferY: 0
  }

  constructor(manager: CanvasManager, container: HTMLElement) {
    this.manager = manager
    this.container = container
  }

  /** 绑定全部事件并初始居中 */
  bind(): void {
    this.container.addEventListener('wheel', this.handleWheel, { passive: false })
    window.addEventListener('keydown', this.handleKeyDown)
    window.addEventListener('keyup', this.handleKeyUp)
    window.addEventListener('paste', this.handlePaste)
    this.container.addEventListener('pointerdown', this.handlePointerDown)
    window.addEventListener('pointermove', this.handlePointerMove)
    window.addEventListener('pointerup', this.handlePointerUp)
    window.addEventListener('pointerleave', this.handlePointerLeave)
    window.addEventListener('pointercancel', this.handlePointerLeave)
    // 初始视口居中
    this.centerView()
  }

  /** 解绑全部事件 */
  unbind(): void {
    this.container.removeEventListener('wheel', this.handleWheel)
    window.removeEventListener('keydown', this.handleKeyDown)
    window.removeEventListener('keyup', this.handleKeyUp)
    window.removeEventListener('paste', this.handlePaste)
    this.container.removeEventListener('pointerdown', this.handlePointerDown)
    window.removeEventListener('pointermove', this.handlePointerMove)
    window.removeEventListener('pointerup', this.handlePointerUp)
    window.removeEventListener('pointerleave', this.handlePointerLeave)
    window.removeEventListener('pointercancel', this.handlePointerLeave)
  }

  /** 视口居中到世界原点 */
  centerView(): void {
    this.manager.centerView()
  }

  // -------------------- 滚轮缩放 --------------------

  private handleWheel = (e: WheelEvent): void => {
    e.preventDefault()
    // Ctrl/Cmd + 滚轮：以鼠标为中心缩放
    if (e.ctrlKey || e.metaKey) {
      const rect = this.container.getBoundingClientRect()
      const mx = e.clientX - rect.left
      const my = e.clientY - rect.top
      // 向上滚（deltaY<0）放大，向下滚缩小
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
      this.manager.zoomAt(mx, my, factor, MIN_SCALE, MAX_SCALE)
      return
    }

    // 普通滚轮：悬停在可滚动的文本节点上时，滚动节点内容（不移动画布）
    if (!e.shiftKey && this.manager.scrollTextNodeAt(e.clientX, e.clientY, e.deltaY)) return

    // 普通滚轮：上下平移画布；Shift + 滚轮：左右平移画布
    // 平移距离 = deltaY × PAN_BASE_SPEED × scale（随缩放成正比）
    // 放大时浏览内容更快，缩小时微调更精准
    const scale = Math.max(0.1, this.manager.getZoom())
    const dx = e.shiftKey ? e.deltaY * PAN_BASE_SPEED * scale : e.deltaX * PAN_BASE_SPEED * scale
    const dy = e.shiftKey ? 0 : e.deltaY * PAN_BASE_SPEED * scale
    this.manager.panBy(-dx, -dy)
  }

  // -------------------- 快捷键 --------------------

  /** 判断事件来源是否为输入控件（输入框聚焦时不响应画布快捷键/粘贴） */
  private isInputTarget(e: { target: EventTarget | null }): boolean {
    const t = e.target as HTMLElement | null
    if (!t) return false
    const tag = t.tagName
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable
  }

  /** 外部浮层（速查面板等）接管键盘时置位，避免画布快捷键穿透 */
  setKeyboardSuppressed(suppressed: boolean): void {
    this.keyboardSuppressed = suppressed
  }

  /** 处理系统粘贴：剪贴板图像 → 图像节点；画布节点标记/缓冲 → 粘贴节点 */
  private handlePaste = (e: ClipboardEvent): void => {
    if (this.keyboardSuppressed) return
    // 输入框聚焦时交由浏览器默认处理
    if (this.isInputTarget(e)) return
    const data = e.clipboardData
    if (!data) return
    // 1. 画布节点粘贴标记：优先粘贴复制到缓冲的节点
    const text = data.getData('text/plain')
    if (text === MIRROR_CANVAS_CLIPBOARD_MARKER && this.manager.canPaste) {
      e.preventDefault()
      this.manager.pasteNodes()
      return
    }
    // 2. 剪贴板图像（截图等）→ 生成图像节点（已配置上传接口时先上传换取 URL）
    for (const item of Array.from(data.items)) {
      if (item.type.startsWith('image/')) {
        e.preventDefault()
        const file = item.getAsFile()
        if (file) this.manager.pasteImageFromFile(file)
        return
      }
    }
    // 3. 兜底：粘贴画布节点缓冲（标记写入失败时仍可用）
    if (this.manager.canPaste) {
      e.preventDefault()
      this.manager.pasteNodes()
    }
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (this.keyboardSuppressed) return
    if (this.isInputTarget(e)) return
    const ctrl = e.ctrlKey || e.metaKey
    const key = e.key.toLowerCase()
    // 快捷键映射来自设置中心（可在设置面板自定义），组合键串规范化后比对
    const combo = eventCombo(e)
    const sc = getSettings().shortcuts

    // 撤销 / 重做（重做额外保留固定的 Ctrl+Y 兼容）；空串表示未绑定，跳过
    if (sc.undo && combo === sc.undo) {
      e.preventDefault()
      this.manager.undo()
      return
    }
    if ((sc.redo && combo === sc.redo) || (ctrl && key === 'y')) {
      e.preventDefault()
      this.manager.redo()
      return
    }
    // 复制：把选中节点复制到剪贴板缓冲（Ctrl+V 粘贴走 paste 事件）
    if (sc.copy && combo === sc.copy) {
      e.preventDefault()
      this.manager.copyNodes()
      return
    }
    // 保存
    if (sc.save && combo === sc.save) {
      e.preventDefault()
      this.manager.saveLocal('draft')
      return
    }
    // 重置视图：根据内容自动居中并缩放
    if (sc.resetView && combo === sc.resetView) {
      e.preventDefault()
      this.manager.fitToContent()
      return
    }
    // 删除选中节点（支持多选批量删除）；预览模式只读，跳过（Backspace 固定为删除的兼容键）
    if ((combo === sc.deleteNode || e.key === 'Backspace') && !this.manager.previewMode) {
      const ids = this.manager.getActiveNodeIds()
      if (ids.length > 0) {
        e.preventDefault()
        if (ids.length === 1) this.manager.removeNode(ids[0])
        else this.manager.removeNodes(ids)
      }
      return
    }
    // Esc 取消框选 / 清空选中
    if (e.key === 'Escape') {
      this.manager.cancelMarquee()
      this.manager.clearSelection()
      return
    }
    // 空格进入平移模式
    if (e.code === 'Space' && !this.spaceDown) {
      e.preventDefault()
      this.enterPanMode()
    }
  }

  private handleKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Space') {
      this.exitPanMode()
    }
  }

  // -------------------- 空格平移 --------------------

  private enterPanMode(): void {
    this.spaceDown = true
    this.applyPanCursor('grab')
    // 平移模式下抑制端子/剪刀/吸附线/弧形菜单等悬停检测
    this.manager.setHoverDetectionsSuppressed(true)
  }

  private exitPanMode(): void {
    this.spaceDown = false
    this.panning = false
    // 移动工具开启时保持持久平移态（节点不可拖拽 + grab 光标），仅空格临时模式退出才还原
    if (!this.panToolActive) {
      this.applyNormalCursor()
      this.manager.setHoverDetectionsSuppressed(false)
    }
  }

  /** 应用平移光标（临时禁用节点拖拽，节点与画布均显示手型） */
  private applyPanCursor(cursor: 'grab' | 'grabbing'): void {
    this.manager.setNodesDraggable(false)
    this.manager.setAllNodesCursor(cursor)
    this.container.style.cursor = cursor
    // 用 class 以 !important 固定画布 view 光标，压过 leafer 对命中子元素 hover 写入的 cursor
    this.container.classList.toggle('mc-canvas-pan', true)
    this.container.classList.toggle('mc-canvas-panning', cursor === 'grabbing')
  }

  /** 恢复默认交互（节点可拖拽 + 默认光标） */
  private applyNormalCursor(): void {
    this.manager.setNodesDraggable(true)
    this.manager.setAllNodesCursor('default')
    this.container.style.cursor = ''
    this.container.classList.remove('mc-canvas-pan', 'mc-canvas-panning')
  }

  /**
   * 多选组合端口悬停光标：组合端子位于不可命中的 overlay 层，Leafer 无法为其设置
   * cursor，故在此手动把画布容器光标切换为 crosshair，与普通节点端子悬停效果一致。
   * 移出端子（或画布空处）时恢复默认，保证拖线过程与单选端子拖拽保持一致。
   */
  private updateMultiPortHoverCursor(clientX: number, clientY: number): void {
    // 平移模式下不干预手型光标
    if (this.spaceDown || this.panToolActive) return
    const p = this.manager.operations.clientToWorld(clientX, clientY)
    const over = p ? this.manager.operations.multiPortAt(p.x, p.y) : null
    if (over) {
      this.container.style.cursor = 'crosshair'
    } else if (this.container.style.cursor === 'crosshair') {
      this.container.style.cursor = ''
    }
  }

  /**
   * 移动工具（手型）：开启后左键拖动画布任意位置即可平移画布（持久平移模式），
   * 节点不响应拖拽；关闭后恢复节点拖拽与默认光标。
   */
  setPanTool(active: boolean): void {
    if (this.panToolActive === active) return
    this.panToolActive = active
    if (active) {
      this.spaceDown = false
      this.panning = false
      this.applyPanCursor('grab')
      this.manager.setHoverDetectionsSuppressed(true)
    } else {
      this.panning = false
      this.applyNormalCursor()
      this.manager.setHoverDetectionsSuppressed(false)
    }
  }

  private handlePointerDown = (e: PointerEvent): void => {
    // 记录指针，用于双指缩放手势
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    // 第二个触点落下：进入双指缩放，取消既有的单指平移/框选/连线拖拽
    if (this.pointers.size >= 2) {
      this.beginPinch()
      this.panning = false
      this.touchPan.active = false
      this.marqueeStart = null
      this.marqueeing = false
      if (this.portDrag) {
        this.manager.endPortDrag(e.clientX, e.clientY)
        this.portDrag = null
      }
      return
    }

    if (e.button !== 0 && e.pointerType !== 'touch') return // 鼠标仅左键
    // 空格临时平移 / 移动工具持久平移 优先
    if (this.spaceDown || this.panToolActive) {
      this.panning = true
      const vp = this.manager.getViewport()
      this.panStart = { x: e.clientX, y: e.clientY, leaferX: vp.x, leaferY: vp.y }
      this.applyPanCursor('grabbing')
      e.preventDefault()
      return
    }

    // 先根据当前鼠标位置更新一次连接点状态，确保点击时连接点已出现
    this.manager.updatePortHoverState(e.clientX, e.clientY)

    // 优先检测是否点在连接点上：左右两侧端子均可拖出连线
    const port = this.manager.portAtClient(e.clientX, e.clientY)
    if (port) {
      this.portDrag = {
        from: port,
        startClientX: e.clientX,
        startClientY: e.clientY
      }
      this.manager.beginPortDrag(port)
      e.preventDefault()
      return
    }

    // 点在节点上则不启动平移/框选（交给节点自身的 tap/drag）
    const onNode = this.manager.nodeAtClient(e.clientX, e.clientY) !== null
    if (onNode) {
      // Alt + 点击：重叠节点循环选择（按下不拦截拖拽，抬起时按位移阈值判定是否算点击）
      this.altClickStart = e.altKey ? { clientX: e.clientX, clientY: e.clientY } : null
      return
    }
    // 触摸空白处：单指拖动平移画布（而非桌面端的框选）
    if (e.pointerType === 'touch') {
      const vp = this.manager.getViewport()
      this.touchPan = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        leaferX: vp.x,
        leaferY: vp.y
      }
      return
    }
    // 桌面端空白处按下：记录潜在框选起点，shift/ctrl 为加选模式
    this.marqueeStart = {
      clientX: e.clientX,
      clientY: e.clientY,
      additive: e.shiftKey || e.ctrlKey || e.metaKey
    }
  }

  private handlePointerMove = (e: PointerEvent): void => {
    // 更新指针（双指缩放用）
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    // 双指缩放
    if (this.pinch) {
      this.updatePinch()
      return
    }
    // 触摸单指平移
    if (this.touchPan.active) {
      const dx = e.clientX - this.touchPan.startX
      const dy = e.clientY - this.touchPan.startY
      this.manager.panTo(this.touchPan.leaferX + dx, this.touchPan.leaferY + dy)
      return
    }

    // 连接点拖拽中
    if (this.portDrag) {
      this.manager.updatePortDrag(e.clientX, e.clientY)
      // 多选端子拖拽：移出端子后恢复默认光标，与单选端子拖拽一致
      this.updateMultiPortHoverCursor(e.clientX, e.clientY)
      return
    }

    // 平移中
    if (this.panning) {
      const dx = e.clientX - this.panStart.x
      const dy = e.clientY - this.panStart.y
      this.manager.panTo(this.panStart.leaferX + dx, this.panStart.leaferY + dy)
      return
    }

    // 根据鼠标位置动态更新所有节点的连接点与感应区
    this.manager.updatePortHoverState(e.clientX, e.clientY)
    // 多选组合端口悬停：显示 crosshair（与普通节点端子一致）
    this.updateMultiPortHoverCursor(e.clientX, e.clientY)

    // 框选中
    if (!this.marqueeStart) return
    const dx = e.clientX - this.marqueeStart.clientX
    const dy = e.clientY - this.marqueeStart.clientY
    if (!this.marqueeing) {
      if (Math.hypot(dx, dy) <= this.marqueeThreshold) return
      // 超过阈值才真正启动框选（避免误触；未启动时是普通点击，由 pointerup 清空选中）
      this.marqueeing = true
      this.manager.beginMarquee(
        this.marqueeStart.clientX,
        this.marqueeStart.clientY,
        this.marqueeStart.additive
      )
    }
    this.manager.updateMarquee(e.clientX, e.clientY)
  }

  /** 客户端坐标 → 画布容器内局部坐标（zoomAt 需要容器相对坐标） */
  private toContainerLocal(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.container.getBoundingClientRect()
    return { x: clientX - rect.left, y: clientY - rect.top }
  }

  /** 双指缩放开始：记录两指初始距离与中点 */
  private beginPinch(): void {
    const arr = Array.from(this.pointers.values())
    if (arr.length < 2) return
    const [a, b] = arr
    this.pinch = {
      dist: Math.hypot(a.x - b.x, a.y - b.y),
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2
    }
  }

  /** 双指缩放进行中：按两指距离变化比例缩放，并始终以当前中点锚定缩放中心 */
  private updatePinch(): void {
    const arr = Array.from(this.pointers.values())
    if (!this.pinch || arr.length < 2) {
      this.pinch = null
      return
    }
    const [a, b] = arr
    const dist = Math.hypot(a.x - b.x, a.y - b.y)
    const midX = (a.x + b.x) / 2
    const midY = (a.y + b.y) / 2
    if (this.pinch.dist > 0 && dist > 0) {
      const factor = dist / this.pinch.dist
      const local = this.toContainerLocal(midX, midY)
      this.manager.zoomAt(local.x, local.y, factor, MIN_SCALE, MAX_SCALE)
    }
    this.pinch = { dist, midX, midY }
  }

  private handlePointerUp = (e: PointerEvent): void => {
    // Alt + 点击（未拖动）：在重叠节点间循环选择（Leafer 的 tap 已先选中视觉最上层节点，
    // 这里再切到下一层，连续 Alt + 点击可逐层遍历）
    const altStart = this.altClickStart
    this.altClickStart = null
    if (
      altStart &&
      Math.abs(e.clientX - altStart.clientX) <= 4 &&
      Math.abs(e.clientY - altStart.clientY) <= 4 &&
      this.manager.cycleSelectionAtClient(e.clientX, e.clientY)
    ) {
      return
    }
    // 清理指针与触屏手势状态（双指中任意一指抬起即结束缩放）
    this.pointers.delete(e.pointerId)
    if (this.pointers.size < 2) this.pinch = null
    this.touchPan.active = false

    if (this.portDrag) {
      this.manager.endPortDrag(e.clientX, e.clientY)
      this.portDrag = null
      return
    }
    if (this.panning) {
      this.panning = false
      // 平移结束：仍处于平移态（空格按住或移动工具开启）则恢复 grab，否则恢复 default
      if (this.spaceDown || this.panToolActive) {
        this.applyPanCursor('grab')
      } else {
        this.applyNormalCursor()
      }
      return
    }
    if (this.marqueeing) {
      this.manager.endMarquee()
      this.marqueeing = false
    } else if (this.marqueeStart) {
      // 空白处按下但未拖动（未超过框选阈值）→ 视为点击空白，
      // 取消所有选中（单选 + 多选）。marqueeStart 仅在按下时未命中节点才设置，
      // 故此处可安全判定为空白点击。additive 模式下保留选中以便继续加选。
      if (!this.marqueeStart.additive) {
        this.manager.clearSelection()
      }
    }
    this.marqueeStart = null
  }

  private handlePointerLeave = (): void => {
    // 鼠标离开画布窗口：清空连接点 hover 状态，并复位触屏手势/指针状态
    this.manager.clearPortHoverState()
    this.pinch = null
    this.touchPan.active = false
    this.altClickStart = null
    this.pointers.clear()
  }

  /** 外部通知触控交互触发（如浏览器手势介入）时复位手势状态 */
  resetGestures(): void {
    this.pinch = null
    this.touchPan.active = false
    this.pointers.clear()
  }
}
