/**
 * CanvasManager —— 画布协调中心（Facade）
 *
 * 它是各模块的"总装层"，对外暴露统一 API，对内协调：
 *  - Operations：基础视图操作（节点/连线/视口）
 *  - NodeDefinitions：内置节点定义
 *  - History：撤销/重做
 *  - Serializer：序列化/存储/加载
 *  - ModelApi：模型/业务 API 调用
 *
 * 数据流：
 *   外部调用 manager.addNode(...) 
 *     -> 更新内部 state 
 *     -> operations 渲染到 Leafer 
 *     -> history.push(state) 
 *     -> emit change（外部据此同步 store/UI）
 *
 * UI 层（hbcanvas-view.vue）只负责挂载容器与主题监听，不再直接操作 Leafer 数据。
 */
import { App, Leafer } from 'leafer-ui'
import type { Group } from 'leafer-ui'
import type { Scene, Branch, Project } from '../types/business'
import { CanvasOperations, MULTI_PORT_NODE_ID } from './hbcanvas-operations'
import { CanvasHistory } from './hbcanvas-history'
import { CanvasSerializer } from './hbcanvas-serializer'
import { CanvasModelApi } from './hbcanvas-model-api'
import { toModelError } from './hbcanvas-model-error'
import type {
  ImageToImageParams,
  ImageToVideoParams,
  TextToAudioParams,
  TextToImageParams,
  TextToVideoParams,
  ModelTaskKind
} from './hbcanvas-model-api'
import { setNodeToolRunFallbackHandler } from './hbcanvas-node-tools'
import { CanvasControls } from './hbcanvas-controls'
import { MediaController } from './hbcanvas-media-controller'
import { NodeMediaUI } from './hbcanvas-node-media-ui'
import { VideoEditRegionUI } from './hbcanvas-videoedit-ui'
import { PanelUI } from './hbcanvas-panel-ui'
import { getSettings, subscribeSettings, updateSettings } from './hbcanvas-settings'
import { isProbeableMediaUrl, resolveMediaUrl } from './hbcanvas-media-utils'
import { invalidateFailedImageCache, invalidateFailedPosterCache } from './hbcanvas-image-cache'
import { isGifSource, registerGifNode, unregisterGifNode } from './hbcanvas-gif-player'
import {
  getNodeDefinition,
  TITLE_OFFSET_Y,
  CONTROL_BAR_HEIGHT,
  getTextScrollState,
  setTextScrollY,
  newScriptRowId,
  scriptCardHeight,
  getScriptTable,
  scriptImageList,
  scriptImageNameList,
  scriptImageDisplayName,
  SCRIPT_IMAGE_COLUMNS,
  SCRIPT_IMAGE_NAME_COLUMNS,
  SCRIPT_AUDIO_COLUMNS,
  SCRIPT_CARD_WIDTH,
  scriptOutputOf,
  setScriptOutput,
  NODE_RESIZE_HANDLE_ROLE,
  NODE_HANDLE_SIZE,
  NODE_MIN_WIDTH,
  NODE_MIN_HEIGHT,
  VF_DEFAULT_SIZE,
  VF_LEGACY_HEIGHT,
  isAssetKind,
  ASSET_KIND_META,
  getAssetVariants,
  getAssetActiveVariant,
  getAssetRefIds,
  getAssetRefVariants
} from './hbcanvas-node-definitions'
import { ScriptCellEditor } from './hbcanvas-script-cell-editor'
import { ScriptCellHoverCard } from './hbcanvas-script-cell-hover'
import { parseRatio } from './hbcanvas-model-config'
import type {
  CanvasNodeData,
  CanvasEdgeData,
  CanvasState,
  CanvasViewport,
  CanvasThemeColors,
  CanvasSnapshot,
  CanvasChangeEvent,
  NodeKind,
  AlignType,
  ScriptTableData,
  ScriptTableRow,
  VideoControlType,
  VideoGenType,
  GenHistoryEntry,
  ConversationItem
} from './hbcanvas-types'
import { CANVAS_SCHEMA_VERSION } from './hbcanvas-types'
import type { PortInfo } from './hbcanvas-operations'
import { canConnect } from './hbcanvas-connection-rules'
import type { ConnectVerdict } from './hbcanvas-connection-rules'

/** 系统剪贴板标记：复制画布节点时写入，用于粘贴时区分"画布节点"与"外部图像" */
export const MIRROR_CANVAS_CLIPBOARD_MARKER = '__mirror_canvas_nodes__'

/** 生成历史单节点最多保留的条目数（超出丢弃最旧，避免 props 无限膨胀） */
const GEN_HISTORY_MAX = 30
/** 生成历史条目 id 自增序号（与节点 id 无关，仅条目内唯一） */
let genHistorySeq = 0
function newGenHistoryId(): string {
  genHistorySeq += 1
  return `gh_${Date.now().toString(36)}_${genHistorySeq}`
}

function getThemeColors(): CanvasThemeColors {
  const styles = getComputedStyle(document.documentElement)
  const get = (name: string, fallback: string) =>
    styles.getPropertyValue(name).trim() || fallback
  return {
    bg: get('--mc-bg-secondary', '#1e1e2e'),
    cardBg: get('--mc-card-bg', '#262626'),
    cardStroke: get('--mc-card-stroke', '#3a3a3a'),
    cardStrokeActive: get('--mc-card-stroke-active', '#5b8ff9'),
    textPrimary: get('--mc-text-primary', '#e5e7eb'),
    textSecondary: get('--mc-text-secondary', '#9ca3af'),
    placeholderIcon: get('--mc-placeholder-icon', '#737373'),
    accent: get('--mc-accent', '#5b8ff9'),
    connectionLine: get('--mc-connection-line', '#ffffff'),
    gridLine: get('--mc-grid-line', 'rgba(255,255,255,0.07)'),
    flowLine: get('--mc-flow-line', '#22c55e'),
    groupBg: get('--mc-group-bg', '#1f1f1f'),
    groupStroke: get('--mc-group-stroke', '#4a6b3a'),
    veBoxStroke: get('--mc-ve-box-stroke', '#ff6b3d'),
    vePinFill: get('--mc-ve-pin-fill', '#22c55e'),
    vePinFillText: get('--mc-ve-pin-fill-text', '#a7f3d0'),
    veBrushStroke: get('--mc-ve-brush-stroke', '#22d3ee'),
    veBrushActive: get('--mc-ve-brush-active', 'rgba(34,211,238,0.22)')
  }
}

type ChangeListener = (event: CanvasChangeEvent) => void

export interface AddNodeOptions {
  /** 是否记录到历史（默认 true） */
  record?: boolean
  /** 新增节点是否播放入场动画（默认 true） */
  animate?: boolean
  /** 为 true 时，本次 updateNode 设置 mediaUrl 不再记为外部上传历史（生成路径内部使用，避免重复记录） */
  skipExtMediaHistory?: boolean
}

/** 外部调用添加节点时允许指定的字段（id 必填且唯一） */
export interface ExternalNodeInput {
  /** 节点 id（必填，画布内唯一） */
  id: string
  kind: NodeKind
  name?: string
  x?: number
  y?: number
  width?: number
  height?: number
  mediaUrl?: string
  cover?: string
  description?: string
  props?: Record<string, unknown>
}

/**
 * 快捷工具「选择添加」结果中的新增节点描述（kind 必填，其余缺省回落节点默认值）。
 * 未指定 x/y 时由 addToolResult 自动排布在源节点右侧并向下堆叠。
 */
export interface ToolResultAddNode {
  kind: NodeKind
  name?: string
  x?: number
  y?: number
  width?: number
  height?: number
  mediaUrl?: string
  cover?: string
  description?: string
  props?: Record<string, unknown>
}

/** 快捷工具「选择添加」结果：更新源节点 和/或 添加新节点 */
export interface ToolAddResult {
  /** 原地更新源节点（如剪裁结果直接替换 mediaUrl） */
  patch?: Partial<CanvasNodeData>
  /** 添加的新节点（自动排布在源节点右侧，合并为一次历史，自动选中第一个） */
  addNodes?: ToolResultAddNode[]
}

/** 生成调用模式 */
export type GenMode = 'text-to-image' | 'image-to-image' | 'text-to-video' | 'image-to-video'

/** 生成调用选项（Agent / 外部使用） */
export interface InvokeGenOptions {
  /** 生成模式：image 节点可选 text-to-image（默认）/ image-to-image；video 节点可选 text-to-video（默认）/ image-to-video */
  mode?: GenMode
  /** 参考素材：images 参考图（单图/多参考图）、audios 音频参考、videos 视频参考（文生视频/图生视频均可） */
  references?: { images?: string[]; audios?: string[]; videos?: string[] }
  /**
   * video 节点控制类型：文生视频 / 首尾帧 / 参考生视频；省略时按连线接入的源节点与面板选择自动判定。
   * 音频参考在三种控制类型下均下发。
   */
  controlType?: VideoControlType
}

/** 组装好的生成参数（buildGenerationParams 返回，供预览/调试与真正调用共用） */
export interface BuiltGenParams {
  /** 生成模式（audio 为音频节点 textToAudio；text 为文本节点 refineText） */
  mode: GenMode | 'text' | 'audio'
  /** 当前节点选中的模型 id */
  modelId: string
  /** 面板参数（node.props.model.params） */
  params: Record<string, string>
  /** 解析后的 API 参数（含宽高/时长/参考素材） */
  apiParams: Record<string, unknown>
}

/** Skill 节点生成上下文（传给外部回调，用于触发外部 skill 调用） */
export interface SkillGenerateContext {
  /** 生成提示词（面板输入框内容或外部传入） */
  prompt: string
  /** 输入节点：连线接入 Skill 的源节点（可多个，含媒体 URL 等完整数据） */
  inputs: CanvasNodeData[]
  /** 输出节点：Skill 连出的目标节点（可多个） */
  outputs: CanvasNodeData[]
  /** 节点当前模型与面板参数（node.props.model） */
  model: { modelId?: string; params?: Record<string, string> }
  /**
   * 上报运行进度（host 在 skill 执行过程中调用，实时刷新节点运行动画下方进度条）。
   * status='success' 填满并展示完成；status='fail' 结束进度条（节点随后进入 error 态）。
   */
  reportProgress: (info: SkillProgressInfo) => void
}

/** Skill 节点运行进度信息 */
export interface SkillProgressInfo {
  /** 进度百分比 0~100 */
  percent?: number
  /** 状态文字（如"正在下载模型…"），单一进度条模式下显示 */
  message?: string
  /** 步骤标题列表：提供时渲染为「步骤进度条」（轨道分多个节点，节点下方显示该标题） */
  steps?: string[]
  /** 运行状态：运行中 / 成功 / 失败 */
  status?: 'running' | 'success' | 'fail'
}

/** Skill 节点生成结果（外部回调可选返回，供画布写回） */
export interface SkillGenerateResult {
  /** 写回节点 props（静默更新，不重建画布、不记录历史） */
  updateProps?: Record<string, unknown>
}

/** Skill 节点生成回调：由宿主注册，触发时接管外部调用 */
export type SkillGenerateHandler = (
  node: CanvasNodeData,
  context: SkillGenerateContext
) => Promise<SkillGenerateResult | void>


export class CanvasManager {
  private app: App | null = null
  private leafer: Leafer | null = null
  private container: HTMLElement | null = null
  private colors: CanvasThemeColors = getThemeColors()
  /** 设置中心订阅取消函数（init 时注册，destroy 时释放） */
  private unsubSettings: (() => void) | null = null
  /** 网格线显示开关（初值取自设置中心，由 setGridVisible 更新并持久化） */
  private gridVisible = getSettings().grid
  /** 磁吸（拖拽对齐吸附）开关（初值取自设置中心，由 setSnapEnabled 更新并持久化） */
  private snapEnabled = getSettings().snap
  /** 拖拽中各节点当前是否处于吸附状态（nodeId -> 上次是否命中吸附线），用于在"刚吸附"瞬间触发吸附动画 */
  private snapGuidedSet = new Set<string>()
  private state: CanvasState = { nodes: [], edges: [] }
  /** 当前选中的节点集合（支持多选） */
  private activeNodeIds = new Set<string>()
  private listeners = new Set<ChangeListener>()

  /** 框选会话 */
  private marquee: {
    active: boolean
    startX: number
    startY: number
    curX: number
    curY: number
    additive: boolean
  } | null = null
  /** 框选起始时的已选集合（additive 模式下保留） */
  private marqueeBaseIds: string[] = []

  /** 组拖拽会话：记录被拖节点与其余选中节点的起点，用于整体平移 */
  private dragSession: {
    id: string
    startX: number
    startY: number
    others: { id: string; x: number; y: number }[]
  } | null = null

  /** Alt 复制拖拽：原节点 id → 副本 id（Leafer 拖动的是原节点 group，坐标重定向到副本） */
  private altDragMap: Map<string, string> | null = null
  /** Alt 复制拖拽：原节点 id → 原位坐标（拖拽中/结束时把被拖走的原节点拉回原位） */
  private altDragOrigin = new Map<string, { x: number; y: number }>()
  /** Alt 复制拖拽：拖拽过程中副本最后位置（drag.end 提交用；按下即松手时回落到起始位置） */
  private altLastX = 0
  private altLastY = 0

  /** 多选框拖拽会话：保存有效选中集合（含分组内部节点）的起点，用于按位移整体平移 */
  private multiDragOrigin: Map<string, { x: number; y: number }> | null = null

  /** 拖拽期间被临时解锁"可拖拽"的分组内部节点 id（拖拽结束恢复为不可单独拖拽） */
  private tempDraggableNodeId: string | null = null

  /** 复制节点缓冲（深拷贝，供粘贴使用） */
  private clipboardNodes: CanvasNodeData[] = []
  /** 复制缓冲内部连线（两端均在缓冲内，粘贴时一并恢复） */
  private clipboardEdges: CanvasEdgeData[] = []
  /** 复制缓冲外部入边（源节点不在缓冲内，粘贴时映射目标端重建，用于继承原参考连线） */
  private clipboardIncomingEdges: CanvasEdgeData[] = []

  /** 连接点拖拽会话（非空表示正在从连接点拖拽连线） */
  private portDrag: {
    from: PortInfo
    /** 多选组合端口拖拽时被禁用拖拽的节点 id（结束拖拽时按此集合恢复，避免选中集合变化导致遗漏） */
    disabledIds: string[]
    /** 上一次触发"被连接预览"的目标节点 id（变化检测，避免同一目标反复重播） */
    prevPreviewId?: string
  } | null = null

  /** 是否正在从连接点拖拽连线（用于抑制拖线过程中的端子弧形快捷菜单） */
  isPortDragging(): boolean {
    return !!this.portDrag
  }

  readonly operations: CanvasOperations
  private history: CanvasHistory
  private serializer: CanvasSerializer
  private modelApi: CanvasModelApi
  private controls: CanvasControls | null = null
  private media: MediaController
  private mediaUI: NodeMediaUI
  private videoEditUI: VideoEditRegionUI
  private panelUI: PanelUI
  /** 节点四角缩放进行中状态（为 null 表示未在缩放） */
  private nodeResizeDrag: {
    nodeId: string
    corner: 'nw' | 'ne' | 'se' | 'sw'
    startWorldX: number
    startWorldY: number
    startX: number
    startY: number
    startWidth: number
    startHeight: number
  } | null = null
  private onNodeResizeMove: ((e: PointerEvent) => void) | null = null
  private onNodeResizeUp: (() => void) | null = null
  /** 节点双击回调（外部注册，用于打开编辑弹窗） */
  private nodeDoubleTapCb: ((id: string) => void) | null = null
  /** 节点标题双击回调（外部注册，用于就地重命名） */
  private nodeTitleDoubleTapCb: ((id: string) => void) | null = null
  /** 最近一次节点/标题双击派发的时间（用于抑制视口平移后误触发的"空白双击"菜单） */
  private nodeDoubleTapAt = 0
  /**
   * 最近一次脚本单元格编辑器打开的时间。
   * Leafer double_tap 与原生 dblclick 两条链路都会尝试打开编辑器，
   * 该时间戳用于去重，避免同一次双击被打开两次（面板重建闪烁）。
   */
  private scriptCellOpenAt = 0
  /** 节点内嵌操作按钮回调（外部注册：上传/更换，打开文件选择并写入节点内容） */
  private nodeActionTapCb: ((id: string, action: 'upload' | 'change') => void) | null = null
  /** 悬停节点变化回调（3D 模型节点卡片内预览等场景） */
  private nodeHoverChangeCb: ((id: string | null) => void) | null = null
  /** 故事板环节点击回调（外部注册：就地编辑，传入环节 key） */
  private nodeStoryboardStageTapCb: ((id: string, stageKey: string) => void) | null = null
  /** 故事板「详情」按钮点击回调（外部注册：放大打开详情面板） */
  private nodeStoryboardExpandCb: ((id: string) => void) | null = null
  /** 故事板详情（B 模式）环节 tab 切换回调（外部注册） */
  private nodeStoryboardTabTapCb: ((id: string, stageKey: string) => void) | null = null
  /**
   * 连接点拖拽到空白处释放回调（外部注册，用于弹出"添加节点"菜单并连接）。
   * 参数：源节点 id、源端子侧（left/right）、释放点世界坐标、释放点屏幕坐标（菜单定位用）。
   * fromSide 决定连线方向：right → 新节点为 toId，left → 新节点为 fromId。
   */
  private portDragEmptyCb:
    | ((fromNodeId: string, fromSide: 'left' | 'right', worldX: number, worldY: number, clientX: number, clientY: number, fromRowId?: string) => void)
    | null = null

  /** 端子 hover 状态变化回调（由 operations 触发；info 为鼠标命中端子，null 表示离开） */
  private onHoveredPortChangeCb:
    | ((
        info: {
          nodeId: string
          side: 'left' | 'right'
          rowId?: string
          worldX: number
          worldY: number
          clientX: number
          clientY: number
        } | null
      ) => void)
    | null = null

  /** 视口（缩放/平移）变化回调（外部用于收起端点浮层，避免位置错位） */
  private onViewportChangeCb: (() => void) | null = null

  /** 生成历史扇面点击回调（外部用于打开平铺展开面板） */
  private onGenHistoryOpenCb: ((id: string) => void) | null = null

  /** 「添加到对话」回调（外部注册：右键菜单 / 节点快捷菜单 / 多选快捷菜单共用） */
  private onAddToConversationCb: ((items: ConversationItem[]) => void) | null = null

  /** 连接被约束规则拒绝时的回调（外部用于提示用户原因） */
  private onConnectRejectedCb: ((reason: string) => void) | null = null

  /** 节点拖拽中 UI 刷新回调（外部用于让多选菜单等浮层实时跟随节点移动） */
  private onDragUiRefreshCb: (() => void) | null = null

  /** 节点拖拽状态回调（dragging=true 开始 / false 结束；分组内部节点的拦截拖拽不触发） */
  private onNodeDragStateChangeCb: ((dragging: boolean, nodeId: string) => void) | null = null

  /** 添加开始节点重复（一个画布只能有一个）时的回调，参数为已存在的开始节点 */
  private onStartDuplicateCb: ((node: CanvasNodeData) => void) | null = null

  /** 视频融合节点「融合」提交回调（外部注册，宿主执行实际融合流程） */
  private onVideoFusionSubmitCb: ((nodeId: string) => void) | null = null

  /** Skill 节点生成回调（外部注册，用于触发外部 skill 调用） */
  private skillGenerateHandler: SkillGenerateHandler | null = null

  /** 日志回调（外部用于展示生成调用走了哪个分支、传了什么参数） */
  private onLogCb:
    | ((entry: { level: 'info' | 'warn' | 'error'; message: string; data?: unknown }) => void)
    | null = null

  constructor() {
    this.media = new MediaController()
    this.operations = new CanvasOperations({
      getLeafer: () => this.leafer,
      getApp: () => this.app,
      getColors: () => this.colors,
      getContainer: () => this.container,
      onNodeDragStart: (id, altKey) => {
        // 分组内部节点不允许单独移动：拖动时整组（容器 + 全部成员）一起平移，
        // 若当前是多选，则整个选中集合一起平移。Leafer 只移动 draggable 元素，
        // 故此处临时解锁可拖拽，拖拽结束时恢复"不可单独拖拽"。
        const startNode = this.state.nodes.find(n => n.id === id)
        if (!startNode) return
        if (startNode.groupId) {
          this.operations.setNodeDraggable(id, true)
          this.tempDraggableNodeId = id
        }
        // 视频编辑节点处于编辑模式（绘制框/标注/画笔）时禁止拖拽，否则绘制/标记会拖动整个节点
        if (this.isVideoEditEditMode(id)) return
        // 拖拽开始：收起脚本单元格编辑器（输入框/媒体浮窗不随节点残留）与 hover 浮窗，
        // 并抑制拖拽期间 hover 浮窗复现
        this.scriptCellEditor?.close(false)
        this.scriptCellHoverCard.hide()
        this.scriptHoverDragGuard = true
        this.onNodeDragStateChangeCb?.(true, id)
        this.beginGroupDrag(id, altKey)
      },
      onNodeDrag: (id, x, y) => {
        // 分组内部节点未进入组拖拽会话（且非 Alt 复制）时不可移动，避免对齐吸附把卡片吸走几个像素
        const dragNode = this.state.nodes.find(n => n.id === id)
        if (dragNode?.groupId && this.dragSession?.id !== id && !this.altDragMap) return
        // 视频编辑节点处于编辑模式时忽略拖拽响应（节点本身已被 build 置 draggable:false）
        if (this.isVideoEditEditMode(id)) return
        // Alt 复制拖拽：Leafer 实际拖动的是原节点 group（其位置被拖走），
        // 每次事件先把它拉回原位（原节点"钉"在原位），坐标再重定向到副本跟随鼠标
        if (this.altDragMap) {
          const origin = this.altDragOrigin.get(id)
          if (origin) this.operations.moveNode(id, origin.x, origin.y)
          const mapped = this.altDragMap.get(id)
          if (mapped) id = mapped
          // 记录副本当前位置，drag.end 提交时使用（drag.end 的坐标是原节点被拉回后的原点）
          this.altLastX = x
          this.altLastY = y
        }
        // 拖拽中：先计算对齐吸附（阈值按屏幕像素换算成世界像素，保证各缩放级别手感一致），
        // 再同步其他选中节点（组拖拽）并刷新多选框，不记录历史
        const thresholdWorld = 8 / Math.max(0.1, this.operations.getZoom())
        const excludeIds = this.activeNodeIds.size > 1 ? [...this.activeNodeIds] : []
        // 排除所有选中分组（含被拖分组、被拖节点所属分组）的内部节点，避免与自身成员对齐
        const dragGroupId = dragNode?.groupId
        this.state.nodes
          .filter(
            n =>
              n.kind === 'group' &&
              (n.id === id || n.id === dragGroupId || this.activeNodeIds.has(n.id))
          )
          .forEach(g => {
            this.state.nodes
              .filter(inner => inner.groupId === g.id)
              .forEach(inner => {
                if (!excludeIds.includes(inner.id)) excludeIds.push(inner.id)
              })
          })
        // 磁吸关闭时不计算吸附，直接用原始坐标（也不显示对齐辅助线）
        const snap = this.snapEnabled
          ? this.operations.computeSnap(id, x, y, { threshold: thresholdWorld, excludeIds })
          : { x, y, guides: [] }
        // 移动被拖节点到吸附位置。普通拖拽时 Leafer 已把节点移到位，此处无吸附即跳过；
        // 但 Alt 复制模式被拖的是重定向后的副本（Leafer 从未移动过它），必须无条件移动
        this.operations.moveNode(id, snap.x, snap.y)
        this.operations.showSnapGuides(snap.guides)
        // 刚吸附（上一帧未命中 → 本次命中）瞬间，节点中心扩散一个圆环提示"已对齐"
        const guided = snap.guides.length > 0
        if (guided && !this.snapGuidedSet.has(id)) {
          this.operations.playSnapPulse(id)
        }
        if (guided) this.snapGuidedSet.add(id)
        else this.snapGuidedSet.delete(id)
        this.updateGroupDrag(id, snap.x, snap.y)
        // 拖拽中实时更新输入面板 HTML 控件位置
        this.panelUI.updateAllPositions()
        // 拖拽中实时刷新浮层（多选菜单等）位置
        this.onDragUiRefreshCb?.()
      },
      onNodeDragEnd: (id, x, y) => {
        // 拖拽结束重置吸附状态，下次进入吸附时重新触发吸附动画
        this.snapGuidedSet.delete(id)
        // 分组内部节点未进入组拖拽会话（且非 Alt 复制）：忽略结束事件，不记录历史
        const endNode = this.state.nodes.find(n => n.id === id)
        if (endNode?.groupId && this.dragSession?.id !== id && !this.altDragMap) return
        // 视频编辑节点处于编辑模式时忽略拖拽结束，不记录历史
        if (this.isVideoEditEditMode(id)) return
        this.scriptHoverDragGuard = false
        this.onNodeDragStateChangeCb?.(false, id)
        // Alt 复制拖拽结束：把被拖走的原节点 group 拉回原位；提交坐标使用
        // 拖拽过程中记录的副本位置（drag.end 传参是原节点被拉回后的原点）
        if (this.altDragMap) {
          const origin = this.altDragOrigin.get(id)
          if (origin) this.operations.moveNode(id, origin.x, origin.y)
          const mapped = this.altDragMap.get(id)
          if (mapped) id = mapped
          x = this.altLastX
          y = this.altLastY
        }
        this.operations.hideSnapGuides()
        this.commitGroupDrag(id, x, y)
        // 恢复分组内部节点"不可单独拖拽"（多选拖动时曾被临时解锁）
        if (this.tempDraggableNodeId) {
          const n = this.state.nodes.find(nn => nn.id === this.tempDraggableNodeId)
          if (n?.groupId) this.operations.setNodeDraggable(n.id, false)
          this.tempDraggableNodeId = null
        }
        this.panelUI.updateAllPositions()
        this.altDragMap = null
        this.altDragOrigin.clear()
      },
      onMultiBoxDragStart: () => {
        // 多选框拖拽开始：记录有效选中集合（含分组内部节点）的起点
        this.multiDragOrigin = new Map<string, { x: number; y: number }>()
        for (const id of this.getEffectiveActiveIds()) {
          const n = this.state.nodes.find(nn => nn.id === id)
          if (n) this.multiDragOrigin.set(id, { x: n.x, y: n.y })
        }
      },
      onMultiBoxDrag: (dx, dy) => {
        // 多选框拖拽中：按相对位移逐个平移选中节点（含分组内部节点）
        if (!this.multiDragOrigin) return
        for (const [id, o] of this.multiDragOrigin) {
          this.operations.moveNode(id, o.x + dx, o.y + dy)
        }
        this.onDragUiRefreshCb?.()
      },
      onMultiBoxDragEnd: (dx, dy) => {
        // 多选框拖拽结束：把位移写回 state，记录一次历史
        if (!this.multiDragOrigin) return
        this.commitMultiBoxDrag(dx, dy)
        this.multiDragOrigin = null
      },
      onNodeClick: (id, modifiers) => {
        // 预览模式：纯展示，不响应选中
        if (this.previewMode) return
        // 标记模式：点击节点仅加入/移出候选源集合（不改变选中态）
        if (this.panelUI.isMarkMode()) {
          this.panelUI.markClick(id)
          return
        }
        // 分组内部节点：直接选中该节点本身，可展开其编辑属性面板；
        // 其单独拖拽已被 renderNode 置 draggable=false 且 onNodeDrag* 拦截，故不会被移动。
        // 分组容器本身同样走这里（id 即容器 id），照常选中整体。
        if (modifiers.ctrl) this.toggleActiveNode(id)
        else if (modifiers.shift) this.addToSelection(id)
        else this.setActiveNodeId(id)
      },
      onNodeDoubleTap: id => {
        // 预览模式：禁止双击编辑
        if (this.previewMode) return
        // 标记模式：双击仅收集候选，不打开编辑
        if (this.panelUI.isMarkMode()) {
          this.panelUI.markClick(id)
          return
        }
        // 双击节点触发外部编辑回调
        this.nodeDoubleTapAt = Date.now()
        this.nodeDoubleTapCb?.(id)
      },
      onNodeTitleDoubleTap: id => {
        // 预览模式：禁止双击标题重命名
        if (this.previewMode) return
        // 标记模式：双击标题仅收集候选
        if (this.panelUI.isMarkMode()) {
          this.panelUI.markClick(id)
          return
        }
        // 双击标题触发外部重命名回调
        this.nodeDoubleTapAt = Date.now()
        this.nodeTitleDoubleTapCb?.(id)
      },
      onNodeActionTap: (id, action) => {
        // 预览模式：禁止上传/更换
        if (this.previewMode) return
        this.nodeActionTapCb?.(id, action)
      },
      onNodeHoverChange: id => {
        // 预览模式/拖拽等场景仍上报，由宿主自行决定是否展开 3D 视口
        this.nodeHoverChangeCb?.(id)
      },
      onAssetVariantTap: (id, variantId) => {
        // 预览模式：禁止切换选中变体
        if (this.previewMode) return
        this.setAssetActiveVariant(id, variantId)
      },
      onAssetRefToggle: (id, variantId) => {
        // 预览模式：禁止修改参考图勾选
        if (this.previewMode) return
        this.toggleAssetRef(id, variantId)
      },
      onScriptCellDoubleTap: (id, rowId, col) => {
        // 预览模式：禁止单元格编辑
        if (this.previewMode) return
        // 标记模式：点击仅收集候选，不打开单元格编辑
        if (this.panelUI.isMarkMode()) return
        this.scriptCellOpenAt = Date.now()
        this.openScriptCellEditor(id, rowId, col)
      },
      onScriptRowAction: (id, action, rowId) => {
        // 预览模式：禁止行增删
        if (this.previewMode) return
        if (action === 'add') this.addScriptRow(id)
        else if (action === 'delete' && rowId) this.removeScriptRow(id, rowId)
      },
      onScriptCellHoverChange: info => {
        if (!info || this.scriptHoverDragGuard) {
          this.scriptCellHoverCard.hide()
          return
        }
        this.scriptCellHoverCard.show(info)
      },
      onNodeStoryboardStageTap: (id, stageKey) => {
        // 预览模式：禁止就地编辑环节
        if (this.previewMode) return
        this.nodeStoryboardStageTapCb?.(id, stageKey)
      },
      onNodeStoryboardTabTap: (id, stageKey) => {
        this.nodeStoryboardTabTapCb?.(id, stageKey)
      },
      onNodeStoryboardExpand: (id) => {
        // 详情/总览切换为纯展示视图切换（详情内容由 HTML 编辑器只读展示），预览模式同样允许
        this.nodeStoryboardExpandCb?.(id)
      },
      onNodeRendered: (id, group, data) => {
        // 图片节点 / 视频封面：解析 302 跳转地址（blob objectURL），避免跨域/COS 错误导致内容加载失败
        if ((data.kind === 'image' || data.kind === 'video') && data.mediaUrl) {
          this.resolveMediaUrlForNode(data, group)
        }
        // GIF 节点：注册到动图调度器（可见视口内逐帧重绘 → 画布上循环播放；视口外自动停）
        if (data.kind === 'image' && isGifSource(data.mediaUrl)) {
          this.bindGifPlayback(id, group)
        }
        // 文本/图像/视频/音频节点：绑定四角缩放手柄交互
        if (
          data.kind === 'text' ||
          data.kind === 'image' ||
          data.kind === 'video' ||
          data.kind === 'audio'
        ) {
          this.bindNodeResizeHandles(id, group)
        }
        // 节点渲染完成：若为媒体节点，挂载播放控件 UI（视频融合节点播放选中视频同样复用）
        if (
          (data.kind === 'video' ||
            data.kind === 'audio' ||
            data.kind === 'videofusion' ||
            data.kind === 'videoedit') &&
          data.mediaUrl
        ) {
          this.mediaUI.mount(data, group)
        }
        // 视频编辑节点：挂载区域框绘制/移动/缩放/删除交互
        if (data.kind === 'videoedit') {
          this.videoEditUI.mount(data, group)
        }
        // 为所有节点挂载输入面板 HTML 控件（输入框 + 模型选择）
        this.panelUI.mount(data)
        // 标记候选节点重建后恢复高亮（group 已换新）
        if (this.panelUI.isMarkCandidate(id)) {
          this.operations.setMarkCandidate(id, true)
        }
        // 生成中节点重绘后恢复卡片遮罩（loading spinner）
        if (this.generatingNodeIds.has(id)) {
          this.operations.setNodeGeneratingState(id, 'loading', undefined, {
            width: data.width,
            height: data.height
          })
        }
      },
      onNodeRemoved: id => {
        // 节点被移除（含 rebuild/repaint 时的 clearAll）：卸载 UI，保留媒体元素
        this.mediaUI.unmount(id)
        this.videoEditUI.unmount(id)
        // GIF 动图：退出播放调度，避免移除后 rAF 继续驱动已销毁的节点
        unregisterGifNode(id)
        // rebuild/repaint 时 clearAll 会为所有节点触发 onNodeRemoved，
        // 此时仅 unmount（移除 HTML 引用）但不 destroyNodeMedia（保留媒体元素）
        // panelUI.unmount 会移除 HTML 元素，re-render 后 mount 重建
        this.panelUI.unmount(id)
        // 清理卡片生成遮罩（spinner RAF 若无遮罩自动停止）
        this.operations.setNodeGeneratingState(id, 'none')
      },
      onBackgroundTap: () => {
        // 标记模式下点击空白不取消选中
        if (this.panelUI.isMarkMode()) return
        // 点击画布空白处取消选中（框选拖拽不会触发 tap，故不冲突）
        this.clearSelection()
      },
      onEdgeCut: edgeId => {
        // 点击连线上的剪刀图标：断开连接
        this.removeEdge(edgeId)
      },
      onVideoFusionSeqTap: (nodeId, videoId) => this.selectVideoFusionItem(nodeId, videoId),
      onVideoFusionSeqReorder: (nodeId, orderedIds) => this.reorderVideoFusionSeq(nodeId, orderedIds),
      onVideoFusionSubmit: nodeId => this.onVideoFusionSubmitCb?.(nodeId),
      onVideoFusionExport: nodeId => this.downloadNodeMedia(nodeId),
      onHoveredPortChange: info => {
        // 转发端子 hover 状态变化（用于弧形快捷菜单联动）
        this.onHoveredPortChangeCb?.(info)
      },
      // 生成历史扇面点击：转发给外部（打开平铺展开面板）
      onGenHistoryOpen: nodeId => this.onGenHistoryOpenCb?.(nodeId)
    })
    this.history = new CanvasHistory({ maxSize: 60 })
    this.modelApi = new CanvasModelApi({ enableMock: false })
    this.serializer = new CanvasSerializer(this.modelApi)
    this.mediaUI = new NodeMediaUI({
      media: this.media,
      getLeafer: () => this.leafer,
      // 注入统一世界->客户端转换，保证相机菜单等浮层与面板定位一致
      worldToClient: (x, y) => this.operations.worldToClient(x, y),
      // 相机取帧（首帧/尾帧/当前帧）：截图优先走外部上传接口返回 URL，
      // 未配置/上传失败时回退本地 dataURL（由此回调落位为图像节点）
      uploadFile: (file: File, kind: string) => this.modelApi.uploadFile(file, kind as NodeKind),
      // 相机取帧：先出占位图像节点（生成 loading 遮罩），截图/上传完成后经 onFillImageNode 回调写回数据，
      // 与裁剪/宫格切分等快捷工具"先出节点 → loading → 回调"流程保持一致。
      onCreateImageNode: (sourceNodeId) => {
        const src = this.state.nodes.find(n => n.id === sourceNodeId)
        const x = src ? src.x + src.width + 40 : 0
        const y = src ? src.y : 0
        const width = src?.width ?? 480
        const height = src?.height ?? 300
        const child = this.createNode('image', {
          name: `${src?.name || '视频'}-帧`,
          x,
          y,
          width,
          height
        })
        this.addNode(child, { record: false })
        this.generatingNodeIds.add(child.id)
        this.operations.setNodeGeneratingState(child.id, 'loading', undefined, { width, height })
        this.commitHistory('capture-frame')
        this.setActiveNodes([child.id])
        return child.id
      },
      onFillImageNode: (nodeId, dataUrl, errorMsg) => {
        this.generatingNodeIds.delete(nodeId)
        const node = this.state.nodes.find(n => n.id === nodeId)
        const size = node ? { width: node.width, height: node.height } : undefined
        if (errorMsg) {
          // 取帧失败：占位节点转错误遮罩并顶部提示
          this.operations.setNodeGeneratingState(nodeId, 'error', errorMsg, size)
          this.log('warn', `[相机取帧] ${errorMsg}`, { nodeId })
          return
        }
        if (!dataUrl) {
          this.operations.setNodeGeneratingState(nodeId, 'error', '取帧失败，请重试', size)
          return
        }
        // 截图/上传完成：写回 mediaUrl 并移除生成遮罩
        this.updateNode(nodeId, { mediaUrl: dataUrl })
        this.operations.setNodeGeneratingState(nodeId, 'none')
      }
    })
    // 视频编辑节点区域框/标注交互：绘制/移动/缩放/删除区域框，放置/移动/删除位置标注，数据写回 props；切换模式重建节点
    this.videoEditUI = new VideoEditRegionUI({
      getLeafer: () => this.leafer,
      getThemeColors: () => this.getThemeColors(),
      onPropsChange: (nodeId, regionBoxes) => {
        const node = this.state.nodes.find(n => n.id === nodeId)
        const videoedit = { ...(node?.props?.videoedit as object | undefined), regionBoxes }
        // 重建节点：使新绘制的区域框、时间轴区间色块即时上屏并持久化（record:false 不入历史）
        this.updateNode(nodeId, { props: { ...node?.props, videoedit } }, { record: false })
      },
      onPinsChange: (nodeId, pins) => {
        const node = this.state.nodes.find(n => n.id === nodeId)
        const videoedit = { ...(node?.props?.videoedit as object | undefined), pins }
        // 重建节点：使新放置/移动/删除的位置标注即时上屏并持久化（record:false 不入历史）
        this.updateNode(nodeId, { props: { ...node?.props, videoedit } }, { record: false })
      },
      onBrushesChange: (nodeId, brushes) => {
        const node = this.state.nodes.find(n => n.id === nodeId)
        const videoedit = { ...(node?.props?.videoedit as object | undefined), brushes }
        // 重建节点：使新绘制/删除的画笔路线即时上屏并持久化（record:false 不入历史）
        this.updateNode(nodeId, { props: { ...node?.props, videoedit } }, { record: false })
      },
      onToggle: (nodeId, veDraw) => {
        const node = this.state.nodes.find(n => n.id === nodeId)
        const videoedit = { ...(node?.props?.videoedit as object | undefined), veDraw }
        this.updateNode(nodeId, { props: { ...node?.props, videoedit } })
      },
      onPinToggle: (nodeId, vePin) => {
        const node = this.state.nodes.find(n => n.id === nodeId)
        const videoedit = { ...(node?.props?.videoedit as object | undefined), vePin }
        this.updateNode(nodeId, { props: { ...node?.props, videoedit } })
      },
      onBrushToggle: (nodeId, veBrush) => {
        const node = this.state.nodes.find(n => n.id === nodeId)
        const videoedit = { ...(node?.props?.videoedit as object | undefined), veBrush }
        this.updateNode(nodeId, { props: { ...node?.props, videoedit } })
      }
    })
    this.panelUI = new PanelUI({
      operations: this.operations,
      // 参考节点 = 接入到该节点的源节点（incoming edge 的 fromId 对应节点）
      getReferences: (nodeId: string) => {
        const ids = new Set(
          this.state.edges.filter(e => e.toId === nodeId).map(e => e.fromId)
        )
        return this.state.nodes.filter(n => ids.has(n.id))
      },
      // 快捷菜单"上传"等操作更新节点数据
      onUpdateNode: (id, patch) => this.updateNode(id, patch),
      // 属性面板读取某节点最新数据（videoedit 属性面板用它拿到实时 regionBoxes/mediaDuration/veDraw）
      getNode: id => this.state.nodes.find(n => n.id === id),
      // @ 引用「画布内节点」分组候选：当前画布全部节点（面板侧排除自身与已接入参考）
      getCanvasNodes: () => this.state.nodes,
      // 模型/参数状态静默同步到节点 props（不重建画布、不记录历史，随序列化持久化）
      onSyncProps: (id, props) => this.syncNodeProps(id, props),
      // 节点右侧"上传"按钮接入外部上传（adapter.uploadFile）；返回 null 时面板回退本地 dataURL
      uploadFile: (file, kind) => this.modelApi.uploadFile(file, kind),
      // 输入面板"调用"按钮：按节点类型调模型 API（invokeNodeGeneration 管理生成动效与错误展示）
      onInvokeModel: (id, prompt) => this.invokeNodeGeneration(id, prompt),
      // 生成路径提示：面板"参考"区实时展示当前会命中的模式（图生图/文生图…）
      getGenModeHint: id => this.getGenModeHint(id),
      // 视频节点控制类型：面板"控制类型"按钮读取当前生效值（文生视频/首尾帧/参考生视频）
      getVideoControlType: id => this.resolveVideoControlType(id),
      // 参考缩略图右上角关闭按钮：删除当前节点与该参考节点之间的连线
      onRemoveReference: (nodeId, refNodeId) => {
        const edge = this.state.edges.find(e => e.toId === nodeId && e.fromId === refNodeId)
        if (edge) this.removeEdge(edge.id)
      },
      // 标记模式：将点击选中的候选节点连向当前节点（参考连线）
      onConnect: (fromId, toId) => this.connectNodes(fromId, toId, 'reference'),
      // @ 引用候选约束预检：复用同一套连接约束校验（只读、不产生连线），过滤掉连不上的画布内节点
      canConnectNodes: (fromId, toId) => this.validateConnection(fromId, toId).allowed,
      // 快捷菜单"历史"按钮点击：复用叠层命中的 onGenHistoryOpen 回调链路（host 打开历史面板）
      onOpenGenHistory: nodeId => this.onGenHistoryOpenCb?.(nodeId),
      // 全屏预览打开时暂停画布内所有媒体，避免预览与画布视频同时解码导致卡顿/首帧慢
      onPreviewOpen: () => this.media.pauseAll(),
      // 资产节点快捷菜单「上传」：走宿主的节点上传回调（追加为新的视图变体）
      onAssetUpload: nodeId => this.nodeActionTapCb?.(nodeId, 'upload'),
      // 节点快捷菜单「添加到对话」：与右键菜单共用同一份回调
      onAddToConversation: nodeId => this.addToConversation(nodeId)
    })
    // 快捷菜单工具默认兜底：宿主未注册工具处理器时，视频工具默认走外部任务通道
    // （adapter.submitTask → 轮询），实现"绑定外部调用"；宿主注册后优先级更高并完全接管
    setNodeToolRunFallbackHandler((toolId, nodeId) => {
      if (toolId.startsWith('video:')) {
        void this.invokeExternalTool(toolId, nodeId)
      }
    })
  }

  // -------------------- 生命周期 --------------------

  init(container: HTMLElement) {
    this.colors = getThemeColors()
    this.container = container
    // 订阅设置中心：主题/主题色变化（含外部 setAccent/setThemeMode）后刷新画布配色
    let lastThemeSig = `${this.getTheme()}|${getComputedStyle(document.documentElement).getPropertyValue('--mc-accent').trim()}`
    this.unsubSettings = subscribeSettings(() => {
      const sig = `${this.getTheme()}|${getComputedStyle(document.documentElement).getPropertyValue('--mc-accent').trim()}`
      if (sig === lastThemeSig) return
      lastThemeSig = sig
      // 双 RAF 等 CSS 变量生效后重绘（与 setTheme 保持一致）
      requestAnimationFrame(() => {
        requestAnimationFrame(() => this.refreshTheme())
      })
    })
    // type:'draw' 不添加 Leafer 内置视窗交互（滚轮缩放/拖拽平移），
    // 统一由 CanvasControls 接管：空格+左键平移 / Ctrl+滚轮缩放 / 快捷键
    this.app = new App({
      view: container,
      fill: this.colors.bg,
      tree: {},
      type: 'draw'
    } as any)
    this.leafer = (this.app as unknown as { tree: Leafer }).tree
    // 页面重新可见时强制整画布重绘，兜底 Edge 切后台/GPU 重启后的画布花屏
    document.addEventListener('visibilitychange', this.onDocumentVisibilityChange)
    this.operations.initBackground()
    // 应用持久化的网格线开关（默认关）
    this.operations.setGridVisible(this.gridVisible)
    this.operations.initOverlay()
    this.operations.bindCanvasEvents()
    // 绑定快捷键 / 滚轮缩放 / 空格平移，并初始居中视口
    this.controls = new CanvasControls(this, container)
    this.controls.bind()
    // 初始化历史基线
    this.history.init(this.state, this.getViewport(), 'init')
  }

  destroy() {
    this.unsubSettings?.()
    this.unsubSettings = null
    document.removeEventListener('visibilitychange', this.onDocumentVisibilityChange)
    this.controls?.unbind()
    this.controls = null
    this.operations.unbindCanvasEvents()
    // 取消待执行的懒加载刷新
    if (this.visibilityRaf !== null) {
      cancelAnimationFrame(this.visibilityRaf)
      this.visibilityRaf = null
    }
    // 先销毁面板 UI（移除 HTML 控件），再销毁媒体 UI，再销毁媒体控制器
    this.panelUI.destroy()
    this.scriptCellEditor?.destroy()
    this.scriptCellEditor = null
    this.scriptCellHoverCard.destroy()
    this.mediaUI.destroy()
    this.controls = null
    this.app?.destroy()
    this.app = null
    this.leafer = null
    this.container = null
    this.state = { nodes: [], edges: [] }
    this.history.clear()
    this.listeners.clear()
    this.performanceListeners.clear()
  }

  refreshTheme() {
    this.colors = getThemeColors()
    if (this.app) {
      ;(this.app as unknown as { fill: string }).fill = this.colors.bg
    }
    if (this.leafer) {
      ;(this.leafer as unknown as { fill: string }).fill = this.colors.bg
    }
    // 用新主题色重绘网格线背景（SVG data URL 内联颜色，需按新色重新生成）
    this.operations.refreshBackground()
    // 用新主题色重绘现有节点（保留拖拽后的实际位置）
    this.operations.repaintAll(this.state, [...this.activeNodeIds])
    // 重绘会 clearAll -> onNodeRemoved(panelUI.unmount) -> renderNode -> onNodeRendered(panelUI.mount,display:none)，
    // 选中节点的面板因此被重建为隐藏态，需重新 show 才能恢复（与 loadState/applySnapshot 保持一致）
    if (this.nodePanelsSuppressed) {
      this.panelUI.hideAll()
    } else if (this.activeNodeIds.size === 1) {
      const id = [...this.activeNodeIds][0]
      this.panelUI.show(id)
    } else {
      this.panelUI.hideAll()
    }
    // 重绘后恢复选中节点之间的连线流动动画
    this.operations.refreshEdgeFlows(this.getEffectiveActiveIds())
    // 通知外部（如小地图）按新主题配色重绘
    this.emitChange('config')
  }

  // -------------------- 媒体 URL 302 跳转解析 --------------------

  /**
   * 解析图片节点 / 视频封面的 302 跳转地址：
   * 上传返回的代理地址（如 /api/Common/CosFetch?...）访问时会 302 到 COS 直链，
   * 直接作为 Leafer Image 的 url 会因跨域污染画布或签名过期报错。
   * 这里异步解析为 blob objectURL（或最新直链）后替换 Leafer Image 的 url。
   */
  private resolveMediaUrlForNode(data: CanvasNodeData, group: Group): void {
    // 只解析真正的图片地址：图像节点用 mediaUrl，其他节点（视频/音频）用 cover。
    // 视频节点的 mediaUrl 是视频文件，绝不能当图片解析——那会把整段视频下载成 blob
    // （浪费流量、拖慢其它媒体加载）且解析结果根本用不上。
    const rawUrl = data.kind === 'image' ? data.mediaUrl : data.cover
    if (!rawUrl || !isProbeableMediaUrl(rawUrl)) return
    if (rawUrl === data.mediaUrl && data.kind !== 'image') return
    void resolveMediaUrl(rawUrl, 'image').then(resolved => {
      if (resolved === rawUrl) return
      const img = findNodeImageByUrl(group, rawUrl)
      // 仅替换仍指向原地址的 Image（重绘后 group 已重建，原 Image 仍引用 rawUrl）
      if (img && (img as { url?: string }).url === rawUrl) {
        ;(img as { url: string }).url = resolved
      }
    })
  }

  /**
   * GIF 节点：注册到动图调度器并逐帧驱动 Leafer Canvas 内容。
   *
   * 为什么不能继续用 Leafer Image：
   *  - Leafer 绘制普通图片走 CanvasPattern + 离屏快照缓存，只能画出首次快照（首帧）；
   *  - 且 Chromium 系浏览器里 <img> 的 drawImage 也可能长期停在首帧。
   * 因此 GIF 节点改用 Leafer Canvas 承载，通过 WebCodecs ImageDecoder 逐帧解码并绘制到
   * Canvas 内部画布后再请求重绘（不支持 ImageDecoder 时退回 HTMLImageElement 逐帧重绘）。
   * 视口外或用户暂停时不驱动。
   */
  private bindGifPlayback(id: string, group: Group): void {
    const canvasNode = findNodeImageContent(group) as unknown as {
      canvas?: {
        view?: { width?: number; height?: number }
        context?: CanvasRenderingContext2D | null
      } | null
      paint?: () => void
      forceUpdate?: () => void
      gifLoad?: Promise<string | null>
    } | null
    if (!canvasNode) return

    type DecoderFrame = { duration?: number | null; close?: () => void }
    type DecoderLike = {
      tracks: { ready: Promise<void>; selectedTrack?: { frameCount?: number } | null }
      decode: (options: { frameIndex: number; completeFramesOnly?: boolean }) => Promise<{ image: DecoderFrame }>
      close?: () => void
    }
    type DecoderCtor = new (init: { data: BufferSource; type: string }) => DecoderLike

    let disposed = false
    let decoder: DecoderLike | null = null
    let frameCount = 0
    let nextIndex = 0
    let nextFrameAt = 0
    let decoding = false
    let ready = false
    let loading = false
    let htmlImage: HTMLImageElement | null = null

    const drawSource = (source: CanvasImageSource) => {
      const lf = canvasNode.canvas
      const view = lf?.view
      const ctx = lf?.context
      if (!ctx || !view || !view.width || !view.height) return
      try {
        ctx.clearRect(0, 0, view.width, view.height)
        ctx.drawImage(source, 0, 0, view.width, view.height)
        if (typeof canvasNode.paint === 'function') canvasNode.paint()
        else canvasNode.forceUpdate?.()
      } catch {
        // 画布已销毁或帧不可绘制时忽略
      }
    }

    const dispose = () => {
      disposed = true
      try {
        decoder?.close?.()
      } catch {
        // 已关闭则忽略
      }
      decoder = null
      htmlImage = null
    }

    const decodeFrame = async (index: number): Promise<void> => {
      if (!decoder) return
      const { image } = await decoder.decode({ frameIndex: index, completeFramesOnly: true })
      try {
        if (disposed) return
        drawSource(image as unknown as CanvasImageSource)
        const durUs = typeof image.duration === 'number' && image.duration > 0 ? image.duration : 100_000
        nextFrameAt = performance.now() + Math.max(16, durUs / 1000)
      } finally {
        try {
          image.close?.()
        } catch {
          // ignore
        }
      }
    }

    const loadHtmlImage = (src: string) =>
      new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image()
        img.decoding = 'async'
        img.onload = () => resolve(img)
        img.onerror = () => reject(new Error('GIF 图片加载失败'))
        img.src = src
      })

    const start = async () => {
      if (loading || disposed) return
      loading = true
      try {
        // 等待节点构建阶段发起的资源解析结果（resolveImageSource → 可用/回退）
        const src = await (canvasNode.gifLoad ?? Promise.resolve(null))
        if (disposed) return
        if (!src) {
          // 加载失败：buildImageNode 已回退占位图标与错误标记，这里只退出调度
          unregisterGifNode(id)
          return
        }
        const DecoderCtor = (globalThis as unknown as { ImageDecoder?: DecoderCtor }).ImageDecoder
        if (typeof DecoderCtor === 'function') {
          try {
            const res = await fetch(src)
            if (!res.ok) throw new Error(`GIF 拉取失败: ${res.status}`)
            const buffer = await res.arrayBuffer()
            if (disposed) return
            const dec = new DecoderCtor({ data: buffer, type: 'image/gif' })
            await dec.tracks.ready
            if (disposed) {
              try {
                dec.close?.()
              } catch {
                // ignore
              }
              return
            }
            const count = dec.tracks.selectedTrack?.frameCount ?? 0
            if (count <= 0) throw new Error('GIF 无有效帧')
            decoder = dec
            frameCount = count
            nextIndex = count > 1 ? 1 : 0
            await decodeFrame(0)
            if (!disposed) {
              ready = true
              return
            }
          } catch {
            try {
              decoder?.close?.()
            } catch {
              // ignore
            }
            decoder = null
          }
        }
        if (disposed) return
        // 不支持 ImageDecoder 的浏览器：退回 HTMLImageElement 逐帧重绘
        const img = await loadHtmlImage(src)
        if (disposed) return
        htmlImage = img
        drawSource(img)
        ready = true
      } catch {
        // 加载/解码失败：保持当前画面，不打断其它动图
      } finally {
        loading = false
      }
    }

    registerGifNode(id, {
      requestRender: () => {
        if (disposed) return
        if (!ready) {
          if (!loading) void start()
          return
        }
        if (decoder) {
          if (decoding || performance.now() < nextFrameAt) return
          decoding = true
          const idx = nextIndex
          nextIndex = frameCount > 0 ? (idx + 1) % frameCount : 0
          void decodeFrame(idx)
            .catch(() => {
              // 单帧解码失败忽略，等待下一拍继续
            })
            .finally(() => {
              decoding = false
            })
        } else if (htmlImage) {
          drawSource(htmlImage)
        }
      },
      isVisible: () => this.operations.isCardInViewport(group),
      dispose
    })
    void start()
  }

  // -------------------- 主题 / 配色 --------------------
  /** 当前主题（读取 html[data-theme]，默认 dark） */
  getTheme(): 'light' | 'dark' {
    return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
  }

  /** 切换配色主题：设置 html[data-theme] 后等 CSS 变量更新再刷新画布配色 */
  setTheme(theme: 'light' | 'dark') {
    document.documentElement.dataset.theme = theme
    // 双 RAF 等 CSS 变量生效，与 hbcanvas-view 的主题监听保持一致
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        this.refreshTheme()
      })
    })
  }

  /** 当前画布配色对象（节点/连线/背景色） */
  getThemeColors(): CanvasThemeColors {
    return this.colors
  }

  // -------------------- 状态访问 --------------------

  getState(): CanvasState {
    return this.state
  }

  /** 导出当前状态（深拷贝） */
  exportState(): CanvasState {
    return {
      nodes: this.state.nodes.map(n => ({ ...n })),
      edges: this.state.edges.map(e => ({ ...e }))
    }
  }

  getViewport(): CanvasViewport {
    return this.operations.getViewport()
  }

  /** 当前选中节点（单个，返回集合中第一个；兼容旧调用方） */
  getActiveNodeId(): string | null {
    return this.activeNodeIds.values().next().value ?? null
  }

  /** 当前所有选中节点 id */
  getActiveNodeIds(): string[] {
    return [...this.activeNodeIds]
  }

  /**
   * 根据鼠标屏幕坐标更新连接点 hover 状态。
   * 由 canvas-controls 的 pointermove 调用，实现连接点随鼠标在感应区内移动。
   */
  updatePortHoverState(clientX: number, clientY: number): void {
    const p = this.operations.clientToWorld(clientX, clientY)
    if (!p) return
    this.operations.updatePortHoverState(p.x, p.y)
  }

  /** 清空所有连接点 hover 状态（鼠标离开画布时调用） */
  clearPortHoverState(): void {
    this.operations.updatePortHoverState(-Infinity, -Infinity)
  }

  /**
   * 返回鼠标指针处的连接点信息（优先多选组合端口，其次输出连接点）。
   * 只在连接点可见时才能命中。
   */
  portAtClient(clientX: number, clientY: number): PortInfo | null {
    const p = this.operations.clientToWorld(clientX, clientY)
    if (!p) return null

    // 优先检测多选组合端口（多选框右侧虚拟输出端子）
    const multiPort = this.operations.multiPortAt(p.x, p.y)
    if (multiPort) return multiPort

    // 其次找输出连接点（从输出拉线到输入）
    const output = this.operations.findPortAt(p.x, p.y, undefined, 'output')
    if (output) return output
    // 最后找输入连接点（用于高亮反馈）
    return this.operations.findPortAt(p.x, p.y, undefined, 'input')
  }

  /** 开始从连接点拖拽连线（多选组合端口不改变任何节点的可拖拽状态） */
  beginPortDrag(from: PortInfo): void {
    this.portDrag = { from, disabledIds: [] }
    if (from.nodeId === MULTI_PORT_NODE_ID) {
      // 多选组合端口：禁用所有选中节点的可拖拽，防止 Leafer 把端子拖拽识别为整组拖动
      // （端子可能位于某个选中节点附近/之上，若仍可拖拽，按下后会被 Leafer 拦截成组拖拽）
      for (const id of this.getEffectiveActiveIds()) {
        this.operations.setNodeDraggable(id, false)
        this.portDrag.disabledIds.push(id)
      }
    } else {
      // 禁用源节点拖拽，防止连接点拖拽被 Leafer 识别为节点拖动
      this.operations.setNodeDraggable(from.nodeId, false)
    }
    // 记录拖拽源，使其在拖拽过程中保持可见
    this.operations.setDraggingSourcePort(from)
    this.operations.showTempEdge(from, from)
  }

  /** 更新连接点拖拽：刷新临时连线与目标连接点高亮 */
  updatePortDrag(clientX: number, clientY: number): void {
    if (!this.portDrag) return
    const p = this.operations.clientToWorld(clientX, clientY)
    if (!p) return
    const from = this.portDrag.from
    // 同步更新所有节点的连接点 hover 状态（让目标节点端子随鼠标出现/消失）
    this.operations.updatePortHoverState(p.x, p.y)
    // 按源侧决定目标端子类型：right(output)→找 input，left(input)→找 output
    const targetRole = from.side === 'right' ? 'input' : 'output'
    // 多选组合端口排除所有选中节点，避免自连
    const excludeIds = from.multi ? [...this.getEffectiveActiveIds()] : [from.nodeId]
    // expandToCard：拖线期间可连接区域扩展到整张卡片（拖到节点边缘或内部任意位置均可命中）
    const target = this.operations.findPortAt(p.x, p.y, undefined, targetRole, excludeIds, true)
    const to = target ?? p
    this.operations.showTempEdge(from, to)
    // 目标节点"被连接预览"动画：命中则播放在目标节点上的高亮（目标变化才切换），未命中清除
    const targetId = target?.nodeId
    const prev = this.portDrag.prevPreviewId
    if (targetId && targetId !== prev) {
      if (prev) this.operations.clearConnectPreview(prev)
      this.portDrag.prevPreviewId = targetId
      this.operations.playConnectPreview(targetId)
    } else if (!targetId && prev) {
      this.operations.clearConnectPreview(prev)
      this.portDrag.prevPreviewId = undefined
    }
  }

  /** 结束连接点拖拽：若命中有效对侧连接点则创建连线 */
  endPortDrag(clientX: number, clientY: number): void {
    if (!this.portDrag) return
    const from = this.portDrag.from
    const p = this.operations.clientToWorld(clientX, clientY)
    let emptyRelease = false
    if (p) {
      if (from.multi) {
        // 多选组合端口：右侧输出 → 将多选内全部节点批量连到目标节点（多对一）
        const excludeIds = [...this.getEffectiveActiveIds()]
        const target = this.operations.findPortAt(p.x, p.y, undefined, 'input', excludeIds, true)
        if (target) {
          const created = this.connectMultiSelectionTo(target.nodeId)
          if (created > 0) this.commitHistory('connect-multi-to-one')
          this.finishPortDrag()
        } else if (!this.operations.findNodeAt(p.x, p.y)) {
          // 释放在空白处：弹出创建菜单，选择后再批量连接
          this.portDragEmptyCb?.(MULTI_PORT_NODE_ID, 'right', p.x, p.y, clientX, clientY)
          emptyRelease = true
        }
      } else {
        // 按源侧决定目标端子类型：right(output)→找 input，left(input)→找 output
        const targetRole = from.side === 'right' ? 'input' : 'output'
        const target = this.operations.findPortAt(p.x, p.y, from.nodeId, targetRole, undefined, true)
        if (target) {
          // 连线方向：right(output)→ from 是源；left(input)→ target 是源
          const fromId = from.side === 'right' ? from.nodeId : target.nodeId
          const toId = from.side === 'right' ? target.nodeId : from.nodeId
          // 校验连接约束：不满足则提示并中止，不创建连线
          // 脚本节点行端子拖出：携带 rowId 写入 edge.fromPort（连线锚点跟随行中线）
          const verdict = this.connectNodes(
            fromId,
            toId,
            'flow',
            from.side === 'right' && from.rowId ? { fromPort: from.rowId } : {}
          )
          if (!verdict.allowed) {
            this.finishPortDrag()
          }
        } else if (!this.operations.findNodeAt(p.x, p.y)) {
          // 释放在空白处：保持临时连线可见，等待外部菜单选择/取消后再清理
          this.portDragEmptyCb?.(from.nodeId, from.side, p.x, p.y, clientX, clientY, from.rowId)
          emptyRelease = true
        }
      }
    }
    if (!emptyRelease) {
      // 正常结束（命中连接点或命中节点）：立即隐藏临时连线并清理
      this.finishPortDrag()
    }
    // 空白释放时 portDrag 状态保持，等待 finishPortDrag 或 cancelPortDrag
    const p2 = this.operations.clientToWorld(clientX, clientY)
    if (p2) this.operations.updatePortHoverState(p2.x, p2.y)
  }

  /**
   * 完成拖拽连线：隐藏临时连线、恢复源节点可拖拽、清理拖拽状态。
   * 在创建连线后或取消拖拽时调用。
   */
  finishPortDrag(): void {
    this.operations.hideTempEdge()
    // 结束拖线连线时清除目标节点"被连接预览"高亮
    this.operations.clearAllConnectPreviews()
    if (this.portDrag) {
      const from = this.portDrag.from
      if (from.nodeId === MULTI_PORT_NODE_ID) {
        // 恢复多选组合端口拖拽前禁用的节点可拖拽状态（分组内部节点保持不可单独拖拽）
        for (const id of this.portDrag.disabledIds) {
          const n = this.state.nodes.find(x => x.id === id)
          if (n && !n.groupId) this.operations.setNodeDraggable(id, true)
        }
      } else {
        this.operations.setNodeDraggable(from.nodeId, true)
      }
    }
    this.portDrag = null
    this.operations.setDraggingSourcePort(null)
  }

  /** 取消拖拽连线（菜单关闭且未选择菜单项时调用） */
  cancelPortDrag(): void {
    this.finishPortDrag()
  }

  /** 单选：替换为单个节点（id 为 null 则清空） */
  setActiveNodeId(id: string | null) {
    const next = new Set<string>()
    if (id) next.add(id)
    this.applySelection(next)
  }

  /** 多选：替换为给定节点集合 */
  setActiveNodes(ids: string[]): void {
    this.applySelection(new Set(ids))
  }

  /** 切换某节点的选中态（ctrl/cmd + 点击） */
  toggleActiveNode(id: string): void {
    const next = new Set(this.activeNodeIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    this.applySelection(next)
  }

  /** 追加选中某节点（shift + 点击） */
  addToSelection(id: string): void {
    const next = new Set(this.activeNodeIds)
    next.add(id)
    this.applySelection(next)
  }

  /** 清空选中 */
  clearSelection(): void {
    this.applySelection(new Set())
  }

  /**
   * 获取“有效选中集合”：包含直接选中的节点 id，以及被选中分组内部的所有节点 id；
   * 选中项若是分组内部节点，则其所属分组（容器 + 其他成员）一并计入。
   * 用于流动动画、对齐吸附、多选框整体平移等需要把分组视为整体处理的场景。
   */
  private getEffectiveActiveIds(): Set<string> {
    const result = new Set(this.activeNodeIds)
    // 选中项所属的分组容器
    const groupIds = new Set<string>()
    for (const id of this.activeNodeIds) {
      const node = this.state.nodes.find(n => n.id === id)
      if (!node) continue
      if (node.kind === 'group') groupIds.add(node.id)
      else if (node.groupId) groupIds.add(node.groupId)
    }
    groupIds.forEach(gid => {
      if (!this.state.nodes.some(n => n.id === gid)) return
      result.add(gid)
      this.state.nodes.filter(n => n.groupId === gid).forEach(n => result.add(n.id))
    })
    return result
  }

  /**
   * 应用新的选中集合：差量更新节点描边，刷新多选框，emit change。
   * 多选时（>1 个节点）切换到多选模式，隐藏所有连接点。
   * 选中节点之间的连线显示流动动画（含选中分组内部节点之间的连线）。
   */
  private applySelection(next: Set<string>): void {
    const prev = this.activeNodeIds
    prev.forEach(id => {
      if (!next.has(id)) this.operations.setNodeActive(id, false)
    })
    next.forEach(id => {
      if (!prev.has(id)) this.operations.setNodeActive(id, true)
    })
    this.activeNodeIds = next
    // 多选时隐藏连接点，单选/无选中时恢复
    this.operations.setMultiSelectMode(next.size > 1)
    // 单选时显示输入面板 HTML 控件，多选或无选中时隐藏；预览模式一律不显示
    // 生成历史面板展开期间同样保持隐藏，避免节点输入面板遮挡版本列表
    if (this.previewMode || this.nodePanelsSuppressed) {
      this.panelUI.hideAll()
    } else if (next.size === 1) {
      const id = next.values().next().value
      if (id) this.panelUI.show(id)
    } else {
      this.panelUI.hideAll()
    }
    // 刷新选中节点之间的连线流动动画（含分组内部连线）
    this.operations.refreshEdgeFlows(this.getEffectiveActiveIds())
    this.operations.updateSelectionBox([...next])
    this.emitChange('node')
  }

  /** 预览模式：只读展示节点与连线，禁用编辑类交互（选中面板/双击/右键/快捷按钮/连接点/拖拽/删除） */
  previewMode = false

  /**
   * 创建菜单（空白右键 / 空白双击 / 端口拖拽到空白）中展示的节点种类。
   * null 表示展示默认全部（text/image/audio/video/start/skill/storyboard）；
   * 外部通过 setCreateMenuKinds 配置收窄，空数组亦视为恢复默认全部。
   */
  private createMenuKinds: NodeKind[] | null = null

  /** 默认在创建菜单中展示的节点种类 */
  private static readonly DEFAULT_CREATE_MENU_KINDS: NodeKind[] = ['text', 'image', 'audio', 'video', 'script', 'start', 'skill', 'storyboard', 'videofusion', 'character', 'scene', 'prop', 'model3d']

  /** 读取创建菜单中应展示的节点种类（未配置/空配置时返回默认全部） */
  getCreateMenuKinds(): NodeKind[] {
    return this.createMenuKinds ? [...this.createMenuKinds] : [...CanvasManager.DEFAULT_CREATE_MENU_KINDS]
  }

  /** 配置创建菜单中展示的节点种类；传空/null 恢复展示默认全部 */
  setCreateMenuKinds(kinds?: NodeKind[] | null): void {
    this.createMenuKinds = kinds && kinds.length > 0 ? [...new Set(kinds)] : null
  }

  /** 设置预览模式。切换时重建画布以应用只读行为（无连接点、节点不可拖拽） */
  setPreviewMode(v: boolean): void {
    if (this.previewMode === v) return
    this.previewMode = v
    this.operations.previewMode = v
    if (v) this.clearSelection()
    this.panelUI.hideAll()
    this.operations.rebuildAll(this.state)
    this.emitChange('config')
  }

  // -------------------- 性能面板 --------------------

  /** 性能面板（FPS / 帧时间 / 内存 / 节点数）是否显示；默认显示，宿主可随时切换 */
  private performanceVisible = true
  private performanceListeners = new Set<(visible: boolean) => void>()

  /** 当前性能面板是否显示 */
  isPerformanceVisible(): boolean {
    return this.performanceVisible
  }

  /** 显示/隐藏性能面板（需宿主挂载时开启 show-performance 能力） */
  setPerformanceVisible(visible: boolean): void {
    if (this.performanceVisible === visible) return
    this.performanceVisible = visible
    this.performanceListeners.forEach(fn => fn(visible))
  }

  /** 切换性能面板显隐，返回切换后的状态 */
  togglePerformanceVisible(): boolean {
    this.setPerformanceVisible(!this.performanceVisible)
    return this.performanceVisible
  }

  /** 监听性能面板显隐变化（返回注销函数） */
  onPerformanceVisibleChange(listener: (visible: boolean) => void): () => void {
    this.performanceListeners.add(listener)
    return () => {
      this.performanceListeners.delete(listener)
    }
  }

  // -------------------- 节点操作 --------------------

  /** 添加节点 */
  addNode(data: CanvasNodeData, options: AddNodeOptions = {}): CanvasNodeData {
    // 开始节点唯一性：一个画布只能有一个，已存在时拒绝新增并通知（返回已存在的节点）
    if (data.kind === 'start') {
      const existing = this.state.nodes.find(n => n.kind === 'start' && n.id !== data.id)
      if (existing) {
        this.onStartDuplicateCb?.(existing)
        return existing
      }
    }
    const record = options.record ?? true
    // 基础节点（文本/图像/视频/音频）带初始内容但无生成历史时，播种首条历史，
    // 使"生成历史扇面"在节点创建/外部落位后立即可见（其后真实生成再追加条目）。
    if (!data.props?.genHistory) {
      const seed: GenHistoryEntry | null =
        data.kind === 'text'
          ? (data.props?.textContent
              ? { id: newGenHistoryId(), text: data.props.textContent as string, createdAt: Date.now(), mode: 'text' }
              : null)
          : data.mediaUrl
            ? {
                id: newGenHistoryId(),
                url: data.mediaUrl,
                // 创建时若已带封面（如视频节点由宿主传入 cover），首条历史一并记录封面，
                // 「应用为当前」切回首版时封面才能随之恢复，而不是只回切 mediaUrl
                cover: data.cover,
                createdAt: Date.now(),
                mode: data.kind === 'audio' ? 'audio' : data.kind === 'video' ? 'text-to-video' : 'text-to-image'
              }
            : null
      if (seed) data.props = { ...(data.props ?? {}), genHistory: [seed] }
    }
    this.state.nodes.push(data)
    this.operations.renderNode(data, false, options.animate ?? true)
    if (record) this.record('add-node')
    // 新增节点后刷新活动节点面板的 @ 引用候选（新节点立即可被「画布内节点」分组引用）
    this.panelUI.refreshReferences()
    this.emitChange('node')
    // 图片/视频节点带媒体地址时，加载媒体后按实际宽高比自适应节点高度（点击/拖拽/外部调用落位均覆盖）
    if ((data.kind === 'image' || data.kind === 'video') && data.mediaUrl) {
      this.loadMediaMeta(data.id, data.mediaUrl, data.kind, { fitHeight: true })
    }
    return data
  }

  /**
   * 外部调用添加节点（可指定 ID）：
   * - id 必填且在当前画布中唯一，已存在时抛错（不产生脏数据）
   * - 其余字段（kind/name/位置/尺寸/mediaUrl/props 等）与 createNode 一致，缺省回落默认值
   */
  addExternalNode(input: ExternalNodeInput, options: AddNodeOptions = {}): CanvasNodeData {
    if (!input.id) throw new Error('addExternalNode 必须指定节点 id')
    if (this.state.nodes.some(n => n.id === input.id)) {
      throw new Error(`节点 id 已存在：${input.id}`)
    }
    const node = this.createNode(input.kind, { ...input })
    node.id = input.id
    return this.addNode(node, options)
  }

  /**
   * 复制节点：生成新 UUID、内容参数（props/mediaUrl/cover 等）复制一份，
   * 默认向右下偏移 30px；不复制连线与分组归属（副本为独立节点）。
   * 复制完成后自动选中副本。
   * @param ids 指定要复制的节点 id；缺省复制当前选中节点（含分组内部节点）
   * @param options.offset 副本相对原位的偏移（默认 30；Alt 拖拽复制传 0，由拖拽落位）
   * @param options.record 是否记录历史（默认 true；Alt 拖拽复制由拖拽结束统一记录一次）
   * @param options.nameSuffix 是否追加「 副本」后缀（默认 true）
   * @returns 新节点 id 列表
   */
  duplicateNodes(
    ids?: string[],
    options: { offset?: number; record?: boolean; nameSuffix?: boolean } = {}
  ): string[] {
    const { offset = 30, record = true, nameSuffix = true } = options
    const targetIds = ids && ids.length > 0 ? ids : [...this.getEffectiveActiveIds()]
    const targets = this.state.nodes.filter(n => targetIds.includes(n.id) && n.kind !== 'group')
    if (targets.length === 0) return []
    const now = Date.now()
    const newIds: string[] = []
    const clones: CanvasNodeData[] = targets.map(n => {
      const id = crypto.randomUUID()
      newIds.push(id)
      return {
        ...n,
        id,
        name: nameSuffix && n.name ? `${n.name} 副本` : n.name,
        x: n.x + offset,
        y: n.y + offset,
        groupId: undefined,
        props: n.props ? JSON.parse(JSON.stringify(n.props)) : undefined,
        createdAt: now,
        updatedAt: now
      }
    })
    this.state.nodes.push(...clones)
    clones.forEach(c => this.operations.renderNode(c))
    this.setActiveNodes(newIds)
    if (record) this.record('duplicate-nodes')
    this.emitChange('node')
    // 批量新增后下一帧整场景重绘，清理偶发残影
    this.scheduleSceneReforce()
    return newIds
  }

  /**
   * 复制：把当前选中节点（含分组内部节点，不含分组容器）的深拷贝存入内部剪贴板缓冲，
   * 并记录缓冲内部连线。同时写入系统剪贴板标记，使后续 Ctrl+V 能区分"画布节点"与"外部图像"。
   */
  copyNodes(): void {
    const ids = this.getEffectiveActiveIds()
    const targets = this.state.nodes.filter(n => ids.has(n.id) && n.kind !== 'group')
    if (targets.length === 0) return
    this.clipboardNodes = targets.map(n => ({
      ...n,
      props: n.props ? JSON.parse(JSON.stringify(n.props)) : undefined
    }))
    const idSet = new Set(targets.map(n => n.id))
    this.clipboardEdges = this.state.edges.filter(e => idSet.has(e.fromId) && idSet.has(e.toId))
    // 外部入边（源节点不在被复制集合内）：粘贴时映射目标端重建，使副本继承原节点的参考连线
    this.clipboardIncomingEdges = this.state.edges.filter(e => idSet.has(e.toId) && !idSet.has(e.fromId))
    // 写入系统剪贴板标记（失败不影响内部缓冲，粘贴时仍可兜底用缓冲）
    try {
      navigator.clipboard?.writeText(MIRROR_CANVAS_CLIPBOARD_MARKER).catch(() => {})
    } catch {
      // 忽略剪贴板写入失败
    }
  }

  /** 剪贴板缓冲是否非空（用于右键菜单"粘贴"的可用态） */
  get canPaste(): boolean {
    return this.clipboardNodes.length > 0
  }

  /**
   * 一键复制：把选中节点写入剪贴板缓冲后立即粘贴到画布，产出携带原始内容、
   * 并继承原节点参考连线（外部入边）的可见副本，便于一键重试。
   * 供右键菜单「复制」使用——点击即能看到粘贴结果，而不是静默入缓冲。
   * @returns 新节点 id 列表
   */
  copyAndPasteNodes(offset = 40): string[] {
    this.copyNodes()
    if (!this.canPaste) return []
    return this.pasteNodes(offset)
  }

  /**
   * 粘贴：把剪贴板缓冲的节点复制到画布（偏移放置），恢复缓冲内部连线并继承原节点的
   * 外部参考入边，自动选中副本。
   * @returns 新节点 id 列表
   */
  pasteNodes(offset = 40): string[] {
    if (this.clipboardNodes.length === 0) return []
    const now = Date.now()
    const idMap = new Map<string, string>()
    const clones: CanvasNodeData[] = this.clipboardNodes.map(n => {
      const id = crypto.randomUUID()
      idMap.set(n.id, id)
      return {
        ...n,
        id,
        x: n.x + offset,
        y: n.y + offset,
        groupId: undefined,
        props: n.props ? JSON.parse(JSON.stringify(n.props)) : undefined,
        createdAt: now,
        updatedAt: now
      }
    })
    this.state.nodes.push(...clones)
    clones.forEach(c => this.operations.renderNode(c))
    // 恢复连线到副本：内部连线（两端均映射）+ 外部入边（源保持原 id，目标映射），
    // 使副本继承原节点的参考连线，便于一键重试
    this.inheritEdges(idMap, [...this.clipboardEdges, ...this.clipboardIncomingEdges])
    const newIds = clones.map(c => c.id)
    this.setActiveNodes(newIds)
    this.record('paste-nodes')
    this.emitChange('node')
    // 批量新增后下一帧整场景重绘，清理偶发残影
    this.scheduleSceneReforce()
    return newIds
  }

  /**
   * 把与副本相关的连线重建到副本上：
   *  - 内部连线（源与目标都在副本集合内）→ 两端 id 都映射；
   *  - 外部入边（源不在副本集合内）→ 源保持原 id，目标映射到副本。
   * 每条连线先过 validateConnection，被约束拒绝的跳过，避免产生脏连线。
   */
  private inheritEdges(idMap: Map<string, string>, edges: CanvasEdgeData[]): void {
    for (const edge of edges) {
      const newTo = idMap.get(edge.toId)
      // 目标端不在副本集合内 → 与本批复制无关，跳过
      if (!newTo) continue
      const newFrom = idMap.get(edge.fromId) ?? edge.fromId
      // 同一对端点已存在连线时跳过，避免重复
      if (this.state.edges.some(e => e.fromId === newFrom && e.toId === newTo)) continue
      if (!this.validateConnection(newFrom, newTo).allowed) continue
      this.addEdge({ ...edge, id: crypto.randomUUID(), fromId: newFrom, toId: newTo }, { record: false })
    }
  }

  /**
   * 从剪贴板图像（截图等）创建图像节点：以当前视口中心为落点，选中并记录历史。
   * 已配置外部上传接口（adapter.uploadFile）时先上传换取 URL 写入 mediaUrl，
   * 未配置或上传失败时回退本地 dataURL。
   */
  async pasteImageFromFile(file: File): Promise<CanvasNodeData | null> {
    const center = this.operations.getViewportCenter() ?? { x: 100, y: 100 }
    const node = this.createNode('image', { name: '剪贴板图片' })
    node.x = center.x - node.width / 2
    node.y = center.y - node.height / 2
    node.mediaUrl = await this.resolvePastedMediaUrl(file, 'image')
    this.addNode(node)
    return node
  }

  /** 解析媒体地址（图像/音频）：优先走外部上传回调，未配置或失败时回退本地 dataURL */
  private async resolvePastedMediaUrl(file: File, kind: 'image' | 'audio'): Promise<string> {
    if (this.modelApi.supportsUpload) {
      try {
        const url = await this.modelApi.uploadFile(file, kind)
        if (url) return url
      } catch {
        // 上传失败回退本地
      }
    }
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file)
    })
  }

  /**
   * 快捷工具「选择添加」回调：把工具的处理结果统一落位到画布。
   *
   * 这是快捷菜单 / 工具弹窗确认后写入画布的公共契约，支持两种产物（可同时使用）：
   *  - patch：原地更新源节点（如剪裁结果直接替换 mediaUrl）
   *  - addNodes：添加一个或多个新节点（未指定 x/y 时自动排布在源节点右侧并向下堆叠；
   *    所有新增合并为一次历史记录，并自动选中第一个新节点）
   *
   * @param sourceId 源节点 id（产物排布的基准节点）
   * @param result 工具处理结果（更新 和/或 新增）
   * @param options.record 是否记录历史（默认 true，合并为一次）
   * @param options.label 历史记录标签（默认 'tool-result'）
   * @returns 新增节点 id 列表（无新增时返回空数组）
   */
  addToolResult(
    sourceId: string,
    result: ToolAddResult,
    options: AddNodeOptions & { label?: string } = {}
  ): string[] {
    const record = options.record ?? true
    const addedIds: string[] = []
    // 1. 先应用源节点更新（不单独入历史，与新增合并为一次）
    const hasPatch = !!result.patch && Object.keys(result.patch).length > 0
    if (hasPatch) {
      this.updateNode(sourceId, result.patch!, { record: false })
    }
    // 2. 添加新节点：未指定位置时自动排布在源节点右侧、向下堆叠
    const list = result.addNodes ?? []
    if (list.length > 0) {
      const src = this.state.nodes.find(n => n.id === sourceId)
      let baseX = src ? src.x + src.width + 40 : 100
      let baseY = src ? src.y : 100
      for (const desc of list) {
        const x = desc.x ?? baseX
        const y = desc.y ?? baseY
        const node = this.createNode(desc.kind, { ...desc, x, y })
        this.addNode(node, { record: false })
        addedIds.push(node.id)
        // 未显式指定位置时，下一个节点向下堆叠
        baseY = y + (node.height ?? 300) + 40
      }
      this.setActiveNodes([addedIds[0]])
    }
    // 3. 有实际改动时合并为一次历史
    if (record && (hasPatch || addedIds.length > 0)) {
      this.commitHistory(options.label ?? 'tool-result')
    }
    return addedIds
  }

  /**
   * 节点 loading 遮罩（工具/宿主共用）：
   * - loading=true：节点进入生成 loading 遮罩（工具先出占位节点再异步生成时使用）
   * - loading=false：清除遮罩；传入 errorMsg 时转为错误态展示（错误原因常驻）
   * 节点 mediaUrl 写回（updateNode）触发重绘时遮罩也会自动清除。
   */
  setNodeLoading(id: string, loading: boolean, errorMsg?: string): void {
    const node = this.state.nodes.find(n => n.id === id)
    if (!node) return
    if (loading) {
      this.generatingNodeIds.add(id)
      this.operations.setNodeGeneratingState(id, 'loading', undefined, {
        width: node.width,
        height: node.height
      })
      return
    }
    this.generatingNodeIds.delete(id)
    if (errorMsg) {
      this.operations.setNodeGeneratingState(id, 'error', errorMsg, {
        width: node.width,
        height: node.height
      })
      return
    }
    this.operations.setNodeGeneratingState(id, 'none')
  }

  /**
   * 获取指定 ID 节点的信息（节点不存在时返回 null）：
   * 返回节点数据（含位置/尺寸/mediaUrl/props.model 等）及与该节点相连的边。
   */
  getNodeInfo(id: string): { node: CanvasNodeData; edges: CanvasEdgeData[] } | null {
    const node = this.state.nodes.find(n => n.id === id)
    if (!node) return null
    return {
      node,
      edges: this.state.edges.filter(e => e.fromId === id || e.toId === id)
    }
  }

  /** 移除节点 */
  removeNode(id: string, options: AddNodeOptions = {}): void {
    const record = options.record ?? true
    // 若删除的是分组，先解除子节点归属并恢复其可拖拽状态
    const removedNode = this.state.nodes.find(n => n.id === id)
    if (removedNode?.kind === 'group') {
      this.state.nodes.forEach(n => {
        if (n.groupId === id) {
          delete n.groupId
          this.operations.setNodeDraggable(n.id, true)
        }
      })
    }
    this.state.nodes = this.state.nodes.filter(n => n.id !== id)
    this.state.edges = this.state.edges.filter(e => e.fromId !== id && e.toId !== id)
    this.operations.removeNode(id)
    // 永久移除：销毁媒体元素（unmount 已在 operations.removeNode 的 onNodeRemoved 中调用）
    this.mediaUI.destroyNodeMedia(id)
    // 从选中集合中剔除
    if (this.activeNodeIds.has(id)) {
      this.activeNodeIds.delete(id)
      this.operations.updateSelectionBox([...this.activeNodeIds])
    }
    if (record) this.record('remove-node')
    this.panelUI.refreshReferences()
    this.resyncAllVideoFusion()
    this.resyncAllVideoEdit()
    this.emitChange('node')
  }

  /** 批量移除节点（多选删除） */
  removeNodes(ids: string[], options: AddNodeOptions = {}): void {
    const record = options.record ?? true
    const idSet = new Set(ids)
    if (idSet.size === 0) return
    // 若批量删除中包含分组，先解除其余分组的子节点归属并恢复可拖拽
    this.state.nodes.forEach(n => {
      if (n.groupId && idSet.has(n.groupId)) {
        delete n.groupId
        // 幸存的内部节点（不在删除集合中）恢复可拖拽
        if (!idSet.has(n.id)) this.operations.setNodeDraggable(n.id, true)
      }
    })
    this.state.nodes = this.state.nodes.filter(n => !idSet.has(n.id))
    this.state.edges = this.state.edges.filter(e => !idSet.has(e.fromId) && !idSet.has(e.toId))
    for (const id of ids) {
      this.operations.removeNode(id)
      this.mediaUI.destroyNodeMedia(id)
    }
    this.activeNodeIds = new Set()
    this.operations.updateSelectionBox([])
    if (record) this.record('remove-nodes')
    this.panelUI.refreshReferences()
    this.resyncAllVideoFusion()
    this.resyncAllVideoEdit()
    this.emitChange('node')
  }

  /** 更新节点（局部 patch，如 mediaUrl / props.textContent 等） */
  updateNode(id: string, patch: Partial<CanvasNodeData>, options: AddNodeOptions = {}): void {
    const record = options.record ?? true
    const idx = this.state.nodes.findIndex(n => n.id === id)
    if (idx < 0) return
    // 若 mediaUrl 变化，先注销旧媒体（operations.updateNode 会 unmount + re-render + re-mount）
    const oldUrl = this.state.nodes[idx].mediaUrl
    const urlChanged = patch.mediaUrl !== undefined && patch.mediaUrl !== oldUrl
    if (urlChanged) {
      this.mediaUI.destroyNodeMedia(id)
      const nodeK = this.state.nodes[idx].kind
      if (nodeK === 'image' || nodeK === 'video' || nodeK === 'audio') {
        // 补种"被本次 patch 替换掉的当前内容"——必须在写入新内容之前执行，此时读到的仍是旧内容。
        // 早期节点（生成历史功能上线前创建）的当前内容从未入历史，若只追加新内容，
        // 旧版本会永久消失，表现为"上传/生成后，原来最早的数据就没有了，从新的开始"。
        this.seedCurrentIntoHistory(id)
        // 外部写入 mediaUrl（上传/更换）时，把本次新内容也作为一条历史版本记录；
        // 生成路径内部写回 mediaUrl 已单独记历史，通过 skipExtMediaHistory 跳过，避免重复。
        if (!options.skipExtMediaHistory && patch.mediaUrl) {
          const prevExt = (this.state.nodes[idx].props?.genHistory as GenHistoryEntry[] | undefined) ?? []
          // 去重：历史中已存在同地址版本则不追加（与生成路径 recordGenHistory 的去重口径一致），
          // 避免出现多条实为同一内容的"假版本"，导致「应用为当前」时无从切换
          if (!prevExt.some(e => e.url === patch.mediaUrl)) {
            this.state.nodes[idx].props = {
              ...(this.state.nodes[idx].props ?? {}),
              genHistory: [
                ...prevExt,
                {
                  id: newGenHistoryId(),
                  url: patch.mediaUrl,
                  // 与本次写入一并提供的封面（宿主上传/更换常同时下发 cover）存入该版本，
                  // 「应用为当前」时封面才能随版本一起回切
                  cover: patch.cover,
                  createdAt: Date.now(),
                  mode: nodeK === 'audio' ? 'audio' : nodeK === 'video' ? 'text-to-video' : 'text-to-image',
                  prompt: '外部上传'
                }
              ].slice(-GEN_HISTORY_MAX)
            }
          }
        }
      }
    }
    const merged: CanvasNodeData = {
      ...this.state.nodes[idx],
      ...patch,
      updatedAt: Date.now()
    }
    // 媒体地址被替换（生成/上传/应用历史版本）后旧封面已与新内容不匹配：
    // 未随本次 patch 提供新封面时清空旧封面，让卡片按新 mediaUrl 重新取帧/渲染，
    // 避免出现"应用为当前后节点封面图不替换"。
    if (
      urlChanged &&
      patch.cover === undefined &&
      merged.cover !== undefined &&
      (merged.kind === 'image' || merged.kind === 'video')
    ) {
      delete merged.cover
    }
    this.state.nodes[idx] = merged
    // 脚本节点：外部写表（宿主解析脚本回填 props.scriptTable）后，同步固定宽与行数对应高度，
    // 保证整表始终绘制在卡面内（重建渲染前修正，避免按旧尺寸渲染一帧溢出表格）
    if (this.state.nodes[idx].kind === 'script' && (patch.props as Record<string, unknown> | undefined)?.scriptTable) {
      const rows = getScriptTable(this.state.nodes[idx]).rows
      this.state.nodes[idx].width = SCRIPT_CARD_WIDTH
      this.state.nodes[idx].height = scriptCardHeight(rows)
    }
    this.operations.updateNode(this.state.nodes[idx])
    // 重建节点会丢失选中描边，按当前选中态恢复
    if (this.activeNodeIds.has(id)) {
      this.operations.setNodeActive(id, true)
    }
    // 节点尺寸变化时多选框需刷新
    if (this.activeNodeIds.size > 1) {
      this.operations.updateSelectionBox([...this.activeNodeIds])
    }
    // 重建节点会重渲染关联连线（见 operations.updateNode），流动动画需重新挂载
    this.operations.refreshEdgeFlows(this.getEffectiveActiveIds())
    if (record) this.record('update-node')
    // 节点内容（如图像 mediaUrl / 封面）变化时，若该节点是当前选中节点的参考，缩略图需刷新
    this.panelUI.refreshReferences()
    this.emitChange('node')
    // 图片/视频加载新媒体后自动适应宽高比（异步，不阻塞当前渲染）；force 重新验证新媒体可加载性
    if (urlChanged && patch.mediaUrl) {
      const kind = this.state.nodes[idx].kind
      if (kind === 'image' || kind === 'video') {
        this.loadMediaMeta(id, patch.mediaUrl, kind, { fitHeight: true, force: true })
      }
    }
    // 视频节点媒体就绪/变化后，重新同步下游视频融合节点序列
    // （连接时源视频可能尚未生成/上传完成，mediaUrl 为空未入列，此时补录）
    if (urlChanged && this.state.nodes[idx].kind === 'video') {
      for (const e of this.state.edges) {
        if (e.fromId === id && this.state.nodes.find(n => n.id === e.toId)?.kind === 'videofusion') {
          this.syncVideoFusionNode(e.toId)
        }
        if (e.fromId === id && this.state.nodes.find(n => n.id === e.toId)?.kind === 'videoedit') {
          this.syncVideoEditNode(e.toId)
        }
      }
    }
  }

  // -------------------- 节点四角缩放（文本/图像/视频/音频） --------------------

  /**
   * 为节点四角缩放手柄绑定 pointer.down。每次节点重建（renderNode → onNodeRendered）
   * 都会重新创建手柄并调用本方法。缩放进行中时重建的新 group 保持 draggable:false，
   * 避免缩放过程中触发节点拖拽。move/up 走 window 级监听（仅缩放期间启用）。
   */
  private bindNodeResizeHandles(id: string, group: Group): void {
    const handles = group.children?.find(
      c => (c as unknown as { data?: Record<string, unknown> }).data?.[NODE_RESIZE_HANDLE_ROLE] === true
    )
    if (!handles) return
    const kids = (handles as unknown as { children?: unknown[] }).children || []
    for (const h of kids) {
      const corner = (h as unknown as { data?: Record<string, unknown> }).data?.[
        NODE_RESIZE_HANDLE_ROLE
      ] as 'nw' | 'ne' | 'se' | 'sw' | undefined
      if (corner !== 'nw' && corner !== 'ne' && corner !== 'se' && corner !== 'sw') continue
      ;(h as { on?: (t: string, cb: (e: unknown) => void) => void }).on?.('pointer.down', (e: unknown) => {
        // 缩放期间节点被重建，draggable 需在每次重建后重新禁用，防拖拽干扰
        ;(group as unknown as { draggable: boolean }).draggable = false
        this.startNodeResize(id, corner, e)
      })
    }
  }

  /** 手柄按下：记录起始节点量与指针世界坐标，启用 window 级 move/up 监听 */
  private startNodeResize(
    id: string,
    corner: 'nw' | 'ne' | 'se' | 'sw',
    e: unknown
  ): void {
    try {
      ;(e as { stop?: () => void }).stop?.()
    } catch {
      // ignore
    }
    const node = this.state.nodes.find(n => n.id === id)
    if (!node) return
    const ev = e as { clientX?: number; clientY?: number; x?: number; y?: number }
    // 换算按下点世界坐标。注意：Leafer 事件没有 clientX/clientY，只有 x/y
    // （canvas 本地坐标，相对 view 原点不含 leafer 自身变换），须按既有规律换算；
    // 若为原生事件（部分宿主转发）则优先用 clientX/clientY。
    const leafer = this.leafer
    let startWorld: { x: number; y: number } | null = null
    if (leafer) {
      const scale = this.operations.getZoom()
      if (typeof ev.clientX === 'number' && typeof ev.clientY === 'number') {
        startWorld = this.operations.clientToWorld(ev.clientX, ev.clientY)
      } else if (typeof ev.x === 'number' && typeof ev.y === 'number') {
        startWorld = {
          x: ((ev.x as number) - (leafer.x ?? 0)) / scale,
          y: ((ev.y as number) - (leafer.y ?? 0)) / scale
        }
      }
    }
    if (!startWorld || !Number.isFinite(startWorld.x) || !Number.isFinite(startWorld.y)) return
    this.nodeResizeDrag = {
      nodeId: id,
      corner,
      startWorldX: startWorld.x,
      startWorldY: startWorld.y,
      startX: node.x,
      startY: node.y,
      startWidth: node.width,
      startHeight: node.height
    }
    if (!this.onNodeResizeMove) this.onNodeResizeMove = (evt: PointerEvent) => this.updateNodeResize(evt)
    if (!this.onNodeResizeUp) this.onNodeResizeUp = () => this.endNodeResize()
    window.addEventListener('pointermove', this.onNodeResizeMove)
    window.addEventListener('pointerup', this.onNodeResizeUp)
  }

  /** 缩放中（window pointermove）：按拖拽方向调整该节点 width/height，并对角点锚定同步平移 x/y */
  private updateNodeResize(e: PointerEvent): void {
    const drag = this.nodeResizeDrag
    if (!drag) return
    const cur = this.operations.clientToWorld(e.clientX, e.clientY)
    if (!cur) return
    const dx = cur.x - drag.startWorldX
    const dy = cur.y - drag.startWorldY
    // e/s 角拖右下/右下：x/y 不变；w/n 角拖动顶部/左沿需同步平移以锚定对角点
    const isEast = drag.corner === 'ne' || drag.corner === 'se'
    const isSouth = drag.corner === 'se' || drag.corner === 'sw'
    let x = drag.startX
    let y = drag.startY
    let width = isEast ? drag.startWidth + dx : drag.startWidth - dx
    let height = isSouth ? drag.startHeight + dy : drag.startHeight - dy
    width = Math.max(NODE_MIN_WIDTH, width)
    height = Math.max(NODE_MIN_HEIGHT, height)
    // 按住 shift：等比缩放。以 x / y 两轴中相对变化较大者作为主导比例，
    // 另一轴按节点初始宽高比同步缩放，避免拖拽方向的轴被另一轴钳制。
    if (e.shiftKey) {
      const kx = width / drag.startWidth
      const ky = height / drag.startHeight
      const k = Math.max(kx, ky)
      width = Math.max(NODE_MIN_WIDTH, drag.startWidth * k)
      height = Math.max(NODE_MIN_HEIGHT, drag.startHeight * k)
    }
    if (!isEast) x = drag.startX + drag.startWidth - width
    if (!isSouth) y = drag.startY + drag.startHeight - height
    this.updateNode(drag.nodeId, { x, y, width, height }, { record: false })
  }

  /** 缩放结束（window pointerup）：移除外层监听，最终尺寸记录一条历史 */
  private endNodeResize(): void {
    const drag = this.nodeResizeDrag
    this.nodeResizeDrag = null
    if (this.onNodeResizeMove) window.removeEventListener('pointermove', this.onNodeResizeMove)
    if (this.onNodeResizeUp) window.removeEventListener('pointerup', this.onNodeResizeUp)
    if (!drag) return
    const node = this.state.nodes.find(n => n.id === drag.nodeId)
    if (!node) return
    // 拖动过且尺寸/位置确有变化时，用 record:true 归并成一条历史
    const changed =
      node.x !== drag.startX ||
      node.y !== drag.startY ||
      node.width !== drag.startWidth ||
      node.height !== drag.startHeight
    if (changed) {
      this.updateNode(drag.nodeId, { x: node.x, y: node.y, width: node.width, height: node.height }, { record: true })
    }
  }

  /**
   * 静默同步节点扩展属性（props）：不重建画布节点、不记录撤销历史。
   * 用于面板模型/参数状态等元数据持久化（节点序列化时随 props 一起保存）。
   */
  syncNodeProps(id: string, props: Record<string, unknown>): void {
    const idx = this.state.nodes.findIndex(n => n.id === id)
    if (idx < 0) return
    const node = this.state.nodes[idx]
    this.state.nodes[idx] = {
      ...node,
      props: { ...(node.props ?? {}), ...props },
      updatedAt: Date.now()
    }
    this.emitChange('node')
  }

  /**
   * 视频融合节点：点击序列项仅高亮选中项（描边标记）。
   * 播放器只播放融合结果（宿主写回 mediaUrl），不随序列选中切换。
   */
  private selectVideoFusionItem(nodeId: string, videoId: string): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || node.kind !== 'videofusion') return
    const seq = ((node.props as Record<string, unknown> | undefined)?.sequence as
      | Array<{ id: string; url: string }>
      | undefined) ?? []
    if (!seq.some(s => s.id === videoId)) return
    this.syncNodeProps(nodeId, { selectedId: videoId })
    // 仅选中标记变化：重绘选中描边
    this.updateNode(nodeId, {}, { record: false })
  }

  /** 视频融合节点：拖拽排序完成后按新顺序重排序列并重绘序号角标 */
  private reorderVideoFusionSeq(nodeId: string, orderedIds: string[]): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || node.kind !== 'videofusion') return
    const seq = ((node.props as Record<string, unknown> | undefined)?.sequence as
      | Array<{ id: string; url: string }>
      | undefined) ?? []
    const byId = new Map(seq.map(s => [s.id, s] as const))
    const newSeq = orderedIds.map(id => byId.get(id)).filter((s): s is { id: string; url: string } => !!s)
    if (newSeq.length === 0) return
    // 同步 props 后整节点重绘，重排序号角标（#N）
    this.syncNodeProps(nodeId, { sequence: newSeq })
    this.updateNode(nodeId, {}, { record: false })
  }

  /**
   * 视频融合节点：由入边（指向本节点的连线）同步序列。
   * 保留已有顺序（已连接项维持原序，新增项追加），并保证选中项与播放器媒体有效。
   * 在连线增删、源节点移除后调用。
   */
  private syncVideoFusionNode(nodeId: string): void {
    const idx = this.state.nodes.findIndex(n => n.id === nodeId)
    if (idx < 0) return
    const node = this.state.nodes[idx]
    if (node.kind !== 'videofusion') return
    const seq = ((node.props as Record<string, unknown> | undefined)?.sequence as
      | Array<{ id: string; url: string }>
      | undefined) ?? []
    // 入边来源：均为已接线的 video 节点
    const sources = this.state.edges
      .filter(e => e.toId === nodeId)
      .map(e => this.state.nodes.find(n => n.id === e.fromId))
      .filter((n): n is CanvasNodeData => !!n && n.kind === 'video' && !!n.mediaUrl)
      .map(n => ({ id: n.id, url: n.mediaUrl! }))
    // 序列以当前入边为准，断开/移除的项一并剔除；
    // 仍连接的项保持原序，但 URL 始终取源节点最新 mediaUrl（更换视频/重新上传后同步刷新）
    const seen = new Set<string>()
    const byId = new Map(sources.map(s => [s.id, s] as const))
    const merged: Array<{ id: string; url: string }> = []
    for (const it of seq) {
      const fresh = byId.get(it.id)
      if (fresh && !seen.has(it.id)) {
        seen.add(it.id)
        merged.push(fresh)
      }
    }
    for (const s of sources) {
      if (!seen.has(s.id)) {
        seen.add(s.id)
        merged.push(s)
      }
    }
    const prevSelected = (node.props as Record<string, unknown> | undefined)?.selectedId as string | undefined
    const selectedId =
      prevSelected && merged.some(m => m.id === prevSelected) ? prevSelected : merged[0]?.id
    this.syncNodeProps(nodeId, { sequence: merged, selectedId })
    // mediaUrl 是融合结果（宿主写回），不随序列变化回退到源视频；仅重绘序列区
    this.updateNode(nodeId, {}, { record: false })
  }

  /** 所有视频融合节点重新同步序列（源节点移除/媒体变化后兜底调用） */
  private resyncAllVideoFusion(): void {
    for (const n of [...this.state.nodes]) {
      if (n.kind === 'videofusion') this.syncVideoFusionNode(n.id)
    }
  }

  /**
   * 视频编辑节点：由入边（指向本节点的连线）同步媒体源。
   * 取第一个已接线的 video 源的 mediaUrl 作为画面输入，未接入或源无媒体时清空。
   * 在连线增删、源节点移除/媒体变化后调用。
   */
  private syncVideoEditNode(nodeId: string): void {
    const idx = this.state.nodes.findIndex(n => n.id === nodeId)
    if (idx < 0) return
    const node = this.state.nodes[idx]
    if (node.kind !== 'videoedit') return
    const source = this.state.edges
      .filter(e => e.toId === nodeId)
      .map(e => this.state.nodes.find(n => n.id === e.fromId))
      .find((n): n is CanvasNodeData => !!n && n.kind === 'video' && !!n.mediaUrl)
    this.updateNode(
      nodeId,
      {
        mediaUrl: source?.mediaUrl ?? '',
        // 同步源视频时长，供视频编辑时间轴区间换算（区域框 start/end 对比基准）
        props: {
          ...(node.props ?? {}),
          mediaDuration: source?.props?.mediaDuration as number | undefined
        }
      },
      { record: false }
    )
  }

  /** 所有视频编辑节点重新同步媒体源（源节点移除/媒体变化后兜底调用） */
  private resyncAllVideoEdit(): void {
    for (const n of [...this.state.nodes]) {
      if (n.kind === 'videoedit') this.syncVideoEditNode(n.id)
    }
  }

  /** 当前正在生成的节点集合（防重入；外部可用 isGenerating 查询生成状态） */
  private generatingNodeIds = new Set<string>()

  /** 已探测过媒体元数据的节点（id+url 键，避免重复探测；mediaUrl 变化时键随之变化自然重新探测） */
  private mediaMetaProbed = new Set<string>()

  /** 查询节点是否正在生成（不传参时查询是否有任意节点正在生成） */
  isGenerating(nodeId?: string): boolean {
    return nodeId ? this.generatingNodeIds.has(nodeId) : this.generatingNodeIds.size > 0
  }

  /**
   * 收集节点的参考素材（按连线逐条遍历）：
   * - 普通媒体源节点（image/audio/video）：取其 mediaUrl
   * - 资产节点（character/scene/prop）：取当前选中的变体图像（未选中回落封面）
   * - 脚本源节点：按连线行（edge.fromPort 为行 id；缺失时取全部行）把该行整理成参考引用——
   *   图像列（角色/场景/道具）→ images，音频列（音效/音频）→ audios
   */
  collectNodeReferences(
    nodeId: string
  ): { images: string[]; audios: string[]; videos: string[] } {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node) return { images: [], audios: [], videos: [] }
    const images: string[] = []
    const audios: string[] = []
    const videos: string[] = []
    const push = (list: string[], url: unknown) => {
      if (typeof url === 'string' && url && !list.includes(url)) list.push(url)
    }
    // 入边按脚本表行序排列（多行连同一目标时按第一个→第二个依次输出参考素材）
    const incomingEdges = this.orderedIncomingEdges(nodeId)
    for (const edge of incomingEdges) {
      const src = this.state.nodes.find(n => n.id === edge.fromId)
      if (!src) continue
      if (src.kind === 'script') {
        const { rows } = getScriptTable(src)
        const rowId = edge.fromPort
        const hitRows = rowId ? rows.filter(r => r.id === rowId) : rows
        for (const row of hitRows) {
          for (const col of SCRIPT_IMAGE_COLUMNS) {
            for (const url of scriptImageList(row, col)) push(images, url)
          }
          for (const col of SCRIPT_AUDIO_COLUMNS) {
            for (const url of scriptImageList(row, col)) push(audios, url)
          }
        }
        continue
      }
      if (src.kind === 'image' && src.mediaUrl) push(images, src.mediaUrl)
      // 资产节点：勾选为参考图的视图全部作为图像参考（可多张）；未勾选时回落当前选中视图/封面
      if (isAssetKind(src.kind)) {
        getAssetRefVariants(src).forEach(v => push(images, v.url))
      }
      if (src.kind === 'audio' && src.mediaUrl) push(audios, src.mediaUrl)
      if (src.kind === 'video' && src.mediaUrl) push(videos, src.mediaUrl)
    }
    // 归一化收口：参考素材提交列表只保留真实 URL——空白串/空 URL/重复项一律剔除
    // （脚本行图像/音频列若为占位（空串/空 URL）不会进入任何参考数组）。
    const clean = (arr: string[]) => [
      ...new Set(arr.map(u => (u ?? '').trim()).filter((u): u is string => !!u))
    ]
    return { images: clean(images), audios: clean(audios), videos: clean(videos) }
  }

  /**
   * 资产节点（角色/场景/道具）：选中某个变体图像。
   * 选中的变体作为下游节点连线引用的参考素材（未选中时回落封面）。
   */
  setAssetActiveVariant(nodeId: string, variantId: string): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || !isAssetKind(node.kind)) return
    if (node.props?.activeId === variantId) return
    this.updateNode(nodeId, { props: { ...(node.props || {}), activeId: variantId } })
  }

  /**
   * 切换资产节点某视图的「参考图」勾选（可多选）。
   * 勾选后的视图在下游连线时全部作为参考图下发；未勾选时回落当前选中视图。
   */
  toggleAssetRef(nodeId: string, variantId: string): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || !isAssetKind(node.kind)) return
    const ids = getAssetRefIds(node)
    const next = ids.includes(variantId) ? ids.filter(v => v !== variantId) : [...ids, variantId]
    this.updateNode(nodeId, { props: { ...(node.props || {}), refIds: next } })
  }

  /**
   * 收集连线接入脚本行的文本内容（拼入生成提示词）。
   * 产出两部分：
   * - 引用清单：按行内条目顺序（角色 → 场景 → 道具）列出名称，`参考图像N` 序号全局递增；
   *   音频只挂角色（行内音频按角色索引对齐），`声音参考音频M` 序号全局递增；
   *   多行合并时按名称全局去重，保证序号与 collectNodeReferences 去重后的参考顺序一致。
   * - 分镜描述：每行一条「时长/景别/运镜/画面/对白旁白」。
   * 入边按脚本表行序排列（多行连同一目标时按第一个→第二个依次拼入）。
   */
  private collectScriptRowTexts(nodeId: string): string[] {
    const out: string[] = []
    const refs: string[] = []
    let imgNo = 0   // 参考图像序号（全局递增）
    let audioNo = 0 // 声音参考音频序号（全局递增）
    const takenName = new Set<string>() // 全局去重：同名条目只计一次号
    const audioIndexOf = new Map<string, number>()
    const audioNumOf = (url: string) => {
      const n = audioIndexOf.get(url)
      if (n) return n
      audioNo += 1
      audioIndexOf.set(url, audioNo)
      return audioNo
    }
    const incomingEdges = this.orderedIncomingEdges(nodeId)
    for (const edge of incomingEdges) {
      const src = this.state.nodes.find(n => n.id === edge.fromId)
      if (!src || src.kind !== 'script') continue
      const { rows } = getScriptTable(src)
      const hitRows = edge.fromPort ? rows.filter(r => r.id === edge.fromPort) : rows
      for (const row of hitRows) {
        // 行内条目名称：名称列优先，回退图列值（skill 落地时名称暂存于图列）
        const namesOf = (col: string) => {
          const ns = scriptImageNameList(row, col).map(s => s.trim()).filter(Boolean)
          return ns.length ? ns : scriptImageList(row, col).map(s => s.trim()).filter(Boolean)
        }
        const audios = SCRIPT_AUDIO_COLUMNS.flatMap(col => scriptImageList(row, col))
        const emit = (name: string, audio?: string) => {
          if (takenName.has(name)) return
          takenName.add(name)
          imgNo += 1
          const line = `${name}，参考图像${imgNo}`
          refs.push(audio ? `${line}，声音参考音频${audioNumOf(audio)}` : line)
        }
        // 角色：可挂音频（按角色索引对齐行内音频，音频只挂角色）
        namesOf('role').forEach((name, i) => emit(name, audios[i]))
        // 场景 / 道具：不挂音频
        ;[...namesOf('scene'), ...namesOf('prop')].forEach((name) => emit(name))

        const parts: string[] = []
        const pick = (label: string, v: string | undefined) => {
          const s = (v ?? '').trim()
          if (s) parts.push(`${label}：${s}`)
        }
        pick('时长', row.duration)
        pick('景别', row.shotSize)
        pick('运镜', row.camera)
        pick('画面', row.picture)
        pick('对白/旁白', row.dialogue)
        if (parts.length) out.push(`【分镜】${parts.join('；')}`)
      }
    }
    return [...refs, ...out] // 引用清单置前，分镜描述按行序续后
  }

  /**
   * 计算单个脚本节点自身的输出引用预览（卡片底部展示用）：
   * 按表行序（角色 → 场景 → 道具）整理引用清单，`参考图像N` 序号递增，
   * 音频只挂角色；检测「同名却对应不同参考图」并产出警示行。
   * 仅用于展示，不进入生成提示词。
   */
  private scriptSelfOutput(nodeId: string): { lines: string[]; warns: string[] } {
    const lines: string[] = []
    const warns: string[] = []
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || node.kind !== 'script') return { lines, warns }
    const { rows } = getScriptTable(node)
    let imgNo = 0
    let audioNo = 0
    const takenName = new Set<string>()
    const warned = new Set<string>()
    const nameToUrl = new Map<string, string>()
    const audioIndexOf = new Map<string, number>()
    const audioNumOf = (url: string) => {
      const n = audioIndexOf.get(url)
      if (n) return n
      audioNo += 1
      audioIndexOf.set(url, audioNo)
      return audioNo
    }
    for (const row of rows) {
      const pairsOf = (col: string) => {
        const ns = scriptImageNameList(row, col).map(s => s.trim()).filter(Boolean)
        const urls = scriptImageList(row, col)
        if (ns.length) return ns.map((name, i) => ({ name, url: urls[i] ?? name }))
        return urls.map(url => ({ name: url, url }))
      }
      const audios = SCRIPT_AUDIO_COLUMNS.flatMap(col => scriptImageList(row, col))
      const emit = (name: string, url: string, audio?: string) => {
        if (takenName.has(name)) {
          const prevUrl = nameToUrl.get(name)
          if (prevUrl !== undefined && prevUrl !== url && !warned.has(name)) {
            warned.add(name)
            warns.push(`同名不同参考图：「${name}」关联多张不同图片，参考图像序号可能错位`)
          }
          return
        }
        takenName.add(name)
        nameToUrl.set(name, url)
        imgNo += 1
        lines.push(
          audio ? `${name}，参考图像${imgNo}，声音参考音频${audioNumOf(audio)}` : `${name}，参考图像${imgNo}`
        )
      }
      pairsOf('role').forEach(({ name, url }, i) => emit(name, url, audios[i]))
      ;[...pairsOf('scene'), ...pairsOf('prop')].forEach(({ name, url }) => emit(name, url))
    }
    return { lines, warns }
  }

  /**
   * 刷新所有脚本节点的输出引用展示（含同名不同参考图检测）。
   * 生成 / 连线 / 增删行 / 单元格编辑等操作后调用；结果暂存于节点（Symbol 键）由卡片底栏渲染。
   */
  refreshScriptOutputs(): void {
    for (const n of this.state.nodes) {
      if (n.kind !== 'script') continue
      const { lines, warns } = this.scriptSelfOutput(n.id)
      setScriptOutput(n, lines.length || warns.length ? { lines, warnings: warns } : undefined)
    }
    this.emitChange('node')
  }

  /**
   * 视频节点控制类型可用性：按连线接入的源节点 kind 判定（不要求源节点已产出媒体）。
   * - 首尾帧：需要接入图像节点（取前两张图作为首/尾帧）
   * - 参考生视频：需要接入图像节点或视频节点
   */
  /**
   * 返回接入某节点的入边，按"脚本表行顺序"稳定排序（同一脚本源的多条行连线按行 index 升序）。
   * - 同源脚本节点：多条内容连线按脚本表行序号（第一个→第二个）依次排列；
   * - 其余（跨源 / 非脚本源）：保持原有连线创建顺序（稳定排序）。
   * 供 collectNodeReferences / collectScriptRowTexts 使用，保证多行连同一目标时参数与文本按行序输出。
   */
  private orderedIncomingEdges(nodeId: string): CanvasEdgeData[] {
    const statusNodeOf = (fromId: string) =>
      this.state.nodes.find(n => n.id === fromId)?.kind === 'script'
        ? this.state.nodes.find(n => n.id === fromId)
        : undefined
    const rowIndex = (src: CanvasNodeData | undefined, fromPort?: string): number => {
      if (!src) return 0
      if (!fromPort) return Number.MAX_SAFE_INTEGER
      const idx = getScriptTable(src).rows.findIndex(r => r.id === fromPort)
      return idx < 0 ? Number.MAX_SAFE_INTEGER : idx
    }
    return [...this.state.edges.filter(e => e.toId === nodeId)].sort((a, b) => {
      const sa = statusNodeOf(a.fromId)
      const sb = statusNodeOf(b.fromId)
      // 仅同一脚本源的多行连线参与行序排序；其余保持原顺序
      if (sa && sb && sa.id === sb.id) return rowIndex(sa, a.fromPort) - rowIndex(sb, b.fromPort)
      return 0
    })
  }

  private getVideoControlAvailability(nodeId: string): { hasImage: boolean; hasVideo: boolean } {
    let hasImage = false
    let hasVideo = false
    for (const edge of this.state.edges) {
      if (edge.toId !== nodeId) continue
      const src = this.state.nodes.find(n => n.id === edge.fromId)
      if (!src) continue
      if (src.kind === 'image') hasImage = true
      else if (src.kind === 'video') hasVideo = true
      else if (src.kind === 'script') {
        // 脚本源节点：连线行（缺失则取全部行）的图像列（角色/场景/道具）只要有非空 URL，
        // 即视为「有参考图」→ 视频节点自动判定为参考生视频，让脚本行角色/场景/道具图进入生成参考
        const { rows } = getScriptTable(src)
        const hitRows = edge.fromPort ? rows.filter(r => r.id === edge.fromPort) : rows
        const hasScriptImage = hitRows.some(row =>
          SCRIPT_IMAGE_COLUMNS.some(col => scriptImageList(row, col).length > 0)
        )
        if (hasScriptImage) hasImage = true
      }
    }
    return { hasImage, hasVideo }
  }

  /**
   * 解析视频节点当前生效的控制类型：
   * - 用户在面板显式选择过（props.controlTypeManual === true）时，始终以选择项为准；
   *   仅在前提不再满足时回退（首尾帧需图像节点，参考生视频需图像或视频节点）；
   * - 未显式选择时自动判定：接入图像或视频节点 → 参考生视频（连接图像即自动切换），否则文生视频。
   */
  resolveVideoControlType(nodeId: string): VideoControlType {
    const node = this.state.nodes.find(n => n.id === nodeId)
    const props = (node?.props ?? {}) as Record<string, unknown>
    const saved = props.controlType as VideoControlType | undefined
    const manual = props.controlTypeManual === true
    const { hasImage, hasVideo } = this.getVideoControlAvailability(nodeId)
    const hasAnyRef = hasImage || hasVideo
    if (manual && saved) {
      if (saved === 'keyframe') return hasImage ? 'keyframe' : hasAnyRef ? 'reference' : 'text'
      if (saved === 'reference') return hasAnyRef ? 'reference' : 'text'
      return 'text'
    }
    // 未显式选择：接入图像/视频节点即自动切到参考生视频
    return hasAnyRef ? 'reference' : 'text'
  }

  /**
   * 返回节点当前会自动命中的生成路径提示（供面板"参考"区实时展示）：
   * 未显式指定模式时，按参考素材自动判定——有图像参考 → 图生图/图生视频；无 → 文生图/文生视频。
   * 视频节点按控制类型展示：文生视频 / 首尾帧 / 参考生视频。
   */
  getGenModeHint(nodeId: string): string {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node) return ''
    if (node.kind === 'text') return '文本润色'
    // Skill 节点：固定走外部 Skill 回调，不进入常规文生分支
    if (node.kind === 'skill') return 'Skill 执行 · skill'
    const hasImages = this.collectNodeReferences(nodeId).images.length > 0
    if (node.kind === 'image' || isAssetKind(node.kind)) {
      return hasImages ? '图生图 · image-to-image' : '文生图 · text-to-image'
    }
    if (node.kind === 'audio') return '语音合成 · text-to-audio'
    // 视频节点：提示按控制类型（文生视频 / 首尾帧 / 参考生视频）展示，与实际生成分支保持一致
    if (node.kind === 'video') {
      const controlType = this.resolveVideoControlType(nodeId)
      if (controlType === 'keyframe') return '首尾帧 · keyframe-to-video'
      if (controlType === 'reference') return '参考生视频 · reference-to-video'
      return '文生视频 · text-to-video'
    }
    return hasImages ? '图生视频 · image-to-video' : '文生视频 · text-to-video'
  }

  /**
   * 触发节点内容生成（等价属性面板"调用"按钮，供 Agent / 外部调用）：
   * - image 节点：无参考 → 文生图（text-to-image）；有参考（连线接入/options.references）→ 图生图（image-to-image）
   * - video 节点：无参考 → 文生视频（text-to-video）；有参考 → 图生视频（image-to-video，可附加音频/视频参考）
   * - 生成模式由参考素材自动判定：options.mode 显式指定时优先
   * - text 节点：refineText（prompt 省略时复用已有 props.textContent）
   * - 连线接入的文本节点内容作为提示词补充内容一并提交（图像/视频/文本/音频通用，按连线顺序换行拼接）
   * - 生成尺寸取节点面板选择的 ratio + resolution；视频时长取面板 duration 参数
   * - 外部调用不传 references 时，自动收集连线接入源节点的图片/音频/视频媒体
   *
   * 生成期间节点卡片叠加 loading 遮罩（spinner 动效）；
   * 失败时卡片遮罩展示错误原因并抛出（调用方可用 try/catch 感知）。
   */
  async invokeNodeGeneration(
    nodeId: string,
    prompt?: string,
    options: InvokeGenOptions = {}
  ): Promise<void> {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node) throw new Error('节点不存在')
    if (this.generatingNodeIds.has(nodeId)) return

    // Skill 节点：走独立的回调接口（外部注册），不进入常规模型分支。
    // 属性面板输入框只读（仅展示 Skill 描述），提示词一律由连线接入的文本节点内容组装。
    if (node.kind === 'skill') {
      const textInputs = this.state.edges
        .filter(e => e.toId === nodeId)
        .map(e => this.state.nodes.find(n => n.id === e.fromId))
        .filter((n): n is CanvasNodeData => !!n && n.kind === 'text')
        .map(n => ((n.props?.textContent as string | undefined) ?? '').trim())
        .filter(Boolean)
      // 指令优先取连线文本（用户真实指令）；面板只读框的「说明：xxx」作为技能背景说明拼接其后
      const skillPrompt = [textInputs.join('\n'), prompt?.trim()].filter(Boolean).join('\n')
      if (!skillPrompt) throw new Error('请先连线文本节点，为 Skill 提供输入')
      this.log('info', `[生成调用] 触发节点生成：${nodeId}（skill）`, { prompt: skillPrompt })
      await this.invokeSkillGeneration(node, skillPrompt)
      return
    }

    // 连线接入的文本节点：其内容作为提示词的补充内容一并提交
    // （图像/视频/文本/音频通用，多个文本节点按连线顺序换行拼接）
    const linkedTexts = this.state.edges
      .filter(e => e.toId === nodeId)
      .map(e => this.state.nodes.find(n => n.id === e.fromId))
      .filter((n): n is CanvasNodeData => !!n && n.kind === 'text')
      .map(n => ((n.props?.textContent as string | undefined) ?? '').trim())
        .filter(Boolean)

    // 连线接入的脚本行：文本字段（画面描述等）拼入提示词；图像/音频列走参考素材（buildGenerationParams）
    const scriptTexts = this.collectScriptRowTexts(nodeId)
    // 生成时刷新脚本源节点的输出引用展示（含同名不同图检测）
    this.refreshScriptOutputs()

    const fallback =
      node.kind === 'text' ? ((node.props?.textContent as string | undefined) ?? '') : ''
    const finalPrompt = [prompt?.trim() || fallback, ...linkedTexts, ...scriptTexts]
      .filter(Boolean)
      .join('\n')
    if (!finalPrompt) throw new Error('请提供生成提示词')
    this.log('info', `[生成调用] 触发节点生成：${nodeId}（${node.kind}）`, { prompt: finalPrompt })

    // 组装参数（mode/references/时长在此解析；参考缺失等错误在此抛出，遮罩不启动）
    const built = this.buildGenerationParams(nodeId, finalPrompt, options)
    this.log('info', `[生成调用] 参数组装完成，确定分支 → ${built.mode}`, {
      modelId: built.modelId,
      params: built.params
    })

    this.generatingNodeIds.add(nodeId)
    this.panelUI.setGenerating(nodeId, true)
    this.operations.setNodeGeneratingState(nodeId, 'loading', undefined, {
      width: node.width,
      height: node.height
    })
    let errorMsg: string | null = null
    try {
      const { mode, apiParams } = built
      if (mode === 'text') {
        this.log('info', '[生成调用] 分支分发：text → modelApi.refineText()', {
          modelId: built.modelId,
          params: built.params
        })
        const res = await this.modelApi.refineText(finalPrompt, '', {
          modelId: built.modelId,
          params: built.params
        })
        if (!res) throw new Error('生成失败：未返回文本')
        // 写回新文本前，先把旧文本补种进历史，避免早期节点（历史功能上线前创建）的原文本永久丢失
        this.seedCurrentIntoHistory(nodeId)
        const textNode = this.state.nodes.find(n => n.id === nodeId)
        this.updateNode(nodeId, { props: { ...(textNode?.props || {}), textContent: res } })
        this.log('info', `[生成调用] 文本润色成功，已写回节点 props.textContent`)
        // 追加生成历史（文本节点按版本记录，展开面板可回切）
        this.recordGenHistory(nodeId, {
          text: res,
          mode: 'text',
          modelId: built.modelId,
          prompt: finalPrompt.slice(0, 200)
        })
      } else if (mode === 'audio') {
        // 音频节点：文本 → 语音合成，写回 mediaUrl
        this.log('info', '[生成调用] 分支分发：audio → modelApi.textToAudio()', {
          apiParams: apiParams as Record<string, unknown>
        })
        const url = (await this.modelApi.textToAudio(apiParams as unknown as TextToAudioParams))
          .urls?.[0]
        if (!url) throw new Error('生成失败：未返回音频地址')
        this.updateNode(nodeId, { mediaUrl: url }, { skipExtMediaHistory: true })
        this.log('info', `[生成调用] 语音合成成功，结果已写回节点 mediaUrl`, { mediaUrl: url })
        // 追加生成历史
        this.recordGenHistory(nodeId, {
          url,
          mode: 'audio',
          modelId: built.modelId,
          prompt: finalPrompt.slice(0, 200)
        })
      } else {
        const targetApi =
          mode === 'image-to-image'
            ? 'modelApi.imageToImage()'
            : mode === 'text-to-image'
              ? 'modelApi.textToImage()'
              : mode === 'image-to-video'
                ? 'modelApi.imageToVideo()'
                : 'modelApi.textToVideo()'
        this.log('info', `[生成调用] 分支分发：media（${mode}）→ ${targetApi}`, {
          apiParams: apiParams as Record<string, unknown>
        })
        const url =
          mode === 'image-to-image'
            ? (await this.modelApi.imageToImage(apiParams as unknown as ImageToImageParams)).urls?.[0]
            : mode === 'text-to-image'
              ? (await this.modelApi.textToImage(apiParams as unknown as TextToImageParams)).urls?.[0]
              : mode === 'image-to-video'
                ? (await this.modelApi.imageToVideo(apiParams as unknown as ImageToVideoParams)).urls?.[0]
                : (await this.modelApi.textToVideo(apiParams as unknown as TextToVideoParams)).urls?.[0]
        if (!url) {
          throw new Error(
            mode.includes('video') ? '生成失败：未返回视频地址' : '生成失败：未返回图片地址'
          )
        }
        if (isAssetKind(node.kind)) {
          // 资产节点：结果写入指定变体（替换第 N 个或追加），不下发 mediaUrl
          this.writeAssetGenerationResult(nodeId, url)
        } else {
          this.updateNode(nodeId, { mediaUrl: url }, { skipExtMediaHistory: true })
        }
        this.log('info', `[生成调用] ${mode} 生成成功，结果已写回节点`, {
          mediaUrl: url
        })
        // 追加生成历史（图像/视频节点每次生成新增一个历史版本；资产节点按变体管理，不记历史）
        if (!isAssetKind(node.kind)) {
          this.recordGenHistory(nodeId, {
            url,
            mode,
            modelId: built.modelId,
            prompt: finalPrompt.slice(0, 200)
          })
        }
      }
    } catch (err) {
      const modelErr = toModelError(err)
      // 错误信息：直接展示原始错误内容，不附加错误码前缀
      errorMsg = modelErr.message
      this.log('error', `[生成调用] 生成失败：${errorMsg}`, { code: modelErr.code, category: modelErr.category })
      throw new Error(errorMsg)
    } finally {
      this.generatingNodeIds.delete(nodeId)
      // 恢复面板提交按钮（生成结束无论成败都可再次提交）
      this.panelUI.setGenerating(nodeId, false)
      if (errorMsg) {
        // 失败：卡片遮罩切换为错误展示（错误原因常驻，下次生成时覆盖）
        this.operations.setNodeGeneratingState(nodeId, 'error', errorMsg, {
          width: node.width,
          height: node.height
        })
      } else {
        // 成功：移除卡片遮罩
        this.operations.setNodeGeneratingState(nodeId, 'none')
      }
    }
  }

  /**
   * 资产节点（角色/场景/道具）生成结果写回：
   * - props.genTarget = 'new'（默认）→ 追加为新变体，并设为选中
   * - props.genTarget = '1'..'N' → 替换第 N 个变体的图像
   * 写回后同步选中该变体（供下游节点作为参考素材）。
   */
  private writeAssetGenerationResult(nodeId: string, url: string): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || !isAssetKind(node.kind)) return
    const meta = ASSET_KIND_META[node.kind]
    const list = getAssetVariants(node).map(v => ({ ...v }))
    const target = String(node.props?.genTarget ?? 'new')
    const idx = Number(target) - 1
    if (target !== 'new' && idx >= 0 && idx < list.length) {
      list[idx] = { ...list[idx], url }
      this.updateNode(nodeId, {
        props: { ...(node.props || {}), variants: list, activeId: list[idx].id }
      })
      return
    }
    const id = `variant_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    list.push({ id, name: `${meta.unit} ${list.length + 1}`, attr: '', url })
    const coverId = (node.props?.coverId as string | undefined) || id
    this.updateNode(nodeId, {
      props: { ...(node.props || {}), variants: list, coverId, activeId: id }
    })
  }

  /**
   * Skill 节点生成：独立的回调接口（宿主通过 setSkillGenerateHandler 注册），
   * 用于把 Skill 节点的生成调用转发给外部服务执行，不进入常规 text/media 模型分支。
   * - 上下文携带 prompt、输入/输出节点、模型参数，供外部按需使用
   * - 外部回调可返回 updateProps 写回节点 props（静默更新）
   * - 未注册回调时抛出明确错误；生成期间卡片叠加 loading 遮罩，失败展示错误原因
   */
  private async invokeSkillGeneration(node: CanvasNodeData, prompt: string): Promise<void> {
    this.log('info', `[生成调用] skill 节点 → 独立回调接口 skillGenerateHandler`, { prompt })
    // 输入节点 = 连线接入 Skill 的源节点；输出节点 = Skill 连出的目标节点
    const inputs = this.state.edges
      .filter(e => e.toId === node.id)
      .map(e => this.state.nodes.find(n => n.id === e.fromId))
      .filter((n): n is CanvasNodeData => !!n)
    const outputs = this.state.edges
      .filter(e => e.fromId === node.id)
      .map(e => this.state.nodes.find(n => n.id === e.toId))
      .filter((n): n is CanvasNodeData => !!n)
    const model = (node.props?.model ?? {}) as { modelId?: string; params?: Record<string, string> }

    this.generatingNodeIds.add(node.id)
    this.panelUI.setGenerating(node.id, true)
    this.operations.setNodeGeneratingState(node.id, 'loading', undefined, {
      width: node.width,
      height: node.height
    })
    let errorMsg: string | null = null
    try {
      if (!this.skillGenerateHandler) {
        throw new Error('未配置 Skill 生成回调（调用 manager.setSkillGenerateHandler 注册）')
      }
      const result = await this.skillGenerateHandler(node, {
        prompt,
        inputs,
        outputs,
        model,
        reportProgress: info => this.reportSkillProgress(node.id, info)
      })
      if (result?.updateProps) {
        this.updateNode(node.id, { props: { ...(node.props || {}), ...result.updateProps } })
        this.log('info', `[生成调用] skill 回调完成，已写回节点 props`, result.updateProps)
      } else {
        this.log('info', `[生成调用] skill 回调完成（无 props 写回）`)
      }
    } catch (err) {
      const modelErr = toModelError(err)
      // 错误信息：直接展示原始错误内容，不附加错误码前缀
      errorMsg = modelErr.message || 'Skill 生成失败'
      this.log('error', `[生成调用] skill 生成失败：${errorMsg}`, { code: modelErr.code, category: modelErr.category })
      throw new Error(errorMsg)
    } finally {
      this.generatingNodeIds.delete(node.id)
      this.panelUI.setGenerating(node.id, false)
      if (errorMsg) {
        this.operations.setNodeGeneratingState(node.id, 'error', errorMsg, {
          width: node.width,
          height: node.height
        })
      } else {
        this.operations.setNodeGeneratingState(node.id, 'none')
      }
    }
  }

  /**
   * 视频节点快捷菜单工具的默认外部调用实现（快捷工具兜底处理器）：
   * 把工具（video:cut / video:super-resolution / 去字幕 / 分离音频 / 加字幕等）
   * 通过模型适配器的异步任务通道（submitTask → waitTask）转发给外部服务处理，
   * 任务完成返回结果媒体时自动落位为同类型节点。
   * 宿主通过 setNodeToolRunHandler 注册处理器后完全接管，不再走此兜底。
   */
  private async invokeExternalTool(
    toolId: string,
    nodeId: string
  ): Promise<void> {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node) return
    const mediaUrl = (node.mediaUrl || '').trim()
    if (!mediaUrl) {
      this.log('warn', `[快捷工具] ${toolId}：节点 ${nodeId} 尚无媒体，跳过外部调用`)
      return
    }
    this.log('info', `[快捷工具] ${toolId} 提交外部任务：node=${nodeId}`, { mediaUrl })
    try {
      const task = await this.modelApi.submitTask(toolId as ModelTaskKind, {
        nodeId,
        kind: node.kind,
        name: node.name,
        mediaUrl
      })
      const result = (await this.modelApi.waitTask(task.taskId)) as
        | { url?: string; mediaUrl?: string; urls?: string[]; kind?: string }
        | null
        | undefined
      const resultUrl = result?.url || result?.mediaUrl || result?.urls?.[0]
      this.log('info', `[快捷工具] ${toolId} 外部任务完成`, result)
      if (!resultUrl) {
        this.log('warn', `[快捷工具] ${toolId}：外部任务未返回媒体结果`)
        return
      }
      // 结果媒体落位为新节点（视频工具 → 视频结果节点）
      const src = this.state.nodes.find(n => n.id === nodeId)
      const x = src ? src.x + src.width + 40 : 0
      const y = src ? src.y : 0
      const child = this.createNode('video', {
        name: `${src?.name || '视频'}-${toolId.split(':')[1] || '结果'}`,
        x,
        y,
        width: src?.width ?? 480,
        height: src?.height ?? 300,
        mediaUrl: resultUrl
      })
      this.addNode(child, { record: false })
      this.commitHistory('tool-result')
      this.setActiveNodes([child.id])
    } catch (err) {
      this.log('error', `[快捷工具] ${toolId} 外部调用失败：${(err as Error).message}`)
    }
  }

  /**
   * 组装一次生成调用的完整参数（供外部预览/调试与真正调用共用），不发起调用。
   * 返回：生成模式、当前模型 id、面板参数、解析后的 API 参数（含宽高/时长/参考素材）。
   *
   * 模式自动判定：image/video 节点未显式传 options.mode 时，按参考素材自动选择——
   * 有图像参考 → image-to-image / image-to-video；无参考 → text-to-image / text-to-video。
   * 参考素材：未显式传 options.references 时，自动收集连线接入源节点的图片/音频/视频媒体。
   */
  buildGenerationParams(
    nodeId: string,
    prompt: string,
    options: InvokeGenOptions = {}
  ): BuiltGenParams {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node) throw new Error('节点不存在')
    this.log('info', `[生成参数] 节点 ${nodeId}（${node.kind}）开始组装生成参数`, {
      prompt,
      explicitMode: options.mode ?? null,
      explicitRefs: !!options.references
    })
    const modelState = (node.props?.model ?? {}) as {
      modelId?: string
      params?: Record<string, string>
    }
    const params = modelState.params ?? {}
    const { width, height } = this.resolveGenSize(node.kind, params)
    const duration = Math.max(1, Number(params.duration ?? '10') || 10)
    // 参考素材：外部显式传入 references 时以其为准；未传入时自动收集连线接入源节点的图片/音频/视频媒体
    const explicit = options.references
    const collected = this.collectNodeReferences(nodeId)
    const uniq = (arr: string[]) => [...new Set(arr.filter(Boolean) as string[])]
    const refImages = uniq(explicit ? explicit.images ?? [] : collected.images)
    const refAudios = uniq(explicit ? explicit.audios ?? [] : collected.audios)
    const refVideos = uniq(explicit ? explicit.videos ?? [] : collected.videos)
    this.log('info', `[生成参数] 参考素材收集完成：images=${refImages.length} audios=${refAudios.length} videos=${refVideos.length}`, {
      来源: explicit ? '外部显式传入 references' : '自动收集（连线接入源节点媒体）',
      images: refImages,
      audios: refAudios,
      videos: refVideos
    })

    if (node.kind === 'image' || isAssetKind(node.kind)) {
      // 资产节点（角色/场景/道具）：按图像节点处理，选中变体即节点自身图像；
      // 勾选了「参考图」的视图优先全部作为参考（支持多张）
      const assetRefs = isAssetKind(node.kind)
        ? getAssetRefVariants(node).map(v => v.url)
        : []
      const selfImage = isAssetKind(node.kind)
        ? assetRefs[0] ?? getAssetActiveVariant(node)?.url ?? ''
        : node.mediaUrl ?? ''
      // 未显式指定模式时：有图像参考 → 图生图；无参考 → 文生图
      const mode: GenMode =
        options.mode ?? (refImages.length > 0 ? 'image-to-image' : 'text-to-image')
      this.log('info', `[生成参数] 图片节点模式判定 → ${mode}`, {
        判定依据: options.mode ? `外部显式指定 ${options.mode}` : refImages.length > 0 ? '检测到图像参考（自动走图生图）' : '无图像参考（回落文生图）',
        modelId: modelState.modelId ?? '',
        width,
        height
      })
      // 图生图：未显式传参考图时默认取节点自身图片（资产节点含勾选的多张参考图）
      const effectiveRefs =
        mode === 'image-to-image' && refImages.length === 0 && (assetRefs.length > 0 || selfImage)
          ? assetRefs.length > 0
            ? assetRefs
            : [selfImage]
          : refImages
      if (mode === 'image-to-image' && effectiveRefs.length === 0) {
        throw new Error('图生图需要至少一张参考图（连线接入图片节点或传入 references.images）')
      }
      const apiParams: Record<string, unknown> = {
        prompt,
        width,
        height,
        // 模型标识 + 面板参数原样透传（宿主按 modelId 分发接口、按 params 换算画质档位）
        modelId: modelState.modelId ?? '',
        params: { ...params },
        ...(effectiveRefs.length ? { referenceImages: effectiveRefs } : {})
      }
      this.log('info', `[生成参数] 图片节点最终调用参数 apiParams`, apiParams)
      return { mode, modelId: modelState.modelId ?? '', params, apiParams }
    }

    if (node.kind === 'video') {
      // 控制类型：面板可选（文生视频 / 首尾帧 / 参考生视频）；未选择时沿用旧行为——
      // 接入图像或视频节点即「参考生视频」，否则「文生视频」。
      const controlType: VideoControlType =
        options.controlType ?? this.resolveVideoControlType(nodeId)
      // 首尾帧：仅取前两张图作为首/尾帧，且不支持视频参考；文生视频：不下发图像/视频参考
      // 音频参考在三种控制类型下均下发（文生视频 / 首尾帧 / 参考生视频都支持音频）
      const effectiveImages =
        controlType === 'keyframe'
          ? refImages.slice(0, 2)
          : controlType === 'text'
            ? []
            : refImages
      const effectiveAudios = refAudios
      const effectiveVideos = controlType === 'reference' ? refVideos : []
      const videoGenType: VideoGenType =
        controlType === 'keyframe'
          ? 'keyframe-to-video'
          : controlType === 'reference'
            ? 'reference-to-video'
            : 'text-to-video'
      if (controlType === 'keyframe' && effectiveImages.length === 0) {
        throw new Error('首尾帧需要至少一张参考图（连线接入图片节点，且图片节点已生成或上传图片）')
      }
      // 未显式指定模式时：有图像参考 → 图生视频；无参考 → 文生视频
      const mode: GenMode =
        options.mode ?? (effectiveImages.length > 0 ? 'image-to-video' : 'text-to-video')
      this.log('info', `[生成参数] 视频节点模式判定 → ${mode}`, {
        控制类型: controlType,
        判定依据: options.mode ? `外部显式指定 ${options.mode}` : effectiveImages.length > 0 ? '检测到图像参考（自动走图生视频）' : '无图像参考（回落文生视频）',
        modelId: modelState.modelId ?? '',
        width,
        height,
        duration
      })
      if (mode === 'image-to-video' && effectiveImages.length === 0) {
        throw new Error('图生视频需要至少一张参考图（连线接入图片节点或传入 references.images）')
      }
      const apiParams: Record<string, unknown> = {
        prompt,
        duration,
        width,
        height,
        // 模型标识 + 面板参数原样透传（宿主按 modelId 分发接口、按 params 换算画质档位）
        modelId: modelState.modelId ?? '',
        params: { ...params },
        // 扩展字段：供宿主区分文生视频 / 首尾帧 / 参考生视频
        videoGenType,
        ...(effectiveImages.length ? { referenceImages: effectiveImages } : {}),
        ...(effectiveAudios.length ? { referenceAudio: effectiveAudios } : {}),
        ...(effectiveVideos.length ? { referenceVideos: effectiveVideos } : {})
      }
      this.log('info', `[生成参数] 视频节点最终调用参数 apiParams`, apiParams)
      return { mode, modelId: modelState.modelId ?? '', params, apiParams }
    }

    if (node.kind === 'audio') {
      // 音频节点：文本 → 语音合成。prompt 为朗读文本；params 携带 voice/languageType 等面板参数
      this.log('info', `[生成参数] 音频节点 → 语音合成（textToAudio）`, {
        modelId: modelState.modelId ?? '',
        params
      })
      const apiParams: Record<string, unknown> = {
        prompt,
        // 模型标识 + 面板参数原样透传（宿主按 modelId 分发接口、按 params 换算音色/语言）
        modelId: modelState.modelId ?? '',
        params: { ...params }
      }
      return { mode: 'audio', modelId: modelState.modelId ?? '', params, apiParams }
    }

    // text 节点
    this.log('info', `[生成参数] 文本节点 → 文本润色（refineText）`, { modelId: modelState.modelId ?? '' })
    return {
      mode: 'text',
      modelId: modelState.modelId ?? '',
      params,
      apiParams: { prompt }
    }
  }

  /**
   * Agent 参数控制：设置节点模型与生成参数（等价面板模型选择 + 参数面板操作）。
   * 写入 node.props.model（静默、不记录历史、不重建画布），并刷新已打开面板的模型/参数显示。
   * 常用参数 key：image 为 ratio/quality/resolution，video 为 ratio/resolution/useAudio。
   */
  setNodeModelParams(
    nodeId: string,
    patch: { modelId?: string; params?: Record<string, string> }
  ): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node) throw new Error('节点不存在')
    const prev = (node.props?.model ?? {}) as {
      modelId?: string
      params?: Record<string, string>
    }
    const next = {
      modelId: patch.modelId ?? prev.modelId ?? '',
      params: { ...(prev.params ?? {}), ...(patch.params ?? {}) }
    }
    this.syncNodeProps(nodeId, { model: next })
    this.panelUI.applyModelState(nodeId, next.modelId, next.params)
  }

  /** 按节点类型与面板参数解析生成尺寸（ratio 定比例，resolution 定像素） */
  private resolveGenSize(
    kind: NodeKind,
    params: Record<string, string>
  ): { width: number; height: number } {
    const ratio = parseRatio(params.ratio ?? '1:1')
    const w = ratio?.w ?? 1
    const h = ratio?.h ?? 1
    // 图像以长边为基准（1K=1024 / 2K=2048 / 4K=4096）；视频以高度为基准（480P~2K）
    const imageLike = kind === 'image' || isAssetKind(kind)
    const res = params.resolution ?? (imageLike ? '1k' : '720p')
    if (imageLike) {
      const longEdge = res === '2k' ? 2048 : res === '4k' ? 4096 : 1024
      return w >= h
        ? { width: longEdge, height: Math.round((longEdge * h) / w) }
        : { width: Math.round((longEdge * w) / h), height: longEdge }
    }
    const baseH =
      res === '480p' ? 480 : res === '1080p' ? 1080 : res === '2k' ? 1440 : 720
    return { width: Math.round((baseH * w) / h), height: baseH }
  }

  /**
   * 异步加载媒体获取原始尺寸/时长（标题栏信息展示 + 宽高比自适应）：
   *  - image：探测自然尺寸，写入 props.mediaWidth/mediaHeight
   *  - video：探测尺寸+时长，写入 props.mediaWidth/mediaHeight/mediaDuration
   *  - audio：探测时长，写入 props.mediaDuration
   *  - fitHeight 时（仅媒体变更触发）按宽高比自适应节点高度（宽度保持不变）
   *  - force 时忽略已有元数据强制探测（媒体 URL 变更 / 加载项目回填时使用，
   *    用于重新验证新媒体是否可加载：失败则清掉旧尺寸/时长，保证"报错不显示"；
   *    同时强制绕过 mediaMetaProbed 探测缓存——历史回切会切回曾探测过的地址）
   * 探测前先用 resolveMediaUrl 解析（blob objectURL / 最新直链），规避 302/CORS/签名过期导致的加载报错。
   * 通过 updateNode 重建节点使标题栏信息即时显示；写入后 props 已含元数据，
   * 后续重建不再重复探测（mediaMetaProbed 按 id+url 记录）。
   */
  private loadMediaMeta(
    id: string,
    url: string,
    kind: NodeKind,
    options: { fitHeight?: boolean; force?: boolean } = {}
  ): void {
    const node = this.state.nodes.find(n => n.id === id)
    if (!node || !url) return
    const props = node.props ?? {}
    const force = options.force ?? false
    const needSize =
      (kind === 'image' || kind === 'video') &&
      !(typeof props.mediaWidth === 'number' && typeof props.mediaHeight === 'number')
    const needDuration =
      (kind === 'audio' || kind === 'video') && !(typeof props.mediaDuration === 'number')
    if (!force && !needSize && !needDuration) return
    const key = `${id}::${url}`
    // force 必须绕过探测缓存：历史回切会把 mediaUrl 切回**曾经探测过**的地址
    // （每个历史版本在它被生成/上传时都已探测过一次），命中缓存即 return，
    // applySize 永不执行 → 目标版本的尺寸/宽高比不生效，
    // 表现为"切到尺寸不同的版本后节点不自适应（高度仍沿用上游版本的比例）"
    if (!force && this.mediaMetaProbed.has(key)) return
    this.mediaMetaProbed.add(key)
    const fitHeight = options.fitHeight ?? false

    const applySize = (naturalW: number, naturalH: number, duration?: number) => {
      if (naturalW <= 0 || naturalH <= 0) return
      const n = this.state.nodes.find(nd => nd.id === id)
      if (!n) return
      const p = n.props ?? {}
      const sizeChanged = p.mediaWidth !== naturalW || p.mediaHeight !== naturalH
      const durChanged =
        typeof duration === 'number' && isFinite(duration) && duration > 0 &&
        p.mediaDuration !== duration
      if (!sizeChanged && !durChanged) return
      const patchProps: Record<string, unknown> = {
        ...p,
        mediaWidth: naturalW,
        mediaHeight: naturalH
      }
      if (durChanged) patchProps.mediaDuration = duration
      const patch: Partial<CanvasNodeData> = { props: patchProps }
      // 宽高比自适应（仅媒体变更时启用，保证控件栏与内容可见）
      if (fitHeight) {
        const aspect = naturalH / naturalW
        let newHeight = Math.round(n.width * aspect)
        const minHeight = kind === 'video' ? CONTROL_BAR_HEIGHT + 80 : 120
        newHeight = Math.max(minHeight, Math.min(800, newHeight))
        // 变化小于 2px 不触发重绘
        if (Math.abs(newHeight - n.height) >= 2) patch.height = newHeight
      }
      this.updateNode(id, patch, { record: false })
    }

    const applyDuration = (duration: number) => {
      if (!isFinite(duration) || duration <= 0) return
      const n = this.state.nodes.find(nd => nd.id === id)
      if (!n) return
      const p = n.props ?? {}
      if (p.mediaDuration === duration) return
      this.updateNode(id, { props: { ...p, mediaDuration: duration } }, { record: false })
    }

    // 用解析后的地址探测元数据（blob:/data: 原样返回，无需解析开销）
    const probe = (probeUrl: string) => {
      // 加载失败时清掉旧元数据，保证"报错不显示尺寸/时长"（标题栏信息随 props 隐藏）
      const clearMeta = () => {
        const n = this.state.nodes.find(nd => nd.id === id)
        if (!n) return
        const p = n.props ?? {}
        const next: Record<string, unknown> = { ...p }
        let changed = false
        if (kind === 'image' || kind === 'video') {
          if (next.mediaWidth !== undefined) { next.mediaWidth = undefined; changed = true }
          if (next.mediaHeight !== undefined) { next.mediaHeight = undefined; changed = true }
        }
        if (kind === 'video' || kind === 'audio') {
          if (next.mediaDuration !== undefined) { next.mediaDuration = undefined; changed = true }
        }
        if (changed) this.updateNode(id, { props: next }, { record: false })
      }
      // 按图片自然尺寸探测宽高比（SVG dataURL / 封面图等均适用）
      const probeByImage = () => {
        const img = new Image()
        img.onload = () => applySize(img.naturalWidth, img.naturalHeight)
        img.onerror = () => clearMeta()
        img.src = probeUrl
      }
      if (kind === 'image') {
        probeByImage()
        return
      }
      // video/audio：优先读媒体元数据（video 取尺寸+时长，audio 取时长）；video 尺寸缺失时回退图片探测
      const media = document.createElement(kind === 'video' ? 'video' : 'audio')
      media.preload = 'metadata'
      media.onloadedmetadata = () => {
        if (kind === 'video') {
          const video = media as HTMLVideoElement
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            applySize(video.videoWidth, video.videoHeight, video.duration)
          } else {
            probeByImage()
          }
        } else {
          applyDuration(media.duration)
        }
      }
      media.onerror = () => {
        if (kind === 'video') probeByImage()
        else clearMeta()
      }
      media.src = probeUrl
    }

    // 解析 302/跨域/签名 URL 后再探测；探测期间 mediaUrl 若已变更则放弃
    void resolveMediaUrl(url, kind).then(resolved => {
      const n = this.state.nodes.find(nd => nd.id === id)
      if (!n || n.mediaUrl !== url) return
      probe(resolved)
    })
  }

  /** 注册节点双击回调（外部用于打开编辑弹窗） */
  setOnNodeDoubleTap(cb: ((id: string) => void) | null): void {
    this.nodeDoubleTapCb = cb
  }

  /** 注册节点标题双击回调（外部用于就地重命名） */
  setOnNodeTitleDoubleTap(cb: ((id: string) => void) | null): void {
    this.nodeTitleDoubleTapCb = cb
  }

  /** 注册节点内嵌操作按钮回调（外部用于打开文件选择并写入节点内容） */
  setOnNodeActionTap(cb: ((id: string, action: 'upload' | 'change') => void) | null): void {
    this.nodeActionTapCb = cb
  }

  /**
   * 注册悬停节点变化回调（id 为指针下最上层卡片的节点，离开为 null）。
   * 3D 模型节点据此在悬停若干秒后展开卡片内 3D 视口。
   */
  setOnNodeHoverChange(cb: ((id: string | null) => void) | null): void {
    this.nodeHoverChangeCb = cb
  }

  /** 注册故事板环节点击回调（外部用于就地编辑该环节内容/状态/进度） */
  setOnNodeStoryboardStageTap(cb: ((id: string, stageKey: string) => void) | null): void {
    this.nodeStoryboardStageTapCb = cb
  }

  /** 注册故事板「详情」按钮点击回调（外部用于打开放大详情面板） */
  setOnNodeStoryboardExpand(cb: ((id: string) => void) | null): void {
    this.nodeStoryboardExpandCb = cb
  }

  /** 注册故事板详情（B 模式）环节 tab 切换回调 */
  setOnNodeStoryboardTabTap(cb: ((id: string, stageKey: string) => void) | null): void {
    this.nodeStoryboardTabTapCb = cb
  }

  /**
   * 注册 Skill 节点生成回调（独立接口，用于触发外部 skill 调用）。
   * Skill 节点触发"生成/调用"时（面板"调用"按钮或 invokeNodeGeneration），
   * 不再走常规 text/media 模型分支，而是调用此回调并传入完整上下文。
   * 传 null 清除；未注册时触发生成会抛出明确错误提示。
   */
  setSkillGenerateHandler(handler: SkillGenerateHandler | null): void {
    this.skillGenerateHandler = handler
  }

  /**
   * 上报 Skill 节点运行进度（外部调用 / context.reportProgress 内部转发）：
   * 实时刷新节点运行动画下方的状态进度条。仅当节点正处于生成加载态时生效；
   * status='fail' 结束进度条，节点随后进入 error 态。节点不存在或未在生成时静默忽略。
   */
  reportSkillProgress(nodeId: string, info: SkillProgressInfo): void {
    if (!this.generatingNodeIds.has(nodeId)) return
    if (!this.state.nodes.some(n => n.id === nodeId)) return
    this.operations.updateSkillProgress(nodeId, info)
  }

  /**
   * 注册连接点拖拽到空白处释放的回调（外部用于弹出"添加节点"菜单）。
   * 回调参数：源节点 id、源端子侧 (left/right)、释放点世界坐标 (worldX, worldY)、屏幕坐标 (clientX, clientY)、
   * 脚本节点行端子拖出时为行 id (fromRowId，普通端子为空——连线锚点需跟随行中线)。
   * fromSide 决定连线方向：right → 新节点为 toId，left → 新节点为 fromId。
   */
  setOnPortDragEmpty(
    cb:
      | ((fromNodeId: string, fromSide: 'left' | 'right', worldX: number, worldY: number, clientX: number, clientY: number, fromRowId?: string) => void)
      | null
  ): void {
    this.portDragEmptyCb = cb
  }

  /**
   * 注册端子 hover 状态变化回调（外部用于联动弧形快捷菜单）。
   * 参数：info 为当前鼠标命中的端子（含世界/屏幕锚点，用于菜单定位），null 表示离开所有端子。
   */
  setOnHoveredPortChange(
    cb:
      | ((
          info: {
            nodeId: string
            side: 'left' | 'right'
            worldX: number
            worldY: number
            clientX: number
            clientY: number
          } | null
        ) => void)
      | null
  ): void {
    this.onHoveredPortChangeCb = cb
  }

  /**
   * 注册生成历史扇面点击回调（外部用于打开平铺展开面板）。
   */
  setOnGenHistoryOpen(cb: ((id: string) => void) | null): void {
    this.onGenHistoryOpenCb = cb
  }

  /**
   * 注册「添加到对话」回调（右键菜单 / 节点快捷菜单 / 多选快捷菜单共用）。
   * 传 null 清除；未注册时相关入口不展示。
   */
  setOnAddToConversation(cb: ((items: ConversationItem[]) => void) | null): void {
    this.onAddToConversationCb = cb
  }

  /** 设置节点快捷菜单是否展示「添加到对话」（默认关闭） */
  setAddToConversationInQuickMenu(enabled: boolean): void {
    this.panelUI.setAddToConversationEnabled(enabled)
  }

  /** 组装节点的对话条目：节点本身 + 与之关联的连线（入边 + 出边） */
  private buildConversationItems(ids: string[]): ConversationItem[] {
    return ids
      .map(id => {
        const node = this.state.nodes.find(n => n.id === id)
        if (!node) return null
        const edges = this.state.edges.filter(e => e.fromId === id || e.toId === id)
        return { node, edges } as ConversationItem
      })
      .filter((x): x is ConversationItem => !!x)
  }

  /**
   * 把指定节点添加到对话：右键/快捷菜单命中选中集合之一时输出整个选中集合，否则输出该节点。
   */
  addToConversation(nodeId: string): void {
    if (!this.onAddToConversationCb) return
    const selected = this.getActiveNodeIds()
    const ids = selected.length > 1 && selected.includes(nodeId) ? selected : [nodeId]
    const items = this.buildConversationItems(ids)
    if (items.length > 0) this.onAddToConversationCb(items)
  }

  /** 把当前多选集合添加到对话（多选快捷菜单用） */
  addToConversationSelection(): void {
    if (!this.onAddToConversationCb) return
    const items = this.buildConversationItems(this.getActiveNodeIds())
    if (items.length > 0) this.onAddToConversationCb(items)
  }

  // -------------------- 生成历史（文本/图像/视频/音频基础节点） --------------------

  /** 读取节点的生成历史（无则返回空数组） */
  getNodeGenHistory(nodeId: string): GenHistoryEntry[] {
    const node = this.state.nodes.find(n => n.id === nodeId)
    return (node?.props?.genHistory as GenHistoryEntry[] | undefined) ?? []
  }

  /**
   * 把节点"当前内容"补种进生成历史（若尚未记录）。
   *
   * 生成历史是随生成/上传逐条追加的，早期节点（历史功能上线前创建，或由宿主直接写入内容）
   * 的当前内容从未入历史。此时若只追加新内容，被替换掉的旧内容会永久消失，
   * 表现为"上传/生成后，原来最早的数据就没有了，从新的开始"。
   * 因此凡要替换节点内容之前，先调用本方法把旧内容补成"初始版本"。
   */
  private seedCurrentIntoHistory(nodeId: string): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || !node.props) return
    const kind = node.kind
    if (kind !== 'text' && kind !== 'image' && kind !== 'video' && kind !== 'audio') return
    const prev = (node.props.genHistory as GenHistoryEntry[] | undefined) ?? []
    const mode =
      kind === 'text' ? 'text' : kind === 'audio' ? 'audio' : kind === 'video' ? 'text-to-video' : 'text-to-image'
    let seed: GenHistoryEntry | null = null
    if (kind === 'text') {
      const cur = (node.props.textContent as string | undefined) ?? ''
      if (cur && !prev.some(e => e.text === cur)) {
        seed = { id: newGenHistoryId(), text: cur, createdAt: Date.now(), mode, prompt: '初始版本' }
      }
    } else if (node.mediaUrl && !prev.some(e => e.url === node.mediaUrl)) {
      seed = {
        id: newGenHistoryId(),
        url: node.mediaUrl,
        cover: node.cover,
        createdAt: Date.now(),
        mode,
        prompt: '初始版本'
      }
    }
    if (!seed) return
    node.props = { ...node.props, genHistory: [...prev, seed].slice(-GEN_HISTORY_MAX) }
  }

  /**
   * 追加一条生成历史（内部记账，不单独记撤销快照）。
   * 超出 GEN_HISTORY_MAX 时丢弃最旧条目，避免 props 无限膨胀。
   */
  private recordGenHistory(
    nodeId: string,
    entry: Omit<GenHistoryEntry, 'id' | 'createdAt'>
  ): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node) return
    // 去重：历史中已存在同地址/同文本的版本则不再追加（切回旧版后再生成/上传出相同结果同理）。
    // 相同地址的"多个版本"实为同一内容，切换无从感知，
    // 只会造成「点击应用为当前后节点无变化」的困惑
    const prev = this.getNodeGenHistory(nodeId)
    if (
      prev.some(
        e =>
          (entry.url !== undefined && e.url === entry.url) ||
          (entry.text !== undefined && e.text === entry.text)
      )
    ) {
      return
    }
    const next: GenHistoryEntry[] = [
      ...prev,
      { ...entry, id: newGenHistoryId(), createdAt: Date.now() }
    ].slice(-GEN_HISTORY_MAX)
    this.updateNode(
      nodeId,
      { props: { ...(node.props ?? {}), genHistory: next } },
      { record: false }
    )
  }

  /** 回切到指定历史版本（媒体节点写回 mediaUrl，文本节点写回 props.textContent）。
   * 返回是否发生实际切换：所选版本与当前内容相同（地址+封面/文本一致）时返回 false，上层据此提示 */
  applyGenHistory(nodeId: string, entryId: string): boolean {
    const entry = this.getNodeGenHistory(nodeId).find(e => e.id === entryId)
    if (!entry) return false
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node) return false
    if (entry.text !== undefined) {
      const curText = (node.props?.textContent as string | undefined) ?? ''
      if (entry.text === curText) return false
      this.updateNode(nodeId, {
        props: { ...(node.props ?? {}), textContent: entry.text }
      })
      return true
    }
    if (entry.url) {
      // 所选版本与当前展示完全一致：无内容可切换，如实返回（避免"点击无反应"的错觉）
      if (entry.url === node.mediaUrl && (entry.cover ?? undefined) === (node.cover ?? undefined)) {
        console.info('[applyGenHistory] 目标版本与当前内容一致，无需切换', {
          nodeId,
          entryId,
          url: entry.url
        })
        return false
      }
      // 回切历史版本：媒体地址与封面一起回切（封面必须跟着版本走，否则卡片仍显示旧封面）；
      // skipExtMediaHistory 保证不被记成一条新的「外部上传」，避免污染版本列表与"当前"标记。
      const patch: Partial<CanvasNodeData> = { mediaUrl: entry.url }
      // 条目自带封面则一并恢复；条目没有封面（如纯视频版本）时显式置空，
      // 交由渲染层按新的媒体地址重新取帧/取图，而不是继续沿用上一个版本的封面
      patch.cover = entry.cover
      // 关键：媒体解析/降采样/首帧的**失败结果**会被永久缓存（避免坏链反复重渲染时重复请求），
      // 而历史版本首次加载很可能因签名过期、代理瞬时异常失败并被缓存。
      // 若不主动失效，回切后会一直命中失败缓存 → 卡片只剩占位图标（表现为"封面切换不生效"）。
      // ⚠️ 只失效「失败项」：已成功降采样的缩略图必须保留复用——历史版本地址常是跨域原始地址或
      // 已过期签名地址，重新拉取大概率失败，清掉可用缓存反而让回切后取不到图。
      invalidateFailedImageCache(entry.url)
      invalidateFailedImageCache(entry.cover)
      invalidateFailedImageCache(node.mediaUrl)
      invalidateFailedPosterCache(entry.url)
      invalidateFailedPosterCache(node.mediaUrl)
      console.info('[applyGenHistory] 回切历史版本', {
        nodeId,
        entryId,
        from: node.mediaUrl,
        to: entry.url,
        cover: entry.cover
      })
      this.updateNode(nodeId, patch, { skipExtMediaHistory: true })
      return true
    }
    return false
  }

  /** 删除单条生成历史 */
  removeGenHistoryEntry(nodeId: string, entryId: string): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node) return
    const next = this.getNodeGenHistory(nodeId).filter(e => e.id !== entryId)
    this.updateNode(
      nodeId,
      { props: { ...(node.props ?? {}), genHistory: next.length ? next : undefined } },
      { record: false }
    )
  }

  /** 清空节点的生成历史 */
  clearGenHistory(nodeId: string): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node) return
    this.updateNode(
      nodeId,
      { props: { ...(node.props ?? {}), genHistory: undefined } },
      { record: false }
    )
  }

  /**
   * 注册视口（缩放/平移）变化回调（外部用于在端点浮层如弧形菜单在缩放/平移时隐藏，避免错位）。
   */
  setOnViewportChange(cb: (() => void) | null): void {
    this.onViewportChangeCb = cb
  }

  /** 注册/清除节点拖拽中 UI 刷新回调（浮层实时跟随节点移动） */
  setOnDragUiRefresh(cb: (() => void) | null): void {
    this.onDragUiRefreshCb = cb
  }

  /** 注册/清除节点拖拽状态回调（dragging=true 开始 / false 结束；分组内部节点的拦截拖拽不触发） */
  setOnNodeDragStateChange(cb: ((dragging: boolean, nodeId: string) => void) | null): void {
    this.onNodeDragStateChangeCb = cb
  }

  /**
   * 多选菜单锚点：选中集外接矩形顶边中心（客户端坐标）。
   * 用 Leafer 实时坐标（getCardBounds）计算，拖拽中亦准确（state 拖拽中不更新）。
   * 分组内部成员按所属分组整体参与边界。
   */
  getMultiSelAnchor(): { x: number; y: number } | null {
    if (this.previewMode) return null
    const ids = [...this.activeNodeIds]
    if (ids.length < 2) return null
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const id of ids) {
      const node = this.state.nodes.find(n => n.id === id)
      if (!node) continue
      const g = this.operations.getNode(node.groupId ?? id)
      if (!g) continue
      const b = this.operations.getCardBounds(g)
      minX = Math.min(minX, b.x)
      minY = Math.min(minY, b.y)
      maxX = Math.max(maxX, b.x + b.width)
      maxY = Math.max(maxY, b.y + b.height)
    }
    if (!Number.isFinite(minX)) return null
    const pt = this.operations.worldToClient((minX + maxX) / 2, minY)
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null
    return { x: pt.x, y: pt.y }
  }

  /**
   * 提交一次历史记录。用于把"添加节点 + 连线"等多个原子操作合并为一次撤销，
   * 调用方在执行 record:false 的批量操作后统一调用本方法入栈。
   */
  commitHistory(label = 'change'): void {
    this.record(label)
  }

  /** 程序化移动节点 */
  moveNode(id: string, x: number, y: number, options: AddNodeOptions = {}): void {
    const record = options.record ?? true
    const node = this.state.nodes.find(n => n.id === id)
    if (!node) return
    node.x = x
    node.y = y
    node.updatedAt = Date.now()
    this.operations.moveNode(id, x, y)
    if (record) this.record('move-node')
    this.emitChange('node')
  }

  /**
   * 对齐当前选中的节点（需至少 2 个"对齐单元"）。
   * 以单元为粒度：分组容器作为整体参与对齐（即使只有其成员被选中，也提升为所在分组整体），
   * 组内节点随容器位移，不再单独对齐——避免成员置顶而分组框不动的错位。
   * 所有点位基于 state 中的逻辑坐标（node.x/y/width/height）。
   * 合并为一次历史记录，便于一次撤销。
   */
  alignNodes(type: AlignType, options: AddNodeOptions = {}): void {
    const record = options.record ?? true
    if (this.activeNodeIds.size < 2) return

    // 归并对齐单元：分组节点用自身；成员节点挂到所属分组容器（容器未选中也整体参与）
    interface AlignUnit { id: string; x: number; y: number; width: number; height: number }
    const unitMap = new Map<string, AlignUnit>()
    for (const id of this.activeNodeIds) {
      const node = this.state.nodes.find(n => n.id === id)
      if (!node) continue
      const container =
        node.kind === 'group'
          ? node
          : node.groupId
            ? this.state.nodes.find(n => n.id === node.groupId)
            : undefined
      // groupId 悬空（容器已被删）时退化为节点自身
      const box = container ?? node
      if (unitMap.has(box.id)) continue
      unitMap.set(box.id, {
        id: box.id,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height
      })
    }
    const units = [...unitMap.values()]
    if (units.length < 2) return

    // 外接矩形（基于单元容器框）
    const minX = Math.min(...units.map(u => u.x))
    const maxX = Math.max(...units.map(u => u.x + u.width))
    const minY = Math.min(...units.map(u => u.y))
    const maxY = Math.max(...units.map(u => u.y + u.height))
    const centerX = (minX + maxX) / 2
    const centerY = (minY + maxY) / 2

    // 应用移动：state + operations 同步，组内成员（无论是否被选中）随容器同位移
    for (const u of units) {
      let nx = u.x
      let ny = u.y
      switch (type) {
        case 'left': nx = minX; break
        case 'right': nx = maxX - u.width; break
        case 'hcenter': nx = centerX - u.width / 2; break
        case 'top': ny = minY; break
        case 'bottom': ny = maxY - u.height; break
        case 'vcenter': ny = centerY - u.height / 2; break
      }
      const dx = nx - u.x
      const dy = ny - u.y
      if (dx === 0 && dy === 0) continue
      const container = this.state.nodes.find(n => n.id === u.id)
      if (!container) continue
      container.x = nx
      container.y = ny
      container.updatedAt = Date.now()
      this.operations.moveNode(u.id, nx, ny)
      this.state.nodes
        .filter(n => n.groupId === u.id)
        .forEach(n => {
          n.x += dx
          n.y += dy
          n.updatedAt = Date.now()
          this.operations.moveNode(n.id, n.x, n.y)
        })
    }

    // 刷新流动动画与多选框
    this.operations.refreshEdgeFlows(this.getEffectiveActiveIds())
    if (this.activeNodeIds.size > 1) {
      this.operations.updateSelectionBox([...this.activeNodeIds])
    }
    if (record) this.record('align-nodes')
    this.emitChange('node')
  }

  /**
   * 设置节点所属分组（不触发重绘，仅更新运行时关系）。
   * 归入分组时禁止单独拖拽，解除分组时恢复可拖拽。
   */
  setNodeGroupId(id: string, groupId: string | undefined): void {
    const node = this.state.nodes.find(n => n.id === id)
    if (!node) return
    if (groupId) {
      node.groupId = groupId
      this.operations.setNodeDraggable(id, false)
    } else {
      delete node.groupId
      this.operations.setNodeDraggable(id, true)
    }
    node.updatedAt = Date.now()
    this.emitChange('node')
  }

  /**
   * 取消分组：移除分组容器节点，保留内部节点并恢复其可拖拽状态。
   * 内部节点保持当前位置不变。
   */
  ungroupNode(groupId: string): void {
    const group = this.state.nodes.find(n => n.id === groupId)
    if (!group || group.kind !== 'group') return
    // 解除内部节点的归属并恢复可拖拽
    this.state.nodes.forEach(n => {
      if (n.groupId === groupId) {
        delete n.groupId
        n.updatedAt = Date.now()
        this.operations.setNodeDraggable(n.id, true)
      }
    })
    // 移除分组容器（removeNode 会清理 state / operations / 选中态）
    this.removeNode(groupId, { record: false })
    this.record('ungroup')
    this.emitChange('node')
  }

  /**
   * 组拖拽开始：若被拖节点属于多选集合，记录所有选中节点的起点，
   * 以便拖拽过程中整体平移；否则仅记录该节点自身。
   */
  private beginGroupDrag(id: string, altKey = false): void {
    const node = this.state.nodes.find(n => n.id === id)
    if (!node) return
    this.operations.hideSnapGuides()
    let altPrepared = false
    // ---- Alt + 拖拽复制：复制选中节点内容（含分组内部节点）。选中含分组时，
    // 副本仍保留分组关系——同步新建组容器/组面板并把内容副本归入其下。
    // 原节点"钉"在原位，改拖副本。
    if (altKey && !this.previewMode) {
      const originalId = id
      const targets = [...this.getEffectiveActiveIds()]
      // 选中的分组容器（选中分组即代表其内部节点一并被复制）
      const groupContainers = this.state.nodes.filter(
        n => targets.includes(n.id) && n.kind === 'group'
      )
      // 被复制的内容节点：选中分组内部节点 + 其他选中非分组节点
      const real = this.state.nodes.filter(n => targets.includes(n.id) && n.kind !== 'group')
      if (real.length > 0) {
        const newIds = this.duplicateNodes(
          real.map(n => n.id),
          { offset: 0, record: false, nameSuffix: false }
        )
        if (newIds.length > 0) {
          // 内容原id → 副本id
          const copyMap = new Map(real.map((n, i) => [n.id, newIds[i]]))
          const allIds = [...newIds]
          // 重建分组：为每个被复制的源分组生成新组容器，并把属于它的内容副本挂到其下
          for (const g of groupContainers) {
            const gId = crypto.randomUUID()
            allIds.push(gId)
            const cloneGroup: CanvasNodeData = {
              ...g,
              id: gId,
              props: g.props ? JSON.parse(JSON.stringify(g.props)) : undefined,
              createdAt: Date.now(),
              updatedAt: Date.now()
            }
            this.state.nodes.push(cloneGroup)
            real.forEach((n, i) => {
              if (n.groupId === g.id) {
                const c = this.state.nodes.find(nn => nn.id === newIds[i])
                if (c) {
                  c.groupId = gId
                  c.updatedAt = Date.now()
                }
              }
            })
            this.operations.renderNode(cloneGroup)
          }
          // 分组归属变更后重渲染相应内容副本（据 groupId 关闭其单独拖拽、恢复成组样式）
          newIds.forEach(cid => {
            const c = this.state.nodes.find(nn => nn.id === cid)
            if (c && c.groupId) this.operations.renderNode(c)
          })
          // 重定向映射：内容源 → 副本；源分组容器 → 对应新容器
          this.altDragMap = new Map()
          this.altDragOrigin = new Map()
          this.altLastX = node.x
          this.altLastY = node.y
          copyMap.forEach((cid, srcId) => {
            this.altDragMap!.set(srcId, cid)
            const s = this.state.nodes.find(nn => nn.id === srcId)
            if (s) this.altDragOrigin!.set(srcId, { x: s.x, y: s.y })
          })
          groupContainers.forEach((g, gIdx) => {
            const newGId = allIds[newIds.length + gIdx]
            this.altDragMap!.set(g.id, newGId)
            this.altDragOrigin!.set(g.id, { x: g.x, y: g.y })
          })
          // 拖拽对象 = 被按下节点对应的副本/新容器
          const targetId = this.altDragMap.get(originalId) ?? allIds[0]
          // 其余副本（含新容器）记录起点，拖拽时整体同步平移
          const others: { id: string; x: number; y: number }[] = []
          allIds.forEach(cid => {
            if (cid === targetId) return
            const c = this.state.nodes.find(nn => nn.id === cid)
            if (c) others.push({ id: c.id, x: c.x, y: c.y })
          })
          const target = this.state.nodes.find(nn => nn.id === targetId)
          this.dragSession = {
            id: targetId,
            startX: target?.x ?? node.x,
            startY: target?.y ?? node.y,
            others
          }
          // 选中副本（含新容器）
          this.setActiveNodes(allIds)
          // 后续不再走"连带原节点/原分组"逻辑，改用副本
          id = targetId
          altPrepared = true
        }
      }
    }
    // 拖拽开始即置顶：被拖节点 + 所有选中节点（多选拖拽时整组置顶），
    // 保证移动中的节点显示在其他节点之上，便于观察落点（Alt 复制时选中即副本）
    const topIds = altPrepared
      ? [...this.activeNodeIds]
      : this.activeNodeIds.size > 1 && this.activeNodeIds.has(id)
        ? [...this.activeNodeIds]
        : node.groupId
          ? [...this.getEffectiveActiveIds()]
          : [id]
    this.operations.bringNodesToFront(topIds)
    const others: { id: string; x: number; y: number }[] = []
    const seen = new Set<string>()
    const pushOther = (n: CanvasNodeData) => {
      if (n.id === id || seen.has(n.id)) return
      seen.add(n.id)
      others.push({ id: n.id, x: n.x, y: n.y })
    }
    /** 分组按整体移动：容器 + 全部成员 */
    const pushGroupWithMembers = (groupId: string) => {
      const g = this.state.nodes.find(n => n.id === groupId)
      if (g) pushOther(g)
      this.state.nodes.filter(n => n.groupId === groupId && n.id !== groupId).forEach(pushOther)
    }
    if (!altPrepared) {
      if (node.groupId) {
        // 被拖节点是分组内部节点：内部节点不可单独移动，所属分组整体一起移动
        pushGroupWithMembers(node.groupId)
      } else if (node.kind === 'group') {
        // 被拖节点是分组容器：连带移动其包含的节点
        pushGroupWithMembers(node.id)
      }
      // 多选拖拽：同步其余选中节点；选中项若属于分组（容器或成员），按整组移动
      const inSelection =
        this.activeNodeIds.has(id) || (!!node.groupId && this.activeNodeIds.has(node.groupId))
      const groupDrag = this.activeNodeIds.size > 1 && inSelection
      if (groupDrag) {
        for (const selId of this.activeNodeIds) {
          if (selId === id) continue
          const sel = this.state.nodes.find(n => n.id === selId)
          if (!sel) continue
          pushOther(sel)
          if (sel.kind === 'group') pushGroupWithMembers(sel.id)
          else if (sel.groupId) pushGroupWithMembers(sel.groupId)
        }
      }
      this.dragSession = {
        id,
        startX: node.x,
        startY: node.y,
        others
      }
    }
  }

  /** 拖拽中：被拖节点由 Leafer 直接移动，这里同步其余选中节点 + 刷新多选框 */
  private updateGroupDrag(_id: string, x: number, y: number): void {
    const ds = this.dragSession
    if (!ds) return
    if (ds.others.length > 0) {
      const dx = x - ds.startX
      const dy = y - ds.startY
      for (const o of ds.others) {
        this.operations.moveNode(o.id, o.x + dx, o.y + dy)
      }
    }
    if (this.activeNodeIds.size > 1) {
      this.operations.updateSelectionBox([...this.activeNodeIds])
    }
  }

  /** 拖拽结束：把被拖节点与其余选中节点的新位置写回 state，记录一次历史 */
  private commitGroupDrag(id: string, x: number, y: number): void {
    const ds = this.dragSession
    this.dragSession = null
    const node = this.state.nodes.find(n => n.id === id)
    if (!node) return
    const dx = x - (ds?.startX ?? node.x)
    const dy = y - (ds?.startY ?? node.y)
    node.x = x
    node.y = y
    node.updatedAt = Date.now()
    if (ds && ds.others.length > 0) {
      for (const o of ds.others) {
        const n = this.state.nodes.find(nn => nn.id === o.id)
        if (n) {
          n.x = o.x + dx
          n.y = o.y + dy
          n.updatedAt = Date.now()
        }
      }
    }
    this.record('drag-node')
    this.operations.updateSelectionBox([...this.activeNodeIds])
    this.emitChange('node')
  }

  /** 多选框拖拽结束：把各选中节点相对于起点的位移写回 state，并刷新选框/浮层，记录一次历史 */
  private commitMultiBoxDrag(dx: number, dy: number): void {
    const origin = this.multiDragOrigin
    if (!origin) return
    if (dx === 0 && dy === 0) {
      this.operations.updateSelectionBox([...this.activeNodeIds])
      return
    }
    for (const [id, o] of origin) {
      const n = this.state.nodes.find(nn => nn.id === id)
      if (n) {
        n.x = o.x + dx
        n.y = o.y + dy
        n.updatedAt = Date.now()
      }
    }
    // 依据节点新边界重铺多选框与组合端口
    this.operations.updateSelectionBox([...this.activeNodeIds])
    this.panelUI.updateAllPositions()
    this.record('drag-node')
    this.emitChange('node')
  }

  /** 按指定宽高返回节点（默认尺寸按容器宽度等比缩放，适配小屏） */
  private resolveNodeSize(def: { defaultSize: { width: number; height: number } }, partial: { width?: number; height?: number }): { width: number; height: number } {
    const baseW = def.defaultSize.width
    const baseH = def.defaultSize.height
    // 调用方显式指定了宽/高：不再自动缩放，直接用指定值（缺失项回落默认）
    if (partial.width != null || partial.height != null) {
      return {
        width: partial.width ?? baseW,
        height: partial.height ?? baseH
      }
    }
    // 未指定尺寸：当容器宽度小于节点基准宽时，按其等比缩放入屏（两端各留 16px 边距）
    const rect = this.container?.getBoundingClientRect()
    const containerW = rect && rect.width > 0 ? rect.width : baseW
    const maxW = containerW - 32
    if (baseW <= maxW || maxW < 120) return { width: baseW, height: baseH }
    const factor = maxW / baseW
    return {
      width: Math.round(maxW),
      height: Math.max(120, Math.round(baseH * factor))
    }
  }

  /** 创建一个默认节点（按节点类型取默认尺寸） */
  createNode(kind: NodeKind, partial: Partial<CanvasNodeData> = {}): CanvasNodeData {
    const def = getNodeDefinition(kind)
    const now = Date.now()
    const size = this.resolveNodeSize(def, partial)
    const node: CanvasNodeData = {
      id: crypto.randomUUID(),
      kind,
      name: partial.name ?? `${def.name}节点`,
      x: partial.x ?? 100,
      y: partial.y ?? 100,
      width: size.width,
      height: size.height,
      description: partial.description,
      mediaUrl: partial.mediaUrl,
      cover: partial.cover,
      props: partial.props,
      createdAt: now,
      updatedAt: now
    }
    // 脚本节点：表格按固定宽（SCRIPT_CARD_WIDTH）整表绘制，宽度强制对齐——
    // 外部传入宽度或窄容器自动缩放都会导致表格溢出卡面；高度始终按行数同步
    if (kind === 'script') {
      const existed = (node.props as Record<string, unknown> | undefined)?.scriptTable as ScriptTableData | undefined
      const rows: ScriptTableRow[] = existed?.rows?.length ? existed.rows : [{ id: newScriptRowId() }]
      if (!existed) {
        node.props = { ...(node.props ?? {}), scriptTable: { rows } as ScriptTableData }
      }
      node.width = SCRIPT_CARD_WIDTH
      node.height = scriptCardHeight(rows)
    }
    // 视频融合节点：默认初始化空序列（连线变化时由 syncVideoFusionNode 同步）
    if (kind === 'videofusion') {
      node.props = { ...(node.props ?? {}), sequence: [], selectedId: undefined }
    }
    // 角色/场景/道具：默认空变体列表，封面取第一个变体
    if (isAssetKind(kind) && !Array.isArray((node.props as Record<string, unknown> | undefined)?.variants)) {
      node.props = { ...(node.props ?? {}), variants: [] }
    }
    // 视频编辑节点：默认初始化空区域框列表与非编辑态（连线变化时由 syncVideoEditNode 同步媒体源）
    if (kind === 'videoedit') {
      node.props = { ...(node.props ?? {}), videoedit: { regionBoxes: [], pins: [], brushes: [], veDraw: false, vePin: false, veBrush: false } }
    }
    return node
  }

  // -------------------- 连线操作 --------------------

  /**
   * 仅校验 from 能否连向 to，不创建连线。
   * 供外部（如"添加节点"菜单）在创建前预判连接是否合法。
   */
  validateConnection(fromId: string, toId: string): ConnectVerdict {
    const from = this.state.nodes.find(n => n.id === fromId)
    const to = this.state.nodes.find(n => n.id === toId)
    if (!from || !to) return { allowed: false, reason: '节点不存在' }
    const currentInputCount = this.state.edges.filter(e => e.toId === toId).length
    const currentOutputCount = this.state.edges.filter(e => e.fromId === fromId).length
    return canConnect({
      from,
      to,
      currentInputCount,
      currentOutputCount,
      getModelId: id => this.panelUI.getModelId(id)
    })
  }

  /**
   * 校验并创建连线。若被约束规则拒绝，则触发 onConnectRejected 回调并返回判定结果，
   * 不创建连线。允许时创建一条 flow 连线并返回 allowed 判定。
   */
  connectNodes(
    fromId: string,
    toId: string,
    kind: CanvasEdgeData['kind'] = 'flow',
    opts: { fromPort?: string } = {}
  ): ConnectVerdict {
    const verdict = this.validateConnection(fromId, toId)
    if (!verdict.allowed) {
      this.onConnectRejectedCb?.(verdict.reason ?? '当前不允许该连接')
      return verdict
    }
    // fromPort：脚本节点行端子标识（连线锚点定位到行中线），普通节点不携带
    this.addEdge({ id: crypto.randomUUID(), kind, fromId, toId, fromPort: opts.fromPort })
    return { allowed: true }
  }

  /**
   * 多选组合端口"多对一"批量连线：将有效选中集合内的节点（分组展开为内部节点）
   * 全部连线到目标节点 toId。逐条校验连接约束，允许的创建连线（不记录历史）。
   * @returns 实际创建的连线数（供调用方决定是否记录历史/回收空节点）
   */
  connectMultiSelectionTo(toId: string, kind: CanvasEdgeData['kind'] = 'flow'): number {
    const sources = this.getEffectiveActiveIds()
    // 排除目标节点自身（避免自连）
    sources.delete(toId)
    let created = 0
    let rejectedReason: string | null = null
    for (const sid of sources) {
      const verdict = this.validateConnection(sid, toId)
      if (!verdict.allowed) {
        if (!rejectedReason) rejectedReason = verdict.reason ?? '当前不允许该连接'
        continue
      }
      this.addEdge({ id: crypto.randomUUID(), kind, fromId: sid, toId }, { record: false })
      created++
    }
    // 全部被拒时提示首个拒绝原因
    if (created === 0 && rejectedReason) {
      this.onConnectRejectedCb?.(rejectedReason)
    }
    return created
  }

  /** 注册连接被约束规则拒绝时的回调（外部用于提示用户原因） */
  setOnConnectRejected(cb: ((reason: string) => void) | null): void {
    this.onConnectRejectedCb = cb
  }

  /** 注册"添加开始节点重复"回调（外部用于提示"一个画布只能有一个开始节点"） */
  setOnStartDuplicate(cb: ((node: CanvasNodeData) => void) | null): void {
    this.onStartDuplicateCb = cb
  }

  /** 注册视频融合节点「融合」提交回调（外部执行实际融合流程） */
  setOnVideoFusionSubmit(cb: ((nodeId: string) => void) | null): void {
    this.onVideoFusionSubmitCb = cb
  }

  /** 导出指定节点的媒体内容（下载 mediaUrl / 文本内容；无内容时提示） */
  downloadNodeMedia(nodeId: string): void {
    this.panelUI.downloadNode(nodeId)
  }

  /** 当前画布是否已存在开始节点（宿主可据此判断是否允许再次添加） */
  hasStartNode(): boolean {
    return this.state.nodes.some(n => n.kind === 'start')
  }

  addEdge(edge: CanvasEdgeData, options: AddNodeOptions = {}): CanvasEdgeData {
    const record = options.record ?? true
    // 同 id 已存在时替换而非追加，保持 state.edges 与 lineMap 一一对应
    // （重复条目会让 renderEdge 产生不跟随拖拽的孤儿连线）
    const idx = this.state.edges.findIndex(e => e.id === edge.id)
    if (idx >= 0) this.state.edges[idx] = edge
    else this.state.edges.push(edge)
    this.operations.renderEdge(edge)
    if (record) this.record('add-edge')
    // 连线变化刷新参考预览：活动节点通常是拖线源节点，需显式刷新目标节点面板
    // （视频/视频编辑等目标节点的参考区与控制类型按钮据此实时更新）
    this.panelUI.refreshReferences(edge.toId)
    this.panelUI.refreshReferences()
    // 视频节点入边变化：打印生效控制类型（便于核对自动切换是否命中）
    if (this.state.nodes.find(n => n.id === edge.toId)?.kind === 'video') {
      this.log('info', `[控制类型] 视频节点 ${edge.toId} 连线变化 → 生效 ${this.resolveVideoControlType(edge.toId)}`)
    }
    this.emitChange('edge')
    // 脚本源节点出边变化：刷新其输出引用展示
    if (this.state.nodes.find(n => n.id === edge.fromId)?.kind === 'script') {
      this.refreshScriptOutputs()
    }
    // 视频融合节点入边变化：重建序列
    if (this.state.nodes.find(n => n.id === edge.toId)?.kind === 'videofusion') {
      this.syncVideoFusionNode(edge.toId)
    }
    // 视频编辑节点入边变化：同步媒体源
    if (this.state.nodes.find(n => n.id === edge.toId)?.kind === 'videoedit') {
      this.syncVideoEditNode(edge.toId)
    }
    return edge
  }

  removeEdge(id: string, options: AddNodeOptions = {}): void {
    const record = options.record ?? true
    const removed = this.state.edges.find(e => e.id === id)
    this.state.edges = this.state.edges.filter(e => e.id !== id)
    this.operations.removeEdge(id)
    if (record) this.record('remove-edge')
    // 连线断开同样需刷新目标节点面板（参考区与控制类型可用性随之变化）
    if (removed) this.panelUI.refreshReferences(removed.toId)
    this.panelUI.refreshReferences()
    this.emitChange('edge')
    // 视频融合节点入边断开：重建序列
    if (removed && this.state.nodes.find(n => n.id === removed.toId)?.kind === 'videofusion') {
      this.syncVideoFusionNode(removed.toId)
    }
    // 视频编辑节点入边断开：清空/回退媒体源
    if (removed && this.state.nodes.find(n => n.id === removed.toId)?.kind === 'videoedit') {
      this.syncVideoEditNode(removed.toId)
    }
    // 脚本源节点出边断开：刷新其输出引用展示
    if (removed && this.state.nodes.find(n => n.id === removed.fromId)?.kind === 'script') {
      this.refreshScriptOutputs()
    }
  }

  // -------------------- 脚本节点（分镜表格） --------------------

  /** 脚本单元格编辑器（懒创建） */
  private scriptCellEditor: ScriptCellEditor | null = null
  /** 脚本媒体列单元格 hover 浮窗（展示格内全部图像） */
  private scriptCellHoverCard = new ScriptCellHoverCard({ getNode: id => this.state.nodes.find(n => n.id === id) })
  /** 节点拖拽期间抑制 hover 浮窗（拖拽中指针扫过单元格不弹窗） */
  private scriptHoverDragGuard = false

  private ensureScriptCellEditor(): ScriptCellEditor {
    if (!this.scriptCellEditor) {
      this.scriptCellEditor = new ScriptCellEditor({
        getContainer: () => this.container,
        worldToClient: (x, y) => this.operations.worldToClient(x, y),
        getWorldScale: () => this.operations.getWorldScale(),
        getCardBounds: id => this.operations.getCardWorldBounds(id),
        getNode: id => this.state.nodes.find(n => n.id === id),
        onCommit: (nodeId, rowId, col, value, names) => this.updateScriptCell(nodeId, rowId, col, value, names),
        onReplaceAllSameName: (nodeId, col, name, url) => this.replaceScriptImagesByName(nodeId, col, name, url),
        countSameName: (nodeId, col, name) => this.countScriptImagesByName(nodeId, col, name),
        onClose: () => this.operations.setOverlayHoverMask(false),
        uploadImage: file => this.resolvePastedMediaUrl(file, 'image'),
        uploadAudio: file => this.resolvePastedMediaUrl(file, 'audio'),
        getCanvasAudios: () =>
          this.state.nodes
            .filter(n => n.kind === 'audio' && !!n.mediaUrl)
            .map(n => ({ url: n.mediaUrl as string, name: n.name || '' })),
        getCanvasImages: () =>
          this.state.nodes
            .filter(n => n.kind === 'image' && !!n.mediaUrl)
            .map(n => ({ url: n.mediaUrl as string, name: n.name || '' }))
      })
    }
    return this.scriptCellEditor
  }

  /** 双击单元格：屏蔽端子 hover 检测并打开浮层编辑器 */
  private openScriptCellEditor(nodeId: string, rowId: string, col: string): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || node.kind !== 'script') return
    this.operations.setOverlayHoverMask(true)
    this.ensureScriptCellEditor().open(nodeId, rowId, col)
  }

  /** 单元格提交：写回 props.scriptTable 并重渲染（历史由 updateNode 记录）；names 为图像列平行名称数组 */
  private updateScriptCell(
    nodeId: string,
    rowId: string,
    col: string,
    value: string | string[],
    names?: string[]
  ): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || node.kind !== 'script') return
    const table = (node.props?.scriptTable as ScriptTableData | undefined) ?? { rows: [] }
    const v = Array.isArray(value) ? value.filter(Boolean) : value
    // 图像列：同时写回平行名称数组（缺省置空）；名称仅对图像列维护
    const nameCol = SCRIPT_IMAGE_NAME_COLUMNS[col]
    const rows = table.rows.map(r => {
      if (r.id !== rowId) return r
      const patch = { ...r, [col]: v.length ? v : undefined } as Record<string, unknown>
      if (nameCol && Array.isArray(value)) {
        // 名称数组保持与图片数组索引对齐（空名保留空串占位），仅当全空时置 undefined
        const n = (names ?? []).slice(0, (v as string[]).length)
        patch[nameCol] = n.some(x => x && x.trim()) ? n : undefined
      }
      return patch as unknown as ScriptTableRow
    })
    this.updateNode(nodeId, { props: { ...(node.props ?? {}), scriptTable: { rows } as ScriptTableData } })
  }

  /**
   * 统计脚本节点内「同列同名」的图像出现次数（角色/场景/道具列）。
   * 同名判定与展示名一致（scriptImageDisplayName：名称数组优先，其次 URL 文件名），
   * 因此名称为空的槽位不会被误判为同名。
   */
  countScriptImagesByName(nodeId: string, col: string, name: string): number {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || node.kind !== 'script') return 0
    const target = (name ?? '').trim()
    if (!target) return 0
    const { rows } = getScriptTable(node)
    let count = 0
    for (const row of rows) {
      const total = scriptImageList(row, col).length
      for (let i = 0; i < total; i++) {
        if (scriptImageDisplayName(row, col, i).trim() === target) count++
      }
    }
    return count
  }

  /**
   * 一键替换脚本节点内「同列同名」的角色/场景/道具图像。
   * - 范围：同一列（role/scene/prop）内、显示名相同的全部槽位（跨行）
   * - 替换内容：图片地址换成新 url；名称槽位同步写回该名称，
   *   避免「仅名称占位」的槽位换成真实图后名称丢失
   * - 返回实际替换处数（0 表示无同名项）
   */
  replaceScriptImagesByName(nodeId: string, col: string, name: string, url: string): number {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || node.kind !== 'script' || !url) return 0
    const nameCol = SCRIPT_IMAGE_NAME_COLUMNS[col]
    if (!nameCol) return 0
    const target = (name ?? '').trim()
    if (!target) return 0
    const table = getScriptTable(node)
    let count = 0
    const rows = table.rows.map(r => {
      const urls = scriptImageList(r, col)
      if (!urls.length) return r
      const names = scriptImageNameList(r, col)
      const nextUrls = [...urls]
      // 名称数组必须与图片数组等长且索引对齐：
      // scriptImageNameList 会过滤掉非字符串项，若出现空洞会导致名称与图片错位
      const nextNames = Array.from({ length: urls.length }, (_, i) => names[i] ?? '')
      let changed = false
      urls.forEach((_, i) => {
        if (scriptImageDisplayName(r, col, i).trim() !== target) return
        nextUrls[i] = url
        nextNames[i] = target
        changed = true
        count++
      })
      if (!changed) return r
      return { ...r, [col]: nextUrls, [nameCol]: nextNames } as unknown as ScriptTableRow
    })
    if (!count) return 0
    this.updateNode(nodeId, { props: { ...(node.props ?? {}), scriptTable: { rows } as ScriptTableData } })
    this.refreshScriptOutputs()
    return count
  }

  /** 底部"＋ 添加行"：追加空行并同步节点高度 */
  addScriptRow(nodeId: string): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || node.kind !== 'script') return
    const table = (node.props?.scriptTable as ScriptTableData | undefined) ?? { rows: [] }
    const rows: ScriptTableRow[] = [...table.rows, { id: newScriptRowId() }]
    this.updateNode(nodeId, {
      props: { ...(node.props ?? {}), scriptTable: { rows } as ScriptTableData },
      height: scriptCardHeight(rows)
    })
    this.refreshScriptOutputs()
  }

  /** 删除行：连带移除该行端子连出的边（历史合并为一次撤销）；仅剩一行时清空内容保留行 */
  removeScriptRow(nodeId: string, rowId: string): void {
    const node = this.state.nodes.find(n => n.id === nodeId)
    if (!node || node.kind !== 'script') return
    const table = (node.props?.scriptTable as ScriptTableData | undefined) ?? { rows: [] }
    let rows: ScriptTableRow[]
    if (table.rows.length <= 1) {
      rows = table.rows.map(r => (r.id === rowId ? { id: r.id } : r))
    } else {
      rows = table.rows.filter(r => r.id !== rowId)
      this.state.edges
        .filter(e => e.fromId === nodeId && e.fromPort === rowId)
        .forEach(e => this.removeEdge(e.id, { record: false }))
    }
    this.updateNode(nodeId, {
      props: { ...(node.props ?? {}), scriptTable: { rows } as ScriptTableData },
      height: scriptCardHeight(rows)
    })
    this.refreshScriptOutputs()
  }

  // -------------------- 批量 / 清空 --------------------

  clear(options: AddNodeOptions = {}): void {
    const record = options.record ?? true
    // 清空画布前销毁所有媒体元素：clearAll 的 onNodeRemoved 仅 unmount（保留媒体元素供 rebuild 复用），
    // 需在此显式销毁，避免向 body 泄漏隐藏 video/audio 元素
    for (const n of this.state.nodes) {
      if (n.kind === 'video' || n.kind === 'audio') {
        this.mediaUI.destroyNodeMedia(n.id)
      }
    }
    this.state = { nodes: [], edges: [] }
    this.activeNodeIds = new Set()
    this.operations.clearAll()
    this.operations.updateSelectionBox([])
    if (record) this.record('clear')
    this.emitChange('clear')
  }

  /**
   * 清洗外部载入的 state（草稿 / 服务端 / 模版残留数据）：
   * - 节点按 id 去重（同 id 后者覆盖前者，视为新数据覆盖旧残留）
   * - 剔除悬空连线（端点节点不存在）与自环连线
   * - 重复 id 的连线保留并重新生成 uuid（连接信息可能不同，覆盖会丢边；
   *   重新生成 id 后两条边都能渲染，不再产生不跟随拖拽的幽灵边）
   */
  private sanitizeState(state: CanvasState): CanvasState {
    const nodes: CanvasNodeData[] = []
    const nodeIndex = new Map<string, number>()
    for (const n of state.nodes) {
      const i = nodeIndex.get(n.id)
      // 脚本节点尺寸规范化：表格固定宽绘制，历史草稿/外部数据宽度不一致时载入即自愈
      if (n.kind === 'script') {
        n.width = SCRIPT_CARD_WIDTH
        n.height = scriptCardHeight(getScriptTable(n).rows)
      }
      // 视频融合节点尺寸规范化：历史工程沿用旧默认高度（与普通卡片矮 14px），
      // 仅当尺寸恰好等于旧默认值时升级为统一卡片尺寸，用户手动调整过的尺寸保持不动
      if (
        n.kind === 'videofusion' &&
        n.width === VF_DEFAULT_SIZE.width &&
        n.height === VF_LEGACY_HEIGHT
      ) {
        n.height = VF_DEFAULT_SIZE.height
      }
      if (i === undefined) {
        nodeIndex.set(n.id, nodes.length)
        nodes.push(n)
      } else {
        nodes[i] = n
      }
    }
    const edges: CanvasEdgeData[] = []
    const edgeIndex = new Map<string, number>()
    for (const e of state.edges) {
      if (!nodeIndex.has(e.fromId) || !nodeIndex.has(e.toId) || e.fromId === e.toId) continue
      const i = edgeIndex.get(e.id)
      if (i === undefined) {
        edgeIndex.set(e.id, edges.length)
        edges.push(e)
      } else {
        // 同 id 重复边：保留该边并分配新 id，避免渲染层覆盖同 id 视觉
        edges.push({ ...e, id: crypto.randomUUID() })
      }
    }
    return { nodes, edges }
  }

  /** 全量重建后永久销毁已移除媒体；仍存在的节点沿用原元素与播放状态 */
  private pruneRemovedMedia(state: CanvasState): void {
    const keep = new Set(
      state.nodes
        .filter(n => (n.kind === 'video' || n.kind === 'audio') && !!n.mediaUrl)
        .map(n => n.id)
    )
    for (const id of this.media.getRegisteredIds()) {
      if (!keep.has(id)) this.mediaUI.destroyNodeMedia(id)
    }
  }

  /** 用外部数据全量替换并渲染 */
  loadState(state: CanvasState, options: { record?: boolean; resetHistory?: boolean } = {}): void {
    const record = options.record ?? true
    const resetHistory = options.resetHistory ?? true
    this.state = this.sanitizeState({
      nodes: state.nodes.map(n => ({ ...n })),
      edges: state.edges.map(e => ({ ...e }))
    })
    // 重建后选中态需重置（id 可能已不存在）
    this.activeNodeIds = this.activeNodeIds.size
      ? new Set([...this.activeNodeIds].filter(id => this.state.nodes.some(n => n.id === id)))
      : new Set()
    // 重建时同步当前选中态的描边
    this.operations.rebuildAll(this.state, [...this.activeNodeIds])
    this.pruneRemovedMedia(this.state)
    // 重建后恢复当前选中节点的 HTML 面板
    if (this.activeNodeIds.size === 1) {
      const id = [...this.activeNodeIds][0]
      this.panelUI.show(id)
    } else {
      this.panelUI.hideAll()
    }
    // 重建后恢复选中节点之间的连线流动动画
    this.operations.refreshEdgeFlows(this.getEffectiveActiveIds())
    if (resetHistory) {
      this.history.init(this.state, this.getViewport(), 'load')
    } else if (record) {
      this.record('load')
    }
    // 媒体元数据回填：加载项目后异步探测图像/视频尺寸、音频时长（标题栏信息展示；已探测过的 id+url 跳过）。
    // force 重新验证：已保存尺寸的媒体若本次加载失败，也会清掉旧尺寸（报错不显示）
    for (const n of this.state.nodes) {
      if (!n.mediaUrl) continue
      if (n.kind === 'image' || n.kind === 'video' || n.kind === 'audio') {
        this.loadMediaMeta(n.id, n.mediaUrl, n.kind, { force: true })
      }
    }
    this.emitChange('load')
  }

  /**
   * 解析模版内容并追加到当前画布（不替换现有内容）。
   * content 支持画布 state 结构 `{ nodes, edges }` 或 serialize 结构 `{ state: { nodes, edges } }`。
   * - 节点 id 与现有画布冲突时重新生成，并同步映射连线与分组引用
   * - 节点字段缺省时按 kind 回落默认值（与 createNode 规则一致）
   * - 节点整体向右下偏移 offset（默认 24px），避免与现有内容重叠
   * @returns 实际添加的节点 / 连线数量
   */
  loadTemplateContent(
    content: unknown,
    options: { offset?: number; record?: boolean } = {}
  ): { nodes: number; edges: number } {
    const record = options.record ?? true
    const offset = options.offset ?? 24
    const src: any = content && typeof content === 'object'
      ? (content as any).state ?? content
      : {}
    const rawNodes: any[] = Array.isArray(src?.nodes) ? src.nodes : []
    const rawEdges: any[] = Array.isArray(src?.edges) ? src.edges : []
    if (rawNodes.length === 0) return { nodes: 0, edges: 0 }

    // 判重集合必须同时包含现有节点 id 与现有边 id：
    // 模版边 id 沿用前若与已有边 id 撞名，renderEdge 会覆盖同 id 视觉，
    // 被顶掉的边成为"幽灵边"（数据在、无视觉、拖拽不跟随）
    const usedIds = new Set<string>([
      ...this.state.nodes.map(n => n.id),
      ...this.state.edges.map(e => e.id)
    ])
    const idMap = new Map<string, string>()
    const now = Date.now()

    const nodes: CanvasNodeData[] = rawNodes.map(raw => {
      const kind: NodeKind = (raw.kind as NodeKind) || 'text'
      const def = getNodeDefinition(kind)
      let id = raw.id && !usedIds.has(raw.id) ? raw.id : crypto.randomUUID()
      // 同一次导入内后续节点/边也会检测，避免模版自身含重复 id 时再撞名
      usedIds.add(id)
      if (raw.id) idMap.set(raw.id, id)
      return {
        id,
        kind,
        name: raw.name ?? `${def.name}节点`,
        x: (raw.x ?? 100) + offset,
        y: (raw.y ?? 100) + offset,
        width: raw.width ?? def.defaultSize.width,
        height: raw.height ?? def.defaultSize.height,
        description: raw.description,
        mediaUrl: raw.mediaUrl,
        cover: raw.cover,
        props: raw.props ? JSON.parse(JSON.stringify(raw.props)) : undefined,
        groupId: raw.groupId ? idMap.get(raw.groupId) : undefined,
        createdAt: raw.createdAt ?? now,
        updatedAt: raw.updatedAt ?? now
      }
    })

    const edges: CanvasEdgeData[] = []
    for (const e of rawEdges) {
      if (!e || !idMap.has(e.fromId) || !idMap.has(e.toId)) continue
      let id = e.id && !usedIds.has(e.id) ? e.id : crypto.randomUUID()
      usedIds.add(id)
      edges.push({
        id,
        kind: e.kind ?? 'flow',
        fromId: idMap.get(e.fromId)!,
        toId: idMap.get(e.toId)!,
        label: e.label
      })
    }

    this.loadState(
      { nodes: [...this.state.nodes, ...nodes], edges: [...this.state.edges, ...edges] },
      { record, resetHistory: false }
    )
    return { nodes: nodes.length, edges: edges.length }
  }

  // -------------------- 历史 --------------------

  get canUndo(): boolean {
    return this.history.canUndo
  }

  get canRedo(): boolean {
    return this.history.canRedo
  }

  undo(): boolean {
    const snapshot = this.history.undo()
    if (!snapshot) return false
    this.applySnapshot(snapshot)
    return true
  }

  redo(): boolean {
    const snapshot = this.history.redo()
    if (!snapshot) return false
    this.applySnapshot(snapshot)
    return true
  }

  /** 应用快照（撤销/重做专用，不再入栈） */
  private applySnapshot(snapshot: CanvasSnapshot): void {
    this.state = this.sanitizeState({
      nodes: snapshot.state.nodes.map(n => ({ ...n })),
      edges: snapshot.state.edges.map(e => ({ ...e }))
    })
    // 快照恢复后选中态可能失效，按存在性过滤
    this.activeNodeIds = new Set(
      [...this.activeNodeIds].filter(id => this.state.nodes.some(n => n.id === id))
    )
    this.operations.rebuildAll(this.state, [...this.activeNodeIds])
    this.pruneRemovedMedia(this.state)
    // 先恢复视口再显示面板：panelUI.show/updatePosition 会读取 leafer.x/y/scale 定位，
    // 若先 show 后 applyViewport，面板会停在旧视口坐标，与卡片错位。
    // rebuildAll 按 world 坐标渲染节点、refreshEdgeFlows 走 world 路径，均与视口无关，可安全前置。
    this.operations.applyViewport(snapshot.viewport)
    // 重建后恢复当前选中节点的 HTML 面板
    if (this.activeNodeIds.size === 1) {
      const id = [...this.activeNodeIds][0]
      this.panelUI.show(id)
    } else {
      this.panelUI.hideAll()
    }
    // 恢复选中节点之间的连线流动动画
    this.operations.refreshEdgeFlows(this.getEffectiveActiveIds())
    this.emitChange('history')
  }

  /** 提交当前状态到历史 */
  private record(label: string): void {
    this.history.push(this.state, this.getViewport(), label)
  }

  // -------------------- 序列化 --------------------

  serialize(): string {
    return this.serializer.serialize(this.state, this.getViewport())
  }

  /**
   * 获取画布快照（节点 + 连线 + 视口 + 时间戳）。
   * 相比 serialize()（JSON 字符串）更便于程序化存取 / 版本对比。
   */
  getSnapshot(label = 'snapshot'): CanvasSnapshot {
    return {
      version: CANVAS_SCHEMA_VERSION,
      label,
      timestamp: Date.now(),
      state: this.exportState(),
      viewport: this.getViewport()
    }
  }

  /** 用快照整体恢复画布（含视口）。默认记录历史，可撤销回恢复前状态 */
  loadSnapshot(snapshot: CanvasSnapshot, options: { record?: boolean } = {}): void {
    // 先恢复视口再加载 state：避免面板按旧视口定位后被新视口甩开错位
    this.operations.applyViewport(snapshot.viewport)
    this.loadState(snapshot.state, { record: options.record, resetHistory: false })
  }

  deserialize(json: string): boolean {
    const data = this.serializer.deserialize(json)
    if (!data) return false
    // 先恢复视口再 loadState：loadState 内部 panelUI.show 会读取 leafer 变换定位面板，
    // 若后置 applyViewport，面板会按旧视口定位再被新视口甩开，与卡片错位。
    this.operations.applyViewport(data.viewport)
    this.loadState(data.state, { record: false, resetHistory: true })
    return true
  }

  saveLocal(key: string): boolean {
    return this.serializer.saveLocal(key, this.state, this.getViewport())
  }

  loadLocal(key: string): boolean {
    const data = this.serializer.loadLocal(key)
    if (!data) return false
    // 先恢复视口再 loadState：同 deserialize，避免面板按旧视口定位后被新视口甩开
    this.operations.applyViewport(data.viewport)
    this.loadState(data.state, { record: false, resetHistory: true })
    return true
  }

  async saveServer(projectId: string, name: string, description?: string) {
    return this.serializer.saveServer(projectId, name, this.state, description)
  }

  async loadServer(projectId: string): Promise<boolean> {
    const data = await this.serializer.loadServer(projectId)
    if (!data) return false
    this.loadState(data.state, { record: false, resetHistory: true })
    return true
  }

  // -------------------- 模型 / 业务 API --------------------

  get model(): CanvasModelApi {
    return this.modelApi
  }

  // -------------------- 与外部 Project / Store 互转 --------------------

  loadFromScenes(scenes: Scene[], branches: Branch[]): void {
    const state: CanvasState = {
      nodes: scenes.map(s => this.serializer.sceneToNode(s)),
      edges: branches.map(b => this.serializer.branchToEdge(b))
    }
    this.loadState(state, { record: false, resetHistory: true })
  }

  loadFromProject(project: Project): void {
    this.loadState(this.serializer.fromProject(project), {
      record: false,
      resetHistory: true
    })
  }

  toProject(id: string, name: string): Project {
    return this.serializer.toProject(id, name, this.state)
  }

  exportScenes(): Scene[] {
    return this.state.nodes.map(n => this.serializer.nodeToScene(n))
  }

  exportBranches(): Branch[] {
    return this.state.edges.map(e => this.serializer.edgeToBranch(e))
  }

  // -------------------- 视口 --------------------

  zoomTo(scale: number) {
    this.operations.zoomTo(scale)
    this.scheduleViewportUpdate()
  }

  /** 以屏幕坐标为中心缩放（供 Ctrl+滚轮调用） */
  zoomAt(
    screenX: number,
    screenY: number,
    factor: number,
    minScale?: number,
    maxScale?: number
  ) {
    this.operations.zoomAt(screenX, screenY, factor, minScale, maxScale)
    this.scheduleViewportUpdate()
  }

  getZoom(): number {
    return this.operations.getZoom()
  }

  panTo(x: number, y: number) {
    this.operations.panTo(x, y)
    // 平移画布属于"导航"操作：收起当前节点浮出的属性输入面板，避免面板跟随漂浮、遮挡画布
    this.panelUI.hideAll()
    this.scheduleViewportUpdate()
  }

  panBy(dx: number, dy: number) {
    this.operations.panBy(dx, dy)
    this.panelUI.hideAll()
    this.scheduleViewportUpdate()
  }

  /**
   * 滚轮悬停在文本节点上时滚动其内容（不移动画布视口）。
   * 命中最上层含指针的文本节点且内容可滚动时调整滚动量并重渲染该节点；
   * 返回 true 表示已消费本次滚轮事件。
   */
  scrollTextNodeAt(clientX: number, clientY: number, deltaY: number): boolean {
    const world = this.operations.clientToWorld(clientX, clientY)
    if (!world) return false
    // 自上而下找最上层命中节点（渲染顺序 = 数组顺序，后者在上层）
    let hit: CanvasNodeData | null = null
    for (const n of this.state.nodes) {
      if (world.x >= n.x && world.x <= n.x + n.width && world.y >= n.y && world.y <= n.y + n.height) {
        hit = n
      }
    }
    if (!hit || hit.kind !== 'text') return false
    const st = getTextScrollState(hit.id)
    if (!st || st.total <= st.viewport) return false
    setTextScrollY(hit.id, st.scrollY + deltaY)
    this.operations.renderNode(hit, this.activeNodeIds.has(hit.id))
    return true
  }

  /** 视口居中到指定世界坐标点（画布缩略图点击定位用） */
  centerOn(worldX: number, worldY: number) {
    if (!this.container || !this.leafer) return
    const rect = this.container.getBoundingClientRect()
    // 屏幕坐标 = 世界坐标 × scale + leafer 偏移（与 zoomAt 保持一致），
    // 必须乘 scale，否则缩放后定位会偏移甚至飞出可视区。
    const scale = typeof this.leafer.scale === 'number' ? this.leafer.scale : 1
    this.leafer.x = rect.width / 2 - worldX * scale
    this.leafer.y = rect.height / 2 - worldY * scale
    this.panelUI.updateAllPositions()
    this.emitChange('viewport')
  }

  /** 视口居中：有节点时居中到节点边界框中心，无节点时居中到世界原点 */
  centerView() {
    if (!this.container || !this.leafer) return
    const rect = this.container.getBoundingClientRect()
    const nodes = this.state.nodes
    this.leafer.scale = 1
    if (nodes.length === 0) {
      // 无节点，居中到世界原点
      this.leafer.x = rect.width / 2
      this.leafer.y = rect.height / 2
    } else {
      // 计算所有节点的边界框，居中到其中心
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const n of nodes) {
        minX = Math.min(minX, n.x)
        minY = Math.min(minY, n.y)
        maxX = Math.max(maxX, n.x + n.width)
        maxY = Math.max(maxY, n.y + n.height)
      }
      const cx = (minX + maxX) / 2
      const cy = (minY + maxY) / 2
      this.leafer.x = rect.width / 2 - cx
      this.leafer.y = rect.height / 2 - cy
    }
    this.panelUI.updateAllPositions()
    this.emitChange('viewport')
  }

  /** 视口居中到指定节点：保持当前缩放，将节点中心移动到视口中心 */
  centerOnNode(id: string) {
    if (!this.container || !this.leafer) return
    const node = this.state.nodes.find(n => n.id === id)
    if (!node) return
    const rect = this.container.getBoundingClientRect()
    const scale = typeof this.leafer.scale === 'number' ? this.leafer.scale : 1
    const cx = node.x + node.width / 2
    const cy = node.y + node.height / 2
    this.leafer.x = rect.width / 2 - cx * scale
    this.leafer.y = rect.height / 2 - cy * scale
    this.panelUI.updateAllPositions()
    this.emitChange('viewport')
  }

  /** 内容自适应：根据所有节点的位置与内容边界自动居中并缩放，使内容完整可见（加载/初始化时效果更好） */
  fitToContent(padding = 40, minScale = 0.1, maxScale = 4) {
    if (!this.container || !this.leafer) return
    const rect = this.container.getBoundingClientRect()
    const nodes = this.state.nodes
    if (nodes.length === 0) {
      this.centerView()
      return
    }
    // 计算所有节点（含浮在上方的标题区域）的边界框
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const n of nodes) {
      minX = Math.min(minX, n.x)
      minY = Math.min(minY, n.y + TITLE_OFFSET_Y)
      maxX = Math.max(maxX, n.x + n.width)
      maxY = Math.max(maxY, n.y + n.height)
    }
    const contentW = Math.max(1, maxX - minX)
    const contentH = Math.max(1, maxY - minY)
    const viewW = Math.max(1, rect.width - padding * 2)
    const viewH = Math.max(1, rect.height - padding * 2)
    // 取使内容完整可见的最大缩放，并限制在允许范围内
    const scale = Math.max(minScale, Math.min(maxScale, Math.min(viewW / contentW, viewH / contentH)))
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    this.leafer.scale = scale
    this.leafer.x = rect.width / 2 - cx * scale
    this.leafer.y = rect.height / 2 - cy * scale
    this.panelUI.updateAllPositions()
    this.emitChange('viewport')
  }

  /** 批量切换节点可拖拽状态（空格平移时临时禁用） */
  setNodesDraggable(draggable: boolean) {
    this.operations.setNodesDraggable(draggable)
  }

  /** videoedit 节点是否处于编辑模式（绘制框/标注/画笔） */
  private isVideoEditEditMode(id: string): boolean {
    const n = this.state.nodes.find(x => x.id === id)
    if (!n || n.kind !== 'videoedit') return false
    const ve = n.props?.videoedit as { veDraw?: boolean; vePin?: boolean; veBrush?: boolean } | undefined
    return !!(ve?.veDraw || ve?.vePin || ve?.veBrush)
  }

  /** 当前是否处于悬停检测抑制态（平移/缩放中） */
  private hoverDetectionsSuppressed = false

  /**
   * 平移（空格/移动工具）时临时抑制端子/剪刀/吸附线/弧形菜单的悬停检测。
   * 由 controls 在进入/退出平移模式时调用。
   */
  setHoverDetectionsSuppressed(suppressed: boolean): void {
    if (suppressed === this.hoverDetectionsSuppressed) return
    this.hoverDetectionsSuppressed = suppressed
    this.operations.setHoverSuppressed(suppressed)
  }

  /**
   * 故事板详情等 HTML 编辑覆盖层激活期间，屏蔽覆盖层之下的端子/剪刀穿透检测。
   * 由 tool-host 在覆盖层挂载/卸载时调用（与平移抑制相互独立）。
   */
  setStoryboardOverlayActive(active: boolean): void {
    this.operations.setOverlayHoverMask(active)
  }

  /** 生成历史面板展开期间的节点面板压制标记（避免节点输入面板遮挡版本列表） */
  private nodePanelsSuppressed = false

  /**
   * 压制/恢复节点输入面板与快捷菜单。
   * 生成历史面板在节点外侧展开时调用 true：隐藏节点面板，避免两层面板互相遮挡；
   * 面板收起时调用 false：恢复当前选中节点的面板。
   */
  setNodePanelsSuppressed(suppressed: boolean): void {
    this.nodePanelsSuppressed = suppressed
    if (suppressed) {
      this.panelUI.hideAll()
      return
    }
    if (this.previewMode) return
    if (this.activeNodeIds.size === 1) {
      const id = [...this.activeNodeIds][0]
      this.panelUI.show(id)
    }
  }

  /**
   * 移动工具（手型）：开启后左键拖动画布任意位置平移画布（持久平移模式），
   * 节点不响应拖拽；关闭恢复节点拖拽与默认光标。由左下角缩放控件的移动按钮切换。
   */
  setPanTool(active: boolean) {
    this.controls?.setPanTool(active)
  }

  /**
   * 键盘接管：上层浮层（快捷键速查面板等）打开时置位，
   * 期间画布快捷键与粘贴不生效，避免操作穿透到画布。
   */
  setKeyboardSuppressed(suppressed: boolean) {
    this.controls?.setKeyboardSuppressed(suppressed)
  }

  /** 画布容器尺寸（供小地图绘制当前视口指示框） */
  getContainerSize(): { width: number; height: number } | null {
    if (!this.container) return null
    const rect = this.container.getBoundingClientRect()
    return { width: rect.width, height: rect.height }
  }

  /** 当前网格线显示状态 */
  getGridVisible(): boolean {
    return this.gridVisible
  }

  /** 切换网格线显示（写入设置中心持久化，两个开关实例据此保持一致） */
  setGridVisible(visible: boolean): void {
    this.gridVisible = visible
    this.operations.setGridVisible(visible)
    updateSettings({ grid: visible })
  }

  /** 当前磁吸（拖拽对齐吸附）开关状态 */
  getSnapEnabled(): boolean {
    return this.snapEnabled
  }

  /** 切换磁吸：关闭后拖拽不再对齐吸附，并立即清除已显示的对齐辅助线 */
  setSnapEnabled(enabled: boolean): void {
    this.snapEnabled = enabled
    if (!enabled) this.operations.hideSnapGuides()
    updateSettings({ snap: enabled })
  }

  /** 批量设置所有节点的鼠标指针（平移模式切换时调用） */
  setAllNodesCursor(cursor: string) {
    this.operations.setAllNodesCursor(cursor)
  }

  /** 判断节点是否被选中 */
  isNodeSelected(id: string): boolean {
    return this.activeNodeIds.has(id)
  }

  /** 触发就地重命名（外部 UI 显示标题输入框） */
  renameNode(id: string): void {
    this.nodeTitleDoubleTapCb?.(id)
  }

  // -------------------- 框选 --------------------

  /**
   * 屏幕坐标命中测试：返回该点所在节点中「视觉最上层」的 id，未命中返回 null。
   * 用节点 AABB 判断（已足够决定是否启动框选）；重叠时按渲染堆栈取最上层，做到所见即所得。
   * 注意：标题浮在卡片正上方（y + TITLE_OFFSET_Y），也参与命中检测，
   * 否则双击标题会误判为空白点击触发添加菜单。
   */
  nodeAtClient(clientX: number, clientY: number): string | null {
    const p = this.operations.clientToWorld(clientX, clientY)
    if (!p) return null
    // 四角缩放热区以角点为中心、NODE_HANDLE_SIZE 见方，有一半落在卡片边界之外；
    // 命中缩放热区必须算作命中节点，否则按住右下角缩放会被当作空白区域，额外拖出框选矩形。
    const handleHalf = NODE_HANDLE_SIZE / 2 + 2
    const order = this.operations.getNodeStackOrder()
    let hitId: string | null = null
    let hitOrder = -Infinity
    for (const n of this.state.nodes) {
      const top = n.y + TITLE_OFFSET_Y
      const inCard = p.x >= n.x && p.x <= n.x + n.width && p.y >= top && p.y <= n.y + n.height
      const onResizeHandle =
        (Math.abs(p.x - n.x) <= handleHalf || Math.abs(p.x - (n.x + n.width)) <= handleHalf) &&
        (Math.abs(p.y - n.y) <= handleHalf || Math.abs(p.y - (n.y + n.height)) <= handleHalf)
      if (!inCard && !onResizeHandle) continue
      // 重叠时取渲染堆栈更上层的那一个（拖拽/选中均以视觉上层为准）
      const o = order.get(n.id) ?? -1
      if (o > hitOrder) {
        hitOrder = o
        hitId = n.id
      }
    }
    return hitId
  }

  /** 屏幕坐标命中的所有节点 id（按渲染堆栈从上到下），用于重叠节点的循环选择 */
  nodesAtClient(clientX: number, clientY: number): string[] {
    const p = this.operations.clientToWorld(clientX, clientY)
    if (!p) return []
    return this.operations.nodesAtWorld(p.x, p.y)
  }

  /**
   * 重叠节点循环选择（Alt + 点击）：在命中堆栈里按「当前已选中的那一层」往后切一个。
   * 用于完全被覆盖、常规点击选不到的下层节点。
   */
  cycleSelectionAtClient(clientX: number, clientY: number): boolean {
    if (this.previewMode) return false
    const ids = this.nodesAtClient(clientX, clientY)
    if (ids.length < 2) return false
    const active = this.getActiveNodeIds()
    // 当前选中层（未选中任一命中节点时视为最上层）
    let idx = ids.findIndex(id => active.includes(id))
    if (idx < 0) idx = -1
    const next = ids[(idx + 1) % ids.length]
    if (!next) return false
    this.setActiveNodes([next])
    return true
  }

  /**
   * 原生双击兜底：屏幕坐标命中脚本可编辑单元格时打开单元格编辑器，返回是否命中。
   * 宿主在画布根节点的原生 dblclick 里调用，补足 Leafer double_tap 偶发不触发的情况，
   * 让脚本单元格双击编辑更灵敏（原生 dblclick 的时间窗比 Leafer tap 判定更宽容）。
   */
  openScriptCellAtClient(clientX: number, clientY: number): boolean {
    if (this.previewMode || this.panelUI.isMarkMode()) return false
    const cell = this.operations.scriptCellAtClient(clientX, clientY)
    if (!cell) return false
    // 与 Leafer double_tap 去重：250ms 内已由 double_tap 打开过则不再重复打开
    const now = Date.now()
    if (now - this.scriptCellOpenAt < 250) return true
    this.scriptCellOpenAt = now
    this.openScriptCellEditor(cell.nodeId, cell.rowId, cell.col)
    return true
  }

  /**
   * 判断 DOM 事件目标是否位于画布本体（Leafer 渲染视图区域）内。
   * 画布根节点内的内置浮层（工具栏/小地图/缩放控件/节点总览/性能面板等）与
   * Leafer 视图是兄弟节点，双击这些浮层时事件冒泡到根节点，
   * 不应被当作"空白双击"而弹出添加节点菜单。
   */
  isCanvasAreaTarget(target: EventTarget | null): boolean {
    if (!this.leafer || !target || !(target instanceof Node)) return false
    const view = this.leafer.view as unknown as HTMLElement | null
    if (!view) return false
    const area = view.parentElement ?? view
    return area === target || area.contains(target)
  }

  /**
   * 是否落在 leafer view 元素子树内（canvas 内容层，不含上层的浮层 UI）。
   * 用于区分"画布真实交互"（框选/节点拖拽）与"悬浮菜单点击"：浮层与 view 是兄弟节点，
   * 点击浮层菜单不应被视为画布交互。
   */
  isCanvasViewTarget(target: EventTarget | null): boolean {
    if (!this.leafer || !target || !(target instanceof Node)) return false
    const view = this.leafer.view as unknown as HTMLElement | null
    if (!view) return false
    return view === target || view.contains(target)
  }

  /** 最近是否刚发生过节点/标题双击（within 毫秒内），用于抑制视口平移后误触发的空白双击菜单 */
  wasRecentNodeDoubleTap(within = 400): boolean {
    return Date.now() - this.nodeDoubleTapAt <= within
  }

  /** 开始框选：记录起点世界坐标与是否为加选模式（shift/ctrl） */
  beginMarquee(clientX: number, clientY: number, additive: boolean): void {
    const p = this.operations.clientToWorld(clientX, clientY)
    if (!p) return
    this.marqueeBaseIds = additive ? [...this.activeNodeIds] : []
    this.marquee = {
      active: true,
      startX: p.x,
      startY: p.y,
      curX: p.x,
      curY: p.y,
      additive
    }
  }

  /** 框选中：更新选框，并实时预览选中（命中矩形相交的节点） */
  updateMarquee(clientX: number, clientY: number): void {
    if (!this.marquee?.active) return
    const p = this.operations.clientToWorld(clientX, clientY)
    if (!p) return
    this.marquee.curX = p.x
    this.marquee.curY = p.y
    const rect = this.marqueeRect()
    this.operations.showMarquee(rect)
    const hitIds = this.nodesIntersecting(rect)
    const preview = this.marquee.additive
      ? [...new Set([...this.marqueeBaseIds, ...hitIds])]
      : hitIds
    // 预览：只更新描边与多选框，不 emit change（避免频繁同步 store）
    const set = new Set(preview)
    this.activeNodeIds.forEach(id => {
      if (!set.has(id)) this.operations.setNodeActive(id, false)
    })
    set.forEach(id => {
      if (!this.activeNodeIds.has(id)) this.operations.setNodeActive(id, true)
    })
    this.activeNodeIds = set
    // 多选预览时也隐藏连接点
    this.operations.setMultiSelectMode(set.size > 1)
    this.operations.updateSelectionBox([...set])
  }

  /** 结束框选：确定最终选中集合，隐藏选框 */
  endMarquee(): void {
    if (!this.marquee?.active) return
    const rect = this.marqueeRect()
    this.operations.hideMarquee()
    const hitIds = this.nodesIntersecting(rect)
    const finalIds = this.marquee.additive
      ? [...new Set([...this.marqueeBaseIds, ...hitIds])]
      : hitIds
    this.marquee = null
    this.marqueeBaseIds = []
    // 通过 applySelection 统一刷新并 emit change
    this.applySelection(new Set(finalIds))
  }

  /** 取消框选（如 pointerleave / Esc） */
  cancelMarquee(): void {
    if (!this.marquee?.active) return
    this.operations.hideMarquee()
    // 还原到框选前的选中集合
    this.applySelection(new Set(this.marqueeBaseIds))
    this.marquee = null
    this.marqueeBaseIds = []
  }

  /** 由框选会话的两个角点计算标准矩形（处理反向拖拽） */
  private marqueeRect(): { x: number; y: number; width: number; height: number } {
    const m = this.marquee!
    const x = Math.min(m.startX, m.curX)
    const y = Math.min(m.startY, m.curY)
    const width = Math.abs(m.curX - m.startX)
    const height = Math.abs(m.curY - m.startY)
    return { x, y, width, height }
  }

  /** 返回与给定矩形相交的节点 id（AABB 相交） */
  private nodesIntersecting(rect: { x: number; y: number; width: number; height: number }): string[] {
    const ids: string[] = []
    for (const n of this.state.nodes) {
      const intersects =
        n.x < rect.x + rect.width &&
        n.x + n.width > rect.x &&
        n.y < rect.y + rect.height &&
        n.y + n.height > rect.y
      if (intersects) ids.push(n.id)
    }
    return ids
  }

  resetView() {
    this.operations.resetView()
    this.panelUI.updateAllPositions()
    this.emitChange('viewport')
  }

  resize() {
    this.operations.resize()
  }

  // -------------------- 事件 --------------------

  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** 注册日志回调（返回注销函数）。外部可把生成调用日志接入自己的日志面板/控制台 */
  onLog(
    listener: (entry: { level: 'info' | 'warn' | 'error'; message: string; data?: unknown }) => void
  ): () => void {
    this.onLogCb = listener
    return () => {
      if (this.onLogCb === listener) this.onLogCb = null
    }
  }

  /** 内部日志：console 输出 + 转发 onLog 回调（data 经 compact 截断，避免 dataURL 刷屏） */
  private log(level: 'info' | 'warn' | 'error', message: string, data?: unknown): void {
    const entry = { level, message, data: data === undefined ? undefined : this.compactData(data) }
    // eslint-disable-next-line no-console
    console.log(`[MirrorCanvas] ${message}`, entry.data === undefined ? '' : JSON.stringify(entry.data))
    this.onLogCb?.(entry)
  }

  /** 日志数据压缩：长字符串/超大 dataURL 截断为可读摘要 */
  private compactData(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(v => this.compactData(v))
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = this.compactData(v)
      }
      return out
    }
    if (typeof value === 'string') {
      if (value.startsWith('data:')) return `dataURL(len=${value.length})`
      return value.length > 100 ? `${value.slice(0, 100)}…` : value
    }
    return value
  }

  private emitChange(type: CanvasChangeEvent['type']): void {
    const event: CanvasChangeEvent = {
      type,
      state: this.exportState(),
      viewport: this.getViewport()
    }
    this.listeners.forEach(fn => fn(event))
    // 视口变化后刷新懒加载（节流到 RAF，避免连续 pan/zoom 时重复遍历）
    if (type === 'viewport' || type === 'load' || type === 'history') {
      this.scheduleVisibilityUpdate()
    }
    // 视口变化时实时重定位相机取帧菜单，确保它始终咬住视频按钮（缩放/平移/自适应）
    if (type === 'viewport') {
      this.mediaUI.repositionMenus()
    }
    // 视口变化时收起端子/剪刀/吸附线/弧形菜单等瞬态悬停结果，避免缩放/平移后残留错位。
    // 平移期间 hoverSuppressed 已在 controls 置位，端子/剪刀检测短路，此处仅兜底清理。
    if (type === 'viewport') {
      this.operations.clearTransientHover()
    }
    // 视口变化时通知浮层（如端子弧形菜单）收起，避免缩放/平移后位置错位
    if (type === 'viewport') {
      this.onViewportChangeCb?.()
      // 脚本单元格编辑器浮层按世界坐标定位，视口变化会错位，直接关闭（不提交）
      this.scriptCellEditor?.close(false)
      // hover 浮窗锚定单元格客户端坐标，视口变化后位置失效，直接隐藏
      this.scriptCellHoverCard.hide()
    }
  }

  /** 懒加载刷新 RAF（节流：多帧内仅触发一次 updateVisibility） */
  private visibilityRaf: number | null = null
  private scheduleVisibilityUpdate(): void {
    if (this.visibilityRaf !== null) return
    this.visibilityRaf = requestAnimationFrame(() => {
      this.visibilityRaf = null
      this.mediaUI.updateVisibility()
    })
  }

  /**
   * 页面重新可见时强制整画布重绘一次。
   * Edge/Chromium 在标签页切后台、GPU 进程重启后，画布缓冲可能残留错乱内容（整块色斑/花屏），
   * 主动重绘可以把显示从软件层拉回正常状态。
   */
  private onDocumentVisibilityChange = (): void => {
    if (document.visibilityState !== 'visible') return
    const tree = this.leafer as unknown as {
      forceRender?: (bounds?: unknown, sync?: boolean) => void
    } | null
    tree?.forceRender?.()
  }

  /**
   * 下一帧强制整场景重绘一次。
   * 兜底批量新增/复制粘贴节点后偶发的 Leafer 残影（旧位置卡片/连线残留）：
   * 这类残影在窗口 resize 后会一并消失，说明只是重绘遗漏而非数据错误。
   */
  private scheduleSceneReforce(): void {
    requestAnimationFrame(() => {
      const tree = this.leafer as unknown as {
        forceRender?: (bounds?: unknown, sync?: boolean) => void
      } | null
      tree?.forceRender?.()
    })
  }

  /** 视口变化 DOM/事件刷新 RAF（节流：连续 pan/zoom 时每帧仅合并执行一次，避免 O(n) 重排拖垮帧率） */
  private viewportRaf: number | null = null
  private scheduleViewportUpdate(): void {
    if (this.viewportRaf !== null) return
    this.viewportRaf = requestAnimationFrame(() => {
      this.viewportRaf = null
      this.panelUI.updateAllPositions()
      this.emitChange('viewport')
    })
  }
}

/** 在节点 group 中递归查找 url 等于指定值的 Leafer Image 元素 */
function findNodeImageByUrl(root: unknown, url: string): unknown | null {
  const stack: unknown[] = [root]
  while (stack.length) {
    const node = stack.pop()
    if (!node) continue
    if ((node as { url?: string }).url === url) return node
    const children = (node as { children?: unknown[] }).children
    if (Array.isArray(children)) {
      for (const child of children) stack.push(child)
    }
  }
  return null
}

/** 在节点 group 中递归查找标记为图片内容的 Leafer Image 元素（GIF 逐帧重绘的目标） */
function findNodeImageContent(root: unknown): unknown | null {
  const stack: unknown[] = [root]
  while (stack.length) {
    const node = stack.pop()
    if (!node) continue
    if ((node as { data?: { isImageContent?: boolean } }).data?.isImageContent) return node
    const children = (node as { children?: unknown[] }).children
    if (Array.isArray(children)) {
      for (const child of children) stack.push(child)
    }
  }
  return null
}
