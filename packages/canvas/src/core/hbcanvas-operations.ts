/**
 * 画布基础操作层
 * 仅负责 Leafer 视图的增删改查与视口控制，不持有业务数据模型。
 * 数据源（state）由 CanvasManager 维护，本层负责把数据"画"出来。
 *
 * 职责边界：
 *  - 节点/连线的渲染、移除、移动、刷新
 *  - 视口缩放/平移/重置/自适应
 *  - 网格背景维护（clear 时保留背景）
 *  - 通过回调把交互事件（拖拽、点击）抛给上层
 */
import { App, Leafer, Group, Rect, Path, Text, Ellipse } from 'leafer-ui'
import type { CanvasNodeData, CanvasEdgeData, CanvasState, CanvasThemeColors } from './hbcanvas-types'
import { buildNode, PORT_ROLE_KEY, PortRole, PORT_RADIUS, PORT_SIZE, PORT_OFFSET, PORT_HIT_SIZE, NODE_HANDLE_SIZE, TITLE_OFFSET_Y, ACTION_BTN_ROLE_KEY, STORYBOARD_STAGE_ROLE_KEY, STORYBOARD_EXPAND_ROLE_KEY, STORYBOARD_TAB_ROLE_KEY, SCRIPT_ROW_ACTION_ROLE_KEY, SCRIPT_CELL_ROLE_KEY, scriptRowLocalY, scriptCellAt, SCRIPT_COLUMNS, SCRIPT_HEADER_H, SCRIPT_ROW_H, SCRIPT_IMAGE_COLUMNS, SCRIPT_TABLE_PAD, VIDEO_FUSION_SEQ_ROLE_KEY, VF_SEQ_HEADER_H, videoFusionPlayerHeight, VF_THUMB_PAD, VF_THUMB_OFFSET, VF_THUMB_W, VF_THUMB_H, VF_THUMB_GAP, VF_SUBMIT_W, VF_SUBMIT_H, VIDEO_FUSION_EXPORT_ROLE_KEY, VF_EXPORT_W, VF_EXPORT_H, VF_BTN_GAP, GEN_HISTORY_ROLE_KEY, GEN_HISTORY_HIT_KEY, GEN_HISTORY_BTN_ROLE_KEY, NODE_RESIZE_HANDLE_ROLE, MEDIA_ROLE_KEY, ASSET_GRID_HIT_KEY } from './hbcanvas-node-definitions'
import { isGifNodePaused, setGifNodePaused } from './hbcanvas-gif-player'

interface Point {
  x: number
  y: number
}

/** 对齐辅助线 */
export interface GuideLine {
  x1: number
  y1: number
  x2: number
  y2: number
}

/** 节点点击时的修饰键状态（用于多选：ctrl/cmd 切换、shift 追加） */
export interface NodeClickModifiers {
  shift: boolean
  ctrl: boolean
}

/** 连接点信息 */
export interface PortInfo {
  nodeId: string
  side: 'left' | 'right'
  role: 'input' | 'output'
  x: number
  y: number
  /** 多选组合端口：来自多选框右侧的虚拟输出端子（非真实节点），用于"多对一"批量连线 */
  multi?: boolean
  /** 脚本节点行端子：标识源出行（连线 fromPort 引用） */
  rowId?: string
}

/** 多选组合端口的虚拟节点 id（不指向任何真实节点，仅用于区分拖拽来源） */
export const MULTI_PORT_NODE_ID = '__multi_selection_port__'

/**
 * 生成 圆弧 path：以 (cx, cy) 为圆心、r 为半径、从 startAngle 起顺时针扫 sweepAngle 弧度。
 * 每帧重写 path 坐标即可让圆弧绕圆心旋转（Leafer 对 Path 的 rotation 属性不可靠）。
 * 默认 sweep=1.5π（270°）。
 */
function buildArcPath(cx: number, cy: number, r: number, startAngle: number, sweep = Math.PI * 1.5): string {
  const sx = cx + r * Math.cos(startAngle)
  const sy = cy + r * Math.sin(startAngle)
  const ex = cx + r * Math.cos(startAngle + sweep)
  const ey = cy + r * Math.sin(startAngle + sweep)
  // largeArc = 1 当 sweep > π 时
  const largeArc = sweep > Math.PI ? 1 : 0
  return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${ex.toFixed(2)} ${ey.toFixed(2)}`
}

/**
 * 根据起止点构造水平走向的三次贝塞尔曲线路径字符串。
 * 控制点水平外推，使曲线在节点左右两侧平滑出入。
 */
function buildBezierPath(from: Point, to: Point): string {
  const dx = to.x - from.x
  // 水平控制点偏移：距离的 1/2，最小 40，保证曲线平滑
  const offset = Math.max(40, Math.abs(dx) / 2)
  // 方向感知：控制点沿 from→to 方向外推，左侧拖出时曲线向左凸（镜像于右侧）
  const sign = dx >= 0 ? 1 : -1
  const c1x = from.x + sign * offset
  const c1y = from.y
  const c2x = to.x - sign * offset
  const c2y = to.y
  return `M ${from.x} ${from.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${to.x} ${to.y}`
}

/** 三次贝塞尔曲线 t=0.5 处中点（剪刀图标的落点） */
function bezierMid(from: Point, to: Point): Point {
  const dx = to.x - from.x
  const offset = Math.max(40, Math.abs(dx) / 2)
  const sign = dx >= 0 ? 1 : -1
  const c1 = { x: from.x + sign * offset, y: from.y }
  const c2 = { x: to.x - sign * offset, y: to.y }
  return {
    x: 0.125 * from.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * to.x,
    y: 0.125 * from.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * to.y
  }
}

/** 点到线段的最短距离 */
function distToSegment(p: Point, a: Point, b: Point): number {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const len2 = abx * abx + aby * aby
  let t = len2 === 0 ? 0 : ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2
  t = Math.max(0, Math.min(1, t))
  const cx = a.x + t * abx
  const cy = a.y + t * aby
  const ddx = p.x - cx
  const ddy = p.y - cy
  return Math.sqrt(ddx * ddx + ddy * ddy)
}

/** 求指针点到连线的最近点（采样三次贝塞尔曲线逐段求最短距离） */
function closestPointOnBezier(p: Point, from: Point, to: Point): { x: number; y: number; dist: number } {
  const dx = to.x - from.x
  const offset = Math.max(40, Math.abs(dx) / 2)
  const sign = dx >= 0 ? 1 : -1
  const c1 = { x: from.x + sign * offset, y: from.y }
  const c2 = { x: to.x - sign * offset, y: to.y }
  let prev = { x: from.x, y: from.y }
  let best = { x: from.x, y: from.y, dist: Infinity }
  const N = 32
  for (let i = 1; i <= N; i++) {
    const t = i / N
    const it = 1 - t
    const x = it * it * it * from.x + 3 * it * it * t * c1.x + 3 * it * t * t * c2.x + t * t * t * to.x
    const y = it * it * it * from.y + 3 * it * it * t * c1.y + 3 * it * t * t * c2.y + t * t * t * to.y
    const cur = { x, y }
    const d = distToSegment(p, prev, cur)
    if (d < best.dist) best = { x, y, dist: d }
    prev = cur
  }
  return best
}

/**
 * 指针是否落在节点四角缩放热区（与 buildNodeResizeHandles 的 NODE_HANDLE_SIZE 一致，含少量余量）。
 * 缩放热区位于卡片四角，与左右端子感应带（垂直覆盖整卡高度）在角落处重叠；
 * 命中四角时须优先让位给缩放，否则按住右下角缩放会被右侧端子抢走，误拖出连接线。
 */
function isOnNodeResizeCorner(
  bounds: { x: number; y: number; width: number; height: number },
  worldX: number,
  worldY: number
): boolean {
  const half = NODE_HANDLE_SIZE / 2 + 2
  const nearY =
    Math.abs(worldY - bounds.y) <= half || Math.abs(worldY - (bounds.y + bounds.height)) <= half
  if (!nearY) return false
  return (
    Math.abs(worldX - bounds.x) <= half ||
    Math.abs(worldX - (bounds.x + bounds.width)) <= half
  )
}

/** 剪刀图标（Material content_cut，24x24） */
const SCISSOR_PATH =
  'M9.64 7.64c.23-.5.36-1.05.36-1.64 0-2.21-1.79-4-4-4S2 3.79 2 6s1.79 4 4 4c.59 0 1.14-.13 1.64-.36L10 12l-2.36 2.36C7.14 14.13 6.59 14 6 14c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4c0-.59-.13-1.14-.36-1.64L12 14l7 7h3v-1L9.64 7.64zM6 8c-1.1 0-2-.89-2-2s.9-2 2-2 2 .89 2 2-.9 2-2 2zm0 12c-1.1 0-2-.89-2-2s.9-2 2-2 2 .89 2 2-.9 2-2 2zm6-7.5c-.28 0-.5-.22-.5-.5s.22-.5.5-.5.5.22.5.5-.22.5-.5.5zM19 3l-6 6 2 2 7-7V3z'

/** 剪刀图标的尺寸（含底板） */
const SCISSOR_SIZE = 3

/**
 * 画布文本字体栈。
 * ⚠️ 不要用 'inherit'：canvas 的 ctx.font 会把 `12px inherit` 视为非法值并忽略，
 * 导致 Leafer 的宽度测量与实际绘制字体不一致（测量偏窄、绘制偏宽），
 * 居中文本因此整体向右偏移（文字越居中越明显）。
 */
const CANVAS_FONT_FAMILY =
  'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", "Segoe UI", Arial, sans-serif'

export interface OperationsConfig {
  getLeafer: () => Leafer | null
  getApp: () => App | null
  getColors: () => CanvasThemeColors
  /** 画布容器元素（用于按实际尺寸自适应，容器变化时可正确重设画布大小） */
  getContainer?: () => HTMLElement | null
  /** 节点拖拽开始（用于上层记录组拖拽起点） */
  onNodeDragStart?: (id: string, altKey: boolean) => void
  /** 节点拖拽中（用于上层同步其他选中节点 / 刷新连线） */
  onNodeDrag?: (id: string, x: number, y: number) => void
  /** 节点拖拽结束（用于上层记录历史 & 更新 state） */
  onNodeDragEnd?: (id: string, x: number, y: number) => void
  /** 多选框拖拽开始（多选整体平移：传入当前多选框包围的节点 id） */
  onMultiBoxDragStart?: (ids: string[]) => void
  /** 多选框拖拽中（dx/dy 为相对起点的位移） */
  onMultiBoxDrag?: (dx: number, dy: number) => void
  /** 多选框拖拽结束（dx/dy 为相对起点的最终位移） */
  onMultiBoxDragEnd?: (dx: number, dy: number) => void
  /** 节点点击（含修饰键，用于单选/多选切换） */
  onNodeClick?: (id: string, modifiers: NodeClickModifiers) => void
  /**
   * 悬停节点变化（指针下最上层卡片的节点 id，离开画布/空白处为 null）。
   * 用于 3D 模型节点「悬停若干秒后在卡片内展开 3D 视口」等场景。
   */
  onNodeHoverChange?: (id: string | null) => void
  /** 节点双击（用于打开编辑） */
  onNodeDoubleTap?: (id: string) => void
  /** 节点标题双击（用于直接重命名） */
  onNodeTitleDoubleTap?: (id: string) => void
  /** 节点操作按钮点击（上传/更换：节点内嵌的文字按钮） */
  onNodeActionTap?: (id: string, action: 'upload' | 'change') => void
  /** 资产节点（角色/场景/道具）：点击变体网格中的某张图 → 选中（供下游节点作为参考） */
  onAssetVariantTap?: (id: string, variantId: string) => void
  /** 资产节点：点中变体图右上角「参考图」勾选框（切换该视图是否作为下游参考图） */
  onAssetRefToggle?: (id: string, variantId: string) => void
  /** 生成历史扇面点击（文本/图像/视频/音频节点卡片左上角扇面，用于打开平铺展开面板） */
  onGenHistoryOpen?: (id: string) => void
  /** 故事板环节点击（就地编辑：命中环节行，传入环节 key） */
  onNodeStoryboardStageTap?: (id: string, stageKey: string) => void
  /** 故事板详情（B 模式）环节 tab 点击：切换当前详情 tab */
  onNodeStoryboardTabTap?: (id: string, stageKey: string) => void
  /** 故事板「详情」按钮点击（放大打开详情面板） */
  onNodeStoryboardExpand?: (id: string) => void
  /** 节点渲染完成（用于上层挂载媒体 UI 等副作用） */
  onNodeRendered?: (id: string, group: Group, data: CanvasNodeData) => void
  /** 节点被移除（用于上层卸载媒体 UI 等副作用） */
  onNodeRemoved?: (id: string) => void
  /** 画布空白处点击（用于取消选中） */
  onBackgroundTap?: () => void
  /** 连接点 hover 开始（鼠标进入连接点感应区） */
  onPortHover?: (port: PortInfo | null) => void
  /** 端子 hover 状态变化（用于弧形快捷菜单联动；info 为当前鼠标命中的端子，null 表示离开所有端子） */
  onHoveredPortChange?: (
    info: { nodeId: string; side: 'left' | 'right'; worldX: number; worldY: number; clientX: number; clientY: number } | null
  ) => void
  /** 从连接点拖拽开始 */
  onPortDragStart?: (port: PortInfo) => void
  /** 从连接点拖拽中（目标连接点可能为 null） */
  onPortDragMove?: (from: PortInfo, to: PortInfo | null) => void
  /** 从连接点拖拽结束 */
  onPortDragEnd?: (from: PortInfo, to: PortInfo | null) => void
  /** 点击连线上的剪刀图标（用于断开连接） */
  onEdgeCut?: (edgeId: string) => void
  /** 脚本节点单元格双击（进入单元格编辑，传入行 id 与列 key） */
  onScriptCellDoubleTap?: (id: string, rowId: string, col: string) => void
  /** 脚本节点行操作点击（action：delete 删行 / add 添加行） */
  onScriptRowAction?: (id: string, action: 'delete' | 'add', rowId?: string) => void
  /** 脚本节点媒体列（角色/场景/道具）单元格 hover 变化（null 表示离开；client 锚点为单元格底缘中点） */
  onScriptCellHoverChange?: (
    info: { nodeId: string; rowId: string; col: string; clientX: number; clientY: number } | null
  ) => void
  /** 视频融合节点序列项点击（命中 item，传入视频源 nodeId，用于选中并切换播放） */
  onVideoFusionSeqTap?: (nodeId: string, videoId: string) => void
  /** 视频融合节点序列拖拽排序完成（orderedIds 为排序后的视频源 nodeId 顺序） */
  onVideoFusionSeqReorder?: (nodeId: string, orderedIds: string[]) => void
  /** 视频融合节点「融合」按钮点击（提交按序列顺序的融合） */
  onVideoFusionSubmit?: (nodeId: string) => void
  /** 视频融合节点「导出」按钮点击（导出当前融合结果） */
  onVideoFusionExport?: (nodeId: string) => void
}

type AnchorSide = 'left' | 'right' | 'top' | 'bottom'

export class CanvasOperations {
  private config: OperationsConfig
  private nodeMap = new Map<string, Group>()
  private lineMap = new Map<string, Path>()
  private lineLabelMap = new Map<string, Text>()
  private edgeDataMap = new Map<string, CanvasEdgeData>()
  /** 连线透明感应区（加宽命中路径，hover 时显示剪刀） */
  private edgeHitMap = new Map<string, Path>()
  /** 连线剪刀图标（hover 时显示，点击断开连接） */
  private edgeScissorsMap = new Map<string, Group>()
  private hoverEdgeId: string | null = null

  /** 预览模式（由 CanvasManager.setPreviewMode 同步）：节点不可拖拽、不渲染连接点/感应区 */
  previewMode = false

  /** 顶层遮罩层：承载框选矩形与多选框，始终位于节点之上、hittable:false 不拦截交互 */
  private overlayGroup: Group | null = null
  /** 框选过程中的选框 */
  private marqueeRect: Rect | null = null
  /** 多选时围绕所有选中节点的外框 */
  private selectionBoxRect: Rect | null = null
  /** 重叠节点 hover 预高亮：指针下有多个节点时描边高亮即将被命中的最上层卡片 */
  private hoverHighlightRect: Rect | null = null
  /** 多选框拖拽中的起点位置（相对坐标），用于计算整体平移位移 */
  private multiBoxDragStart: { x: number; y: number } | null = null
  /** 当前由多选框包围选中的节点 id（用于拖拽虚线框整体平移） */
  private multiSelectIds: Set<string> = new Set()
  /** 多选组合端口：多选框右侧的虚拟输出端子（视觉元素，置于 overlay 层） */
  private multiPortGroup: Group | null = null
  /** 多选组合端口的世界坐标中心点（供几何命中检测） */
  private multiPortCenter: { x: number; y: number } | null = null
  /** 当前 hover/选中节点上显示的连接点 */
  private visiblePortNodeId: string | null = null
  /** 上一次上报的悬停节点（避免 pointermove 高频重复回调宿主） */
  private hoveredNodeId: string | null = null
  /** 当前鼠标命中的端子（含世界/客户端锚点）；用于弧形快捷菜单联动 */
  private hoveredPortInfo: {
    nodeId: string
    side: 'left' | 'right'
    rowId?: string
    worldX: number
    worldY: number
    clientX: number
    clientY: number
  } | null = null
  /** 上次上报给外部的端子 hover 状态（变化检测，避免每次 pointermove 重复触发） */
  private reportedHoveredPortKey: string = ''
  /** 上次上报的脚本媒体列单元格 hover（变化检测） */
  private reportedScriptCellHoverKey: string = ''
  /** 平移/缩放时临时抑制悬停检测（端子/剪刀/吸附线/弧形菜单），true 时检测函数直接短路 */
  private hoverSuppressed = false
  /** HTML 编辑覆盖层（故事板详情等）激活期间屏蔽端子/剪刀穿透检测 */
  private overlayHoverMask = false
  /** 节点入场动画：nodeId -> 正在运行的 requestAnimationFrame id（移除节点时取消） */
  private nodeEnterAnimMap = new Map<string, number>()
  /** 拖线时目标节点"被连接预览"高亮框：nodeId -> { 高亮 Rect, rafId, 动画前的 group 位置 } */
  private connectPreviewMap = new Map<string, { rect: Rect; rafId: number; baseX: number; baseY: number }>()
  /** 吸附命中动画：nodeId -> { 扩散圆环, rafId }（节点刚吸附到对齐位置时扩散一个圆环提示） */
  private snapPulseMap = new Map<string, { ring: Path; rafId: number }>()
  /** 拖拽连线时的临时路径 */
  private tempEdgePath: Path | null = null
  /** 当前拖拽源连接点（保持源端子可见） */
  private draggingSourcePort: PortInfo | null = null
  /** 对齐辅助线 Group，始终位于 overlay 层 */
  private snapGuideGroup: Group | null = null
  /** 网格线背景元素（供网格线显示开关控制显隐与主题重绘） */
  private backgroundEl: Rect | null = null
  /** 网格线是否显示（初值与后续变更均由 manager 按设置中心注入） */
  private gridVisible = true
  /** 多选模式：为 true 时选中节点不显示连接点（避免视觉杂乱） */
  private multiSelectMode = false
  /** 选中连线的流动动画：edgeId -> 叠加虚线 Path 与 RAF id */
  private lineFlowMap = new Map<string, { dash: Path; rafId: number; from: Point; to: Point; offset: number }>()
  /** 视频融合节点序列拖拽排序进行中的状态（null 表示未在拖拽） */
  private vfSeqDrag: {
    nodeId: string
    group: Group
    orderIds: string[]
    shells: (Group | null)[]
    draggingId: string
    targetIndex: number
    onMove: (e: PointerEvent) => void
    onUp: () => void
  } | null = null

  constructor(config: OperationsConfig) {
    this.config = config
  }

  setConfig(config: Partial<OperationsConfig>) {
    this.config = { ...this.config, ...config }
  }

  // -------------------- 背景 --------------------

  /** 创建网格线背景（仅创建一次，clear 时保留）。画布世界范围 10 万 x 10 万，原点居中。 */
  initBackground() {
    const leafer = this.config.getLeafer()
    if (!leafer) return

    const size = 100000
    const bg = new Rect({
      x: -size / 2,
      y: -size / 2,
      width: size,
      height: size,
      fill: this.buildGridFill(),
      hittable: false,
      data: { isBackground: true }
    })
    // 网格线显隐由缩放控件上的网格开关控制（默认显示）
    bg.visible = this.gridVisible
    this.backgroundEl = bg

    leafer.add(bg)
  }

  /**
   * 网格点填充：24px 点状网格。SVG data URL 无法引用 CSS 变量，
   * 故颜色在生成时从主题色内联进去（主题切换时经 refreshBackground 重新生成）。
   */
  private buildGridFill(): { type: 'image'; url: string; mode: 'repeat' } {
    const color = this.config.getColors().gridLine || 'rgba(255,255,255,0.07)'
    const svg =
      "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'>" +
      `<circle cx='1.5' cy='1.5' r='1.5' fill='${color}'/>` +
      '</svg>'
    return { type: 'image', url: 'data:image/svg+xml;base64,' + btoa(svg), mode: 'repeat' }
  }

  /** 网格线显示/隐藏开关 */
  setGridVisible(visible: boolean) {
    this.gridVisible = visible
    if (this.backgroundEl) this.backgroundEl.visible = visible
  }

  /**
   * 创建顶层遮罩层（仅一次，clear 时保留）。承载框选矩形与多选框，
   * 始终保持在节点之上。hittable:false + hitBox:false，不拦截任何交互。
   */
  initOverlay() {
    const leafer = this.config.getLeafer()
    if (!leafer || this.overlayGroup) return
    this.overlayGroup = new Group({
      hittable: false,
      hitBox: false,
      data: { isOverlay: true }
    } as any)
    leafer.add(this.overlayGroup)
    // 初始化对齐辅助线容器
    this.snapGuideGroup = new Group({
      hittable: false,
      hitBox: false,
      data: { isSnapGuides: true }
    } as any)
    this.overlayGroup.add(this.snapGuideGroup)
  }

  /** 将遮罩层移到最上层（节点增删后调用，保证框选/多选框不被节点遮挡） */
  private bringOverlayToFront(): void {
    const leafer = this.config.getLeafer()
    if (!leafer || !this.overlayGroup) return
    try {
      const children = (leafer as unknown as { children?: unknown[] }).children || []
      // 用 addAt 置顶而非 remove+add：remove+add 交替会让 children 与 parent
      // 指针失同步残留幽灵条目，addAt 单次调用内部完成移除+插入更安全
      ;(leafer as unknown as { addAt: (child: unknown, index: number) => void }).addAt(
        this.overlayGroup,
        children.length
      )
    } catch {
      // ignore
    }
  }

  /**
   * 将节点移到渲染堆栈顶部（overlay 之下），使选中节点显示在其他节点之上。
   * 通过 addAt 追加到末尾（不再 remove+add，避免 children/parent 失同步产生幽灵节点），
   * 再调 bringOverlayToFront 保证 overlay 仍在最上。
   * 用于选中时自动置顶，便于用户聚焦操作当前选中节点。
   * 分组节点除外：分组作为容器衬底必须始终位于内部节点之下，置顶会遮挡内部素材。
   */
  bringNodeToFront(id: string): void {
    const leafer = this.config.getLeafer()
    const group = this.nodeMap.get(id)
    if (!leafer || !group) return
    if ((group.data as { kind?: string } | undefined)?.kind === 'group') return
    try {
      const children = (leafer as unknown as { children?: unknown[] }).children || []
      ;(leafer as unknown as { addAt: (child: unknown, index: number) => void }).addAt(
        group,
        children.length
      )
      this.bringOverlayToFront()
    } catch {
      // ignore
    }
  }

  /** 批量置顶多个节点（按入参顺序追加，后面的在上） */
  bringNodesToFront(ids: string[]): void {
    for (const id of ids) this.bringNodeToFront(id)
  }

  /** 主题变化时按新的主题色重绘网格线背景 */
  refreshBackground() {
    if (!this.backgroundEl) return
    this.backgroundEl.fill = this.buildGridFill() as any
  }

  /** 绑定画布层级的点击，用于区分空白与节点 */
  bindCanvasEvents() {
    const leafer = this.config.getLeafer()
    if (!leafer) return
    // 监听 tree 顶层 tap，target 为自身（即背景）时即为空白点击
    leafer.on('tap', (e: any) => {
      // 剪刀图标点击已由剪刀自身处理并停止冒泡；此处兜底忽略
      const t = e?.target
      if (t && (t as { data?: Record<string, unknown> }).data?.isEdgeScissors) return
      // leafer 自身（背景）或非节点对象时认为点击空白
      const target = e?.target
      if (!target) return
      const isBackground =
        target === leafer ||
        (target as { data?: Record<string, unknown> }).data?.isBackground === true ||
        (target as { data?: Record<string, unknown> }).data?.isOverlay === true
      if (isBackground) {
        this.config.onBackgroundTap?.()
      }
    })
    // 连线 hover 检测：显示剪刀图标（手动采样曲线命中，避免 Leafer hover 事件不可靠）。
    // 挂 window 原生 pointermove（与 CanvasControls 的 port hover 同路径，已验证可靠）：
    //  - Leafer 的 pointer.move 在命中路径为空时不触发；
    //  - leafer.view 在不同版本可能是内部 canvas 视图对象而非 HTML 元素，addEventListener 不可靠。
    window.addEventListener('pointermove', this.handleEdgeHover as EventListener)
    // 注意：画布空白处双击不使用 Leafer 的 double_tap 事件。
    // Leafer 的 double_tap 依赖命中路径（pathHasEventType），空白处点击
    // 路径为空时不会触发。空白双击改由 hbcanvas-view.vue 中的原生
    // dblclick 监听器处理，手动判断是否命中节点后回调。
  }

  /** 解绑连线 hover 的 window 监听（destroy 时调用，防止重复绑定） */
  unbindCanvasEvents() {
    window.removeEventListener('pointermove', this.handleEdgeHover as EventListener)
  }

  // -------------------- 节点 --------------------

  /**
   * 读取节点的卡片真实边界（存储位置 + data 中缓存的 cardWidth/cardHeight）。
   * 不使用 group.x/y/width/height（含标题/面板导致的 boxBounds 偏移）。
   */
  getCardBounds(group: Group): { x: number; y: number; width: number; height: number } {
    const inner = group as unknown as {
      __?: { x?: number; y?: number }
      data?: { cardWidth?: number; cardHeight?: number; width?: number; height?: number }
    }
    const x = inner.__?.x ?? 0
    const y = inner.__?.y ?? 0
    const width = inner.data?.cardWidth ?? inner.data?.width ?? 0
    const height = inner.data?.cardHeight ?? inner.data?.height ?? 0
    return { x, y, width, height }
  }

  /** 暴露 leafer 实例，供 PanelUI 等外部模块读取世界坐标 */
  getLeafer(): Leafer | null {
    return this.config.getLeafer()
  }

  /**
   * 卡片是否处于画布可见视口内（含外扩余量）。
   * 供 GIF 动图等"按需逐帧重绘"的调度使用：视口外不重绘，避免大画布空转。
   */
  isCardInViewport(group: Group, margin = 120): boolean {
    const leafer = this.config.getLeafer() as unknown as { view?: HTMLElement | null } | null
    const view = leafer?.view
    if (!view || typeof view.getBoundingClientRect !== 'function') return false
    const rect = view.getBoundingClientRect()
    if (!rect.width || !rect.height) return false
    const b = this.getCardBounds(group)
    if (!b.width || !b.height) return false
    const tl = this.worldToClient(b.x, b.y)
    const br = this.worldToClient(b.x + b.width, b.y + b.height)
    if (!tl || !br) return false
    return (
      br.x >= rect.left - margin &&
      tl.x <= rect.right + margin &&
      br.y >= rect.top - margin &&
      tl.y <= rect.bottom + margin
    )
  }

  /** GIF 节点播放/暂停切换：同步动图调度器并就地更新按钮文案 */
  toggleGifPlayback(id: string): void {
    const paused = !isGifNodePaused(id)
    setGifNodePaused(id, paused)
    const group = this.nodeMap.get(id)
    const btn = group?.children?.find(
      child =>
        (child as unknown as { data?: Record<string, unknown> }).data?.[ACTION_BTN_ROLE_KEY] === 'gifToggle'
    ) as Group | undefined
    const label = btn?.children?.find(
      child => (child as unknown as { data?: Record<string, unknown> }).data?.isActionBtnLabel === true
    ) as Text | undefined
    if (label) label.text = paused ? '播放' : '暂停'
    this.forceFullRepaint()
  }

  /**
   * 节点渲染堆栈序号：数值越大越靠上（下层节点被上层遮挡）。
   * 以 Leafer children 的实际顺序为准（节点重建会被追加到末尾，即渲染到最上层），
   * 保证命中测试与视觉层级一致；不在 children 中的节点（重建瞬间）排在最后。
   */
  getNodeStackOrder(): Map<string, number> {
    const order = new Map<string, number>()
    const leafer = this.config.getLeafer()
    const children = (leafer as unknown as { children?: unknown[] } | null)?.children
    let i = 0
    if (children) {
      for (const child of children) {
        const id = (child as { data?: Record<string, unknown> }).data?.id as string | undefined
        if (id && this.nodeMap.has(id)) order.set(id, i)
        i++
      }
    }
    // 未同步进 children 的节点按 nodeMap 插入顺序补到最上层（避免被误判为被遮挡）
    this.nodeMap.forEach((_g, id) => {
      if (!order.has(id)) order.set(id, i++)
    })
    return order
  }

  /**
   * 命中测试用：卡片包含该世界坐标点的节点集合。
   * 供重叠节点的「所见即所得」判定复用（只算一次，避免每次判定都 O(n) 全量扫描）。
   */
  nodesCoveringPoint(worldX: number, worldY: number): Set<string> {
    const set = new Set<string>()
    for (const [id, group] of this.nodeMap) {
      const b = this.getCardBounds(group)
      if (worldX >= b.x && worldX <= b.x + b.width && worldY >= b.y && worldY <= b.y + b.height) {
        set.add(id)
      }
    }
    return set
  }

  /**
   * 在 pointNodes 集合里，是否存在比 nodeId 更上层的节点（即该点被上层节点卡片遮住）。
   * 用于端子命中/悬停的「所见即所得」：被上层卡片覆盖的区域不响应下层节点端子。
   */
  isCoveredByUpperNode(nodeId: string, order: Map<string, number>, pointNodes: Set<string>): boolean {
    if (pointNodes.size === 0) return false
    const self = order.get(nodeId) ?? -1
    for (const otherId of pointNodes) {
      if (otherId === nodeId) continue
      if ((order.get(otherId) ?? -1) > self) return true
    }
    return false
  }

  /**
   * 取集合里渲染层级最高的节点 id；集合为空返回 null。
   * 「指针落在卡片内时只允许该卡片的端子参与命中」用它确定唯一归属节点。
   */
  getTopNodeOfSet(ids: Set<string>, order?: Map<string, number>): string | null {
    if (ids.size === 0) return null
    const stack = order ?? this.getNodeStackOrder()
    let topId: string | null = null
    let topOrder = -Infinity
    for (const id of ids) {
      const o = stack.get(id) ?? -1
      if (o > topOrder) {
        topOrder = o
        topId = id
      }
    }
    return topId
  }

  /** 世界坐标下命中的所有节点 id（按渲染堆栈从上到下），供重叠节点的循环选择使用 */
  nodesAtWorld(worldX: number, worldY: number): string[] {
    const order = this.getNodeStackOrder()
    const hits: { id: string; order: number }[] = []
    for (const [id, group] of this.nodeMap) {
      const b = this.getCardBounds(group)
      if (
        worldX >= b.x &&
        worldX <= b.x + b.width &&
        worldY >= b.y &&
        worldY <= b.y + b.height
      ) {
        hits.push({ id, order: order.get(id) ?? -1 })
      }
    }
    return hits.sort((a, b) => b.order - a.order).map(h => h.id)
  }

  /**
   * 安全移除渲染元素：remove 后校验渲染树已无该引用，仍残留则强制摘除。
   * 增量渲染 remove+add 交替会让 Leafer 的 children 数组与 parent 指针失同步，
   * 产生幽灵条目（parent=null 但仍在 children / parent 指向 leafer 但不在 children），
   * 幽灵不在 nodeMap/lineMap 中，普通防御够不着，需此双保险兜底。
   */
  private safeRemove(child: unknown, leafer: Leafer): void {
    try {
      leafer.remove(child as never)
    } catch {
      /* ignore */
    }
    const children = (leafer as unknown as { children?: unknown[] }).children || []
    const idx = children.indexOf(child)
    if (idx > -1) {
      // remove 未真正摘除：children 与 parent 指针已失同步，强制清出 children
      children.splice(idx, 1)
    }
    if ((child as unknown as { parent?: unknown }).parent === leafer) {
      ;(child as unknown as { parent: unknown }).parent = null
    }
  }

  /**
   * 清扫指定节点 id 的全部渲染视觉（nodeMap 引用的旧 group + children 中同 id 的
   * 幽灵条目），并解除 nodeMap。renderNode 重建前与 removeNode 永久移除前都应调用，
   * 保证画布上同 id 节点始终只有一份。
   */
  private removeNodeVisuals(id: string, leafer: Leafer): void {
    // 节点移除时取消仍在进行的入场动画帧，避免对已移除对象残留 rAF
    const animRaf = this.nodeEnterAnimMap.get(id)
    if (animRaf !== undefined) {
      cancelAnimationFrame(animRaf)
      this.nodeEnterAnimMap.delete(id)
    }
    // 节点移除时同步清理其"被连接预览"高亮
    this.clearConnectPreview(id)
    const old = this.nodeMap.get(id)
    this.nodeMap.delete(id)
    // 旧 group 上的标记遮罩元素随 group 一起移除，同步清理 Map 跟踪（避免悬挂引用）
    this.markShadeElements.delete(id)
    // 旧 nodeMap 引用若已不在 children（parent/children 失同步），safeRemove 会解除其父指针
    if (old) this.safeRemove(old, leafer)
    // 清扫 children 中同 id 的全部条目（含 remove+add 交替残留的幽灵）
    const children = (leafer as unknown as { children?: unknown[] }).children || []
    for (const child of [...children]) {
      const d = (child as { data?: Record<string, unknown> }).data
      if (d && d.id === id) this.safeRemove(child, leafer)
    }
  }

  /**
   * 将世界坐标转为屏幕坐标（供 HTML overlay 定位使用）。
   * 公式：screen = world * scale + leaferOffset
   */
  worldToScreen(worldX: number, worldY: number): { x: number; y: number } {
    const leafer = this.config.getLeafer()
    if (!leafer) return { x: worldX, y: worldY }
    const scale = typeof leafer.scale === 'number' ? leafer.scale : 1
    return {
      x: worldX * scale + (leafer.x ?? 0),
      y: worldY * scale + (leafer.y ?? 0)
    }
  }

  /** 渲染一个节点到画布 */
  renderNode(data: CanvasNodeData, active = false, animate = false): Group | null {
    const leafer = this.config.getLeafer()
    if (!leafer) return null

    // 防御：清扫渲染树中所有同 id 的残留 group（含 nodeMap 引用的旧 group 与
    // remove+add 交替产生的幽灵条目——后者不在 nodeMap 中，旧防御够不着）。
    // 统一清扫保证 renderNode 后画布上同 id 只有当前新建的这一份。
    this.removeNodeVisuals(data.id, leafer)

    const group = buildNode(data, this.config.getColors(), active)
    // 已归入分组的节点不可单独拖拽（需先取消分组才能移动）
    if (data.groupId) {
      ;(group as unknown as { draggable: boolean }).draggable = false
    }
    if (this.previewMode) {
      // 预览模式：节点不可拖拽，并移除连接点与左右感应区（纯展示）
      ;(group as unknown as { draggable: boolean }).draggable = false
      const children = (group as unknown as { children?: unknown[] }).children || []
      const portChildren = children.filter(child => {
        const d = (child as { data?: Record<string, unknown> }).data
        return (
          !!d &&
          (d.portSide === 'left' ||
            d.portSide === 'right' ||
            d[PORT_ROLE_KEY] === PortRole.input ||
            d[PORT_ROLE_KEY] === PortRole.output)
        )
      })
      portChildren.forEach(child => group.remove(child as Group))
    }
    // 入场动画：在入场景前先应用「起始缩放 + 居中补偿 + 透明」，
    // 避免节点先以全尺寸被绘制一帧、随后再缩小，画布上残留全尺寸重影。
    if (animate) this.applyNodeEnterStartState(data, group)
    leafer.add(group)
    this.nodeMap.set(data.id, group)
    // 新增节点入场动画（scaleTo：仅新添加的节点播放，重载/刷新整块画布时不播）
    if (animate) this.playNodeEnterAnimation(data.id, group, { x: data.x, y: data.y })
    // 标记禁用态：节点整体叠加灰色半透明遮罩（表示该节点已被标记禁用）
    // 由运行时标记集合驱动（不持久化），重建节点后自动恢复此视觉；
    // 重建的遮罩同步入 Map 跟踪，保证后续 setMarkShade(false) 可确定性移除
    if (this.markShadeIds.has(data.id) && !this.markShadeElements.has(data.id)) {
      const b = this.getCardBounds(group)
      const shade = new Rect({
        x: 0,
        y: 0,
        width: b.width,
        height: b.height,
        fill: 'rgba(0,0,0,0.35)',
        cornerRadius: 12,
        hittable: false,
        data: { isMarkShade: true }
      } as any)
      group.add(shade)
      this.markShadeElements.set(data.id, shade)
    }
    this.bindNodeEvents(data.id, group)
    // 节点新增后把遮罩层提到最上，保证框选/多选框不被遮挡
    this.bringOverlayToFront()
    // 通知上层挂载媒体 UI 等副作用
    this.config.onNodeRendered?.(data.id, group, data)
    return group
  }

  /** 入场动画起始缩放 */
  private static readonly ENTER_FROM_SCALE = 0.78

  /**
   * 入场动画起始态：在 group 入场景前应用（scale + 绕中心补偿 + opacity 0）。
   * 若等入场景后再缩放，会先绘制一帧全尺寸卡片，缩小后旧帧区域可能残留形成重影。
   */
  private applyNodeEnterStartState(data: CanvasNodeData, group: Group): void {
    const s = CanvasOperations.ENTER_FROM_SCALE
    const w = group.width || 480
    const h = group.height || 300
    try {
      ;(group as unknown as { scaleX: number }).scaleX = s
      ;(group as unknown as { scaleY: number }).scaleY = s
      ;(group as unknown as { x: number }).x = data.x + (w / 2) * (1 - s)
      ;(group as unknown as { y: number }).y = data.y + (h / 2) * (1 - s)
      ;(group as unknown as { opacity: number }).opacity = 0
    } catch {
      // 属性不可写时退化为直接入场景（不影响功能）
    }
  }

  /**
   * 节点入场动画：新增节点从中心缩放 + 淡入"弹出"。
   * 通过直接设置 scaleX/scaleY 并反向补偿 x/y 实现绕中心缩放，
   * 动画结束后 scale=1 / opacity=1 / x/y 精确还原，不会残留 transform 偏移
   * （scaleOf 绕 center 缩放会在结束时残留 translate 分量导致位置漂移，故不采用）。
   */
  private playNodeEnterAnimation(id: string, group: Group, base?: { x: number; y: number }): void {
    const prev = this.nodeEnterAnimMap.get(id)
    if (prev !== undefined) cancelAnimationFrame(prev)
    const dur = 420
    const fromScale = CanvasOperations.ENTER_FROM_SCALE
    // 记录初始位置与中心，动画全程基于初始值计算，保证结束时精确还原
    // （入场景前已做起始态补偿，此时 group.x/y 是补偿后的值，必须用原始节点坐标）
    const baseX = base?.x ?? group.x ?? 0
    const baseY = base?.y ?? group.y ?? 0
    const w = group.width || 480
    const h = group.height || 300
    const cx = w / 2
    const cy = h / 2
    const t0 = performance.now()
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / dur)
      // easeOutCubic：先快后慢，结尾柔和
      const ease = 1 - Math.pow(1 - p, 3)
      const s = fromScale + (1 - fromScale) * ease
      try {
        ;(group as unknown as { scaleX: number; scaleY: number }).scaleX = s
        ;(group as unknown as { scaleY: number }).scaleY = s
        // 绕中心缩放的位置补偿：小缩放大时元素整体向其中心收缩/展开
        ;(group as unknown as { x: number }).x = baseX + cx * (1 - s)
        ;(group as unknown as { y: number }).y = baseY + cy * (1 - s)
        ;(group as unknown as { opacity: number }).opacity = p
      } catch {
        // 个别属性缺失时退化为纯淡入
      }
      if (p < 1) {
        const raf = requestAnimationFrame(step)
        this.nodeEnterAnimMap.set(id, raf)
      } else {
        this.nodeEnterAnimMap.delete(id)
        // 归一：scale=1 时 x/y 还原为初始值，视觉与未做动画的节点完全一致
        try {
          ;(group as unknown as { scaleX: number }).scaleX = 1
          ;(group as unknown as { scaleY: number }).scaleY = 1
          ;(group as unknown as { x: number }).x = baseX
          ;(group as unknown as { y: number }).y = baseY
          ;(group as unknown as { opacity: number }).opacity = 1
        } catch {
          // ignore
        }
        // 动画结束后整层重绘一次：缩放过程中局部重绘可能漏清旧帧区域，
        // 表现为卡片边缘"重影"（首次生成时最明显），整层重绘可确定性清除
        this.forceFullRepaint()
      }
    }
    const raf = requestAnimationFrame(step)
    this.nodeEnterAnimMap.set(id, raf)
  }

  /** 强制整层重绘（清理局部脏区可能残留的旧帧） */
  private forceFullRepaint(): void {
    const leafer = this.config.getLeafer() as unknown as {
      forceUpdate?: () => void
      forceRender?: (bounds?: unknown, sync?: boolean) => void
    } | null
    if (!leafer) return
    try {
      // forceRender 走完整重绘，确定性能清掉旧帧区域；不可用时退化为 forceUpdate
      if (typeof leafer.forceRender === 'function') {
        leafer.forceRender(undefined, true)
        return
      }
      leafer.forceUpdate?.()
    } catch {
      // 个别版本 API 不可用，忽略
    }
  }

  /**
   * 拖线命中目标节点时的"被连接预览"动画：
   * 1) 高亮外框精确贴合卡片底板（isCardBase 的真实布局坐标）；
   * 2) 目标节点卡片自身做一次轻微的缩放"变形"脉冲（鼓一下），结束后精确归位。
   * 同节点动画进行中不重复触发。
   */
  playConnectPreview(nodeId: string): void {
    const group = this.nodeMap.get(nodeId)
    if (!group || this.connectPreviewMap.has(nodeId)) return
    // 直接读取卡片底板 Rect 的真实布局坐标/尺寸（isCardBase），避免 data/__ 引用不稳导致的偏移
    const card = group.children?.find(
      child => (child as unknown as { data?: Record<string, unknown> }).data?.isCardBase === true
    ) as Rect | undefined
    if (!card) return
    const cardX = card.x ?? 0
    const cardY = card.y ?? 0
    const w = card.width || 0
    const h = card.height || 0
    if (w <= 0 || h <= 0) return
    const pad = 4
    const ccx = cardX + w / 2
    const ccy = cardY + h / 2
    const colors = this.config.getColors()
    const rect = new Rect({
      x: cardX - pad,
      y: cardY - pad,
      width: w + pad * 2,
      height: h + pad * 2,
      fill: 'transparent',
      stroke: colors.connectionLine || '#4c8dff',
      strokeWidth: 2,
      cornerRadius: 12,
      opacity: 0,
      hittable: false,
      data: { isConnectPreview: true }
    } as any)
    group.add(rect)

    // 记录动画前的 group 位置：中途取消（拖线移出目标/松手）时要精确复位
    const baseX = group.x ?? 0
    const baseY = group.y ?? 0

    const dur = 560
    const t0 = performance.now()
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / dur)
      const ease = 1 - Math.pow(1 - p, 3)
      // 高亮外框：贴合卡片放大 + 淡入淡出的"吸附"脉冲
      const s = 1 + 0.05 * ease
      const o = p < 0.5 ? p * 2 : (1 - p) * 2
      try {
        ;(rect as unknown as { scaleX: number }).scaleX = s
        ;(rect as unknown as { scaleY: number }).scaleY = s
        ;(rect as unknown as { x: number }).x = ccx - ((w + pad * 2) / 2) * s
        ;(rect as unknown as { y: number }).y = ccy - ((h + pad * 2) / 2) * s
        ;(rect as unknown as { opacity: number }).opacity = o
      } catch {
        // ignore
      }
      // 目标节点整体轻微"变形"（鼓一下），绕卡片中心缩放：
      // 必须缩放整个 group —— 只缩放卡片底板会让遮罩、占位图标、标题与卡片错位
      try {
        const d = 1 + 0.06 * Math.sin(p * Math.PI)
        ;(group as unknown as { scaleX: number }).scaleX = d
        ;(group as unknown as { scaleY: number }).scaleY = d
        ;(group as unknown as { x: number }).x = baseX + ccx * (1 - d)
        ;(group as unknown as { y: number }).y = baseY + ccy * (1 - d)
      } catch {
        // ignore
      }
      if (p < 1) {
        const raf = requestAnimationFrame(step)
        this.connectPreviewMap.set(nodeId, { rect, rafId: raf, baseX, baseY })
      } else {
        this.restoreConnectPreviewTransform(nodeId, group)
        this.connectPreviewMap.delete(nodeId)
        // 动画结束即移除高亮框
        if (group.parent || group) group.remove(rect)
        else this.clearConnectPreview(nodeId)
      }
    }
    const raf = requestAnimationFrame(step)
    this.connectPreviewMap.set(nodeId, { rect, rafId: raf, baseX, baseY })
  }

  /** 复位被连接预览的节点缩放/位移（动画正常结束或中途取消都要复位，避免留下永久错位） */
  private restoreConnectPreviewTransform(
    nodeId: string,
    group?: Group,
    base?: { baseX: number; baseY: number }
  ): void {
    const target = group ?? this.nodeMap.get(nodeId)
    if (!target) return
    const origin = base ?? this.connectPreviewMap.get(nodeId)
    try {
      const scaleX = (target as unknown as { scaleX?: number }).scaleX ?? 1
      ;(target as unknown as { scaleX: number }).scaleX = 1
      ;(target as unknown as { scaleY: number }).scaleY = 1
      // 仅当确实停在缩放中间态时才回写位置，避免覆盖期间被合法移动的节点坐标
      if (origin && Math.abs(scaleX - 1) > 0.0001) {
        ;(target as unknown as { x: number }).x = origin.baseX
        ;(target as unknown as { y: number }).y = origin.baseY
      }
    } catch {
      // ignore
    }
  }

  /** 清除单个节点的被连接预览高亮（结束拖拽/移出目标时调用） */
  clearConnectPreview(nodeId: string): void {
    const entry = this.connectPreviewMap.get(nodeId)
    if (entry) {
      cancelAnimationFrame(entry.rafId)
      this.connectPreviewMap.delete(nodeId)
      // 中途取消同样要复位缩放/位移，否则节点会停在"鼓起来"的错位状态
      this.restoreConnectPreviewTransform(nodeId, undefined, entry)
    }
    const group = this.nodeMap.get(nodeId)
    if (!group) return
    const children = (group as unknown as { children?: unknown[] }).children || []
    for (const child of [...children]) {
      if ((child as { data?: Record<string, unknown> }).data?.isConnectPreview) {
        group.remove(child as Group)
      }
    }
  }

  /** 清除全部被连接预览高亮（结束/取消拖拽连线时调用） */
  clearAllConnectPreviews(): void {
    const ids = [...this.connectPreviewMap.keys()]
    for (const id of ids) this.clearConnectPreview(id)
  }

  /**
   * 设置节点选中态（仅刷新描边，不重建子元素）
   * 选中的卡片描边切换为 accent 颜色与加粗，其他保持不变。
   * 分组节点非选中态使用 groupStroke（与普通卡片区分）。
   */
  setNodeActive(id: string, active: boolean): void {
    const group = this.nodeMap.get(id)
    if (!group) return
    const gdata = (group as unknown as { data: Record<string, unknown> }).data
    // 通过 data 标记状态，并触发重绘
    ;(group as unknown as { data: Record<string, unknown> }).data = {
      ...gdata,
      active
    }
    // 找到卡片底板 Rect（通过 data.isCardBase 标识），更新 stroke / strokeWidth
    const card = group.children?.find(
      child => (child as unknown as { data?: Record<string, unknown> }).data?.isCardBase === true
    ) as Rect | undefined
    if (card) {
      const colors = this.config.getColors()
      const isGroup = gdata?.kind === 'group'
      // 选中态统一使用 accent 描边；非选中态分组用 groupStroke，普通卡片用 cardStroke
      const stroke = active
        ? colors.cardStrokeActive
        : (isGroup ? colors.groupStroke : colors.cardStroke)
      ;(card as unknown as { stroke: string }).stroke = stroke
      ;(card as unknown as { strokeWidth: number }).strokeWidth = active ? 2 : 1
    }
    // 选中时显示连接点，取消选中且未 hover 时隐藏
    this.refreshPortsVisibility(id)
    // 选中态切换"上传"按钮显隐（空节点右上角按钮仅在选中时显示）
    const uploadBtn = group.children?.find(
      child => (child as unknown as { data?: Record<string, unknown> }).data?.[ACTION_BTN_ROLE_KEY] === 'upload'
    )
    if (uploadBtn) {
      ;(uploadBtn as unknown as { visible: boolean }).visible = active
    }
    // 文本节点四角缩放热区恒为全透明命中区，无需随选中态显隐（hover 四角即可拖拽）
    // 选中时自动置顶（overlay 之下），便于聚焦操作当前节点
    if (active) this.bringNodeToFront(id)
  }

  /** 刷新某节点的连接点可见性：单选选中态或当前 hover 态任一满足即显示；多选时隐藏 */
  private refreshPortsVisibility(id: string): void {
    const group = this.nodeMap.get(id)
    if (!group) return
    const isActive = !!(group.data as Record<string, unknown>)?.active
    const isHover = this.visiblePortNodeId === id
    // 多选模式下不因选中显示连接点；hover 仍可显示
    const visible = ((!this.multiSelectMode && isActive) || isHover)
    this.setPortsVisible(group, visible)
  }

  /**
   * 设置多选模式并刷新所有节点连接点可见性。
   * 多选时（true）隐藏所有选中节点的连接点；单选时（false）恢复。
   */
  setMultiSelectMode(enabled: boolean): void {
    this.multiSelectMode = enabled
    this.nodeMap.forEach((_, id) => {
      this.refreshPortsVisibility(id)
    })
  }

  /** 设置 Group 内两个连接点的显隐 */
  private setPortsVisible(group: Group, visible: boolean): void {
    const ports = this.findPorts(group)
    ports.forEach(p => {
      ;(p as unknown as { visible: boolean }).visible = visible
      ;(p as unknown as { data: Record<string, unknown> }).data = {
        ...(p as unknown as { data: Record<string, unknown> }).data,
        portVisible: visible
      }
    })
  }

  /** 查找 Group 下的输入/输出连接点 Group */
  private findPorts(group: Group): Group[] {
    const ports: Group[] = []
    const children = (group as unknown as { children?: unknown[] }).children
    if (!children) return ports
    for (const child of children) {
      const data = (child as { data?: Record<string, unknown> }).data
      if (data && (data[PORT_ROLE_KEY] === PortRole.input || data[PORT_ROLE_KEY] === PortRole.output)) {
        ports.push(child as Group)
      }
    }
    return ports
  }

  /**
   * 根据鼠标世界坐标动态更新每个节点的连接点：
   *  - 鼠标进入节点左右 PORT_HIT_SIZE×PORT_HIT_SIZE 透明感应区时，连接点显示并
   *    在小正方形内跟随鼠标上下左右移动；初始/选中时位于区域正中间。
   *  - 鼠标离开感应区时隐藏连接点（选中节点除外）。
   *  - 若正在拖拽连线，源输出连接点保持显示（位置固定为拖拽起点）。
   */
  /** 上报悬停节点变化（去重：仅在切换时通知宿主） */
  private reportNodeHover(id: string | null): void {
    if (this.hoveredNodeId === id) return
    this.hoveredNodeId = id
    try {
      this.config.onNodeHoverChange?.(id)
    } catch {
      // 宿主回调异常不影响画布交互
    }
  }

  updatePortHoverState(mouseWorldX: number, mouseWorldY: number): void {
    // 平移/缩放时抑制端子 hover 检测，避免端子/菜单随视口残留或闪动
    if (this.hoverSuppressed) {
      this.removeOverlapHoverHighlight()
      this.reportNodeHover(null)
      return
    }
    // HTML 编辑覆盖层激活期间屏蔽穿透检测（覆盖层之下的端子不响应 hover）
    if (this.overlayHoverMask) {
      this.removeOverlapHoverHighlight()
      this.reportNodeHover(null)
      return
    }
    const maxOffset = PORT_HIT_SIZE / 2 - PORT_RADIUS
    // 重置端子 hover（选中固定显示不计入，仅在鼠标命中感应区时重新设置）
    this.hoveredPortInfo = null
    // 按渲染堆栈从上到下遍历：只有最上层命中的端子参与 hover 高亮与上报，
    // 避免下层节点（被上层卡片覆盖）的端子抢走 hover/连线
    const stackOrder = this.getNodeStackOrder()
    const orderedNodes = [...this.nodeMap.entries()].sort(
      (a, b) => (stackOrder.get(b[0]) ?? -1) - (stackOrder.get(a[0]) ?? -1)
    )
    // 指针落在哪些节点卡片内：只算一次，供下方逐节点判断「是否被上层遮挡」
    const pointNodes = this.nodesCoveringPoint(mouseWorldX, mouseWorldY)
    // 指针在卡片内时，卡片本体优先：只允许该卡片（最上层那张）的端子参与 hover，
    // 避免相邻节点探出的端子热区抢走悬停反馈
    const topCardId = this.getTopNodeOfSet(pointNodes, stackOrder)
    // 悬停节点上报（最上层卡片；空白/离开画布为 null）
    this.reportNodeHover(topCardId)
    // 重叠场景的 hover 预高亮（非重叠时不显示，避免日常悬停干扰）
    this.updateOverlapHoverHighlight(pointNodes, stackOrder)
    let hoverAssigned = false

    for (const [nodeId, group] of orderedNodes) {
      const { x, y, width, height } = this.getCardBounds(group)
      const ports = this.findPorts(group)
      const active = !!(group.data as Record<string, unknown>)?.active
      const isScript = (group.data as Record<string, unknown>)?.kind === 'script'
      // 超级故事板节点：端子仅供拖线连接，hover 不上报 hoveredPortInfo —— 不弹弧形快捷菜单
      const isStoryboard = (group.data as Record<string, unknown>)?.kind === 'storyboard'
      // 指针位置被更上层节点卡片覆盖时，该节点的端子不响应 hover（所见即所得）；
      // 仅在真正命中感应区时才计算（惰性求值，避免每次 pointermove 全量扫描）
      let coveredCache: boolean | null = null
      const isCovered = () => {
        // 指针在另一张卡片内时，本节点的端子一律不响应（卡片本体优先）
        if (topCardId && nodeId !== topCardId) return true
        if (coveredCache === null) coveredCache = this.isCoveredByUpperNode(nodeId, stackOrder, pointNodes)
        return coveredCache
      }

      // 节点本地鼠标坐标
      const lx = mouseWorldX - x
      const ly = mouseWorldY - y

      // 默认全部隐藏；单选选中时固定显示，多选时隐藏连接点（避免视觉杂乱）
      const showByActive = active && !this.multiSelectMode
      let inputVisible = showByActive
      let outputVisible = showByActive
      let inputX = -PORT_OFFSET - PORT_RADIUS
      let inputY = height / 2 - PORT_RADIUS
      let outputX = width + PORT_OFFSET - PORT_RADIUS
      let outputY = height / 2 - PORT_RADIUS

      // 脚本节点行端子命中检测：行端子位置固定在行右缘中线（渲染时定位），
      // 命中时仅显示端子点（outputVisible），不上报 hoveredPortInfo —— 行端子不弹弧形快捷菜单
      let rowPortHit = false
      if (isScript) {
        for (const port of ports) {
          const pdata = port.data as Record<string, unknown>
          if (typeof pdata.rowId !== 'string') continue
          const cx = (port as unknown as { x: number }).x + PORT_RADIUS
          const cy = (port as unknown as { y: number }).y + PORT_RADIUS
          if (lx >= cx - PORT_HIT_SIZE / 2 && lx <= cx + PORT_HIT_SIZE / 2 &&
              ly >= cy - PORT_HIT_SIZE / 2 && ly <= cy + PORT_HIT_SIZE / 2) {
            if (isCovered()) break
            rowPortHit = true
            outputVisible = true
            break
          }
        }
      }

      // 左侧透明感应区命中检测（正方形区域，以 (-PORT_OFFSET, height/2) 为中心）
      const leftCx = -PORT_OFFSET
      const cy = height / 2
      if (lx >= leftCx - PORT_HIT_SIZE / 2 && lx <= leftCx + PORT_HIT_SIZE / 2 &&
          ly >= cy - PORT_HIT_SIZE / 2 && ly <= cy + PORT_HIT_SIZE / 2 &&
          !isCovered()) {
        inputVisible = true
        inputX = leftCx - PORT_RADIUS + Math.max(-maxOffset, Math.min(maxOffset, lx - leftCx))
        inputY = cy - PORT_RADIUS + Math.max(-maxOffset, Math.min(maxOffset, ly - cy))
        if (!isStoryboard && !hoverAssigned) {
          this.hoveredPortInfo = this.makeHoveredPort(nodeId, 'left', x, y, leftCx, cy)
          hoverAssigned = true
        }
      }

      // 右侧透明感应区命中检测（正方形区域，以 (width+PORT_OFFSET, height/2) 为中心）；
      // 脚本节点无默认右侧端子（端子按行分布），跳过避免在右侧中线误报 hover
      if (!isScript) {
        const rightCx = width + PORT_OFFSET
        if (lx >= rightCx - PORT_HIT_SIZE / 2 && lx <= rightCx + PORT_HIT_SIZE / 2 &&
            ly >= cy - PORT_HIT_SIZE / 2 && ly <= cy + PORT_HIT_SIZE / 2 &&
            !isCovered()) {
          outputVisible = true
          outputX = rightCx - PORT_RADIUS + Math.max(-maxOffset, Math.min(maxOffset, lx - rightCx))
          outputY = cy - PORT_RADIUS + Math.max(-maxOffset, Math.min(maxOffset, ly - cy))
          if (!isStoryboard && !hoverAssigned) {
            this.hoveredPortInfo = this.makeHoveredPort(nodeId, 'right', x, y, rightCx, cy)
            hoverAssigned = true
          }
        }
      }

      // 拖拽源连接点保持显示（左右两侧均支持）
      if (this.draggingSourcePort && this.draggingSourcePort.nodeId === nodeId) {
        const srcY = Math.max(PORT_RADIUS, Math.min(height - PORT_RADIUS, this.draggingSourcePort.y - y)) - PORT_RADIUS
        if (this.draggingSourcePort.side === 'right') {
          outputVisible = true
          outputY = srcY
        } else {
          inputVisible = true
          inputY = srcY
        }
      }

      // 应用状态
      for (const port of ports) {
        const pdata = port.data as Record<string, unknown>
        const role = pdata[PORT_ROLE_KEY] as 'input' | 'output'
        // 脚本节点行端子：位置固定在行右缘中线（渲染期定位），只同步显隐，
        // 不做中线定位覆盖（否则所有行端子会被挪到卡片右侧中部重叠）
        if (typeof pdata.rowId === 'string') {
          ;(port as unknown as { visible: boolean }).visible = outputVisible
          pdata.portVisible = outputVisible
          continue
        }
        const visible = role === 'input' ? inputVisible : outputVisible
        ;(port as unknown as { visible: boolean }).visible = visible
        pdata.portVisible = visible
        if (visible) {
          ;(port as unknown as { x: number }).x = role === 'input' ? inputX : outputX
          ;(port as unknown as { y: number }).y = role === 'input' ? inputY : outputY
        }
      }
    }

    // 端子 hover 状态变化上报（变化检测，避免每次 pointermove 重复触发回调）
    const currentKey = this.hoveredPortInfo
      ? `${this.hoveredPortInfo.nodeId}-${this.hoveredPortInfo.side}-${this.hoveredPortInfo.rowId ?? ''}`
      : 'null'
    if (currentKey !== this.reportedHoveredPortKey) {
      this.reportedHoveredPortKey = currentKey
      this.config.onHoveredPortChange?.(this.hoveredPortInfo)
    }

    // 脚本节点媒体列（角色/场景/道具）单元格 hover 检测（供浮窗展示全部图像）
    this.updateScriptCellHover(mouseWorldX, mouseWorldY)
  }

  /**
   * 重叠场景的 hover 视觉反馈：指针下有多个节点时，描边高亮「即将被命中」的最上层卡片，
   * 让用户点击前就能预判结果；非重叠场景不显示，避免干扰日常悬停。
   */
  private updateOverlapHoverHighlight(pointNodes: Set<string>, order: Map<string, number>): void {
    if (pointNodes.size < 2) {
      this.removeOverlapHoverHighlight()
      return
    }
    let topId: string | null = null
    let topOrder = -Infinity
    for (const id of pointNodes) {
      const o = order.get(id) ?? -1
      if (o > topOrder) {
        topOrder = o
        topId = id
      }
    }
    const group = topId ? this.nodeMap.get(topId) : null
    const overlay = this.overlayGroup
    if (!group || !overlay) {
      this.removeOverlapHoverHighlight()
      return
    }
    const b = this.getCardBounds(group)
    const accent = this.config.getColors().accent
    if (!this.hoverHighlightRect) {
      this.hoverHighlightRect = new Rect({
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        fill: 'transparent',
        stroke: accent,
        strokeWidth: 1.5,
        cornerRadius: 16,
        hittable: false
      } as any)
      // overlay 需保持在最上层，避免被随后重建的节点盖住
      overlay.add(this.hoverHighlightRect)
      this.bringOverlayToFront()
    } else {
      this.hoverHighlightRect.set({ x: b.x, y: b.y, width: b.width, height: b.height, stroke: accent })
    }
    this.hoverHighlightRect.opacity = 0.8
  }

  /** 移除重叠节点 hover 预高亮 */
  private removeOverlapHoverHighlight(): void {
    const rect = this.hoverHighlightRect
    if (!rect) return
    rect.parent?.remove(rect)
    this.hoverHighlightRect = null
  }

  /** 计算当前鼠标命中的脚本媒体列单元格，变化时上报（null 表示离开） */
  private updateScriptCellHover(mouseWorldX: number, mouseWorldY: number): void {
    let hit: { nodeId: string; rowId: string; col: string; clientX: number; clientY: number } | null = null
    if (!this.previewMode) {
      for (const [nodeId, group] of this.nodeMap) {
        const gdata = (group.data as Record<string, unknown>) ?? {}
        if (gdata.kind !== 'script') continue
        const rowIds = gdata.scriptRowIds as string[] | undefined
        if (!rowIds?.length) continue
        const b = this.getCardBounds(group)
        const lx = mouseWorldX - b.x
        const ly = mouseWorldY - b.y
        if (ly < SCRIPT_HEADER_H) continue
        const rowIndex = Math.floor((ly - SCRIPT_HEADER_H) / SCRIPT_ROW_H)
        if (rowIndex < 0 || rowIndex >= rowIds.length) continue
        let cx = SCRIPT_TABLE_PAD
        let matched: string | null = null
        for (const col of SCRIPT_COLUMNS) {
          if (lx >= cx && lx < cx + col.width) {
            matched = col.key
            break
          }
          cx += col.width
        }
        if (!matched || !(SCRIPT_IMAGE_COLUMNS as readonly string[]).includes(matched)) continue
        // 锚点：单元格底缘中点（世界→客户端），浮窗贴单元格下方展示
        const client = this.worldToClient(b.x + cx + (SCRIPT_COLUMNS.find(cc => cc.key === matched)?.width ?? 0) / 2, b.y + SCRIPT_HEADER_H + (rowIndex + 1) * SCRIPT_ROW_H)
        hit = { nodeId, rowId: rowIds[rowIndex], col: matched, clientX: client?.x ?? 0, clientY: client?.y ?? 0 }
        break
      }
    }
    const key = hit ? `${hit.nodeId}-${hit.rowId}-${hit.col}` : 'null'
    if (key !== this.reportedScriptCellHoverKey) {
      this.reportedScriptCellHoverKey = key
      this.config.onScriptCellHoverChange?.(hit)
    }
  }

  /**
   * 屏幕坐标命中脚本节点可编辑单元格时返回 { nodeId, rowId, col }，否则 null。
   * 供原生 dblclick 兜底打开单元格编辑器：Leafer 的 double_tap 依赖命中路径与时序，
   * 节点在两次点击之间重渲染时偶发不触发，用原生双击补齐（与空白双击同一套兜底思路）。
   */
  scriptCellAtClient(
    clientX: number,
    clientY: number
  ): { nodeId: string; rowId: string; col: string } | null {
    const p = this.clientToWorld(clientX, clientY)
    if (!p) return null
    for (const [nodeId, group] of this.nodeMap) {
      const gdata = (group.data as Record<string, unknown>) ?? {}
      if (gdata.kind !== 'script') continue
      const rowIds = gdata.scriptRowIds as string[] | undefined
      if (!rowIds?.length) continue
      const b = this.getCardBounds(group)
      const hit = scriptCellAt(rowIds, p.x - b.x, p.y - b.y)
      if (hit) return { nodeId, rowId: hit.rowId, col: hit.col }
    }
    return null
  }

  /**
   * 构造当前鼠标命中的端子信息：把节点世界坐标 + 端子本地中心换算为端子世界坐标，
   * 并进一步换算为屏幕客户端坐标，供上层弧形快捷菜单做固定定位。
   */
  private makeHoveredPort(
    nodeId: string,
    side: 'left' | 'right',
    nodeX: number,
    nodeY: number,
    portCx: number,
    portCy: number,
    rowId?: string
  ): {
    nodeId: string
    side: 'left' | 'right'
    rowId?: string
    worldX: number
    worldY: number
    clientX: number
    clientY: number
  } {
    const worldX = nodeX + portCx
    const worldY = nodeY + portCy
    // 端子世界坐标取左右外沿（可视圆点圆心在 PORT_OFFSET 处）；这里用端口中心即可
    const client = this.worldToClient(worldX, worldY)
    return {
      nodeId,
      side,
      rowId,
      worldX,
      worldY,
      clientX: client?.x ?? 0,
      clientY: client?.y ?? 0
    }
  }

  /** 设置拖拽源连接点 */
  setDraggingSourcePort(port: PortInfo | null): void {
    this.draggingSourcePort = port
  }

  // -------------------- 对齐辅助线（Figma 式边缘/中心对齐） --------------------

  /**
   * 计算被拖节点与画布内其他节点的对齐吸附位置。
   * 在阈值范围内时返回吸附后的 x/y，并生成对应的辅助线。
   * excludeIds 用于排除多选组中的其他节点，避免拖拽时与自己内部对齐。
   */
  computeSnap(
    dragId: string,
    x: number,
    y: number,
    options: { threshold?: number; excludeIds?: string[] } = {}
  ): { x: number; y: number; guides: GuideLine[] } {
    const threshold = options.threshold ?? 8
    const exclude = new Set(options.excludeIds || [])
    exclude.add(dragId)

    const dragGroup = this.nodeMap.get(dragId)
    if (!dragGroup) return { x, y, guides: [] }
    const dragBounds = this.getCardBounds(dragGroup)
    const dw = dragBounds.width
    const dh = dragBounds.height

    // 被拖节点的 6 条对齐线（世界坐标）
    const dragLines = {
      left: x,
      hCenter: x + dw / 2,
      right: x + dw,
      top: y,
      vCenter: y + dh / 2,
      bottom: y + dh
    }

    type LineInfo = { value: number; targetId: string; targetEdge: string; dragEdge: string }
    let bestX: LineInfo | null = null
    let bestY: LineInfo | null = null
    let minXDist = threshold
    let minYDist = threshold

    for (const [id, group] of this.nodeMap) {
      if (exclude.has(id)) continue
      const b = this.getCardBounds(group)
      const target = {
        left: b.x,
        hCenter: b.x + b.width / 2,
        right: b.x + b.width,
        top: b.y,
        vCenter: b.y + b.height / 2,
        bottom: b.y + b.height
      }

      // 垂直方向：left / hCenter / right
      for (const dEdge of ['left', 'hCenter', 'right'] as const) {
        for (const tEdge of ['left', 'hCenter', 'right'] as const) {
          const dist = Math.abs(dragLines[dEdge] - target[tEdge])
          if (dist < minXDist) {
            minXDist = dist
            bestX = {
              value: target[tEdge],
              targetId: id,
              targetEdge: tEdge,
              dragEdge: dEdge
            }
          }
        }
      }

      // 水平方向：top / vCenter / bottom
      for (const dEdge of ['top', 'vCenter', 'bottom'] as const) {
        for (const tEdge of ['top', 'vCenter', 'bottom'] as const) {
          const dist = Math.abs(dragLines[dEdge] - target[tEdge])
          if (dist < minYDist) {
            minYDist = dist
            bestY = {
              value: target[tEdge],
              targetId: id,
              targetEdge: tEdge,
              dragEdge: dEdge
            }
          }
        }
      }
    }

    const guides: GuideLine[] = []
    let snappedX = x
    let snappedY = y

    if (bestX) {
      const offset = dragLines[bestX.dragEdge as keyof typeof dragLines] - bestX.value
      snappedX = x - offset
      const targetGroup = this.nodeMap.get(bestX.targetId)
      if (targetGroup) {
        const tb = this.getCardBounds(targetGroup)
        const minY = Math.min(y, tb.y) - 20
        const maxY = Math.max(y + dh, tb.y + tb.height) + 20
        guides.push({ x1: bestX.value, y1: minY, x2: bestX.value, y2: maxY })
      }
    }

    if (bestY) {
      const offset = dragLines[bestY.dragEdge as keyof typeof dragLines] - bestY.value
      snappedY = y - offset
      const targetGroup = this.nodeMap.get(bestY.targetId)
      if (targetGroup) {
        const tb = this.getCardBounds(targetGroup)
        const minX = Math.min(x, tb.x) - 20
        const maxX = Math.max(x + dw, tb.x + tb.width) + 20
        guides.push({ x1: minX, y1: bestY.value, x2: maxX, y2: bestY.value })
      }
    }

    return { x: snappedX, y: snappedY, guides }
  }

  /** 显示对齐辅助线 */
  showSnapGuides(guides: GuideLine[]): void {
    if (!this.snapGuideGroup) return
    // 清除旧线
    this.snapGuideGroup.clear()
    if (guides.length === 0) return
    for (const g of guides) {
      const path = new Path({
        path: `M ${g.x1} ${g.y1} L ${g.x2} ${g.y2}`,
        stroke: '#22d3ee',
        strokeWidth: 1,
        dashPattern: [5, 4],
        hittable: false
      } as any)
      this.snapGuideGroup.add(path)
    }
    this.snapGuideGroup.visible = true
  }

  /**
   * 吸附命中动画：节点刚吸附到对齐位置时，在其中心扩散一个青色渐隐圆环，
   * 轻提示"已对齐"。不与节点位置竞争（圆环挂在 overlay 上），结束自动移除。
   */
  playSnapPulse(nodeId: string): void {
    const group = this.nodeMap.get(nodeId)
    if (!group || this.snapPulseMap.has(nodeId)) return
    // 用卡片底板中心作为世界坐标中心
    const card = group.children?.find(
      child => (child as unknown as { data?: Record<string, unknown> }).data?.isCardBase === true
    ) as Rect | undefined
    if (!card) return
    const w = card.width || 0
    const h = card.height || 0
    const cx = (group.x ?? 0) + (card.x ?? 0) + w / 2
    const cy = (group.y ?? 0) + (card.y ?? 0) + h / 2
    const overlay = this.overlayGroup
    if (!overlay) return

    // 轻微过渡：极小半径的涟漪 + 低透明度 + 短时长，只给一个"吸附上了"的细微提示
    const dur = 170
    const t0 = performance.now()
    const r0 = 4
    const r1 = 16
    const color = '#22d3ee'
    const ring = new Path({
      path: `M ${cx - r0} ${cy} a ${r0} ${r0} 0 1 1 ${r0 * 2} 0 a ${r0} ${r0} 0 1 1 ${-r0 * 2} 0`,
      stroke: color,
      strokeWidth: 1.5,
      hittable: false,
      opacity: 0.32
    } as any)
    overlay.add(ring)
    this.snapPulseMap.set(nodeId, { ring, rafId: 0 })

    const update = (r: number) => {
      try {
        ;(ring as unknown as { path: string }).path =
          `M ${cx - r} ${cy} a ${r} ${r} 0 1 1 ${r * 2} 0 a ${r} ${r} 0 1 1 ${-r * 2} 0`
      } catch {
        // ignore
      }
    }

    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / dur)
      const r = r0 + (r1 - r0) * p
      update(r)
      try {
        ;(ring as unknown as { opacity: number }).opacity = (1 - p) * 0.32
      } catch {
        // ignore
      }
      if (p < 1) {
        this.snapPulseMap.set(nodeId, { ring, rafId: requestAnimationFrame(step) })
      } else {
        const entry = this.snapPulseMap.get(nodeId)
        if (entry) this.snapPulseMap.delete(nodeId)
        if (overlay && ring.parent) overlay.remove(ring)
      }
    }
    this.snapPulseMap.set(nodeId, { ring, rafId: requestAnimationFrame(step) })
  }

  /** 隐藏对齐辅助线 */
  hideSnapGuides(): void {
    if (!this.snapGuideGroup) return
    this.snapGuideGroup.clear()
    this.snapGuideGroup.visible = false
  }

  /** 立即清除所有瞬态悬停结果（端子/剪刀/吸附线/弧形菜单），不受 this.hoverSuppressed 抑制开关影响 */
  clearTransientHover(): void {
    // 端子 hover 复位（-inf 使感应检测全部不命中 → 隐藏所有端子，并上报 null 关闭弧形菜单）
    this.updatePortHoverState(-Infinity, -Infinity)
    this.hideScissors()
    this.hideSnapGuides()
  }

  /**
   * 平移/缩放时临时抑制悬停检测：
   *  - suppressed=true：先清除当前端子/剪刀/吸附线/菜单，再置位开关，后续检测函数全部短路；
   *  - suppressed=false：恢复检测（下一次 pointermove 自动按新视口重新计算）。
   */
  setHoverSuppressed(suppressed: boolean): void {
    if (suppressed) this.clearTransientHover()
    this.hoverSuppressed = suppressed
  }

  /** 是否处于平移/缩放抑制态 */
  isHoverSuppressed(): boolean {
    return this.hoverSuppressed
  }

  /**
   * 故事板详情等 HTML 编辑覆盖层激活时置位：
   * HTML 覆盖层之下画布仍会收到 pointermove，端子/剪刀检测会「透过」覆盖层误触发，
   * 此开关打开期间短路全部悬停检测（与平移抑制 hoverSuppressed 相互独立，避免互相覆盖）。
   */
  setOverlayHoverMask(masked: boolean): void {
    if (masked) this.clearTransientHover()
    this.overlayHoverMask = masked
  }

  getPortPosition(nodeId: string, side: 'left' | 'right'): { x: number; y: number } | null {
    const group = this.nodeMap.get(nodeId)
    if (!group) return null
    const { x, y, width } = this.getCardBounds(group)
    // 从当前可见的连接点读取实际位置
    const ports = this.findPorts(group)
    for (const port of ports) {
      const pdata = port.data as Record<string, unknown>
      if (pdata.portSide !== side) continue
      if (!(pdata.portVisible as boolean)) {
        // 未显示时返回默认中点位置
        return { x: side === 'left' ? x : x + width, y: y + this.getCardBounds(group).height / 2 }
      }
      const px = x + (port as unknown as { x: number }).x + PORT_RADIUS
      const py = y + (port as unknown as { y: number }).y + PORT_RADIUS
      return { x: px, y: py }
    }
    return null
  }

  /**
   * 在鼠标位置附近查找连接点（按渲染堆栈从上到下，所见即所得）。
   *  - 默认（expandToCard=false）：端子仅在自身感应区（PORT_HIT_SIZE 见方）内命中，
   *    热区不再沿整张卡片高度铺开，避免相邻/重叠节点的端子互相抢占
   *  - expandToCard=true（拖线过程中）：可连接区域扩展到整张卡片，拖到节点边缘或内部任意位置
   *    都能命中该卡片中与 roleFilter 角色匹配的端子，多个行端子取距离最近的一行
   *  - 被更上层节点卡片覆盖的端子不参与命中；指针落在上层卡片内时只命中该上层节点
   */
  findPortAt(
    worldX: number,
    worldY: number,
    excludeNodeId?: string,
    roleFilter?: 'input' | 'output',
    excludeNodeIds?: string[],
    expandToCard = false
  ): PortInfo | null {
    // 感应区半宽/半高：与端子 hover 感应区一致（见方），使视觉与命中范围统一
    const xHalf = PORT_HIT_SIZE / 2
    const yHalf = PORT_HIT_SIZE / 2
    const yPad = PORT_RADIUS
    const excluded = new Set<string>()
    if (excludeNodeId) excluded.add(excludeNodeId)
    if (excludeNodeIds) excludeNodeIds.forEach(id => excluded.add(id))
    const stackOrder = this.getNodeStackOrder()
    const orderedNodes = [...this.nodeMap.entries()].sort(
      (a, b) => (stackOrder.get(b[0]) ?? -1) - (stackOrder.get(a[0]) ?? -1)
    )
    // 指针落在哪些节点卡片内（只算一次）：用于跳过被上层节点遮挡的下层端子
    const pointNodes = this.nodesCoveringPoint(worldX, worldY)
    // 指针在卡片内时，卡片本体优先：只有该卡片（最上层那张）的端子可被命中，
    // 避免相邻节点探出卡片的端子热区抢走这次点击/吸附。
    // 拖线时源节点自身被排除，因此只从「可连接的目标卡片」里取最上层。
    const targetCardIds = new Set<string>()
    for (const cid of pointNodes) if (!excluded.has(cid)) targetCardIds.add(cid)
    const topCardId = this.getTopNodeOfSet(targetCardIds, stackOrder)
    for (const [id, group] of orderedNodes) {
      if (excluded.has(id)) continue
      if (topCardId && id !== topCardId) continue
      const bounds = this.getCardBounds(group)
      // 四角缩放热区优先：点击缩放角时不参与端子命中，避免被右侧/左侧端子抢走而误拖出连接线
      // （仅限制「点击发起拖线」；拖线过程中落在节点上仍可正常吸附）
      if (!expandToCard && isOnNodeResizeCorner(bounds, worldX, worldY)) continue
      // 指针落在更上层节点的卡片内：该节点不是用户看到并点击的那一个，整体跳过
      if (this.isCoveredByUpperNode(id, stackOrder, pointNodes)) continue
      // 指针是否落在卡片内部（含微调余量）：拖线时整张卡片都算可连接区域
      const inCard =
        expandToCard &&
        worldX >= bounds.x - yPad &&
        worldX <= bounds.x + bounds.width + yPad &&
        worldY >= bounds.y - yPad &&
        worldY <= bounds.y + bounds.height + yPad
      // 非拖线时先按卡片高度（含微调余量）快速过滤
      if (!expandToCard && (worldY < bounds.y - yPad || worldY > bounds.y + bounds.height + yPad)) {
        continue
      }
      let nodeBest: PortInfo | null = null
      let nodeBestDist = Infinity
      const ports = this.findPorts(group)
      for (const port of ports) {
        const pdata = (port as unknown as { data: Record<string, unknown> }).data
        const side = pdata.portSide as 'left' | 'right'
        const role = pdata[PORT_ROLE_KEY] as 'input' | 'output'
        if (roleFilter && role !== roleFilter) continue
        // 端子必须当前可见（hover 后才出现）才能命中；拖线落到卡片内部时放宽
        if (!pdata.portVisible && !inCard) continue
        // 逐端子取实际位置（含脚本节点行端子），不再按 side 取单一端子
        const px = bounds.x + (port as unknown as { x: number }).x + PORT_RADIUS
        const py = bounds.y + (port as unknown as { y: number }).y + PORT_RADIUS
        if (!inCard) {
          // 端子感应区为见方热区：水平/垂直都需落在感应区内
          if (Math.abs(worldX - px) > xHalf) continue
          if (Math.abs(worldY - py) > yHalf) continue
        }
        // 取距离最近的端子（脚本节点多个行端子按距离取最近行）
        const dist = Math.hypot(px - worldX, py - worldY)
        if (dist < nodeBestDist) {
          nodeBestDist = dist
          nodeBest = {
            nodeId: id,
            side,
            role,
            x: px,
            y: py,
            rowId: typeof pdata.rowId === 'string' ? pdata.rowId : undefined
          }
        }
      }
      // 当前（更上层的）节点一旦命中即返回，下层节点不再抢占
      if (nodeBest) return nodeBest
    }
    return null
  }

  /** 临时设置某节点是否可拖拽（连接点拖拽时禁用源节点，避免节点被拖走） */
  setNodeDraggable(id: string, draggable: boolean): void {
    const group = this.nodeMap.get(id)
    if (!group) return
    ;(group as unknown as { draggable: boolean }).draggable = draggable
  }

  /**
   * 批量设置所有节点的鼠标指针。
   * 用于平移模式：进入时设为 grab，拖动中设为 grabbing，退出时恢复 default。
   * 节点 cursor 会覆盖容器 cursor，故需统一设置才能在节点之上也显示抓手指针。
   */
  setAllNodesCursor(cursor: string): void {
    for (const group of this.nodeMap.values()) {
      ;(group as unknown as { cursor: string }).cursor = cursor
    }
  }

  /** 显示临时拖拽连线（从 from 到 to 的贝塞尔曲线） */
  showTempEdge(from: { x: number; y: number }, to: { x: number; y: number }): void {
    const leafer = this.config.getLeafer()
    if (!leafer) return
    if (!this.tempEdgePath) {
      this.tempEdgePath = new Path({
        stroke: this.config.getColors().accent,
        strokeWidth: 2,
        hittable: false
      } as any)
      leafer.add(this.tempEdgePath)
    }
    ;(this.tempEdgePath as unknown as { path: string }).path = buildBezierPath(from, to)
    ;(this.tempEdgePath as unknown as { visible: boolean }).visible = true
    this.bringOverlayToFront()
  }

  /** 隐藏临时拖拽连线 */
  hideTempEdge(): void {
    if (this.tempEdgePath) {
      ;(this.tempEdgePath as unknown as { visible: boolean }).visible = false
    }
  }

  /** 移除临时拖拽连线 */
  removeTempEdge(): void {
    const leafer = this.config.getLeafer()
    if (this.tempEdgePath && leafer) {
      leafer.remove(this.tempEdgePath)
    }
    this.tempEdgePath = null
  }

  /** 移除节点（同时移除关联连线，由上层决定是否补回） */
  removeNode(id: string) {
    // 先从渲染树移除并清理映射（不依赖上层回调），再通知上层卸载 UI。
    // 顺序保证：即使 onNodeRemoved（媒体/面板卸载）抛异常，旧 group 也已从
    // 渲染树移除、nodeMap 已清理，不会残留导致同一节点被渲染两次
    // （画布上出现完全重叠的"双素材"，一个可交互、一个残留不可选）。
    const leafer = this.config.getLeafer()
    if (leafer) this.removeNodeVisuals(id, leafer)
    try {
      this.config.onNodeRemoved?.(id)
    } catch {
      // 上层卸载回调异常不阻断移除流程
    }
    // 连带移除关联连线
    for (const [edgeId, edge] of this.edgeDataMap) {
      if (edge.fromId === id || edge.toId === id) {
        this.removeEdge(edgeId)
      }
    }
  }

  /** 更新节点内容（重新渲染） */
  updateNode(data: CanvasNodeData) {
    // removeNode 会连带移除关联连线视觉，但 state.edges 仍是源数据；
    // 此处先暂存关联边，节点重建后立即补回，避免编辑内容导致连线丢失
    const connectedEdges: CanvasEdgeData[] = []
    for (const [, edge] of this.edgeDataMap) {
      if (edge.fromId === data.id || edge.toId === data.id) {
        connectedEdges.push(edge)
      }
    }
    const isGroup = data.kind === 'group'
    this.removeNode(data.id)
    this.renderNode(data)
    // 分组重建后会落到渲染堆栈顶层，重新压回衬底位置，避免遮挡内部节点
    if (isGroup) this.sendNodeToBack(data.id)
    // 重新渲染关联连线，保持连接关系
    for (const edge of connectedEdges) {
      this.renderEdge(edge)
    }
  }

  /** 移动节点到指定坐标，并刷新关联连线 */
  moveNode(id: string, x: number, y: number) {
    const node = this.nodeMap.get(id)
    if (!node) return
    node.x = x
    node.y = y
    this.refreshEdgesForNode(id)
  }

  getNode(id: string): Group | undefined {
    return this.nodeMap.get(id)
  }

  hasNode(id: string): boolean {
    return this.nodeMap.has(id)
  }

  /* -------------------- 标记模式候选高亮 -------------------- */

  /** 标记候选高亮：id → 叠加的 accent 虚线框 Rect */
  private markCandidateOverlays = new Map<string, Rect>()

  /** 被标记（标记模式当前节点）的运行时集合：仅内存态，不随节点序列化持久化 */
  private markShadeIds = new Set<string>()

  /** 遮罩元素跟踪：id → 遮罩 Rect（移除走 Map，避免依赖 data 查找失效导致遮罩残留） */
  private markShadeElements = new Map<string, Rect>()

  /** 某节点当前是否处于"标记禁用"遮罩态 */
  isMarkShaded(id: string): boolean {
    return this.markShadeIds.has(id)
  }

  /** 设置/取消某节点的"标记禁用"遮罩（灰色半透明遮罩，纯视觉、不持久化） */
  setMarkShade(id: string, on: boolean): void {
    if (on) {
      this.markShadeIds.add(id)
    } else {
      this.markShadeIds.delete(id)
    }
    const group = this.nodeMap.get(id)
    if (!group) return
    if (on) {
      if (this.markShadeElements.has(id)) return
      const b = this.getCardBounds(group)
      const shade = new Rect({
        x: 0,
        y: 0,
        width: b.width,
        height: b.height,
        fill: 'rgba(0,0,0,0.35)',
        cornerRadius: 12,
        hittable: false,
        data: { isMarkShade: true }
      } as any)
      group.add(shade)
      this.markShadeElements.set(id, shade)
    } else {
      // 优先按 Map 移除；再兜底按 data 标记查找（覆盖重建渲染路径未入 Map 的遮罩）
      const tracked = this.markShadeElements.get(id)
      if (tracked) {
        tracked.remove()
        this.markShadeElements.delete(id)
        return
      }
      const existing = (group as unknown as { children?: Array<{ data?: { isMarkShade?: boolean } }> })
        .children?.find(c => c.data?.isMarkShade)
      if (existing) (existing as unknown as { remove: () => void }).remove()
    }
  }

  /** 设置/取消某节点的标记候选高亮（虚线框 + 轻微填充，不拦截交互） */
  setMarkCandidate(id: string, on: boolean): void {
    const group = this.nodeMap.get(id)
    if (!group) return
    if (on) {
      // 节点重建后 group 换新，旧高亮 Rect 已随旧 group 移除，需重建
      const prev = this.markCandidateOverlays.get(id)
      if (prev && prev.parent !== group) {
        ;(prev as unknown as { remove: () => void }).remove()
        this.markCandidateOverlays.delete(id)
      }
      if (this.markCandidateOverlays.has(id)) return
      const b = this.getCardBounds(group)
      const colors = this.config.getColors()
      const rect = new Rect({
        x: 0,
        y: 0,
        width: b.width,
        height: b.height,
        fill: { type: 'solid', color: colors.cardStrokeActive, opacity: 0.05 } as any,
        stroke: { type: 'solid', color: colors.cardStrokeActive, opacity: 0.6 } as any,
        strokeWidth: 1.5,
        dashPattern: [6, 4],
        cornerRadius: 12,
        hittable: false,
        data: { isMarkCandidate: true }
      } as any)
      group.add(rect)
      this.markCandidateOverlays.set(id, rect)
    } else {
      const rect = this.markCandidateOverlays.get(id)
      if (rect) {
        ;(rect as unknown as { remove: () => void }).remove()
        this.markCandidateOverlays.delete(id)
      }
    }
  }

  /** 清除所有标记候选高亮 */
  clearMarkCandidates(): void {
    for (const id of [...this.markCandidateOverlays.keys()]) {
      this.setMarkCandidate(id, false)
    }
  }

  /* -------------------- 节点生成状态遮罩（卡片上 loading/错误） -------------------- */

  /** 生成遮罩记录：id → 遮罩元素（含 loading 动效 / 错误图标） */
  private genOverlays = new Map<
    string,
    {
      overlay: Group
      // loading 动效子元素
      spinner: Path | null
      spinnerMid: Path | null
      pulseGlow: Ellipse | null
      pulseCore: Ellipse | null
      waveBars: Rect[]
      loadingText: Text | null
      // skill 运行进度条元素
      progressTrack: Rect | null
      progressFill: Rect | null
      progressText: Text | null
      // 步骤进度条（多节点 + 节点下方文字）
      stepNodes: Ellipse[]
      stepTexts: Text[]
      steps: string[] | null
      stepPercent: number
      // 错误态图标
      icon: Ellipse | null
      // 几何信息（以节点实际渲染尺寸为准，缩放后自动跟随，避免错位抖动）
      cx: number
      cy: number
      width: number
      height: number
      state: 'loading' | 'error'
    }
  >()
  /** spinner 旋转动画 RAF */
  private genSpinnerRaf: number | null = null
  private genSpinnerAngle = 0

  /**
   * 在节点卡片上叠加/更新/移除"生成中"遮罩：
   * - loading：半透明遮罩 + 旋转 spinner + 「生成中…」
   * - error：半透明遮罩 + 红色错误原因
   * - none：移除遮罩（size 可为空）
   * 遮罩不参与命中（hittable:false），不影响节点交互。
   */
  setNodeGeneratingState(
    id: string,
    state: 'loading' | 'error' | 'none',
    message?: string,
    size?: { width: number; height: number }
  ): void {
    if (state === 'none') {
      const existing = this.genOverlays.get(id)
      if (existing) {
        existing.overlay.remove()
        this.genOverlays.delete(id)
        this.maybeStopGenSpinner()
        // 遮罩移除后整层重绘：避免遮罩覆盖区域的旧帧残留形成"重影"
        this.forceFullRepaint()
      }
      return
    }
    const group = this.nodeMap.get(id)
    if (!group) return
    // 主题色：生成动画/进度条统一使用主题色，随 --mc-accent 变化
    const accent = this.config.getColors().accent
    // 以节点实际渲染尺寸为准（画布/节点缩放后自动跟随，避免遮罩错位导致动画与文字抖动）
    const gdata = (group as unknown as { data?: Record<string, unknown> }).data
    const w = typeof gdata?.cardWidth === 'number' ? (gdata.cardWidth as number) : size?.width
    const h = typeof gdata?.cardHeight === 'number' ? (gdata.cardHeight as number) : size?.height
    if (!w || !h) return
    const existing = this.genOverlays.get(id)

    // 生成期间节点可能被重建（removeNode + renderNode 换新 group）：
    // 遮罩若仍挂在已移除的旧 group 上，会出现「遮罩消失」或与卡片错位（重影）。
    // 这里统一把遮罩重新挂到当前 group，并保持原有子元素与动画状态。
    if (existing) {
      const parent = (existing.overlay as unknown as { parent?: unknown }).parent
      if (parent !== group) {
        try {
          ;(existing.overlay as unknown as { remove?: () => void }).remove?.()
          group.add(existing.overlay)
        } catch {
          // 挂载失败时保留原状态，下次调用重试
        }
      }
    }

    if (!existing) {
      const overlay = new Group()
      overlay.hittable = false
      const bg = new Rect({
        x: 0,
        y: 0,
        width: w,
        height: h,
        // 错误态使用低透明度橘红：仅轻微着色，保证错误文字清晰可读
        // 加载态仍用半透明黑（生成中的预期视觉）
        fill: state === 'error' ? 'rgba(245, 158, 66, 0.12)' : 'rgba(0, 0, 0, 0.55)'
      })
      ;(bg as unknown as { data: Record<string, unknown> }).data = { isGenMask: true }
      overlay.add(bg)

      let spinner: Path | null = null
      let spinnerMid: Path | null = null
      let pulseGlow: Ellipse | null = null
      let pulseCore: Ellipse | null = null
      const waveBars: Rect[] = []
      let loadingText: Text | null = null
      let icon: Ellipse | null = null

      const record: {
        overlay: Group
        spinner: Path | null
        spinnerMid: Path | null
        pulseGlow: Ellipse | null
        pulseCore: Ellipse | null
        waveBars: Rect[]
        loadingText: Text | null
        progressTrack: Rect | null
        progressFill: Rect | null
        progressText: Text | null
        stepNodes: Ellipse[]
        stepTexts: Text[]
        steps: string[] | null
        stepPercent: number
        icon: Ellipse | null
        cx: number
        cy: number
        width: number
        height: number
        state: 'loading' | 'error'
      } = {
        overlay,
        spinner,
        spinnerMid,
        pulseGlow,
        pulseCore,
        waveBars,
        loadingText,
        progressTrack: null,
        progressFill: null,
        progressText: null,
        stepNodes: [],
        stepTexts: [],
        steps: null,
        stepPercent: 0,
        icon,
        cx: 0,
        cy: 0,
        width: w,
        height: h,
        state: state as 'loading' | 'error'
      }
      this.genOverlays.set(id, record)

      if (state === 'loading') {
        // === 1. 中心呼吸光晕：外圈大椭圆（半透明白） + 内圈小白点 ===
        pulseGlow = new Ellipse({
          fill: this.withAlpha(accent, 0.25),
          stroke: this.withAlpha(accent, 0.6),
          strokeWidth: 1
        })
        pulseCore = new Ellipse({
          fill: 'rgba(255, 255, 255, 0.9)'
        })
        overlay.add(pulseGlow)
        overlay.add(pulseCore)

        // === 2. 双环旋转 spinner：不同半径 / 颜色 / 起始角度，反向旋转 ===
        spinnerMid = new Path({
          path: '',
          stroke: accent,
          strokeWidth: 3,
          strokeCap: 'round',
          fill: 'none'
        })
        spinner = new Path({
          path: '',
          stroke: '#ffffff',
          strokeWidth: 2.5,
          strokeCap: 'round',
          fill: 'none'
        })
        overlay.add(spinnerMid)
        overlay.add(spinner)

        // === 3. 底部 4 条均衡器波形 ===
        const barHeights = [10, 18, 14, 8]
        for (let i = 0; i < 4; i++) {
          const bar = new Rect({
            width: 4,
            height: barHeights[i],
            cornerRadius: 2,
            fill: this.withAlpha(accent, 0.85)
          })
          waveBars.push(bar)
          overlay.add(bar)
        }

        // === 4. 状态文字 "AI 生成中..."  ===
        loadingText = new Text({
          text: 'AI 生成中…',
          x: 4,
          width: w - 8,
          multiline: true,
          lineHeight: 16,
          textAlign: 'center',
          verticalAlign: 'middle',
          textOverflow: 'ellipsis',
          fill: 'rgba(255, 255, 255, 0.85)',
          fontSize: 12,
          fontFamily: CANVAS_FONT_FAMILY
        })
        overlay.add(loadingText)
      } else if (state === 'error') {
        // 错误态：仅显示状态文字 + 橘色浮层，不需要错误图标
        loadingText = this.buildGenErrorText(message, w, h)
        overlay.add(loadingText)
      }
      record.spinner = spinner
      record.spinnerMid = spinnerMid
      record.pulseGlow = pulseGlow
      record.pulseCore = pulseCore
      record.loadingText = loadingText
      record.state = state as 'loading' | 'error'
      this.repositionGenOverlay(record)
      group.add(overlay)
      this.maybeStartGenSpinner()
      // 首次挂遮罩后整层重绘：避免节点刚创建/刚改尺寸时的局部旧帧残留在遮罩边缘（重影）
      this.forceFullRepaint()
      return
    }

    // 更新已有遮罩：底色切换、状态文字更新，并按最新尺寸重新定位（防缩放错位抖动）
    existing.state = state as 'loading' | 'error'
    existing.width = w
    existing.height = h
    const bg = existing.overlay.children?.find(
      child => (child as unknown as { data?: Record<string, unknown> }).data?.isGenMask === true
    ) as Rect | undefined
    if (bg) {
      ;(bg as unknown as { width: number }).width = w
      ;(bg as unknown as { height: number }).height = h
      ;(bg as unknown as { fill: string }).fill =
        state === 'error' ? 'rgba(245, 158, 66, 0.12)' : 'rgba(0, 0, 0, 0.55)'
    }
    if (state === 'loading' && !existing.spinner) {
      // 重新进入 loading 态：补全动效子元素
      existing.spinnerMid = new Path({
        path: '',
        stroke: accent,
        strokeWidth: 3,
        strokeCap: 'round',
        fill: 'none'
      })
      existing.spinner = new Path({
        path: '',
        stroke: '#ffffff',
        strokeWidth: 2.5,
        strokeCap: 'round',
        fill: 'none'
      })
      existing.pulseGlow = new Ellipse({
        fill: this.withAlpha(accent, 0.25),
        stroke: this.withAlpha(accent, 0.6),
        strokeWidth: 1
      })
      existing.pulseCore = new Ellipse({
        fill: 'rgba(255, 255, 255, 0.9)'
      })
      const barHeights = [10, 18, 14, 8]
      existing.waveBars = []
      for (let i = 0; i < 4; i++) {
        const bar = new Rect({
          width: 4,
          height: barHeights[i],
          cornerRadius: 2,
          fill: this.withAlpha(accent, 0.85)
        })
        existing.waveBars.push(bar)
        existing.overlay.add(bar)
      }
      existing.overlay.add(existing.spinnerMid)
      existing.overlay.add(existing.spinner)
      existing.overlay.add(existing.pulseGlow)
      existing.overlay.add(existing.pulseCore)
      this.maybeStartGenSpinner()
    } else if (state === 'error') {
      // 错误态：移除 loading 动效所有子元素
      if (existing.spinner) {
        existing.spinner.remove()
        existing.spinner = null
      }
      if (existing.spinnerMid) {
        existing.spinnerMid.remove()
        existing.spinnerMid = null
      }
      if (existing.pulseGlow) {
        existing.pulseGlow.remove()
        existing.pulseGlow = null
      }
      if (existing.pulseCore) {
        existing.pulseCore.remove()
        existing.pulseCore = null
      }
      for (const bar of existing.waveBars) bar.remove()
      existing.waveBars = []
      this.clearSkillProgress(existing)
      this.maybeStopGenSpinner()
    }
    // 更新状态文字
    if (existing.loadingText) {
      if (state === 'loading') {
        existing.loadingText.text = 'AI 生成中…'
        existing.loadingText.fill = 'rgba(255, 255, 255, 0.85)'
        existing.loadingText.fontSize = 12
        existing.loadingText.lineHeight = 16
        existing.loadingText.textOverflow = 'ellipsis'
        existing.loadingText.width = w - 8
        existing.loadingText.x = 4
      } else {
        existing.loadingText.text = this.wrapErrorText(message || '生成失败')
        existing.loadingText.fill = 'rgba(255, 226, 188, 1)'
        existing.loadingText.fontSize = 12
        // 占满整卡水平居中，与 buildGenErrorText 保持一致（lineHeight 不一致会导致选中/取消重绘时位置波动）
        existing.loadingText.lineHeight = 17
        existing.loadingText.textAlign = 'center'
        existing.loadingText.x = 0
        existing.loadingText.width = w
      }
    }
    // 按最新尺寸重新居中定位所有子元素（画布/节点缩放后自动跟随，消除抖动）
    this.repositionGenOverlay(existing)
    // 尺寸变化后整层重绘：旧尺寸遮罩区域若未被清干净，会在卡片边缘留下"重影"
    this.forceFullRepaint()
  }

  /**
   * 更新 Skill 节点运行进度条（位于运行动画下方，内容由外部上报）：
   * - 首次上报时在遮罩内懒创建：轨道 + 已填充 + 状态文字
   * - percent 0~100 映射填充宽度；status='success' 填满并展示"执行完成"；
   *   status='fail' 结束进度条（移除显示，节点随后进入 error 态）
   * 仅当节点正处于 loading（有生成遮罩且未进入 error）时生效，否则静默忽略。
   */
  updateSkillProgress(
    id: string,
    info: { percent?: number; message?: string; steps?: string[]; status?: 'running' | 'success' | 'fail' }
  ): void {
    const rec = this.genOverlays.get(id)
    if (!rec || rec.state !== 'loading') return
    const w = rec.width || 0
    if (!w) return
    // 主题色：进度条随 --mc-accent 变化
    const accent = this.config.getColors().accent
    const barW = w * 0.7
    const barX = (w - barW) / 2
    // 置于"AI 生成中…"（cy+64）下方，避免文字与进度条节点/标题重叠
    const barY = rec.cy + 92
    const clamp100 = (v: number) => Math.max(0, Math.min(100, v))
    let percent = typeof info.percent === 'number' ? clamp100(info.percent) : 0
    if (info.status === 'success') percent = 100
    if (info.status === 'fail') {
      this.clearSkillProgress(rec)
      return
    }

    // ---- 步骤进度条：多节点（圆点）分布在轨道上，节点下方显示文字 ----
    const steps = info.steps && info.steps.length ? info.steps : null
    if (steps) {
      const n = steps.length
      const stepX = (i: number) => (n === 1 ? barX : barX + i * (barW / (n - 1)))
      const activeIdx = n === 1 ? 0 : Math.round((percent / 100) * (n - 1))
      rec.steps = steps
      rec.stepPercent = percent
      // 轨道 + 填充（懒创建一次）
      if (!rec.progressTrack) {
        rec.progressTrack = new Rect({
          x: barX,
          y: barY,
          width: barW,
          height: 4,
          cornerRadius: 2,
          fill: 'rgba(255, 255, 255, 0.2)',
          hittable: false
        })
        rec.progressFill = new Rect({
          x: barX,
          y: barY,
          width: 0,
          height: 4,
          cornerRadius: 2,
          fill: accent,
          hittable: false
        })
        rec.overlay.add(rec.progressTrack)
        rec.overlay.add(rec.progressFill)
      }
      // 重建步骤节点 + 下方文字
      rec.stepNodes.forEach(node => node.remove())
      rec.stepTexts.forEach(t => t.remove())
      rec.stepNodes = []
      rec.stepTexts = []
      steps.forEach((label, i) => {
        const x = stepX(i)
        const dot = new Ellipse({
          x: x - 5,
          y: barY - 3,
          width: 10,
          height: 10,
          fill: accent,
          stroke: 'rgba(255, 255, 255, 0.9)',
          strokeWidth: 1.5,
          hittable: false
        })
        const t = new Text({
          x: x - 60,
          y: barY + 12,
          width: 120,
          textAlign: 'center',
          fontSize: 11,
          lineHeight: 15,
          fill: 'rgba(255, 255, 255, 0.75)',
          fontFamily: CANVAS_FONT_FAMILY,
          hittable: false
        })
        t.text = label
        rec.stepNodes.push(dot)
        rec.stepTexts.push(t)
        rec.overlay.add(dot)
        rec.overlay.add(t)
      })
      // 高亮当前步骤：已过→绿实心，当前→白实心绿描边，未到→半透明灰；文字同步加亮加粗
      rec.stepNodes.forEach((dot, i) => {
        if (i < activeIdx) {
          dot.fill = accent
          dot.stroke = 'rgba(255, 255, 255, 0.3)'
        } else if (i === activeIdx) {
          dot.fill = '#ffffff'
          dot.stroke = accent
        } else {
          dot.fill = 'rgba(255, 255, 255, 0.3)'
          dot.stroke = 'rgba(255, 255, 255, 0.3)'
        }
        const t = rec.stepTexts[i]
        t.fill = i === activeIdx ? 'rgba(255, 255, 255, 0.95)' : 'rgba(255, 255, 255, 0.55)'
        ;(t as unknown as { fontWeight: string | number }).fontWeight = i === activeIdx ? 600 : 400
      })
      // 填充从起点铺到当前节点
      const fillEnd = stepX(activeIdx)
      ;(rec.progressFill as unknown as { x: number }).x = barX
      ;(rec.progressFill as unknown as { width: number }).width = Math.max(0, fillEnd - barX)
      // 步骤模式不使用上层说明文字（每节点自带文字）
      if (rec.progressText) {
        rec.progressText.remove()
        rec.progressText = null
      }
      return
    }

    // ---- 单一进度条：track + fill + message/percent ----
    if (!rec.progressTrack) {
      rec.progressTrack = new Rect({
        x: barX,
        y: barY + 30,
        width: barW,
        height: 4,
        cornerRadius: 2,
        fill: 'rgba(255, 255, 255, 0.25)',
        hittable: false
      })
      rec.progressFill = new Rect({
        x: barX,
        y: barY + 30,
        width: 0,
        height: 4,
        cornerRadius: 2,
        fill: accent,
        hittable: false
      })
      rec.progressText = new Text({
        x: 0,
        width: w,
        textAlign: 'center',
        fontSize: 11,
        lineHeight: 16,
        fill: 'rgba(255, 255, 255, 0.9)',
        fontFamily: CANVAS_FONT_FAMILY,
        hittable: false
      })
      rec.overlay.add(rec.progressTrack)
      rec.overlay.add(rec.progressFill)
      rec.overlay.add(rec.progressText)
    }
    ;(rec.progressFill as unknown as { width: number }).width = barW * (percent / 100)
    const label = info.message || ''
    if (rec.progressText) {
      rec.progressText.text =
        label || (percent > 0 ? `${Math.round(percent)}%` : '')
    }
  }

  /** 移除 Skill 进度条元素（失败/结束时调用），并清空引用 */
  private clearSkillProgress(rec: {
    overlay: Group
    progressTrack: Rect | null
    progressFill: Rect | null
    progressText: Text | null
    stepNodes: Ellipse[]
    stepTexts: Text[]
    steps: string[] | null
  }): void {
    if (rec.progressTrack) rec.progressTrack.remove()
    if (rec.progressFill) rec.progressFill.remove()
    if (rec.progressText) rec.progressText.remove()
    rec.stepNodes.forEach(node => node.remove())
    rec.stepTexts.forEach(t => t.remove())
    rec.progressTrack = null
    rec.progressFill = null
    rec.progressText = null
    rec.stepNodes = []
    rec.stepTexts = []
    rec.steps = null
  }

  /**
   * 错误文案手动断行：每行 maxChars 个字符，最多 maxLines 行，超长截断加省略号。
   * 不依赖 Leafer 的 textWrap/breakWords（长错误码 token 断行不可靠），手动插入换行保证不超卡片宽度。
   */
  private wrapErrorText(message: string, maxChars = 30, maxLines = 3): string {
    const clean = (message || '生成失败').trim()
    if (clean.length <= maxChars) return clean
    const lines: string[] = []
    let rest = clean
    while (rest.length > maxChars && lines.length < maxLines - 1) {
      lines.push(rest.slice(0, maxChars))
      rest = rest.slice(maxChars)
    }
    if (rest.length > maxChars) rest = rest.slice(0, maxChars - 1) + '…'
    lines.push(rest)
    return lines.join('\n')
  }

  /** 构建错误态状态文字：整卡水平居中 + 限宽换行 + 超长省略，且向下偏移错开居中默认 ICON */
  private buildGenErrorText(message: string | undefined, w: number, h: number): Text {
    return new Text({
      text: this.wrapErrorText(message || '生成失败'),
      x: 0,
      y: Math.floor(h / 2) + 40,
      width: w,
      multiline: true,
      lineHeight: 17,
      textAlign: 'center',
      verticalAlign: 'middle',
      fill: 'rgba(255, 226, 188, 1)',
      fontSize: 12,
      fontWeight: '600',
      fontFamily: CANVAS_FONT_FAMILY
    })
  }

  /** 按记录中最新 cx/cy/width/height 重新定位遮罩全部子元素 */
  private repositionGenOverlay(o: NonNullable<ReturnType<Map<string, any>['get']>>): void {
    const cx = o.width / 2
    const cy = o.height / 2
    o.cx = cx
    o.cy = cy
    if (o.pulseGlow) {
      ;(o.pulseGlow as unknown as { x: number }).x = cx - 18
      ;(o.pulseGlow as unknown as { y: number }).y = cy - 28
      ;(o.pulseGlow as unknown as { width: number }).width = 36
      ;(o.pulseGlow as unknown as { height: number }).height = 36
      o.pulseGlow.scale = 1
    }
    if (o.pulseCore) {
      ;(o.pulseCore as unknown as { x: number }).x = cx - 5
      ;(o.pulseCore as unknown as { y: number }).y = cy - 15
      ;(o.pulseCore as unknown as { width: number }).width = 10
      ;(o.pulseCore as unknown as { height: number }).height = 10
      o.pulseCore.scale = 1
    }
    if (o.spinnerMid) o.spinnerMid.path = buildArcPath(cx, cy, 32, Math.PI * 0.5, Math.PI * 1.1)
    if (o.spinner) o.spinner.path = buildArcPath(cx, cy, 20, 0, Math.PI * 1.7)
    if (o.waveBars && o.waveBars.length) {
      const barY = cy + 36
      o.waveBars.forEach((bar: Rect, i: number) => {
        ;(bar as unknown as { x: number }).x = cx - 22 + i * 14
        ;(bar as unknown as { y: number }).y = barY - (bar as unknown as { height: number }).height / 2
      })
    }
    if (o.loadingText) {
      if (o.state === 'loading') {
        ;(o.loadingText as unknown as { y: number }).y = cy + 64
      } else {
        // 错误态：水平居中（x:0 占满宽度）并下移错开居中默认 ICON
        ;(o.loadingText as unknown as { y: number }).y = cy + 40
      }
    }
    // skill 进度条：置于运行动画下方，随遮罩尺寸重新居中
    if ((o as unknown as { stepNodes?: Ellipse[] }).stepNodes?.length) {
      const w = o.width
      const barW = w * 0.7
      const barX = (w - barW) / 2
      const barY = cy + 92
      const dots = (o as unknown as { stepNodes: Ellipse[] }).stepNodes
      const texts = (o as unknown as { stepTexts: Text[] }).stepTexts
      const steps = (o as unknown as { steps: string[] | null }).steps ?? []
      const n = steps.length || dots.length
      const stepX = (i: number) => (n === 1 ? barX : barX + i * (barW / (n - 1)))
      const percent = (o as unknown as { stepPercent: number }).stepPercent || 0
      const activeIdx = n === 1 ? 0 : Math.round((percent / 100) * (n - 1))
      if (o.progressTrack) {
        ;(o.progressTrack as unknown as { x: number }).x = barX
        ;(o.progressTrack as unknown as { width: number }).width = barW
      }
      dots.forEach((dot, i) => {
        ;(dot as unknown as { x: number }).x = stepX(i) - 5
        ;(dot as unknown as { y: number }).y = barY - 3
      })
      texts.forEach((t, i) => {
        ;(t as unknown as { x: number }).x = stepX(i) - 60
        ;(t as unknown as { y: number }).y = barY + 12
      })
      if (o.progressFill) {
        const fillEnd = stepX(activeIdx)
        ;(o.progressFill as unknown as { x: number }).x = barX
        ;(o.progressFill as unknown as { width: number }).width = Math.max(0, fillEnd - barX)
      }
    } else if (o.progressTrack && o.progressFill && o.progressText) {
      const barW = o.width * 0.7
      const barX = (o.width - barW) / 2
      const barY = cy + 30 + 92
      ;(o.progressTrack as unknown as { x: number }).x = barX
      ;(o.progressTrack as unknown as { y: number }).y = barY
      ;(o.progressTrack as unknown as { width: number }).width = barW
      ;(o.progressFill as unknown as { x: number }).x = barX
      ;(o.progressFill as unknown as { y: number }).y = barY
      ;(o.progressText as unknown as { y: number }).y = barY + 12
    }
  }

  /** spinner / 呼吸 / 均衡器 综合动画循环 */
  private genSpinnerTick = (): void => {
    this.genSpinnerAngle += 0.08
    const t = this.genSpinnerAngle
    const accent = this.config.getColors().accent
    // 各动画参数随时间变化（角度单位：弧度）
    this.genOverlays.forEach(o => {
      // 1) 双环旋转：中环反向、内环正向更慢
      if (o.spinnerMid) o.spinnerMid.path = buildArcPath(o.cx, o.cy, 32, -t * 1.2 + Math.PI * 0.5, Math.PI * 1.1)
      if (o.spinner) o.spinner.path = buildArcPath(o.cx, o.cy, 20, t * 0.9, Math.PI * 1.7)

      // 2) 中心呼吸光晕：scale 1.0~1.3 + opacity 0.7~1.0
      if (o.pulseGlow) {
        const breath = 1 + 0.3 * Math.sin(t * 2.0)
        o.pulseGlow.scale = breath
        const alpha = 0.4 + 0.3 * (0.5 + 0.5 * Math.sin(t * 2.0))
        ;(o.pulseGlow as unknown as { fill: string }).fill = `${this.withAlpha(accent, alpha)}`
        ;(o.pulseGlow as unknown as { stroke: string }).stroke = `${this.withAlpha(accent, alpha * 0.8)}`
      }
      if (o.pulseCore) {
        const coreBreath = 0.8 + 0.4 * (0.5 + 0.5 * Math.sin(t * 2.0 + 0.3))
        o.pulseCore.scale = coreBreath
        ;(o.pulseCore as unknown as { fill: string }).fill = `rgba(255, 255, 255, ${(0.7 + 0.3 * (0.5 + 0.5 * Math.sin(t * 2.0))).toFixed(2)})`
      }

      // 3) 4 条均衡器：每条不同相位/频率，上下伸缩
      if (o.waveBars.length) {
        const barY = o.cy + 36
        for (let i = 0; i < o.waveBars.length; i++) {
          const bar = o.waveBars[i]
          const amp = 8 + (i % 2) * 4
          const freq = 1.5 + i * 0.3
          const phase = i * 0.7
          const h = 12 + amp * Math.sin(t * freq + phase)
          bar.height = Math.max(4, h)
          bar.y = barY - bar.height / 2
        }
      }
    })
    this.genSpinnerRaf = requestAnimationFrame(this.genSpinnerTick)
  }

  private maybeStartGenSpinner(): void {
    if (this.genSpinnerRaf == null) {
      this.genSpinnerAngle = 0
      this.genSpinnerRaf = requestAnimationFrame(this.genSpinnerTick)
    }
  }

  private maybeStopGenSpinner(): void {
    if (this.genSpinnerRaf != null) {
      let anySpinner = false
      this.genOverlays.forEach(o => {
        if (o.spinner) anySpinner = true
      })
      if (!anySpinner) {
        cancelAnimationFrame(this.genSpinnerRaf)
        this.genSpinnerRaf = null
      }
    }
  }

  /** 绑定节点交互事件 */
  private bindNodeEvents(id: string, group: Group) {
    group.on('drag.start', (e: unknown) => {
      const ev = e as { altKey?: boolean; nativeEvent?: PointerEvent }
      const altKey = !!(ev?.altKey ?? ev?.nativeEvent?.altKey)
      this.config.onNodeDragStart?.(id, altKey)
    })
    group.on('drag', () => {
      // 读取存储位置（__.x / __.y），而非 layout 的 group.x / group.y。
      // 后者 = 存储值 + boxBounds 偏移；标题浮在 y=-28 会使偏移非 0，
      // 导致与 state 中存储的位置不一致（组拖拽 delta 会偏 28px）。
      const { x, y } = this.getStoredPosition(group)
      this.refreshEdgesForNode(id)
      this.config.onNodeDrag?.(id, x, y)
    })
    group.on('drag.end', () => {
      const { x, y } = this.getStoredPosition(group)
      this.config.onNodeDragEnd?.(id, x, y)
    })
    group.on('tap', (e: unknown) => {
      // 超级故事板详情（B 模式）顶部环节 tab：命中时切换当前详情 tab，不进入选中逻辑
      const tapEv0 = e as { target?: { data?: Record<string, unknown> } }
      const tabKey = tapEv0?.target?.data?.[STORYBOARD_TAB_ROLE_KEY] as string | undefined
      if (tabKey) {
        this.config.onNodeStoryboardTabTap?.(id, tabKey)
        return
      }
      // 超级故事板环节行：命中时触发就地编辑回调，不进入选中逻辑
      const tapEv = e as { target?: { data?: Record<string, unknown> } }
      const stageKey = tapEv?.target?.data?.[STORYBOARD_STAGE_ROLE_KEY] as string | undefined
      if (stageKey) {
        this.config.onNodeStoryboardStageTap?.(id, stageKey)
        return
      }
      // 超级故事板「详情」按钮：放大打开详情面板
      const expandBtn = tapEv?.target?.data?.[STORYBOARD_EXPAND_ROLE_KEY]
      if (expandBtn) {
        this.config.onNodeStoryboardExpand?.(id)
        return
      }
      // 节点内嵌操作按钮（上传/更换）：命中时触发回调，不进入选中逻辑
      const ev = e as { target?: { data?: Record<string, unknown> } }
      const action = ev?.target?.data?.[ACTION_BTN_ROLE_KEY] as 'upload' | 'change' | 'gifToggle' | undefined
      if (action === 'upload' || action === 'change') {
        this.config.onNodeActionTap?.(id, action)
        return
      }
      // GIF 节点：播放/暂停切换（暂停后画布停在当前帧，恢复后继续循环）
      if (action === 'gifToggle') {
        this.toggleGifPlayback(id)
        return
      }
      // 生成历史入口图标（卡片右上角时钟图标，位于「上传/更换」按钮右侧）：展开历史版本平铺面板
      if (ev?.target?.data?.[GEN_HISTORY_BTN_ROLE_KEY] === 'open') {
        this.config.onGenHistoryOpen?.(id)
        return
      }
      // 生成历史叠层角标：命中时展开外部历史卡片，不进入选中逻辑
      if (ev?.target?.data?.[GEN_HISTORY_ROLE_KEY] === 'open') {
        this.config.onGenHistoryOpen?.(id)
        return
      }
      // 兜底：pick 落到叠层边缘的其它子元素（主卡/标题）时，用卡片本地坐标二次判定
      if (this.hitGenHistoryStack(group, e)) {
        this.config.onGenHistoryOpen?.(id)
        return
      }
      // 资产节点：点中图片右上角「参考图」勾选框 → 切换该视图是否作为下游参考图
      const assetRefId = this.hitAssetRefToggle(group, e)
      if (assetRefId) {
        this.config.onAssetRefToggle?.(id, assetRefId)
        const rEv = e as { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }
        this.config.onNodeClick?.(id, {
          shift: !!rEv?.shiftKey,
          ctrl: !!(rEv?.ctrlKey || rEv?.metaKey)
        })
        return
      }
      // 资产节点：点中变体网格中的某张图 → 选中（供下游作为参考）；未点中则不拦截
      const assetVariantId = this.hitAssetVariant(group, e)
      if (assetVariantId) {
        this.config.onAssetVariantTap?.(id, assetVariantId)
        // 点击变体图同样视为选中该节点（否则面板不会随点击出现）
        const aEv = e as { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }
        this.config.onNodeClick?.(id, {
          shift: !!aEv?.shiftKey,
          ctrl: !!(aEv?.ctrlKey || aEv?.metaKey)
        })
        return
      }
      // 视频融合节点：序列命中区元素不参与 Leafer pick，交互统一用卡片本地坐标换算
      const vfSlot = this.hitVfSeqSlot(group, e)
      if (vfSlot) {
        this.config.onVideoFusionSeqTap?.(id, vfSlot.videoId)
        return
      }
      if (this.hitVfSubmitButton(group, e)) {
        this.config.onVideoFusionSubmit?.(id)
        return
      }
      if (this.hitVfExportButton(group, e)) {
        this.config.onVideoFusionExport?.(id)
        return
      }
      // 脚本节点行操作（删行/添加行）：命中时触发回调，不进入选中逻辑
      const rowAction = ev?.target?.data?.[SCRIPT_ROW_ACTION_ROLE_KEY] as string | undefined
      if (rowAction === 'delete' || rowAction === 'add') {
        this.config.onScriptRowAction?.(id, rowAction, ev?.target?.data?.rowId as string | undefined)
        return
      }
      // 脚本节点可编辑单元格：单击仅选中节点（编辑器由双击 double_tap 打开），
      // 避免首击即弹编辑器导致 HTML 浮层抢焦点、双击无法触发 double_tap（「双击失效」根因）
      if (ev?.target?.data?.[SCRIPT_CELL_ROLE_KEY] === 'edit') {
        this.config.onNodeClick?.(id, { shift: false, ctrl: false })
        return
      }
      // 节点选中（媒体控件 tap 由 NodeMediaUI 在同事件中先处理并 stop）
      const cEv = e as { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }
      // 「不可见区域不参与命中」兜底：点击落在本节点卡片之外的透明命中区
      // （最典型的是标题文字的整行命中盒、资源节点勾选热区外侧）时，
      // 若该位置实际属于另一张节点的可见卡片，则命中那张卡片，避免上层透明区抢点击。
      // 使用 DOM 客户端坐标换算世界坐标，避免依赖 Leafer 的 local 坐标语义。
      const tapClient = e as { clientX?: unknown; clientY?: unknown }
      if (typeof tapClient?.clientX === 'number' && typeof tapClient?.clientY === 'number') {
        const wp = this.clientToWorld(tapClient.clientX, tapClient.clientY)
        if (wp) {
          const covering = this.nodesCoveringPoint(wp.x, wp.y)
          const topId = this.getTopNodeOfSet(covering)
          if (topId && topId !== id) {
            this.config.onNodeClick?.(topId, {
              shift: !!cEv?.shiftKey,
              ctrl: !!(cEv?.ctrlKey || cEv?.metaKey)
            })
            return
          }
        }
      }
      this.config.onNodeClick?.(id, {
        shift: !!cEv?.shiftKey,
        ctrl: !!(cEv?.ctrlKey || cEv?.metaKey)
      })
    })
    group.on('double_tap', (e: unknown) => {
      const ev = e as {
        getLocalPoint?: (relative?: unknown) => { x: number; y: number }
        target?: { data?: Record<string, unknown> }
      }
      // 脚本节点：双击命中单元格命中区时打开编辑器（target.data 直读，免坐标换算）
      if (ev?.target?.data?.[SCRIPT_CELL_ROLE_KEY] === 'edit') {
        this.config.onScriptCellDoubleTap?.(
          id,
          ev?.target?.data?.rowId as string,
          ev?.target?.data?.col as string
        )
        return
      }
      // 用命中坐标判断双击是否落在标题视觉区（卡片上方 y < 0），而非依赖事件
      // target 的 data.isTitle 标记：标题 Text 的命中盒与视觉渲染位置存在偏移，
      // data 判断会把"点击卡片顶部内侧"误判为标题，导致文本编辑器无法弹出。
      let isTitle = false
      try {
        const local = ev?.getLocalPoint?.(group)
        if (local && Number.isFinite(local.x) && Number.isFinite(local.y)) {
          const b = this.getCardBounds(group)
          // getLocalPoint(group) 返回世界坐标，减一次卡片 bounds 得卡片本地坐标
          //（标题在卡片上方，本地 y < 0）
          const relX = local.x - b.x
          const relY = local.y - b.y
          isTitle = relY < 0 && relX >= 0 && relX <= b.width
        }
      } catch {
        // 坐标获取失败时退回旧逻辑
        isTitle = ev?.target?.data?.isTitle === true
      }
      if (isTitle) {
        this.config.onNodeTitleDoubleTap?.(id)
      } else {
        this.config.onNodeDoubleTap?.(id)
      }
    })
    // 视频融合节点：序列项拖拽排序
    this.bindVideoFusionSeqDrag(id, group)
  }

  /** 获取节点 Group 中的视频融合序列项集合（按序号排序） */
  private getSeqShells(group: Group): Array<{ shell: Group; idx: number; videoId: string }> {
    const out: Array<{ shell: Group; idx: number; videoId: string }> = []
    const children = (group as unknown as { children: unknown[] }).children ?? []
    for (const child of children) {
      const g = child as unknown as {
        children?: unknown[]
        add?: unknown
        data?: Record<string, unknown>
      }
      if (!g.children) continue
      for (const sub of g.children) {
        const el = sub as { data?: Record<string, unknown> }
        const idx = el?.data?.[VIDEO_FUSION_SEQ_ROLE_KEY]
        if (typeof idx === 'number' && el?.data?.videoId) {
          out.push({ shell: g as unknown as Group, idx, videoId: el.data.videoId as string })
        }
      }
    }
    return out.sort((a, b) => a.idx - b.idx)
  }

  /**
   * 视频融合节点序列拖拽排序（坐标命中版）：
   * 序列命中区元素不参与 Leafer pick（嵌套在 hittable:false 的 shell 内，pick 无法命中，
   * 真实手势不触发），因此绑定 group 级 pointer.down，用卡片本地坐标换算命中槽位
   * （与脚本单元格 tap/双击同一坐标模式）。命中后禁用节点拖拽 → window pointermove
   * 计算目标槽位并实时重排 → pointerup 提交排序。
   */
  private bindVideoFusionSeqDrag(id: string, group: Group): void {
    if (this.getSeqShells(group).length === 0) return
    group.on('pointer.down', (e: unknown) => {
      const slot = this.hitVfSeqSlot(group, e)
      if (!slot) return
      const pEv = e as { clientX?: number; clientY?: number; stop?: () => void }
      pEv.stop?.()
      this.startVfSeqDrag(id, group, slot.videoId, pEv.clientX ?? 0, pEv.clientY ?? 0)
    })
  }

  /** 由 Leafer 事件取卡片本地坐标（实测 getLocalPoint(group) 返回世界坐标，减一次卡片 bounds 得本地） */
  private getVfLocalPoint(group: Group, ev: unknown): { x: number; y: number } | null {
    const e = ev as { getLocalPoint?: (relative?: unknown) => { x: number; y: number } }
    try {
      const local = e?.getLocalPoint?.(group)
      if (!local || !Number.isFinite(local.x) || !Number.isFinite(local.y)) return null
      const b = this.getCardBounds(group)
      if (!b) return null
      return { x: local.x - b.x, y: local.y - b.y }
    } catch {
      return null
    }
  }

  /** 卡片本地坐标 → 生成历史叠层角标命中（点偏或 pick 落到非命中子元素时兜底） */
  private hitGenHistoryStack(group: Group, ev: unknown): boolean {
    const gd = (group as unknown as { data?: Record<string, unknown> }).data
    const rect = gd?.[GEN_HISTORY_HIT_KEY] as
      | { x: number; y: number; width: number; height: number }
      | undefined
    if (!rect) return false
    // 仅排除交互控件（四角缩放热区、标题、媒体控件栏），其余位置（主卡底板/图片/空白）均可兜底判定
    const td = (ev as { target?: { data?: Record<string, unknown> } })?.target?.data
    if (td?.[NODE_RESIZE_HANDLE_ROLE] !== undefined) return false
    if (td?.['isTitle'] === true) return false
    // 视频/音频节点底部为播放控件栏，其命中区与右下角角标命中区重叠，须让位给播放/音量等控件
    if (td?.[MEDIA_ROLE_KEY] !== undefined) return false
    const local = this.getVfLocalPoint(group, ev)
    if (!local) return false
    return (
      local.x >= rect.x &&
      local.x <= rect.x + rect.width &&
      local.y >= rect.y &&
      local.y <= rect.y + rect.height
    )
  }

  /** 卡片本地坐标 → 资产节点变体网格命中（返回变体 id，未命中返回 null） */
  private hitAssetVariant(group: Group, ev: unknown): string | null {
    const gd = (group as unknown as { data?: Record<string, unknown> }).data
    const grid = gd?.[ASSET_GRID_HIT_KEY] as
      | { x: number; y: number; cellW: number; cellH: number; gap: number; cols: number; ids: string[] }
      | undefined
    if (!grid || grid.ids.length === 0) return null
    const local = this.getVfLocalPoint(group, ev)
    if (!local) return null
    const col = Math.floor((local.x - grid.x) / (grid.cellW + grid.gap))
    const row = Math.floor((local.y - grid.y) / (grid.cellH + grid.gap))
    if (col < 0 || col >= grid.cols || row < 0) return null
    const idx = row * grid.cols + col
    return grid.ids[idx] ?? null
  }

  /**
   * 卡片本地坐标 → 资产节点变体图右上角「参考图」勾选框命中（返回变体 id）。
   * 勾选框几何需与 node-definitions 中绘制保持一致：图片右上角 16×16，外边距 4。
   */
  private hitAssetRefToggle(group: Group, ev: unknown): string | null {
    const gd = (group as unknown as { data?: Record<string, unknown> }).data
    const grid = gd?.[ASSET_GRID_HIT_KEY] as
      | { x: number; y: number; cellW: number; cellH: number; gap: number; cols: number; ids: string[] }
      | undefined
    if (!grid || grid.ids.length === 0) return null
    const local = this.getVfLocalPoint(group, ev)
    if (!local) return null
    const col = Math.floor((local.x - grid.x) / (grid.cellW + grid.gap))
    const row = Math.floor((local.y - grid.y) / (grid.cellH + grid.gap))
    if (col < 0 || col >= grid.cols || row < 0) return null
    const variantId = grid.ids[row * grid.cols + col]
    if (!variantId) return null
    const cellX = grid.x + col * (grid.cellW + grid.gap)
    const cellY = grid.y + row * (grid.cellH + grid.gap)
    // 勾选框区域（绘制坐标：imgX=x+3、imgY=y+3，boxX=imgX+imgW-20、boxY=imgY+4）
    const boxX = cellX + grid.cellW - 23
    const boxY = cellY + 7
    // 命中热区略微外扩 2px，方便点击
    if (local.x < boxX - 2 || local.x > boxX + 18) return null
    if (local.y < boxY - 2 || local.y > boxY + 18) return null
    return variantId
  }

  /** 卡片本地坐标 → 序列槽位命中（返回槽位下标与视频源 id，未命中返回 null） */
  private hitVfSeqSlot(group: Group, ev: unknown): { idx: number; videoId: string } | null {
    if ((group as unknown as { data?: Record<string, unknown> }).data?.kind !== 'videofusion') return null
    const set = this.getSeqShells(group)
    if (set.length === 0) return null
    const local = this.getVfLocalPoint(group, ev)
    if (!local) return null
    const b = this.getCardBounds(group)
    if (!b) return null
    const cols = Math.max(1, Math.floor((b.width - VF_THUMB_PAD * 2) / VF_THUMB_OFFSET))
    const gridTop = videoFusionPlayerHeight(b.height) + VF_SEQ_HEADER_H
    const row = Math.floor((local.y - gridTop) / (VF_THUMB_H + VF_THUMB_GAP))
    const col = Math.floor((local.x - VF_THUMB_PAD) / VF_THUMB_OFFSET)
    if (row < 0 || col < 0 || col >= cols) return null
    const idx = row * cols + col
    if (idx >= set.length) return null
    return { idx, videoId: set[idx].videoId }
  }

  /** 卡片本地坐标 → 「导出」按钮命中（按钮位于「融合」按钮左侧，序列标题行） */
  private hitVfExportButton(group: Group, ev: unknown): boolean {
    if ((group as unknown as { data?: Record<string, unknown> }).data?.kind !== 'videofusion') return false
    const local = this.getVfLocalPoint(group, ev)
    if (!local) return false
    const b = this.getCardBounds(group)
    if (!b) return false
    const submitX = b.width - VF_THUMB_PAD - VF_SUBMIT_W
    const btnX = submitX - VF_BTN_GAP - VF_EXPORT_W
    const btnY = videoFusionPlayerHeight(b.height) + 4
    return (
      local.x >= btnX &&
      local.x <= btnX + VF_EXPORT_W &&
      local.y >= btnY &&
      local.y <= btnY + VF_EXPORT_H
    )
  }

  /** 卡片本地坐标 → 「融合」按钮命中（按钮位于序列标题行右侧） */
  private hitVfSubmitButton(group: Group, ev: unknown): boolean {
    if ((group as unknown as { data?: Record<string, unknown> }).data?.kind !== 'videofusion') return false
    const local = this.getVfLocalPoint(group, ev)
    if (!local) return false
    const b = this.getCardBounds(group)
    if (!b) return false
    const btnX = b.width - VF_THUMB_PAD - VF_SUBMIT_W
    const btnY = videoFusionPlayerHeight(b.height) + 4
    return (
      local.x >= btnX &&
      local.x <= btnX + VF_SUBMIT_W &&
      local.y >= btnY &&
      local.y <= btnY + VF_SUBMIT_H
    )
  }

  /** 开始视频融合序列拖拽 */
  private startVfSeqDrag(id: string, group: Group, draggingId: string, clientX: number, clientY: number): void {
    // 结束上一次未完成的拖拽
    this.endVfSeqDrag()
    const set = this.getSeqShells(group)
    if (set.length < 2) return
    const shellsByVideo = new Map<string, Group>()
    const orderIds: string[] = []
    for (const s of set) {
      orderIds.push(s.videoId)
      shellsByVideo.set(s.videoId, s.shell)
    }
    if (!shellsByVideo.has(draggingId)) return
    // 拖拽期间禁用节点整体拖拽，避免与排序冲突
    ;(group as unknown as { draggable: boolean }).draggable = false
    const initialOrder = [...orderIds]
    const startX = clientX
    const startY = clientY
    // 位移阈值：区分「单击选中」与「拖拽排序」，避免轻微抖动即重排并重建节点
    let moved = false
    const onMove = (e: PointerEvent) => {
      if (!moved) {
        if (Math.abs(e.clientX - startX) < 6 && Math.abs(e.clientY - startY) < 6) return
        moved = true
      }
      const t = this.vfDragTargetIndex(group, e.clientX, e.clientY)
      if (t === null || t === this.vfSeqDrag?.targetIndex) return
      const state = this.vfSeqDrag
      if (!state) return
      const cur = orderIds.indexOf(state.draggingId)
      const next = [...orderIds]
      next.splice(cur, 1)
      next.splice(t, 0, state.draggingId)
      state.orderIds = next
      state.targetIndex = t
      this.reflowSeqShells(group, next, shellsByVideo)
    }
    const onUp = () => {
      const state = this.vfSeqDrag
      this.endVfSeqDrag()
      // 仅当顺序真正变化时才提交重排（重建节点）；纯点击选中不触发重建，
      // 否则节点重建会让 Leafer 的 tap 无法送达，选中描边永远不更新。
      if (state && state.orderIds.join('|') !== initialOrder.join('|')) {
        this.config.onVideoFusionSeqReorder?.(id, state.orderIds)
      }
    }
    this.vfSeqDrag = {
      nodeId: id,
      group,
      orderIds,
      shells: orderIds.map(o => shellsByVideo.get(o) ?? null),
      draggingId,
      targetIndex: orderIds.indexOf(draggingId),
      onMove,
      onUp
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  /** 结束视频融合序列拖拽（还原节点拖拽能力并解绑窗口事件） */
  private endVfSeqDrag(): void {
    const state = this.vfSeqDrag
    if (!state) return
    window.removeEventListener('pointermove', state.onMove)
    window.removeEventListener('pointerup', state.onUp)
    ;(state.group as unknown as { draggable: boolean }).draggable = true
    this.vfSeqDrag = null
  }

  /** 由客户端坐标换算序列目标槽位（卡内局部坐标 → 网格 index），不在网格内返回 null */
  private vfDragTargetIndex(group: Group, clientX: number, clientY: number): number | null {
    const leafer = this.config.getLeafer() as
      | { getWorldPointByClient?: (p: { clientX: number; clientY: number }) => { x: number; y: number } }
      | null
    if (!leafer?.getWorldPointByClient) return null
    let wp: { x: number; y: number }
    try {
      wp = leafer.getWorldPointByClient({ clientX, clientY })
    } catch {
      return null
    }
    const b = this.getCardBounds(group)
    if (!b) return null
    const lx = wp.x - b.x
    const ly = wp.y - b.y
    const gridTop = videoFusionPlayerHeight(b.height) + VF_SEQ_HEADER_H
    const cols = Math.max(1, Math.floor((b.width - VF_THUMB_PAD * 2) / VF_THUMB_OFFSET))
    const row = Math.floor((ly - gridTop) / (VF_THUMB_H + VF_THUMB_GAP))
    const col = Math.floor((lx - VF_THUMB_PAD) / VF_THUMB_OFFSET)
    const n = this.vfSeqDrag?.orderIds.length ?? 0
    if (row < 0 || col < 0 || n <= 0) return null
    const idx = row * cols + col
    return Math.max(0, Math.min(n - 1, idx))
  }

  /** 按新顺序重排序列 shell 的网格坐标 */
  private reflowSeqShells(group: Group, orderIds: string[], shellsByVideo: Map<string, Group>): void {
    const b = this.getCardBounds(group)
    if (!b) return
    const cols = Math.max(1, Math.floor((b.width - VF_THUMB_PAD * 2) / VF_THUMB_OFFSET))
    const gridTop = videoFusionPlayerHeight(b.height) + VF_SEQ_HEADER_H
    const slotH = VF_THUMB_H + VF_THUMB_GAP
    orderIds.forEach((videoId, i) => {
      const shell = shellsByVideo.get(videoId)
      if (!shell) return
      const row = Math.floor(i / cols)
      const col = i % cols
      const el = shell as unknown as { x: number; y: number }
      el.x = VF_THUMB_PAD + col * VF_THUMB_OFFSET
      el.y = gridTop + row * slotH
    })
  }

  /** 获取指定节点 Group 下的输入/输出连接点 */
  getNodePorts(id: string): Group[] {
    const group = this.nodeMap.get(id)
    if (!group) return []
    return this.findPorts(group)
  }

  /** 获取节点卡片世界坐标包围盒（无节点返回 null），供 HTML overlay（脚本单元格编辑器等）定位复用 */
  getCardWorldBounds(id: string): { x: number; y: number; width: number; height: number } | null {
    const group = this.nodeMap.get(id)
    if (!group) return null
    return this.getCardBounds(group)
  }

  /** 当前视口缩放比例（世界→客户端线性比例），供 overlay 尺寸换算 */
  getWorldScale(): number {
    const leafer = this.config.getLeafer() as
      | { zoom?: unknown; scale?: unknown }
      | undefined
    // zoom 可能是 NaN、scale 可能是 Point 对象（colW * obj = NaN 会被样式忽略），
    // 仅接受有限正数，否则回退 1（100%）
    const zoom = leafer?.zoom
    if (typeof zoom === 'number' && Number.isFinite(zoom) && zoom > 0) return zoom
    const scale = leafer?.scale
    if (typeof scale === 'number' && Number.isFinite(scale) && scale > 0) return scale
    return 1
  }

  /**
   * 读取 Group 的存储位置（leaf.__.x / leaf.__.y）。
   * 注意：group.x / group.y 是 layout 坐标 = 存储值 + boxBounds 偏移，
   * 当 Group 含负坐标子元素（如标题 y=-28）时偏移非 0，不能直接用于
   * 与 state 比较或计算 delta。统一走此方法获取真实存储位置。
   */
  private getStoredPosition(group: Group): { x: number; y: number } {
    const inner = group as unknown as {
      __?: { x?: number; y?: number }
    }
    return {
      x: inner.__?.x ?? 0,
      y: inner.__?.y ?? 0
    }
  }

  /** 将指定节点移到渲染堆栈最底部（背景之后），使其作为容器衬底 */
  sendNodeToBack(id: string): void {
    const leafer = this.config.getLeafer()
    const group = this.nodeMap.get(id)
    if (!leafer || !group) return
    const children = (leafer as unknown as { children?: unknown[] }).children || []
    let insertIndex = 0
    for (let i = 0; i < children.length; i++) {
      const data = (children[i] as unknown as { data?: Record<string, unknown> }).data
      if (data?.isBackground) {
        insertIndex = i + 1
        break
      }
    }
    try {
      ;(leafer as unknown as { addAt: (child: unknown, index: number) => void }).addAt(group, insertIndex)
    } catch {
      leafer.add(group)
    }
  }

  // -------------------- 连线 --------------------

  /** 渲染一条连线 */
  renderEdge(edge: CanvasEdgeData): Path | null {
    const leafer = this.config.getLeafer()
    if (!leafer) return null

    // 防御：若 lineMap 中残留同 id 旧连线（载入数据含重复 id 等极端情况），
    // 先移除旧视觉再重建。否则旧连线成为渲染树中的孤儿——lineMap 已指向新线，
    // 拖拽节点时旧线永远不更新（冻结在原位），与 renderNode 的同 id 防御一致
    if (this.lineMap.has(edge.id)) {
      this.removeEdge(edge.id)
    }

    const fromNode = this.nodeMap.get(edge.fromId)
    const toNode = this.nodeMap.get(edge.toId)
    if (!fromNode || !toNode) return null

    const from = this.getEdgeFromAnchor(edge)
    const to = this.getNodeAnchor(toNode, 'left')
    const colors = this.config.getColors()

    // 白色（主题感知）贝塞尔曲线，连接点位于节点垂直中部左右两侧
    const line = new Path({
      path: buildBezierPath(from, to),
      stroke: colors.connectionLine,
      strokeWidth: 2,
      endArrow: 'arrow' as any,
      hittable: false,
      data: { id: edge.id }
    })
    leafer.add(line)
    this.lineMap.set(edge.id, line)
    this.edgeDataMap.set(edge.id, edge)

    // 透明感应区（同路径加宽命中范围，hover 时显示剪刀）
    const hit = new Path({
      path: buildBezierPath(from, to),
      stroke: 'rgba(255,255,255,0)',
      strokeWidth: 12,
      hittable: true,
      data: { id: edge.id, isEdgeHit: true }
    })
    leafer.add(hit)
    this.edgeHitMap.set(edge.id, hit)

    // 剪刀图标（默认隐藏，hover 连线时显示在曲线中点，点击断开连接）
    const scissors = this.buildEdgeScissors(edge)
    leafer.add(scissors)
    this.edgeScissorsMap.set(edge.id, scissors)

    // 分支标签
    let labelText: Text | null = null
    if (edge.label) {
      const midX = (from.x + to.x) / 2
      const midY = (from.y + to.y) / 2
      labelText = new Text({
        x: midX - 20,
        y: midY - 10,
        text: edge.label,
        fill: colors.textSecondary,
        fontSize: 11,
        hittable: false
      })
      leafer.add(labelText)
      this.lineLabelMap.set(edge.id, labelText)
    }

    // 连线层级压到背景层之上、所有节点之下，避免遮挡节点影响交互
    this.sendEdgeToBack(line, labelText ?? undefined)
    this.sendEdgeToBack(hit)

    return line
  }

  /** 构建连线剪刀图标（圆底 + 剪刀符号，点击断开连接） */
  private buildEdgeScissors(edge: CanvasEdgeData): Group {
    const colors = this.config.getColors()
    const sc = new Group({
      x: 0,
      y: 0,
      visible: false,
      hittable: true,
      cursor: 'pointer',
      data: { isEdgeScissors: true, edgeId: edge.id }
    } as any)
    const bg = new Ellipse({
      width: SCISSOR_SIZE,
      height: SCISSOR_SIZE,
      fill: 'rgba(22,22,28,0.92)',
      stroke: colors.accent,
      strokeWidth: 1.4
    })
    const icon = new Path({
      path: SCISSOR_PATH,
      fill: '#ffffff',
      x: (SCISSOR_SIZE - 24 * 1.1) / 2,
      y: (SCISSOR_SIZE - 24 * 1.1) / 2,
      scaleX: 1.1,
      scaleY: 1.1
    })
    sc.add(bg)
    sc.add(icon)
    sc.on('tap', (e: any) => {
      if (this.previewMode) return
      e?.stop?.()
      const id = (sc.data as { edgeId?: string })?.edgeId
      if (id) {
        this.hideScissors()
        this.config.onEdgeCut?.(id)
      }
    })
    return sc
  }

  /** 显示某条连线的剪刀（置顶 + 定位到曲线中点），未命中时隐藏 */
  private showScissors(edgeId: string, x: number, y: number) {
    if (this.hoverEdgeId === edgeId) {
      const sc = this.edgeScissorsMap.get(edgeId)
      if (sc) {
        sc.x = x - SCISSOR_SIZE / 2
        sc.y = y - SCISSOR_SIZE / 2
      }
      return
    }
    this.hideScissors()
    this.hoverEdgeId = edgeId
    const sc = this.edgeScissorsMap.get(edgeId)
    if (sc) {
      sc.x = x - SCISSOR_SIZE / 2
      sc.y = y - SCISSOR_SIZE / 2
      sc.visible = true
      // 置顶到渲染栈最上层，确保可点击（用 addAt 而非 remove+add，避免失同步残留幽灵）
      const leafer = this.config.getLeafer()
      if (leafer) {
        try {
          const children = (leafer as unknown as { children?: unknown[] }).children || []
          ;(leafer as unknown as { addAt: (child: unknown, index: number) => void }).addAt(
            sc,
            children.length
          )
        } catch {
          // ignore
        }
      }
    }
  }

  private hideScissors() {
    if (this.hoverEdgeId) {
      const sc = this.edgeScissorsMap.get(this.hoverEdgeId)
      if (sc) sc.visible = false
      this.hoverEdgeId = null
    }
  }

  /**
   * 判断世界坐标是否落在某节点左右两侧一定距离内（剪断区域应避开此处，避免剪刀遮盖拖拽连接点）。
   * 横向余量随画布缩放自适应：缩小画布（scale<1）时剪刀图标的世界占地变大，余量同步放大，
   * 从而保证剪刀始终不会盖住节点的连接点。
   */
  private isInPortSenseArea(worldX: number, worldY: number, scale = 1): boolean {
    // 剪刀图标在画布缩放下的世界占地半宽，加上连接点感应区的半宽，作为左右让出的距离
    const clear = SCISSOR_SIZE / 2 / scale + PORT_HIT_SIZE / 2
    for (const [, group] of this.nodeMap) {
      const { x, y, width, height } = this.getCardBounds(group)
      const lx = worldX - x
      const ly = worldY - y
      // 垂直范围：覆盖节点自身高度（顶部/底部各留少量余量，与拖拽连接点的可命中高度一致）
      const pad = PORT_RADIUS
      if (ly < -pad || ly > height + pad) continue
      // 水平范围：节点左、右两侧各让出 clear 距离，剪刀不在此区间内出现
      if (lx >= -clear && lx <= clear) return true
      if (lx >= width - clear && lx <= width + clear) return true
    }
    return false
  }

  /** 判断世界坐标是否落在任一节点的卡片范围内（剪断区域应避开节点遮挡处） */
  private isInAnyNodeArea(worldX: number, worldY: number): boolean {
    for (const [, group] of this.nodeMap) {
      const { x, y, width, height } = this.getCardBounds(group)
      if (worldX >= x && worldX <= x + width && worldY >= y && worldY <= y + height) {
        return true
      }
    }
    return false
  }

  /** pointer.move 时检测是否悬停在连线上，命中则显示剪刀 */
  private handleEdgeHover = (e: any) => {
    // 预览模式：纯展示，不提供断开交互
    if (this.previewMode) return
    // 平移/缩放时抑制剪刀检测：收起当前剪刀并跳过
    if (this.hoverSuppressed) {
      this.hideScissors()
      return
    }
    // HTML 编辑覆盖层激活期间屏蔽穿透检测
    if (this.overlayHoverMask) {
      this.hideScissors()
      return
    }
    // 注意：这里不检查 draggingSourcePort——该标志在"端口拖拽释放到空白"的路径上
    // 不会及时复位（依赖外部菜单清理），一旦置位会导致剪刀永久不显示。
    // 拖拽连线过程中误显剪刀无功能危害（拖拽不会触发剪刀 tap），因此不拦截。
    const leafer = this.config.getLeafer()
    if (!leafer) return
    const scale = typeof leafer.scale === 'number' ? leafer.scale : 1
    // 坐标换算（两种来源）：
    //  - 原生 pointermove 事件：有 clientX/clientY（页面坐标）→ clientToWorld 转世界坐标
    //    （注意原生事件在 Chrome 也有 x/y，但它是 clientX 的别名，不是 canvas local 坐标）
    //  - Leafer pointer.move 事件：无 clientX，x/y 即 canvas local 坐标（相对 view 原点，
    //    不含 leafer 自身变换），减去 leafer.x/y 再除以 scale 得到 node.x/y 世界空间
    let world: { x: number; y: number } | null = null
    if (typeof e?.clientX === 'number' && typeof e?.clientY === 'number') {
      world = this.clientToWorld(e.clientX, e.clientY)
    } else if (typeof e?.x === 'number' && typeof e?.y === 'number') {
      world = { x: (e.x - (leafer.x ?? 0)) / scale, y: (e.y - (leafer.y ?? 0)) / scale }
    }
    if (!world || !Number.isFinite(world.x) || !Number.isFinite(world.y)) return
    // 命中阈值：12 世界像素（≈12 屏幕像素@100%），随缩放自适应，兼顾易用性与防误触
    const threshold = 12 / scale
    let hitEdgeId: string | null = null
    for (const [edgeId, edge] of this.edgeDataMap) {
      const fromNode = this.nodeMap.get(edge.fromId)
      const toNode = this.nodeMap.get(edge.toId)
      if (!fromNode || !toNode) continue
      const from = this.getEdgeFromAnchor(edge)
      const to = this.getNodeAnchor(toNode, 'left')
      const p = closestPointOnBezier(world, from, to)
      if (p.dist <= threshold) {
        hitEdgeId = edgeId
        break
      }
    }
    // 剪断区域避开连接点感应区与节点遮挡区：
    // 剪刀落点跟随鼠标（而不是曲线最近点），否则按钮与光标最多差一个感应阈值(12px)，
    // 视觉上就是「删除按钮和鼠标位置不对齐」；鼠标落在节点/连接点感应区时不显示。
    if (hitEdgeId && !this.isInPortSenseArea(world.x, world.y, scale) && !this.isInAnyNodeArea(world.x, world.y)) {
      this.showScissors(hitEdgeId, world.x, world.y)
    } else {
      // 鼠标落在已显示的剪刀图标范围内时保持显示，避免剪刀因离开连线 8px 阈值而"逃跑"点不到
      if (this.hoverEdgeId) {
        const sc = this.edgeScissorsMap.get(this.hoverEdgeId)
        if (sc && sc.visible) {
          const sx = sc.x ?? 0
          const sy = sc.y ?? 0
          if (
            world.x >= sx &&
            world.x <= sx + SCISSOR_SIZE &&
            world.y >= sy &&
            world.y <= sy + SCISSOR_SIZE
          ) {
            return
          }
        }
      }
      this.hideScissors()
    }
  }

  /**
   * 将连线及其标签插入到背景层之上、所有节点之下。
   * 最终画布层级（由 renderEdge + sendGroupsToBack + sendFlowBelowNodes 共同保证）：
   *   背景 → 分组节点(衬底) → 连线 + 流动光带 → 普通节点 → overlay（框选/多选框/对齐线）
   * 连线及光带在普通内容节点之下（不遮挡卡片/媒体/控件），在分组容器之上（穿过半透明分组时仍可见）。
   */
  private sendEdgeToBack(line: Path, label?: Text): void {
    const leafer = this.config.getLeafer()
    if (!leafer) return
    const children = (leafer as unknown as { children?: unknown[] }).children || []
    // 找到背景层索引，连线插入到其之后（即背景层之上、节点之下）
    let insertIndex = 0
    for (let i = 0; i < children.length; i++) {
      const data = (children[i] as unknown as { data?: Record<string, unknown> }).data
      if (data?.isBackground) {
        insertIndex = i + 1
        break
      }
    }
    try {
      const leaferWithAddAt = leafer as unknown as { addAt: (child: unknown, index: number) => void }
      // 先插标签（在后），再插线（在前），保证线在标签之上、两者都在节点之下
      if (label) leaferWithAddAt.addAt(label, insertIndex)
      leaferWithAddAt.addAt(line, insertIndex)
    } catch {
      // addAt 失败时回退到普通 add（连线会在末尾，不影响功能仅影响层级）
    }
  }

  /**
   * 将流动光带 Path 插入到对应边线正上方、所有节点之下。
   * 与 sendEdgeToBack 同层（背景层之上、节点之下），但紧贴边线之后，
   * 保证光带叠加在边线上可见、且不遮挡卡片内容。
   */
  private sendFlowBelowNodes(dash: Path, edgeLine: Path): void {
    const leafer = this.config.getLeafer()
    if (!leafer) return
    const children = (leafer as unknown as { children?: unknown[] }).children || []
    const edgeIndex = children.indexOf(edgeLine)
    try {
      const leaferWithAddAt = leafer as unknown as { addAt: (child: unknown, index: number) => void; add: (child: unknown) => void }
      if (edgeIndex >= 0) {
        // 边线之后（边线 bg+1 → 光带 bg+2 → ... 节点）保证光带在边线之上
        leaferWithAddAt.addAt(dash, edgeIndex + 1)
      } else {
        // 找不到边线时回退到背景层之上
        this.sendEdgeToBack(dash)
      }
    } catch {
      // addAt 失败时回退到普通 add（功能不受影响，仅层级可能不准）
      ;(leafer as unknown as { add: (child: unknown) => void }).add(dash)
    }
  }

  /** 移除连线 */
  removeEdge(id: string) {
    this.stopEdgeFlow(id)
    const leafer = this.config.getLeafer()
    const line = this.lineMap.get(id)
    if (line && leafer) leafer.remove(line)
    const label = this.lineLabelMap.get(id)
    if (label && leafer) leafer.remove(label)
    // 清理感应区与剪刀图标
    const hit = this.edgeHitMap.get(id)
    if (hit && leafer) leafer.remove(hit)
    const sc = this.edgeScissorsMap.get(id)
    if (sc && leafer) leafer.remove(sc)
    if (this.hoverEdgeId === id) this.hoverEdgeId = null
    this.lineMap.delete(id)
    this.lineLabelMap.delete(id)
    this.edgeDataMap.delete(id)
    this.edgeHitMap.delete(id)
    this.edgeScissorsMap.delete(id)
  }

  /** 更新连线（重新计算贝塞尔曲线路径） */
  updateEdgeLine(edge: CanvasEdgeData) {
    const line = this.lineMap.get(edge.id)
    if (!line) {
      this.renderEdge(edge)
      return
    }
    const fromNode = this.nodeMap.get(edge.fromId)
    const toNode = this.nodeMap.get(edge.toId)
    if (!fromNode || !toNode) return
    const from = this.getEdgeFromAnchor(edge)
    const to = this.getNodeAnchor(toNode, 'left')
    // 更新贝塞尔曲线路径
    const bezier = buildBezierPath(from, to)
    ;(line as unknown as { path: string }).path = bezier
    const hit = this.edgeHitMap.get(edge.id)
    if (hit) (hit as unknown as { path: string }).path = bezier
    // 若当前正 hover 该边，剪刀跟随到曲线中点
    if (this.hoverEdgeId === edge.id) {
      const sc = this.edgeScissorsMap.get(edge.id)
      if (sc) {
        const mid = bezierMid(from, to)
        sc.x = mid.x - SCISSOR_SIZE / 2
        sc.y = mid.y - SCISSOR_SIZE / 2
      }
    }

    // 更新标签位置
    const label = this.lineLabelMap.get(edge.id)
    if (label) {
      label.x = (from.x + to.x) / 2 - 20
      label.y = (from.y + to.y) / 2 - 10
    }

    // 若该边有流动动画，同步更新动画路径
    this.updateEdgeFlow(edge.id, from, to)
  }

  /** 刷新与指定节点关联的所有连线 */
  refreshEdgesForNode(nodeId: string) {
    for (const edge of this.edgeDataMap.values()) {
      if (edge.fromId === nodeId || edge.toId === nodeId) {
        this.updateEdgeLine(edge)
      }
    }
  }

  // -------------------- 选中连线流动动画 --------------------

  /**
   * 根据当前选中节点集合刷新流动动画：
   *  - 选中节点的输出连线与输入连线（前后连线）均显示流动效果
   *    - 输出端选中 → 从输出端子出发的连线流动
   *    - 输入端选中 → 汇入输入端子的连线流动
   *
   * 实现方式：在原贝塞尔连线上叠加一条同路径的高亮虚线（dashPattern + dashOffset），
   * 通过逐帧推进 dashOffset 形成沿连线从输出端流向输入端的发光光带。
   * 光带与边线同层（背景之上、节点之下），不会遮挡卡片内容。
   */
  refreshEdgeFlows(activeNodeIds: Set<string>): void {
    const targetIds = new Set<string>()
    for (const edge of this.edgeDataMap.values()) {
      // 前后连线均显示流动：输出端选中或输入端选中皆命中
      if (activeNodeIds.has(edge.fromId) || activeNodeIds.has(edge.toId)) {
        targetIds.add(edge.id)
      }
    }
    // 停止不再需要的动画
    for (const edgeId of this.lineFlowMap.keys()) {
      if (!targetIds.has(edgeId)) this.stopEdgeFlow(edgeId)
    }
    // 启动新增的动画
    for (const edgeId of targetIds) {
      if (!this.lineFlowMap.has(edgeId)) this.startEdgeFlow(edgeId)
    }
  }

  /** 为指定边启动沿贝塞尔曲线流动的光带动画 */
  private startEdgeFlow(edgeId: string): void {
    if (this.lineFlowMap.has(edgeId)) return
    const leafer = this.config.getLeafer()
    const edge = this.edgeDataMap.get(edgeId)
    const line = this.lineMap.get(edgeId)
    if (!leafer || !edge || !line) return

    const fromNode = this.nodeMap.get(edge.fromId)
    const toNode = this.nodeMap.get(edge.toId)
    if (!fromNode || !toNode) return

    const from = this.getEdgeFromAnchor(edge)
    const to = this.getNodeAnchor(toNode, 'left')
    const colors = this.config.getColors()

    // 叠加一条沿贝塞尔曲线的高亮发光虚线，逐帧推进 dashOffset 形成流动光带。
    // strokeWidth 粗于底层连线（2px）；dashPattern 用“长亮段 + 中间隔”提高单条光带长度；
    // 颜色取 flowLine 高亮绿，附加同色 shadow 辉光（Leafer shadow = 外发光），
    // 视觉上更亮更有能量感。
    // 注意 Leafer 的虚线属性是 dashPattern / dashOffset（非 SVG 的 strokeDasharray）。
    const glowColor = this.withAlpha(colors.flowLine, 0.85)
    const dash = new Path({
      path: buildBezierPath(from, to),
      stroke: colors.flowLine,
      strokeWidth: 3.5,
      strokeCap: 'round',
      dashPattern: [26, 42],
      dashOffset: 0,
      shadow: {
        color: glowColor,
        blur: 10,
        offsetX: 0,
        offsetY: 0
      },
      hittable: false
    } as any)
    // 插入到边线正上方、所有节点之下（与边线同层），避免光带遮挡卡片内容
    this.sendFlowBelowNodes(dash, line)

    const entry: { dash: Path; rafId: number; from: Point; to: Point; offset: number } = {
      dash,
      rafId: 0,
      from,
      to,
      // 每帧推进的偏移量（世界像素）。负值让光带从 from（输出端）流向 to（输入端）
      offset: 0
    }
    this.lineFlowMap.set(edgeId, entry)

    const loop = () => {
      const e = this.lineFlowMap.get(edgeId)
      if (!e) return
      e.offset -= 1.2
      ;(e.dash as unknown as { dashOffset: number }).dashOffset = e.offset
      e.rafId = requestAnimationFrame(loop)
    }
    entry.rafId = requestAnimationFrame(loop)
  }

  /** 停止指定边的流动动画 */
  private stopEdgeFlow(edgeId: string): void {
    const entry = this.lineFlowMap.get(edgeId)
    if (!entry) return
    if (entry.rafId) cancelAnimationFrame(entry.rafId)
    // 用对象自身的 remove 从父级（overlay 层）摘除，避免依赖 leafer 直接移除非直系子节点
    try {
      ;(entry.dash as unknown as { remove: () => void }).remove()
    } catch {
      /* ignore */
    }
    this.lineFlowMap.delete(edgeId)
  }

  /** 停止所有流动动画 */
  stopAllEdgeFlows(): void {
    for (const edgeId of [...this.lineFlowMap.keys()]) {
      this.stopEdgeFlow(edgeId)
    }
  }

  /** 将 #rrggbb 颜色转为带透明度的 rgba（辉光用）；非 hex 格式原样返回 */
  private withAlpha(hex: string, alpha: number): string {
    const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim())
    if (!m) return hex
    const n = parseInt(m[1], 16)
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
  }

  /**
   * 更新流动动画的贝塞尔路径。当节点移动导致连线重绘时调用，
   * 保证光带始终沿当前连线运动。
   */
  private updateEdgeFlow(edgeId: string, from: Point, to: Point): void {
    const entry = this.lineFlowMap.get(edgeId)
    if (!entry) return
    entry.from = from
    entry.to = to
    ;(entry.dash as unknown as { path: string }).path = buildBezierPath(from, to)
  }

  /** 计算节点锚点（基于卡片真实边界，不含标题偏移） */
  private getNodeAnchor(node: Group, side: AnchorSide) {
    const { x, y, width: w, height: h } = this.getCardBounds(node)
    switch (side) {
      case 'right':
        return { x: x + w, y: y + h / 2 }
      case 'left':
        return { x, y: y + h / 2 }
      case 'top':
        return { x: x + w / 2, y }
      case 'bottom':
        return { x: x + w / 2, y: y + h }
    }
  }

  /**
   * 计算连线源锚点：脚本节点行端子连线（edge.fromPort = 行 id）时锚点取
   * 「卡片右缘 + 行中线 y」；行已删除/失效时回落到节点右侧中线。
   * 其余连线与 getNodeAnchor('right') 一致。
   */
  private getEdgeFromAnchor(edge: CanvasEdgeData): Point {
    const fromNode = this.nodeMap.get(edge.fromId)
    if (!fromNode) return { x: 0, y: 0 }
    if (edge.fromPort) {
      const rowIds = (fromNode.data as Record<string, unknown>).scriptRowIds as string[] | undefined
      const idx = rowIds?.indexOf(edge.fromPort) ?? -1
      if (idx >= 0) {
        const b = this.getCardBounds(fromNode)
        return { x: b.x + b.width, y: b.y + scriptRowLocalY(idx) }
      }
    }
    return this.getNodeAnchor(fromNode, 'right')
  }

  // -------------------- 批量 / 重建 --------------------

  /** 清空画布（保留背景） */
  clearAll() {
    const leafer = this.config.getLeafer()
    if (!leafer) return
    // 通知上层卸载所有节点的媒体 UI（保留媒体元素供 rebuild 后重挂载）
    this.nodeMap.forEach((_, id) => this.config.onNodeRemoved?.(id))
    // 清理流动动画
    this.stopAllEdgeFlows()
    // 清理临时连线
    this.removeTempEdge()
    const children = [...(leafer.children || [])]
    children.forEach(child => {
      // 保留背景与遮罩层
      const data = (child as unknown as { data?: Record<string, unknown> }).data
      if (data && (data.isBackground || data.isOverlay)) return
      leafer.remove(child)
    })
    this.nodeMap.clear()
    this.lineMap.clear()
    this.lineLabelMap.clear()
    this.edgeDataMap.clear()
    this.edgeHitMap.clear()
    this.edgeScissorsMap.clear()
    this.hoverEdgeId = null
  }

  /** 根据 state 全量重建画布 */
  rebuildAll(state: CanvasState, activeIds: string[] = []) {
    this.clearAll()
    const activeSet = new Set(activeIds)
    // 先渲染节点，再渲染连线（确保锚点存在）
    state.nodes.forEach(n => this.renderNode(n, activeSet.has(n.id)))
    state.edges.forEach(e => this.renderEdge(e))
    // 分组容器衬底需要位于其内部节点之下，否则会遮挡内部节点
    this.sendGroupsToBack(state)
    // 重建后恢复多选框
    this.updateSelectionBox(activeIds)
  }

  /** 主题变化时重绘所有节点/连线（保留位置） */
  repaintAll(state: CanvasState, activeIds: string[] = []) {
    // 收集当前 Leafer 存储位置（拖拽后可能与 state 不同步），用真实存储位置覆盖。
    // 注意：group.x/y 是 layout 坐标（含标题/面板导致的 boxBounds 偏移），
    // 必须使用 getStoredPosition 读取 __.x/y 才能避免重绘后位置漂移。
    const livePositions = new Map<string, { x: number; y: number }>()
    this.nodeMap.forEach((group, id) => {
      livePositions.set(id, this.getStoredPosition(group))
    })
    const activeSet = new Set(activeIds)
    this.clearAll()
    state.nodes.forEach(n => {
      const live = livePositions.get(n.id)
      if (live) {
        n = { ...n, x: live.x, y: live.y }
      }
      this.renderNode(n, activeSet.has(n.id))
    })
    state.edges.forEach(e => this.renderEdge(e))
    // 分组容器衬底需要位于其内部节点之下
    this.sendGroupsToBack(state)
    this.updateSelectionBox(activeIds)
  }

  /** 将所有分组节点发送到渲染堆栈底部（使其作为容器衬底，不遮挡内部节点） */
  private sendGroupsToBack(state: CanvasState): void {
    for (const n of state.nodes) {
      if (n.kind === 'group') this.sendNodeToBack(n.id)
    }
  }

  // -------------------- 视口 --------------------

  zoomTo(scale: number) {
    const leafer = this.config.getLeafer()
    if (leafer) leafer.scale = scale
  }

  /**
   * 以屏幕坐标 (screenX, screenY) 为中心进行缩放
   * 通过保持鼠标对应的世界坐标点不变来计算新的偏移。
   */
  zoomAt(
    screenX: number,
    screenY: number,
    factor: number,
    minScale = 0.1,
    maxScale = 4
  ): void {
    const leafer = this.config.getLeafer()
    if (!leafer) return
    const scale = typeof leafer.scale === 'number' ? leafer.scale : 1
    const newScale = Math.max(minScale, Math.min(maxScale, scale * factor))
    if (newScale === scale) return
    // 鼠标在当前世界坐标系中的位置
    const worldX = (screenX - (leafer.x ?? 0)) / scale
    const worldY = (screenY - (leafer.y ?? 0)) / scale
    // 调整偏移，使该世界点在缩放后仍对应鼠标位置
    leafer.x = screenX - worldX * newScale
    leafer.y = screenY - worldY * newScale
    leafer.scale = newScale
  }

  /** 按增量平移视口 */
  panBy(dx: number, dy: number): void {
    const leafer = this.config.getLeafer()
    if (!leafer) return
    leafer.x = (leafer.x ?? 0) + dx
    leafer.y = (leafer.y ?? 0) + dy
  }

  getZoom(): number {
    const s = this.config.getLeafer()?.scale
    return typeof s === 'number' ? s : 1
  }

  panTo(x: number, y: number) {
    const leafer = this.config.getLeafer()
    if (!leafer) return
    leafer.x = x
    leafer.y = y
  }

  /** 视口居中到世界原点 (0,0)，scale=1 */
  centerView(containerWidth: number, containerHeight: number): void {
    const leafer = this.config.getLeafer()
    if (!leafer) return
    leafer.scale = 1
    leafer.x = containerWidth / 2
    leafer.y = containerHeight / 2
  }

  /** 批量切换节点可拖拽状态（空格平移时临时禁用） */
  setNodesDraggable(draggable: boolean): void {
    this.nodeMap.forEach(group => {
      ;(group as unknown as { draggable: boolean }).draggable = draggable
    })
  }

  /**
   * 重置视图 = 总览：把当前所有节点内容整体缩放到能在视口内完整预览的程度
   *（fit-to-content，缩放被限制在 [minScale, maxScale]，不盲目回到 100%）。
   * 画布为空时退回世界原点 100% 显示。
   */
  resetView() {
    const leafer = this.config.getLeafer()
    if (!leafer) return
    // 视口可用尺寸：以容器真实尺寸为准，兜底 Leafer 尺寸
    let vw = 0
    let vh = 0
    const rect = this.config.getContainer?.()?.getBoundingClientRect()
    if (rect && rect.width > 0 && rect.height > 0) {
      vw = Math.round(rect.width)
      vh = Math.round(rect.height)
    }
    if ((!vw || !vh) && typeof leafer?.width === 'number' && typeof leafer?.height === 'number') {
      vw = Math.round(leafer.width)
      vh = Math.round(leafer.height)
    }
    if (!vw || !vh) return

    // 汇总所有节点的世界坐标包围盒
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    this.nodeMap.forEach(group => {
      const b = this.getCardBounds(group)
      if (b.width <= 0 || b.height <= 0) return
      minX = Math.min(minX, b.x)
      minY = Math.min(minY, b.y)
      maxX = Math.max(maxX, b.x + b.width)
      maxY = Math.max(maxY, b.y + b.height)
    })

    // 画布为空：退回 100% 并居中到世界原点
    if (!isFinite(minX)) {
      leafer.scale = 1
      leafer.x = vw / 2
      leafer.y = vh / 2
      return
    }

    const cw = maxX - minX
    const ch = maxY - minY
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    // 留出一定边距；取宽/高两个方向的较小者保证整体可见
    const pad = 0.9
    const rawScale = Math.min((vw * pad) / cw, (vh * pad) / ch)
    // 限制缩放范围，避免内容极小/极大时缩得过于极端
    const scale = Math.max(0.1, Math.min(4, rawScale))
    leafer.scale = scale
    leafer.x = vw / 2 - cx * scale
    leafer.y = vh / 2 - cy * scale
  }

  resize() {
    const app = this.config.getApp()
    const leafer = this.config.getLeafer()
    // 用容器元素的真实尺寸（而非 Leafer 当前缓存尺寸）重设画布：
    // 依赖 leafer.width/height 会读到旧值，导致容器变动（如浏览器调试面板开合）后
    // 画布按旧尺寸重设，视觉上右侧/下方残留空白。
    let w = 0
    let h = 0
    const rect = this.config.getContainer?.()?.getBoundingClientRect()
    if (rect && rect.width > 0 && rect.height > 0) {
      w = Math.round(rect.width)
      h = Math.round(rect.height)
    }
    // 兜底：拿不到容器尺寸时退回 Leafer 当前尺寸；两者都为 0 则跳过（避免 width/height is 0 警告）
    if (!w && typeof leafer?.width === 'number') w = Math.round(leafer.width)
    if (!h && typeof leafer?.height === 'number') h = Math.round(leafer.height)
    if (!w || !h) return
    // 必须传入显式尺寸：leafer-ui 的 Leafer.resize(size) 内部 copyAttrs 会直接读取 size.width/height，
    // 无参调用时 size 为 undefined 会抛 "Cannot read properties of undefined (reading 'width')"
    const resize = (app as unknown as { resize: (size?: { width: number; height: number }) => void } | null)?.resize
    resize?.call(app, { width: w, height: h })
  }

  /**
   * 在世界坐标 (x, y) 处查找命中的节点（含标题区域）。
   * 标题浮在卡片正上方（y + TITLE_OFFSET_Y ~ y），也需要参与命中检测，
   * 否则双击标题时 nodeAtClient 返回 null 会误触发空白双击菜单。
   */
  findNodeAt(x: number, y: number): string | null {
    for (const [id, group] of this.nodeMap) {
      const b = this.getCardBounds(group)
      // 标题区域：从 (y + TITLE_OFFSET_Y) 到 (y + height)
      const top = b.y + TITLE_OFFSET_Y
      if (x >= b.x && x <= b.x + b.width && y >= top && y <= b.y + b.height) {
        return id
      }
    }
    return null
  }

  /** 获取当前视口 */
  getViewport() {
    const leafer = this.config.getLeafer()
    return {
      scale: typeof leafer?.scale === 'number' ? leafer.scale : 1,
      x: leafer?.x ?? 0,
      y: leafer?.y ?? 0
    }
  }

  /** 应用视口 */
  applyViewport(viewport: { scale: number; x: number; y: number }) {
    const leafer = this.config.getLeafer()
    if (!leafer) return
    leafer.scale = viewport.scale
    leafer.x = viewport.x
    leafer.y = viewport.y
  }

  // -------------------- 框选 / 多选框 / 坐标换算 --------------------

  /**
   * 屏幕客户端坐标 -> 画布世界坐标（节点放置所用的坐标空间，与 node.x/y 一致）。
   *
   * 注意 Leafer 的 getWorldPointByClient 实际返回的是 canvas-local 坐标
   * （节点最终在画布上的渲染位置，已应用 leafer.x/y/scale）。
   * 但 overlayGroup / 节点都是 leafer 的子元素，其内部坐标是 leafer 的 inner
   * 空间（应用 leafer 变换之前）。因此需要再除掉 leafer 的变换，才能得到与
   * node.x/y 同一空间的坐标。与 zoomAt 的逆变换保持一致。
   */
  clientToWorld(clientX: number, clientY: number): { x: number; y: number } | null {
    const leafer = this.config.getLeafer()
    if (!leafer) return null
    const scale = typeof leafer.scale === 'number' ? leafer.scale : 1
    if (!scale) return null
    // 主路径：实时读取画布元素位置，不依赖 leafer 缓存的 clientBounds。
    // 兼容 leafer-ui 缺失 getWorldPointByClient 的版本（如 1.3.0）与
    // 宿主布局变动后 clientBounds 过期两种场景。
    const local = this.clientToCanvasLocal(leafer, clientX, clientY)
    if (local) {
      const x = (local.x - (leafer.x ?? 0)) / scale
      const y = (local.y - (leafer.y ?? 0)) / scale
      if (Number.isFinite(x) && Number.isFinite(y)) return { x, y }
    }
    // 次级兜底：leafer 官方 getWorldPointByClient（先刷新缓存再换算）
    this.refreshClientBounds(leafer)
    let localX: number
    let localY: number
    try {
      const fn = (leafer as unknown as {
        getWorldPointByClient?: (p: { clientX: number; clientY: number }) => { x: number; y: number }
      }).getWorldPointByClient
      if (typeof fn !== 'function') return null
      const p = fn.call(leafer, { clientX, clientY })
      localX = p.x
      localY = p.y
    } catch {
      return null
    }
    const x = (localX - (leafer.x ?? 0)) / scale
    const y = (localY - (leafer.y ?? 0)) / scale
    return { x, y }
  }

  /** 当前视口中心对应的世界坐标（用于把新内容落位到视野中央） */
  getViewportCenter(): { x: number; y: number } | null {
    const leafer = this.config.getLeafer()
    if (!leafer) return null
    const view = (leafer as { view?: HTMLElement | null }).view
    if (!view) return null
    const rect = view.getBoundingClientRect()
    if (!Number.isFinite(rect.width) || rect.width <= 0 || !Number.isFinite(rect.height) || rect.height <= 0) {
      return null
    }
    return this.clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
  }

  /**
   * 客户端坐标 -> 画布 canvas-local 坐标（含 leafer.x/y/scale 变换）。
   * 实时读取 view.getBoundingClientRect，按 Leafer getLocal 同款逻辑
   * （减偏移 + 逻辑尺寸/CSS 尺寸比例修正）计算。
   */
  private clientToCanvasLocal(
    leafer: unknown,
    clientX: number,
    clientY: number
  ): { x: number; y: number } | null {
    const view = (leafer as { view?: HTMLElement | null }).view
    if (!view || typeof view.getBoundingClientRect !== 'function') return null
    try {
      const rect = view.getBoundingClientRect()
      if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top)) return null
      let x = clientX - rect.left
      let y = clientY - rect.top
      const lw = (leafer as { width?: number }).width
      const lh = (leafer as { height?: number }).height
      if (typeof lw === 'number' && lw > 0 && rect.width > 0 && lw !== rect.width) {
        x *= lw / rect.width
      }
      if (typeof lh === 'number' && lh > 0 && rect.height > 0 && lh !== rect.height) {
        y *= lh / rect.height
      }
      return { x, y }
    } catch {
      return null
    }
  }

  /** 强制刷新 Leafer 的 clientBounds 缓存（取 canvas 当前实际位置） */
  private refreshClientBounds(leafer: unknown): void {
    try {
      const fn = (leafer as { updateClientBounds?: () => void }).updateClientBounds
      if (typeof fn === 'function') fn.call(leafer)
    } catch {
      // 个别环境该方法缺失/抛错时忽略，回退到缓存值
    }
  }

  /**
   * 世界坐标 -> 屏幕客户端坐标（视口坐标，可直接用于 position:fixed）。
   * 利用 Leafer 的 getClientPointByWorld，它内部读取 canvas 元素的
   * clientBounds（getBoundingClientRect），自动加上画布在页面中的偏移。
   */
  worldToClient(x: number, y: number): { x: number; y: number } | null {
    const leafer = this.config.getLeafer()
    if (!leafer) return null
    const scale = typeof leafer.scale === 'number' ? leafer.scale : 1
    // state 节点坐标 -> Leafer "world" 坐标（含 leafer.x/y 变换）
    const worldX = x * scale + (leafer.x ?? 0)
    const worldY = y * scale + (leafer.y ?? 0)
    // 主路径：实时读取画布元素位置叠加偏移，兼容 leafer-ui 缺失
    // getClientPointByWorld 的版本（fallback 会漏掉页面偏移导致浮层整体上移）
    const view = (leafer as unknown as { view?: HTMLElement | null }).view
    if (view && typeof view.getBoundingClientRect === 'function') {
      try {
        const rect = view.getBoundingClientRect()
        if (Number.isFinite(rect.left) && Number.isFinite(rect.top)) {
          return { x: worldX + rect.left, y: worldY + rect.top }
        }
      } catch {
        // fallthrough
      }
    }
    // 次级兜底：leafer 官方 getClientPointByWorld（先刷新缓存）
    this.refreshClientBounds(leafer)
    const fn = (leafer as unknown as {
      getClientPointByWorld?: (p: { x: number; y: number }) => { x: number; y: number }
    }).getClientPointByWorld
    if (typeof fn === 'function') {
      try {
        const p = fn.call(leafer, { x: worldX, y: worldY })
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p
      } catch {
        // fallthrough
      }
    }
    return { x: worldX, y: worldY }
  }

  /**
   * 获取节点标题在屏幕上的矩形区域。
   * 标题浮在卡片正上方（y = 节点y + TITLE_OFFSET_Y）。
   */
  getTitleScreenRect(nodeId: string): { x: number; y: number; width: number; height: number } | null {
    const group = this.nodeMap.get(nodeId)
    if (!group) return null
    const b = this.getCardBounds(group)
    const topLeft = this.worldToClient(b.x, b.y + TITLE_OFFSET_Y)
    const bottomRight = this.worldToClient(b.x + b.width, b.y + TITLE_OFFSET_Y + 24)
    if (!topLeft || !bottomRight) return null
    return {
      x: topLeft.x,
      y: topLeft.y,
      width: bottomRight.x - topLeft.x,
      height: bottomRight.y - topLeft.y
    }
  }

  /** 卡片本体的屏幕矩形（面板就地展开定位用；缩放/平移后调用方需重新获取） */
  getCardScreenRect(nodeId: string): { x: number; y: number; width: number; height: number } | null {
    const group = this.nodeMap.get(nodeId)
    if (!group) return null
    const b = this.getCardBounds(group)
    const topLeft = this.worldToClient(b.x, b.y)
    const bottomRight = this.worldToClient(b.x + b.width, b.y + b.height)
    if (!topLeft || !bottomRight) return null
    return {
      x: topLeft.x,
      y: topLeft.y,
      width: bottomRight.x - topLeft.x,
      height: bottomRight.y - topLeft.y
    }
  }

  /** 显示/更新框选矩形（世界坐标） */
  showMarquee(rect: { x: number; y: number; width: number; height: number }): void {
    if (!this.overlayGroup) return
    if (!this.marqueeRect) {
      this.marqueeRect = new Rect({
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        fill: 'rgba(91,143,249,0.10)',
        stroke: this.config.getColors().accent,
        strokeWidth: 1,
        strokeDasharray: [4, 3],
        cornerRadius: 2,
        hittable: false
      } as any)
      this.overlayGroup.add(this.marqueeRect)
    } else {
      ;(this.marqueeRect as unknown as { x: number }).x = rect.x
      ;(this.marqueeRect as unknown as { y: number }).y = rect.y
      ;(this.marqueeRect as unknown as { width: number }).width = rect.width
      ;(this.marqueeRect as unknown as { height: number }).height = rect.height
      ;(this.marqueeRect as unknown as { visible: boolean }).visible = true
    }
    this.bringOverlayToFront()
  }

  /** 隐藏框选矩形 */
  hideMarquee(): void {
    if (this.marqueeRect) {
      ;(this.marqueeRect as unknown as { visible: boolean }).visible = false
    }
  }

  /**
   * 更新多选框：围绕所有选中节点卡片的真实外接矩形（带 padding）。
   * 选中少于 2 个时隐藏（单选仅靠卡片描边表达）。
   * 使用 getCardBounds 读取卡片真实边界（存储位置 + cardWidth/cardHeight），
   * 避免标题浮在 y=-28 导致 boxBounds 偏移使多选框上偏 28px。
   */
  updateSelectionBox(ids: string[]): void {
    if (!this.overlayGroup) return
    if (ids.length < 2) {
      this.multiSelectIds.clear()
      if (this.selectionBoxRect) {
        ;(this.selectionBoxRect as unknown as { visible: boolean }).visible = false
      }
      this.updateMultiPort(null)
      return
    }
    this.multiSelectIds = new Set(ids)
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let has = false
    for (const id of ids) {
      const g = this.nodeMap.get(id)
      if (!g) continue
      const { x, y, width: w, height: h } = this.getCardBounds(g)
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x + w)
      maxY = Math.max(maxY, y + h)
      has = true
    }
    if (!has) {
      if (this.selectionBoxRect) {
        ;(this.selectionBoxRect as unknown as { visible: boolean }).visible = false
      }
      this.updateMultiPort(null)
      return
    }
    const pad = 8
    const bx = minX - pad
    const by = minY - pad
    const bw = maxX - minX + pad * 2
    const bh = maxY - minY + pad * 2
    if (!this.selectionBoxRect) {
      const box = new Rect({
        x: bx,
        y: by,
        width: bw,
        height: bh,
        fill: 'transparent',
        stroke: this.config.getColors().accent,
        strokeWidth: 1.5,
        dashPattern: [6, 4],
        cornerRadius: 6,
        // 多选时把虚线框作为可拖拽手柄：拖动它即可整体平移所有选中节点（含分组内部节点）。
        // 命中区覆盖该包围盒区域（多选态下本就是要"整体移动"，故允许其作为拖拽目标）。
        hittable: true,
        draggable: true,
        cursor: 'move'
      } as any)
      this.selectionBoxRect = box
      // 多选框拖拽：记录起点，按相对位移回传上层，由上层整体平移选中节点。
      // 拖拽期间节点整体随框位移，二者保持同步，因此不需要中途重铺选框，
      // 拖拽结束由上层通过 updateSelectionBox 依据节点新边界重铺。
      box.on('drag.start', () => {
        this.multiBoxDragStart = this.getStoredPosition(box as unknown as Group)
        this.config.onMultiBoxDragStart?.([...this.multiSelectIds])
      })
      box.on('drag', () => {
        const p = this.getStoredPosition(box as unknown as Group)
        const dx = p.x - (this.multiBoxDragStart?.x ?? p.x)
        const dy = p.y - (this.multiBoxDragStart?.y ?? p.y)
        this.config.onMultiBoxDrag?.(dx, dy)
      })
      box.on('drag.end', () => {
        const p = this.getStoredPosition(box as unknown as Group)
        const dx = p.x - (this.multiBoxDragStart?.x ?? p.x)
        const dy = p.y - (this.multiBoxDragStart?.y ?? p.y)
        this.config.onMultiBoxDragEnd?.(dx, dy)
        this.multiBoxDragStart = null
      })
      this.overlayGroup.add(box)
    } else {
      ;(this.selectionBoxRect as unknown as { x: number }).x = bx
      ;(this.selectionBoxRect as unknown as { y: number }).y = by
      ;(this.selectionBoxRect as unknown as { width: number }).width = bw
      ;(this.selectionBoxRect as unknown as { height: number }).height = bh
      ;(this.selectionBoxRect as unknown as { visible: boolean }).visible = true
    }
    // 多选组合端口：跟随选框，显示在右侧边缘外侧一段距离（PORT_OFFSET，与普通节点端子间距一致）
    this.updateMultiPort({ x: bx + bw + PORT_OFFSET, y: by + bh / 2 })
    this.bringOverlayToFront()
  }

  /**
   * 更新/隐藏多选组合端口（多选框右侧的虚拟输出端子）。
   * center 为世界坐标中心点，null 表示隐藏。
   * 视觉样式复用普通输出端子（外圆 + 加号），主题变化时随颜色刷新。
   */
  private updateMultiPort(center: { x: number; y: number } | null): void {
    if (!this.overlayGroup) return
    this.multiPortCenter = center
    if (!center) {
      if (this.multiPortGroup) {
        ;(this.multiPortGroup as unknown as { visible: boolean }).visible = false
      }
      return
    }
    if (!this.multiPortGroup) {
      const c = this.config.getColors()
      this.multiPortGroup = new Group({
        x: center.x - PORT_RADIUS,
        y: center.y - PORT_RADIUS,
        width: PORT_SIZE,
        height: PORT_SIZE,
        hittable: false,
        visible: false
      } as any)
      const circle = new Path({
        path: `M ${PORT_RADIUS} 0 A ${PORT_RADIUS} ${PORT_RADIUS} 0 1 1 ${PORT_RADIUS} ${PORT_SIZE} A ${PORT_RADIUS} ${PORT_RADIUS} 0 1 1 ${PORT_RADIUS} 0`,
        fill: c.cardBg,
        stroke: c.cardStrokeActive,
        strokeWidth: 1.5,
        hittable: false
      } as any)
      const plus = new Path({
        path: `M ${PORT_RADIUS - 4} ${PORT_RADIUS} L ${PORT_RADIUS + 4} ${PORT_RADIUS} M ${PORT_RADIUS} ${PORT_RADIUS - 4} L ${PORT_RADIUS} ${PORT_RADIUS + 4}`,
        stroke: c.cardStrokeActive,
        strokeWidth: 1.5,
        hittable: false
      } as any)
      this.multiPortGroup.add(circle)
      this.multiPortGroup.add(plus)
      this.overlayGroup.add(this.multiPortGroup)
    } else {
      // 主题变化后刷新端子配色（repaintAll 结束会重新 updateSelectionBox）
      const c = this.config.getColors()
      const circle = this.multiPortGroup.children?.[0] as unknown as { fill?: unknown; stroke?: unknown }
      if (circle) {
        circle.fill = c.cardBg
        circle.stroke = c.cardStrokeActive
      }
      const plus = this.multiPortGroup.children?.[1] as unknown as { stroke?: unknown }
      if (plus) plus.stroke = c.cardStrokeActive
      ;(this.multiPortGroup as unknown as { x: number }).x = center.x - PORT_RADIUS
      ;(this.multiPortGroup as unknown as { y: number }).y = center.y - PORT_RADIUS
    }
    ;(this.multiPortGroup as unknown as { visible: boolean }).visible = true
  }

  /** 查询世界坐标是否命中多选组合端口（感应区半径 20px，与普通连接点一致） */
  multiPortAt(worldX: number, worldY: number): PortInfo | null {
    if (!this.multiPortCenter) return null
    const dx = worldX - this.multiPortCenter.x
    const dy = worldY - this.multiPortCenter.y
    if (Math.hypot(dx, dy) <= 20) {
      return {
        nodeId: MULTI_PORT_NODE_ID,
        side: 'right',
        role: 'output',
        x: this.multiPortCenter.x,
        y: this.multiPortCenter.y,
        multi: true
      }
    }
    return null
  }
}
