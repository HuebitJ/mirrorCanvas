/**
 * PanelUI —— 节点上下属性面板的 HTML overlay 实现
 *
 * 快捷菜单与输入面板均使用 HTML 容器渲染，覆盖在画布之上。
 * 输入框、下拉列表作为容器子节点，天然跟随容器移动，避免 Leafer transform 错位。
 *
 * 设计要点：
 *  - 每个节点对应一个容器 div（position:fixed），单选时显示
 *  - 容器位置根据节点卡片左上角屏幕坐标计算：
 *      left = cardScreenX - (containerWidth - cardWidth) / 2
 *      top  = cardScreenY - containerHeight - gap（快捷菜单）
 *             cardScreenY + cardHeight + gap（输入面板）
 *  - 容器尺寸固定，不随画布缩放变化
 *  - 视口缩放/平移、节点拖拽时调用 updatePosition 刷新容器位置
 *  - 多选或未选中时隐藏所有容器
 */
import type { Group } from 'leafer-ui'
import { ElMessage } from 'element-plus'
import type { CanvasNodeData, NodeKind, VideoControlType, VideoEditRegionBox, VideoEditPin, VideoEditBrush } from './hbcanvas-types'
import type { CanvasOperations } from './hbcanvas-operations'
import { getNodeTools } from './hbcanvas-node-tools'
import {
  TITLE_OFFSET_Y,
  UNIFIED_CARD_SIZE,
  VE_BRUSH_STROKE,
  isAssetKind,
  ASSET_KIND_META,
  getAssetVariants,
  getAssetActiveVariant,
  getAssetRefVariants
} from './hbcanvas-node-definitions'
import type { AssetKind } from './hbcanvas-node-definitions'
import {
  getModelConfigVersion,
  getModelKindConfig,
  parseRatio,
  calculateCredits,
  computeModelCost,
  formatModelCost
} from './hbcanvas-model-config'
import { PromptMention } from './hbcanvas-prompt-mention'
import type { MentionRefNode } from './hbcanvas-prompt-mention'
import { parseDocumentFile } from './tools/custom_text_doc_parse'
import { resolveMediaUrl } from './hbcanvas-media-utils'
import { CANVAS_Z_INDEX } from './hbcanvas-z-index'

/** 快捷菜单尺寸 */
const QUICK_HEIGHT = 50
/** 菜单宽度为默认卡片宽度的倍数：128px 按钮下保证图片节点 5+3 个按钮排满 */
const QUICK_WIDTH_RATIO = 1.95
const QUICK_GAP = 8
/** 快捷菜单左侧工具按钮固定宽度（较宽，容纳 icon + 文字） */
const QUICK_BTN_WIDTH = 128
/** 右侧操作按钮（上传/下载/预览）固定宽度（保持窄款） */
const QUICK_ACTION_BTN_WIDTH = 64

/** 输入面板尺寸 */
const INPUT_WIDTH_RATIO = 1.5
const INPUT_GAP = 8

/** 输入面板内部布局常量 */
const PADDING = 12
const GAP = 8
const ROW1_H = 32
const ROW3_H = 110
/** 提示词输入框自适应高度的上限（px）：超过后内部滚动，不再撑高面板，避免影响视觉/遮挡画面 */
const TEXTAREA_MAX_H = 240
const SELECTOR_H = 32
/** 参考缩略图尺寸 */
const THUMB_SIZE = 48
/** 参考缩略图行内最多同时展示的数量；超出部分折叠为「更多(+N)」，hover 时浮窗全部展示 */
const MAX_VISIBLE_THUMBS = 6

/** 参考缩略图展示项：资产节点勾选多张参考图时按图展开为多项（src 指定该缩略图使用的图片） */
interface RefThumbItem {
  node: CanvasNodeData
  src?: string
}

/** 可作 @ 引用参考的节点类型（与生成时收集的参考素材类型一致：文本/图像/音频/视频） */
const REFERENCE_KINDS: ReadonlySet<NodeKind> = new Set<NodeKind>(['text', 'image', 'audio', 'video'])

/** 面板按模型类别渲染：资产节点（角色/场景/道具）按图像节点处理 */
function resolveModelKind(kind: NodeKind): NodeKind {
  return isAssetKind(kind) ? 'image' : kind
}

/**
 * 视频节点属性面板「运镜」预置选项。
 * phrase 为写入提示词的运镜描述，空串表示不使用运镜（即清除已写入的运镜描述）。
 */
const CAMERA_MOVE_PRESETS: { label: string; phrase: string; group?: string }[] = [
  { label: '不使用', phrase: '' },
  { label: '固定机位', phrase: '固定机位，镜头保持稳定' },
  { label: '推近', phrase: '镜头缓慢推近' },
  { label: '拉远', phrase: '镜头缓慢拉远' },
  { label: '左右摇', phrase: '镜头水平摇移' },
  { label: '平移横移', phrase: '镜头平移横移' },
  { label: '跟随', phrase: '镜头跟随主体移动' },
  { label: '环绕', phrase: '镜头环绕主体旋转' },
  { label: '升降', phrase: '镜头垂直升降' },
  { label: '手持晃动', phrase: '手持拍摄，轻微晃动' },
  { label: '变焦', phrase: '镜头变焦推拉' },
  { label: '俯拍', phrase: '高角度俯拍' },
  { label: '仰拍', phrase: '低角度仰拍' }
]

/**
 * 视频节点属性面板「镜头参数」预置选项：按景别 / 视角 / 焦段 / 景深分组展示，
 * 交互与「运镜」一致（单选，切换即替换上一次写入的描述）。
 */
const SHOT_PARAM_PRESETS: { label: string; phrase: string; group?: string }[] = [
  { label: '不使用', phrase: '' },
  { label: '大远景', phrase: '大远景', group: '景别' },
  { label: '远景', phrase: '远景', group: '景别' },
  { label: '全景', phrase: '全景', group: '景别' },
  { label: '中景', phrase: '中景', group: '景别' },
  { label: '近景', phrase: '近景', group: '景别' },
  { label: '特写', phrase: '特写', group: '景别' },
  { label: '大特写', phrase: '大特写', group: '景别' },
  { label: '平视', phrase: '平视视角', group: '视角' },
  { label: '俯视', phrase: '俯视视角', group: '视角' },
  { label: '仰视', phrase: '仰视视角', group: '视角' },
  { label: '鸟瞰', phrase: '鸟瞰视角', group: '视角' },
  { label: '斜角', phrase: '斜角构图', group: '视角' },
  { label: '广角', phrase: '广角镜头', group: '焦段' },
  { label: '标准', phrase: '标准镜头', group: '焦段' },
  { label: '长焦', phrase: '长焦镜头', group: '焦段' },
  { label: '微距', phrase: '微距镜头', group: '焦段' },
  { label: '浅景深', phrase: '浅景深，背景虚化', group: '景深' },
  { label: '深景深', phrase: '深景深，前后景清晰', group: '景深' }
]

/** 面板内滚动条样式是否已注入 */
let panelScrollbarStyleInjected = false

/**
 * 注入面板滚动条样式（全局一次）：细滚动条 + 主题色 thumb。
 * 作用于「文本输入框」「音频音色列表」，以及「预置下拉（运镜/镜头参数，含上下箭头图标按钮）」；
 * 图像/视频节点的参数/模型弹窗保持浏览器原生滚动条。
 */
export function ensurePanelScrollbarStyle(): void {
  if (panelScrollbarStyleInjected) return
  panelScrollbarStyleInjected = true
  const style = document.createElement('style')
  style.textContent = `
.mc-thin-scrollbar,
.mc-node-input-panel .mc-param-voice-list,
.mc-node-input-panel .mc-panel-textarea {
  scrollbar-width: thin;
  scrollbar-color: var(--mc-border, rgba(255, 255, 255, 0.14)) transparent;
}
.mc-thin-scrollbar::-webkit-scrollbar,
.mc-node-input-panel .mc-param-voice-list::-webkit-scrollbar,
.mc-node-input-panel .mc-panel-textarea::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.mc-thin-scrollbar::-webkit-scrollbar-track,
.mc-node-input-panel .mc-param-voice-list::-webkit-scrollbar-track,
.mc-node-input-panel .mc-panel-textarea::-webkit-scrollbar-track {
  background: transparent;
}
.mc-thin-scrollbar::-webkit-scrollbar-thumb,
.mc-node-input-panel .mc-param-voice-list::-webkit-scrollbar-thumb,
.mc-node-input-panel .mc-panel-textarea::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: var(--mc-border, rgba(255, 255, 255, 0.14));
}
.mc-thin-scrollbar::-webkit-scrollbar-thumb:hover,
.mc-node-input-panel .mc-param-voice-list::-webkit-scrollbar-thumb:hover,
.mc-node-input-panel .mc-panel-textarea::-webkit-scrollbar-thumb:hover {
  background: var(--mc-text-secondary, rgba(255, 255, 255, 0.3));
}
.mc-thin-scrollbar::-webkit-scrollbar-corner,
.mc-node-input-panel .mc-param-voice-list::-webkit-scrollbar-corner,
.mc-node-input-panel .mc-panel-textarea::-webkit-scrollbar-corner {
  background: transparent;
}
/* 预置下拉（运镜 / 镜头参数）滚动条：深色细条 + 上下箭头图标按钮 */
@supports (-moz-appearance: none) {
  .mc-node-input-panel .mc-preset-popup {
    scrollbar-width: thin;
    scrollbar-color: var(--mc-border, rgba(255, 255, 255, 0.22)) transparent;
  }
}
.mc-node-input-panel .mc-preset-popup::-webkit-scrollbar {
  width: 12px;
}
.mc-node-input-panel .mc-preset-popup::-webkit-scrollbar-track {
  background: transparent;
}
.mc-node-input-panel .mc-preset-popup::-webkit-scrollbar-thumb {
  border-radius: 999px;
  border: 3px solid transparent;
  background-clip: content-box;
  background-color: var(--mc-border, rgba(255, 255, 255, 0.22));
}
.mc-node-input-panel .mc-preset-popup::-webkit-scrollbar-thumb:hover {
  background-color: var(--mc-text-secondary, rgba(255, 255, 255, 0.38));
}
/* 上下箭头按钮：只保留一对，图标用内联 SVG 三角 */
.mc-node-input-panel .mc-preset-popup::-webkit-scrollbar-button:single-button {
  display: block;
  height: 12px;
  background-color: transparent;
  background-repeat: no-repeat;
  background-position: center;
  background-size: 8px 5px;
}
.mc-node-input-panel .mc-preset-popup::-webkit-scrollbar-button:single-button:hover {
  background-color: rgba(255, 255, 255, 0.1);
  border-radius: 6px;
}
.mc-node-input-panel .mc-preset-popup::-webkit-scrollbar-button:single-button:vertical:decrement {
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='8' height='5' viewBox='0 0 8 5'><path d='M4 0L8 5H0Z' fill='%23a3a3a3'/></svg>");
}
.mc-node-input-panel .mc-preset-popup::-webkit-scrollbar-button:single-button:vertical:increment {
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='8' height='5' viewBox='0 0 8 5'><path d='M4 5L0 0H8Z' fill='%23a3a3a3'/></svg>");
}
.mc-node-input-panel .mc-preset-popup::-webkit-scrollbar-corner {
  background: transparent;
}
`
  document.head.appendChild(style)
}

/** 参考缩略图占位 SVG 图标（24x24，currentColor） */
const IMAGE_ICON_SVG =
  '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="M21 16l-5-5L5 20"/></svg>'
const VIDEO_ICON_SVG =
  '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9 L15 12 L10 15 Z" fill="currentColor" stroke="none"/></svg>'
const AUDIO_ICON_SVG =
  '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V6l10-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/></svg>'
const SCRIPT_ICON_SVG =
  '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15A2.5 2.5 0 0 0 6.5 22H20v-5"/><line x1="8" y1="7" x2="16" y2="7"/><line x1="8" y1="11" x2="13" y2="11"/></svg>'

/** 快捷菜单右侧操作按钮图标（SVG path 片段，由 buildQuickButton 包装为 24x24 视框） */
const UPLOAD_ICON_SVG =
  '<polyline points="16 16 12 12 8 16"/><line x1="12" y1="12" x2="12" y2="21"/><path d="M20.39 18.39A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3"/><polyline points="16 16 12 12 8 16"/>'
const DOWNLOAD_ICON_SVG =
  '<polyline points="8 17 12 21 16 17"/><line x1="12" y1="12" x2="12" y2="21"/><path d="M20.88 18.09A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.29"/>'
const PREVIEW_ICON_SVG =
  '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>'
/** 生成历史按钮图标（时钟：表盘 + 指针） */
const HISTORY_ICON_SVG =
  '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/>'
/** 「展开编辑」按钮图标（对角双箭头，示意放大编辑） */
const EXPAND_ICON_SVG =
  '<polyline points="14 3 21 3 21 10"/><polyline points="10 21 3 21 3 14"/>' +
  '<line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>'
/** 「添加到对话」按钮图标（对话气泡 + 加号） */
const CHAT_ICON_SVG =
  '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>' +
  '<line x1="12" y1="8.5" x2="12" y2="14.5"/><line x1="9" y1="11.5" x2="15" y2="11.5"/>'

/** 快捷菜单右侧操作项 key */
type QuickActionKey = 'upload' | 'history' | 'download' | 'preview' | 'addToConversation'
/** 快捷菜单右侧操作项 */
interface QuickAction {
  key: QuickActionKey
  label: string
  icon: string
}

interface PanelUIEntry {
  nodeId: string
  /** 节点原始数据（读取 width/height/kind） */
  node: CanvasNodeData
  /** 快捷菜单容器 */
  quickContainer: HTMLDivElement
  /** 输入面板容器 */
  inputContainer: HTMLDivElement
  /** 参考缩略图容器（动态渲染接入节点的预览） */
  thumbs: HTMLDivElement
  /** 生成路径提示（"将调用：图生图 · image-to-image"，随参考变化实时刷新） */
  modeHint: HTMLDivElement
  /** 输入框 */
  textarea: HTMLElement
  /** 参数列表容器（比例/分辨率，随模型变化重建） */
  paramsContainer: HTMLDivElement
  /** 当前模型选择状态 */
  modelState: {
    modelId: string
    params: Record<string, string>
    /** 是否用户主动选择过模型（区别于默认值，配置变更重建面板时据此决定是否保留选择） */
    userSelected: boolean
  }
  /** 当模型配置变化时，刷新面板模型/参数显示 */
  refreshModelUI: () => void
  /** 挂载时模型配置版本号（configVersion），show 时检测变更以重建面板 */
  configVersion: number
  /** 当前是否可见 */
  visible: boolean
  /** 调用中切换回调（生成期间禁用提交按钮，防止重复提交） */
  setSubmitting: (on: boolean) => void
  /** 是否已从 node.props.prompt 恢复过命令（仅挂载后的首次展示恢复一次） */
  promptRestored: boolean
}

export class PanelUI {
  private operations: CanvasOperations
  /** 获取某节点的参考节点（接入到该节点的源节点列表），由 manager 注入 */
  private getReferenceNodes?: (nodeId: string) => CanvasNodeData[]
  /** 获取画布内全部节点（@ 引用「画布内节点」分组候选），由 manager 注入 */
  private getCanvasNodes?: () => CanvasNodeData[]
  private entries = new Map<string, PanelUIEntry>()
  /** 生成中的节点 id 集合（用于挂载/重建后同步禁用提交按钮） */
  private generatingIds = new Set<string>()
  /** 当前显示的节点 id（单选时为该节点，否则 null） */
  private activeNodeId: string | null = null
  /** 视口变化/拖拽时的批量刷新 RAF */
  private viewportRaf: number | null = null
  /** 音色试听音频元素 */
  private previewAudio: HTMLAudioElement | null = null
  /** 当前正在试听的音色值 */
  private previewVoiceValue: string | null = null
  /** 更新节点数据回调（由 manager 注入，对应 manager.updateNode） */
  private onUpdateNode: (id: string, patch: Partial<CanvasNodeData>) => void
  /** 获取某节点最新数据回调（由 manager 注入，用于属性面板读取实时节点状态） */
  private getNode?: (id: string) => CanvasNodeData | undefined
  /** 静默同步节点扩展属性回调（模型/参数状态持久化：写入 node.props，不重建画布、不记录历史） */
  private onSyncProps: (id: string, props: Record<string, unknown>) => void
  /** 外部上传回调（对应 CanvasModelApi.uploadFile → adapter.uploadFile）；未配置/返回 null 时媒体上传回退本地 */
  private uploadFile?: (file: File, kind: NodeKind) => Promise<string | null>
  /** 输入面板"调用"回调（由 manager 注入，内部按节点类型调模型 API 并写回结果） */
  private onInvokeModel?: (nodeId: string, prompt: string) => Promise<void>
  /** 生成路径提示回调（由 manager 注入：返回当前会命中的模式文案，如"图生图 · image-to-image"） */
  private getGenModeHint?: (nodeId: string) => string
  /** 视频节点控制类型回调（由 manager 注入：返回当前生效值 文生视频/首尾帧/参考生视频） */
  private getVideoControlType?: (nodeId: string) => VideoControlType
  /** 视频节点"控制类型"按钮刷新回调（连线变化时由 refreshReferences 触发，按节点 id 索引） */
  private controlTypeRefreshers = new Map<string, () => void>()
  /** 断开参考连接回调（由 manager 注入：删除当前节点与参考节点之间的连线） */
  private onRemoveReference?: (nodeId: string, refNodeId: string) => void
  /** 标记模式连线回调（由 manager 注入：将候选源节点连向当前节点） */
  private onConnect?: (fromId: string, toId: string) => { allowed: boolean }
  /** 连线约束预检（由 manager 注入：只读校验，不产生连线；@ 引用候选据此过滤） */
  private canConnectNodes?: (fromId: string, toId: string) => boolean
  /** 打开生成历史面板回调（由 manager 注入：快捷菜单"历史"按钮点击时触发） */
  private onOpenGenHistory?: (nodeId: string) => void
  /** 打开全屏预览回调（由 manager 注入：用于暂停画布内正在播放的媒体，避免双视频同时解码互相抢 GPU） */
  private onPreviewOpen?: () => void
  /** 资产节点（角色/场景/道具）快捷菜单「上传」：由宿主追加视图并绑定上传适配器 */
  private onAssetUpload?: (nodeId: string) => void
  /** 快捷菜单「添加到对话」点击回调（由 manager 注入） */
  private onAddToConversation?: (nodeId: string) => void
  /** 快捷菜单是否展示「添加到对话」（默认关闭，由宿主按配置开启） */
  private addToConversationEnabled = false
  /** 全屏预览弹窗 overlay */
  private previewOverlay: HTMLDivElement | null = null
  /** 全屏预览中的视频元素（关闭时释放） */
  private previewVideo: HTMLVideoElement | null = null
  /** 全屏预览的 Esc 关闭事件处理 */
  private previewKeyHandler: ((e: KeyboardEvent) => void) | null = null
  /** 标记模式状态：当前被标记（禁用）节点 + 点击选中的候选源节点 */
  private markMode: { nodeId: string; candidates: Set<string> } | null = null
  /** 标记模式顶部浮动提示框（操作说明 + 完成按钮） */
  private markHint: HTMLDivElement | null = null
  /** 标记模式的 Esc 关闭事件处理 */
  private markKeyHandler: ((e: KeyboardEvent) => void) | null = null
  /** 提示词编辑弹窗遮罩 */
  private promptOverlay: HTMLDivElement | null = null
  /** 提示词编辑弹窗当前对应的节点 id（关闭时把属性面板容器放回原位） */
  private promptEditNodeId: string | null = null
  /** 提示词编辑弹窗的 Esc 关闭事件处理 */
  private promptKeyHandler: ((e: KeyboardEvent) => void) | null = null
  /** 弹窗内临时绑定的运行按钮及其关闭监听（运行后自动关闭弹窗） */
  private promptSubmitEl: HTMLButtonElement | null = null
  private promptSubmitHandler: ((e: Event) => void) | null = null
  /** 提示词 @ 引用插件（输入框 @ 绑定素材库；弹窗内复用同一实例） */
  private mention = new PromptMention()

  constructor(config: {
    operations: CanvasOperations
    getReferences: (nodeId: string) => CanvasNodeData[]
    onUpdateNode: PanelUI['onUpdateNode']
    onSyncProps: PanelUI['onSyncProps']
    getNode?: (id: string) => CanvasNodeData | undefined
    getCanvasNodes?: () => CanvasNodeData[]
    uploadFile?: (file: File, kind: NodeKind) => Promise<string | null>
    onInvokeModel?: (nodeId: string, prompt: string) => Promise<void>
    getGenModeHint?: (nodeId: string) => string
    getVideoControlType?: (nodeId: string) => VideoControlType
    onRemoveReference?: (nodeId: string, refNodeId: string) => void
    onConnect?: (fromId: string, toId: string) => { allowed: boolean }
    canConnectNodes?: (fromId: string, toId: string) => boolean
    onOpenGenHistory?: (nodeId: string) => void
    onPreviewOpen?: () => void
    /** 资产节点快捷菜单「上传」交给宿主处理（追加为新视图，走宿主的图片上传适配器） */
    onAssetUpload?: (nodeId: string) => void
    /** 快捷菜单「添加到对话」点击回调 */
    onAddToConversation?: (nodeId: string) => void
  }) {
    this.operations = config.operations
    this.getReferenceNodes = config.getReferences
    this.onUpdateNode = config.onUpdateNode
    this.getNode = config.getNode
    this.getCanvasNodes = config.getCanvasNodes
    this.onSyncProps = config.onSyncProps
    this.uploadFile = config.uploadFile
    this.onInvokeModel = config.onInvokeModel
    this.getGenModeHint = config.getGenModeHint
    this.getVideoControlType = config.getVideoControlType
    this.onRemoveReference = config.onRemoveReference
    this.onConnect = config.onConnect
    this.canConnectNodes = config.canConnectNodes
    this.onOpenGenHistory = config.onOpenGenHistory
    this.onPreviewOpen = config.onPreviewOpen
    this.onAssetUpload = config.onAssetUpload
    this.onAddToConversation = config.onAddToConversation
    // 点击面板外部时关闭模型/参数弹窗
    document.addEventListener('pointerdown', e => {
      if (!this.activeNodeId) return
      const entry = this.entries.get(this.activeNodeId)
      if (!entry) return
      if (entry.inputContainer.contains(e.target as Node)) return
      this.closePopups(entry)
    })
  }

  /** 读取某节点当前选择的模型 id（供连接约束等业务逻辑使用） */
  getModelId(nodeId: string): string | undefined {
    return this.entries.get(nodeId)?.modelState.modelId
  }

  /**
   * 设置快捷菜单是否展示「添加到对话」（默认关闭）。
   * 开启后重建已挂载节点的快捷菜单容器，立即生效（无需重新选中节点）。
   */
  setAddToConversationEnabled(enabled: boolean): void {
    if (this.addToConversationEnabled === enabled) return
    this.addToConversationEnabled = enabled
    this.entries.forEach(entry => {
      const next = this.buildQuickContainer(entry.node)
      next.style.display = entry.quickContainer.style.display
      entry.quickContainer.replaceWith(next)
      entry.quickContainer = next
    })
    if (this.activeNodeId) this.updatePosition(this.activeNodeId)
  }

  /**
   * 设置节点"生成中"状态：生成期间禁用面板提交按钮（防止重复提交），
   * 面板未打开/未挂载时记录状态，挂载后自动应用。生成动效在节点卡片上，由 manager 控制。
   */
  setGenerating(nodeId: string, generating: boolean): void {
    if (generating) {
      this.generatingIds.add(nodeId)
    } else {
      this.generatingIds.delete(nodeId)
    }
    const entry = this.entries.get(nodeId)
    if (entry) entry.setSubmitting(generating)
  }

  /** 关闭指定节点的模型与参数弹窗，并停止音色试听 */
  private closePopups(entry: PanelUIEntry): void {
    const modelPopup = entry.inputContainer.querySelector('.mc-model-popup') as HTMLElement | null
    if (modelPopup) modelPopup.style.display = 'none'
    entry.inputContainer.querySelectorAll('.mc-param-popup').forEach(el => {
      ;(el as HTMLElement).style.display = 'none'
    })
    this.stopVoicePreview()
  }

  /**
   * 为节点挂载 HTML 面板容器。
   * 在 onNodeRendered 回调中调用；同一节点不会重复创建。
   */
  mount(node: CanvasNodeData): void {
    if (this.entries.has(node.id)) return

    const quickContainer = this.buildQuickContainer(node)
    // 分组/开始/故事板/脚本/视频融合：无模型生成能力，不构建属性输入面板与快捷菜单（选中时不展示）
    const isPlainContainer =
      node.kind === 'group' ||
      node.kind === 'start' ||
      node.kind === 'storyboard' ||
      node.kind === 'script' ||
      node.kind === 'videofusion'
    const built = isPlainContainer ? null : this.buildInputContainer(node)
    const inputContainer = built ? built.inputContainer : document.createElement('div')
    document.body.appendChild(quickContainer)
    document.body.appendChild(inputContainer)

    this.entries.set(node.id, {
      nodeId: node.id,
      node,
      quickContainer,
      inputContainer,
      thumbs: built ? built.thumbs : document.createElement('div'),
      modeHint: built ? built.modeHint : document.createElement('div'),
      textarea: built ? built.textarea : document.createElement('div'),
      paramsContainer: built ? built.paramsContainer : document.createElement('div'),
      modelState: built ? built.modelState : { modelId: '', params: {}, userSelected: false },
      refreshModelUI: built ? built.refreshModelUI : () => {},
      setSubmitting: built ? built.setSubmitting : () => {},
      configVersion: getModelConfigVersion(),
      visible: false,
      promptRestored: false
    })

    if (built) {
      built.refreshModelUI()
      // 生成中的节点：挂载后同步禁用提交按钮
      if (this.generatingIds.has(node.id)) built.setSubmitting(true)
    }
  }

  /** Agent 参数控制后刷新面板模型/参数显示（更新缓存 modelState 并重建模型 UI） */
  applyModelState(nodeId: string, modelId: string, params: Record<string, string>): void {
    const entry = this.entries.get(nodeId)
    if (!entry) return
    entry.modelState.modelId = modelId
    entry.modelState.params = { ...params }
    entry.modelState.userSelected = true
    entry.refreshModelUI()
    this.updatePosition(nodeId)
  }

  /** 卸载节点的 HTML 面板（节点移除时调用） */
  unmount(nodeId: string): void {
    const entry = this.entries.get(nodeId)
    if (!entry) return
    // 节点被移除时先关掉提示词编辑弹窗，避免遮罩残留 / 容器被一起删掉
    if (this.promptEditNodeId === nodeId) this.closePromptEditor()
    entry.quickContainer.remove()
    entry.inputContainer.remove()
    this.entries.delete(nodeId)
    this.controlTypeRefreshers.delete(nodeId)
    if (this.activeNodeId === nodeId) {
      this.activeNodeId = null
    }
  }

  /**
   * 显示指定节点的面板。
   * 单选时调用，多选/无选中时调用 hideAll。
   */
  show(nodeId: string): void {
    this.hideAll()
    let entry = this.entries.get(nodeId)
    if (!entry) return
    // 分组/开始/故事板/脚本/视频融合：容器/流程标记/复合节点，不展示快捷菜单与属性面板（保持选中态即可）
    if (
      entry.node.kind === 'group' ||
      entry.node.kind === 'start' ||
      entry.node.kind === 'storyboard' ||
      entry.node.kind === 'script' ||
      entry.node.kind === 'videofusion'
    ) {
      this.activeNodeId = nodeId
      entry.visible = true
      return
    }
    // 模型配置变更（宿主注册/覆盖/重置模型）后自动重建面板，保证展示最新配置
    if (getModelConfigVersion() !== entry.configVersion) {
      // 仅保留用户主动选择过、且仍存在于新配置中的模型；默认值/被移除的模型回落新默认
      const prevModelId = entry.modelState.modelId
      const keepSelection =
        entry.modelState.userSelected &&
        !!prevModelId &&
        getModelKindConfig(resolveModelKind(entry.node.kind)).models.some(m => m.id === prevModelId)
      const node = entry.node
      this.unmount(nodeId)
      this.mount(node)
      entry = this.entries.get(nodeId)
      if (!entry) return
      if (keepSelection) {
        entry.modelState.modelId = prevModelId
        entry.modelState.userSelected = true
      }
    }
    this.activeNodeId = nodeId
    entry.refreshModelUI()
    entry.visible = true
    // Skill / 视频编辑节点：不展示顶部快捷菜单，仅保留属性面板（资产节点保留上传/下载/预览菜单）
    entry.quickContainer.style.display =
      entry.node.kind === 'skill' || entry.node.kind === 'videoedit' || entry.node.kind === 'model3d'
        ? 'none'
        : 'block'
    // 3D 模型节点没有生成参数/提示词面板，不展示底部输入面板
    entry.inputContainer.style.display = entry.node.kind === 'model3d' ? 'none' : 'block'
    // 绑定当前输入框的 @ 引用插件（候选数据来自当前节点参考列表 + 画布内其它节点）
    this.syncMentionSources(this.mention, nodeId)
    this.mention.attach(entry.textarea)
    // 挂载后的首次展示：从 node.props.prompt 恢复上次保存的命令（含用户指令与 @ 引用），
    // 会话内已编辑过的输入框内容保留（promptRestored 只恢复一次）
    // Skill 节点：只读框展示 Skill 描述，不恢复命令内容
    if (!entry.promptRestored && entry.node.kind !== 'skill') {
      entry.promptRestored = true
      const savedPrompt = entry.node.props?.prompt as string | undefined
      if (savedPrompt && !(entry.textarea.textContent ?? '').trim()) {
        this.mention.setText(String(savedPrompt))
      }
    }
    this.renderReferences(nodeId)
    this.updatePosition(nodeId)
  }

  /**
   * 刷新参考预览（连线变化时由 manager 调用）。
   * 传 nodeId 时刷新指定节点（例如连线目标节点，此时活动节点往往是拖线源节点）；
   * 不传时刷新当前活动节点。面板未构建时直接跳过——下次 show() 会按最新状态渲染。
   */
  refreshReferences(nodeId?: string): void {
    const target = nodeId ?? this.activeNodeId
    if (!target) return
    // @ 引用候选只跟随活动节点的输入框，非活动节点不重绑
    if (target === this.activeNodeId) {
      this.syncMentionSources(this.mention, target)
    }
    this.renderReferences(target)
  }

  /** 收集当前节点的参考节点列表，作为 @ 引用候选的数据源 */
  private collectRefs(nodeId: string): MentionRefNode[] {
    if (!this.getReferenceNodes) return []
    return this.getReferenceNodes(nodeId).map(node => ({
      id: node.id,
      kind: node.kind,
      name: node.name,
      desc: node.kind === 'text' ? ((node.props?.textContent as string) ?? '') : undefined,
      // 视频节点优先用封面（cover）作为候选缩略图，其次视频地址；图像用原图
      mediaUrl:
        node.kind === 'video'
          ? (node.cover as string | undefined) || node.mediaUrl || undefined
          : node.mediaUrl || undefined
    }))
  }

  /**
   * 同步 @ 引用候选（参考节点 + 画布内未接入节点），并绑定「选中画布内节点 → 自动连线转为参考」回调。
   * 面板输入框与提示词编辑弹窗各用一个 PromptMention 实例，均走此入口。
   */
  private syncMentionSources(mention: PromptMention, nodeId: string): void {
    const refs = this.collectRefs(nodeId)
    mention.setRefs(refs)
    mention.setCanvasNodes(this.collectCanvasCandidates(nodeId, refs))
    mention.onPickCanvasNode = canvasNodeId => {
      if (!this.onConnect) return false
      // 方向：候选节点 → 当前节点（参考 = 接入到当前节点的连线），与手动拖线规则一致
      return this.onConnect(canvasNodeId, nodeId).allowed
    }
  }

  /**
   * 画布内节点候选：排除当前节点与已接入的参考节点，仅保留可作参考的类型（文本/图像/音频/视频），
   * 并通过连线约束预检过滤掉「连不上」的节点（如 video → text、audio → image 等被规则禁止的方向），
   * 保证下拉里出现的候选都能直接连接成功（与生成/手动拖线用的是同一套 validateConnection）。
   * 视频节点缩略图只取封面，避免把视频地址当图片加载导致内存溢出。
   */
  private collectCanvasCandidates(nodeId: string, refs: MentionRefNode[]): MentionRefNode[] {
    if (!this.getCanvasNodes) return []
    const exclude = new Set<string>([nodeId, ...refs.map(r => r.id)])
    return this.getCanvasNodes()
      .filter(n => {
        if (exclude.has(n.id) || !REFERENCE_KINDS.has(n.kind)) return false
        // 约束预检：候选 → 当前节点（与选中后实际连线方向一致）
        return this.canConnectNodes?.(n.id, nodeId) ?? true
      })
      .map(n => ({
        id: n.id,
        kind: n.kind,
        name: n.name,
        desc: n.kind === 'text' ? ((n.props?.textContent as string) ?? '') : '',
        mediaUrl:
          n.kind === 'image'
            ? (n.cover as string | undefined) || n.mediaUrl || undefined
            : (n.cover as string | undefined) || undefined
      }))
  }

  /** 隐藏所有面板 */
  hideAll(): void {
    // 面板隐藏时提示词编辑弹窗一并关闭（避免遮罩残留挡住画布）
    this.closePromptEditor()
    this.activeNodeId = null
    // 解绑 @ 引用插件（输入框隐藏后不再响应）
    this.mention.detach()
    this.entries.forEach(entry => {
      entry.visible = false
      entry.quickContainer.style.display = 'none'
      entry.inputContainer.style.display = 'none'
    })
    this.stopVoicePreview()
  }

  /**
   * 更新指定节点面板容器的屏幕位置。
   * 在视口变化（缩放/平移）和节点拖拽时调用。
   *
   * 定位规则：
   *  - 容器尺寸固定（按节点原始宽高的倍数），不随画布缩放变化；
   *  - 容器水平居中于卡片当前屏幕位置；
   *  - 垂直方向分别浮于卡片上方/下方，留固定间隙。
   */
  updatePosition(nodeId: string): void {
    const entry = this.entries.get(nodeId)
    if (!entry || !entry.visible) return
    // 提示词编辑弹窗打开时，属性面板容器已搬入弹窗内（相对定位），不参与画布视口定位
    if (this.promptEditNodeId === nodeId) return

    const group = this.operations.getNode(nodeId)
    if (!group) return

    const pos = this.getCardScreenPosition(group)
    if (!pos) return

    const leafer = this.operations.getLeafer?.()
    const scale = typeof leafer?.scale === 'number' ? leafer.scale : 1
    const { x: cardX, y: cardY } = pos
    const cardScreenW = entry.node.width * scale
    const cardScreenH = entry.node.height * scale

    // 资产节点（角色/场景/道具）工具+操作较少：快捷菜单按内容宽度自适应，避免出现超长空条；
    // 其它节点在开启「添加到对话」后操作项变多，宽度取内容宽度与默认宽度的较大值，避免按钮被裁切
    const quickToolCount = getNodeTools(entry.node.kind).length
    const quickActionCount = this.getQuickActions(entry.node.kind).length
    const contentW =
      16 +
      quickToolCount * (QUICK_BTN_WIDTH + 4) +
      (quickActionCount > 0 ? 17 : 0) +
      quickActionCount * (QUICK_ACTION_BTN_WIDTH + 4)
    const quickW =
      isAssetKind(entry.node.kind) && quickActionCount > 0
        ? contentW
        : Math.max(UNIFIED_CARD_SIZE.width * QUICK_WIDTH_RATIO, contentW)
    const quickH = QUICK_HEIGHT
    const titleTopScreen = cardY + TITLE_OFFSET_Y * scale
    const quickPos = this.clampToViewport(cardX - (quickW - cardScreenW) / 2, titleTopScreen - quickH - QUICK_GAP, quickW, quickH)
    entry.quickContainer.style.left = `${quickPos.left}px`
    entry.quickContainer.style.top = `${quickPos.top}px`
    entry.quickContainer.style.width = `${quickPos.width}px`
    entry.quickContainer.style.height = `${quickH}px`

    // 输入面板：宽度固定为默认卡片宽度的 1.5 倍（不随节点实际尺寸变化），高度由内容撑开，居中浮于卡片下方
    const inputW = UNIFIED_CARD_SIZE.width * INPUT_WIDTH_RATIO
    const inputPos = this.clampToViewport(
      cardX - (inputW - cardScreenW) / 2,
      cardY + cardScreenH + INPUT_GAP,
      inputW
    )
    entry.inputContainer.style.left = `${inputPos.left}px`
    entry.inputContainer.style.top = `${inputPos.top}px`
    entry.inputContainer.style.width = `${inputPos.width}px`
    entry.inputContainer.style.height = 'auto'
  }

  /**
   * 面板视口钳制：小屏（手机/窄窗）下把浮层收窄并限制在视口内，避免溢出被裁切。
   * 仅约束水平位置/宽度与最小可见偏移，不改变既定定位思路；宽视口下钳制为无操作。
   */
  private clampToViewport(
    x: number,
    y: number,
    width: number,
    height?: number
  ): { left: number; top: number; width: number } {
    const vw = window.innerWidth
    const vh = window.innerHeight
    const pad = 8
    const effW = Math.min(width, vw - pad * 2)
    if (vw - pad * 2 <= 0) return { left: x, top: y, width }
    const left = Math.max(pad, Math.min(x, vw - pad - effW))
    let top = Math.max(pad, y)
    if (height != null && height > 0) {
      top = Math.min(top, vh - pad - height)
      top = Math.max(pad, top)
    }
    return { left, top, width: effW }
  }

  /** 批量刷新所有可见面板位置（视口变化时调用） */
  updateAllPositions(): void {
    if (this.viewportRaf !== null) return
    this.viewportRaf = requestAnimationFrame(() => {
      this.viewportRaf = null
      if (this.activeNodeId) {
        this.updatePosition(this.activeNodeId)
      }
    })
  }

  /** 销毁所有 HTML 面板 */
  destroy(): void {
    if (this.viewportRaf !== null) {
      cancelAnimationFrame(this.viewportRaf)
      this.viewportRaf = null
    }
    // 标记模式清理：不触发连线（销毁场景无需连接）；先取 nodeId 再置空，
    // 以便清掉当前节点的"标记禁用"遮罩并恢复节点拖拽（否则 HMR/宿主重建
    // 面板后遮罩残留，节点保持变暗且不可拖拽）
    const markNodeId = this.markMode?.nodeId ?? null
    this.markMode = null
    if (this.markHint) {
      this.markHint.remove()
      this.markHint = null
    }
    if (this.markKeyHandler) {
      document.removeEventListener('keydown', this.markKeyHandler)
      this.markKeyHandler = null
    }
    this.operations.clearMarkCandidates()
    if (markNodeId) {
      this.operations.setMarkShade(markNodeId, false)
      this.operations.setNodesDraggable(true)
    }
    this.closePromptEditor()
    this.mention.destroy()
    this.stopVoicePreview()
    this.closePreview()
    this.entries.forEach(entry => {
      entry.quickContainer.remove()
      entry.inputContainer.remove()
    })
    this.entries.clear()
    this.activeNodeId = null
  }

  // -------------------- 容器构建 --------------------

  /** 构建快捷菜单 HTML 容器 */
  private buildQuickContainer(node: CanvasNodeData): HTMLDivElement {
    const container = document.createElement('div')
    container.className = 'mc-node-quick-panel'
    container.style.position = 'fixed'
    container.style.zIndex = String(CANVAS_Z_INDEX.NODE_QUICK_MENU)
    container.style.display = 'none'
    container.style.boxSizing = 'border-box'
    container.style.borderRadius = '8px'
    container.style.border = '1px solid var(--mc-card-stroke-active, #5b8ff9)'
    container.style.background = 'var(--mc-card-bg, #262626)'
    container.style.padding = '4px 8px'
    container.style.overflow = 'hidden'
    container.style.pointerEvents = 'auto'

    // 阻止事件冒泡到画布
    container.addEventListener('pointerdown', e => e.stopPropagation())
    container.addEventListener('wheel', e => e.stopPropagation())

    const inner = document.createElement('div')
    inner.style.display = 'flex'
    inner.style.alignItems = 'center'
    inner.style.height = '100%'
    inner.style.width = '100%'

    // ---- 左侧：节点专属工具（统一固定宽度，未占满时留白，不拉伸）----
    const leftSection = document.createElement('div')
    leftSection.style.display = 'flex'
    leftSection.style.alignItems = 'center'
    leftSection.style.flex = '1'
    leftSection.style.gap = '4px'
    leftSection.style.height = '100%'
    leftSection.style.minWidth = '0'
    const tools = getNodeTools(node.kind)
    tools.forEach(tool => {
      const btn = this.buildQuickButton(tool.label, tool.icon)
      btn.style.width = QUICK_BTN_WIDTH + 'px'
      btn.style.flexShrink = '0'
      btn.addEventListener('click', () => {
        tool.run?.({ nodeId: node.id })
      })
      leftSection.appendChild(btn)
    })
    inner.appendChild(leftSection)

    // ---- 右侧：历史 / 上传 / 下载 / 预览（音频无预览；分组无右侧操作）----
    const actions = this.getQuickActions(node.kind)
    if (actions.length > 0) {
      // 垂直分割线
      const divider = document.createElement('div')
      divider.style.width = '1px'
      divider.style.height = '60%'
      divider.style.background = 'var(--mc-card-stroke, #3a3a3a)'
      divider.style.margin = '0 8px'
      divider.style.flexShrink = '0'
      inner.appendChild(divider)

      const rightSection = document.createElement('div')
      rightSection.style.display = 'flex'
      rightSection.style.alignItems = 'center'
      rightSection.style.gap = '4px'
      rightSection.style.height = '100%'
      rightSection.style.flexShrink = '0'
      actions.forEach(action => {
        const btn = this.buildQuickButton(action.label, action.icon, !this.canQuickAction(action.key, node))
        btn.style.width = QUICK_ACTION_BTN_WIDTH + 'px'
        btn.style.flexShrink = '0'
        btn.addEventListener('click', () => this.handleQuickAction(action.key, node))
        rightSection.appendChild(btn)
      })
      inner.appendChild(rightSection)
    }

    container.appendChild(inner)
    return container
  }

  /** 构建快捷菜单按钮（统一样式：透明底、hover 高亮；icon 前置 + 文字） */
  private buildQuickButton(label: string, icon?: string, disabled = false): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.style.height = '100%'
    btn.style.border = 'none'
    btn.style.borderRadius = '4px'
    btn.style.background = 'transparent'
    btn.style.color = 'var(--mc-text-primary, #e5e7eb)'
    btn.style.fontSize = '12px'
    btn.style.cursor = 'pointer'
    btn.style.whiteSpace = 'nowrap'
    btn.style.display = 'flex'
    btn.style.alignItems = 'center'
    btn.style.justifyContent = 'center'
    btn.style.gap = '4px'
    if (icon) {
      const iconEl = document.createElement('span')
      iconEl.style.display = 'inline-flex'
      iconEl.style.flexShrink = '0'
      iconEl.style.color = 'inherit'
      iconEl.innerHTML =
        `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icon}</svg>`
      btn.appendChild(iconEl)
    }
    const text = document.createElement('span')
    text.textContent = label
    text.style.overflow = 'hidden'
    text.style.textOverflow = 'ellipsis'
    btn.appendChild(text)
    if (disabled) {
      btn.disabled = true
      btn.style.opacity = '0.4'
      btn.style.cursor = 'not-allowed'
    }
    btn.addEventListener('mouseenter', () => {
      if (!btn.disabled) btn.style.background = 'rgba(133, 206, 97, 0.15)'
    })
    btn.addEventListener('mouseleave', () => {
      btn.style.background = 'transparent'
    })
    return btn
  }

  /**
   * 右侧操作按钮：历史 / 上传 / 下载 / 预览 / 添加到对话（均带图标）。
   * 音频无预览功能；分组节点不提供右侧操作。
   * 「添加到对话」默认关闭，由宿主按配置开启后追加到末尾。
   */
  private getQuickActions(kind: NodeKind): QuickAction[] {
    const chatAction: QuickAction = { key: 'addToConversation', label: '添加到对话', icon: CHAT_ICON_SVG }
    // 资产节点（角色/场景/道具）：上传（追加视图）/ 下载 / 预览（放大当前选中视图）
    if (isAssetKind(kind)) {
      const actions: QuickAction[] = [
        { key: 'upload', label: '上传', icon: UPLOAD_ICON_SVG },
        { key: 'download', label: '下载', icon: DOWNLOAD_ICON_SVG },
        { key: 'preview', label: '预览', icon: PREVIEW_ICON_SVG }
      ]
      if (this.addToConversationEnabled) actions.push(chatAction)
      return actions
    }
    // 分组 / 开始 / Skill / 故事板 / 视频编辑 / 3D 模型不提供上传/下载/预览操作
    // （3D 模型的上传/更换走卡片右上角按钮）
    if (
      kind === 'group' ||
      kind === 'start' ||
      kind === 'skill' ||
      kind === 'storyboard' ||
      kind === 'videoedit' ||
      kind === 'model3d'
    )
      return []
    const base: QuickAction[] = [
      // 生成历史入口放在「上传」左侧：比点击节点叠层边缘更直观，不会误触画布空白
      { key: 'history', label: '历史', icon: HISTORY_ICON_SVG },
      { key: 'upload', label: '上传', icon: UPLOAD_ICON_SVG },
      { key: 'download', label: '下载', icon: DOWNLOAD_ICON_SVG }
    ]
    if (kind !== 'audio') base.push({ key: 'preview', label: '预览', icon: PREVIEW_ICON_SVG })
    if (this.addToConversationEnabled) base.push(chatAction)
    return base
  }

  /**
   * 导出指定节点的媒体内容（供视频融合节点等"无浮层快捷菜单"的节点调用）。
   * 无媒体内容时给出提示，不静默无响应。
   */
  public downloadNode(nodeId: string): void {
    const node = this.getNode?.(nodeId)
    if (!node) return
    if (!node.mediaUrl && node.kind !== 'text') {
      ElMessage.info('暂无可导出的内容')
      return
    }
    void this.handleDownload(node)
  }

  /** 当前操作是否可用（无可下载/预览内容、无生成历史时禁用） */
  private canQuickAction(key: QuickActionKey, node: CanvasNodeData): boolean {
    if (key === 'upload') return true
    if (key === 'addToConversation') return true
    // 资产节点：下载/预览作用于当前选中的视图（未选中回落封面）
    if (isAssetKind(node.kind)) {
      if (key === 'history') return false
      return !!getAssetActiveVariant(node)?.url
    }
    if (key === 'history') {
      // 无历史条目时置灰（按钮常显保持入口直观，点击不可用）
      return ((node.props?.genHistory as unknown[] | undefined)?.length ?? 0) > 0
    }
    if (node.mediaUrl) return true
    if (node.kind === 'text') {
      const entry = this.entries.get(node.id)
      const content = (node.props?.textContent as string) || entry?.textarea.textContent || ''
      return content.trim().length > 0
    }
    return false
  }

  /** 分发右侧操作 */
  private handleQuickAction(key: QuickActionKey, node: CanvasNodeData): void {
    // 添加到对话：交给 manager 组装节点/选中集合并回调宿主
    if (key === 'addToConversation') {
      this.onAddToConversation?.(node.id)
      return
    }
    // 资产节点：上传交给宿主追加视图；下载/预览作用于当前选中的视图
    if (isAssetKind(node.kind)) {
      const src = getAssetActiveVariant(node)?.url
      if (key === 'upload') {
        this.onAssetUpload?.(node.id)
      } else if (!src) {
        ElMessage.info('请先添加或选中一张视图')
      } else if (key === 'download') {
        void this.handleDownload({ ...node, kind: 'image', mediaUrl: src } as CanvasNodeData)
      } else if (key === 'preview') {
        this.openPreview({ ...node, kind: 'image', mediaUrl: src } as CanvasNodeData)
      }
      return
    }
    if (key === 'upload') this.handleUpload(node)
    else if (key === 'history') this.onOpenGenHistory?.(node.id)
    else if (key === 'download') void this.handleDownload(node)
    else if (key === 'preview') this.openPreview(node)
  }

  /** 上传：弹出文件选择器；媒体节点优先走外部上传（返回 URL 写 mediaUrl），未接入/返回 null/失败时回退本地 */
  private handleUpload(node: CanvasNodeData): void {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = this.uploadAccept(node.kind)
    input.style.display = 'none'
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      input.remove()
      if (!file) return
      const size = { width: node.width ?? 480, height: node.height ?? 300 }
      const showLoading = () =>
        this.operations.setNodeGeneratingState(node.id, 'loading', undefined, size)
      const showError = (msg: string) => {
        this.operations.setNodeGeneratingState(node.id, 'error', msg, size)
        ElMessage.error(msg)
      }
      if (node.kind === 'text') {
        // 文本节点：先进入加载态，解析文档内容后回调写入 props.textContent（支持 .txt/.md/.html/.json/.docx/代码等）
        showLoading()
        parseDocumentFile(file)
          .then(content => {
            this.onUpdateNode(node.id, { props: { ...(node.props || {}), textContent: content } })
            ElMessage.success(`已解析 ${file.name}`)
          })
          .catch(err => {
            showError((err as Error).message || '文档解析失败')
          })
        return
      }
      // 媒体节点：先进入加载态，优先外部上传（adapter.uploadFile），回调写回 mediaUrl
      if (this.uploadFile) {
        showLoading()
        this.uploadFile(file, node.kind)
          .then(url => {
            if (url) {
              this.onUpdateNode(node.id, { mediaUrl: url })
              ElMessage.success('上传成功')
              return
            }
            // adapter 返回 null（如宿主对音频未接外部上传）→ 回退本地（写入后重建节点自动清除遮罩）
            this.readAsDataURL(node, file)
          })
          .catch(err => {
            showError((err as Error).message || '上传失败')
          })
        return
      }
      this.readAsDataURL(node, file)
    })
    document.body.appendChild(input)
    input.click()
  }

  /** 媒体节点本地回退：读为 dataURL 写入 mediaUrl（可持久化到 localStorage） */
  private readAsDataURL(node: CanvasNodeData, file: File): void {
    const reader = new FileReader()
    reader.onload = () => {
      this.onUpdateNode(node.id, { mediaUrl: reader.result as string })
    }
    reader.readAsDataURL(file)
  }

  /** 文件选择器 accept 值（只保留主流格式） */
  private uploadAccept(kind: NodeKind): string {
    switch (kind) {
      case 'image': return '.jpg,.jpeg,.png,.bmp,.gif,.webp,.svg'
      case 'video': return '.mp4,.mov,.webm'
      case 'audio': return '.mp3,.wav,.m4a,.aac,.flac'
      case 'text': return '.txt,.md,.markdown,.docx'
      default: return ''
    }
  }

  /** 构建输入面板顶部快捷功能按钮 */
  private buildActionButton(text: string): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = text
    btn.style.height = `${ROW1_H}px`
    btn.style.padding = '0 12px'
    btn.style.border = 'none'
    btn.style.borderRadius = '6px'
    btn.style.background = 'rgba(255,255,255,0.06)'
    btn.style.color = 'var(--mc-text-primary, #e5e7eb)'
    btn.style.fontSize = '12px'
    btn.style.cursor = 'pointer'
    return btn
  }

  /* -------------------- 标记模式（禁用当前节点 + 全画布连线选择） -------------------- */

  /** 切换"标记"按钮高亮态 */
  private setMarkBtnState(btn: HTMLButtonElement, active: boolean): void {
    btn.style.background = active ? 'var(--mc-card-stroke-active, #5b8ff9)' : 'rgba(255,255,255,0.06)'
    btn.style.color = active ? '#fff' : 'var(--mc-text-primary, #e5e7eb)'
  }

  /** 点击"标记"按钮：进入/退出标记模式 */
  private toggleMark(nodeId: string, btn: HTMLButtonElement): void {
    if (this.markMode?.nodeId === nodeId) {
      this.exitMarkMode()
      this.setMarkBtnState(btn, false)
    } else {
      this.enterMarkMode(nodeId)
      this.setMarkBtnState(btn, true)
    }
  }

  /** 进入标记模式：禁用当前节点 + 收集候选源节点（无全画布遮罩，画布可继续缩放/平移） */
  private enterMarkMode(nodeId: string): void {
    if (this.markMode) this.exitMarkMode()
    const node = this.entries.get(nodeId)?.node
    if (!node) return
    // 1. 禁用当前节点：叠加灰色遮罩（运行时态，不写入节点 props，退出/刷新后自动消失）
    this.operations.setMarkShade(nodeId, true)
    // 2. 锁定节点拖拽，避免标记选择时误拖动节点；画布缩放/平移不受影响
    this.operations.setNodesDraggable(false)
    this.markMode = { nodeId, candidates: new Set() }
    // 3. 顶部浮动提示框（不拦截画布交互）：操作说明 + 完成按钮
    const hint = document.createElement('div')
    hint.className = 'mc-node-mark-hint'
    Object.assign(hint.style, {
      position: 'fixed',
      top: '16px',
      left: '50%',
      transform: 'translateX(-50%)',
      zIndex: String(CANVAS_Z_INDEX.MARK_HINT),
      display: 'flex',
      alignItems: 'center',
      gap: '12px',
      padding: '8px 16px',
      borderRadius: '8px',
      background: 'rgba(30,30,30,0.9)',
      border: '1px solid rgba(255,255,255,0.12)',
      color: '#fff',
      fontSize: '12px',
      boxShadow: '0 4px 12px rgba(0,0,0,0.3)'
    } as Partial<CSSStyleDeclaration>)
    const text = document.createElement('span')
    text.textContent = '标记模式：点击其他节点作为输入源，点击「完成」或按 Esc 结束'
    hint.appendChild(text)
    const doneBtn = document.createElement('button')
    doneBtn.type = 'button'
    doneBtn.textContent = '完成'
    Object.assign(doneBtn.style, {
      padding: '4px 14px',
      border: 'none',
      borderRadius: '6px',
      background: 'var(--mc-card-stroke-active, #5b8ff9)',
      color: '#fff',
      fontSize: '12px',
      cursor: 'pointer',
      whiteSpace: 'nowrap'
    } as Partial<CSSStyleDeclaration>)
    doneBtn.addEventListener('click', () => this.exitMarkMode())
    hint.appendChild(doneBtn)
    document.body.appendChild(hint)
    this.markHint = hint
    // Esc 关闭标记模式
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') this.exitMarkMode()
    }
    document.addEventListener('keydown', onKey)
    this.markKeyHandler = onKey
  }

  /** 退出标记模式：先清理视觉/交互态，再按候选创建连线（连线异常不阻断清理） */
  private exitMarkMode(): void {
    const mode = this.markMode
    if (!mode) return
    const { nodeId, candidates } = mode
    // 1. 先置空模式态并清理视觉/交互（遮罩、候选高亮、拖拽锁定、提示框、按钮高亮），
    //    保证任何后续异常都不会把节点卡在"变暗+不可拖拽"状态
    this.markMode = null
    if (this.markHint) {
      this.markHint.remove()
      this.markHint = null
    }
    if (this.markKeyHandler) {
      document.removeEventListener('keydown', this.markKeyHandler)
      this.markKeyHandler = null
    }
    try {
      this.operations.clearMarkCandidates()
      this.operations.setMarkShade(nodeId, false)
      this.operations.setNodesDraggable(true)
      // 重置当前面板"标记"按钮高亮态（面板仍显示时）
      const entry = this.entries.get(nodeId)
      const btn = entry?.inputContainer.querySelector('[data-mark-btn]') as HTMLButtonElement | null
      if (btn) this.setMarkBtnState(btn, false)
    } catch {
      // 清理兜底异常不阻断连线
    }
    // 2. 关闭时按点击选中的节点连接（候选源 → 当前节点）；单个连线失败不影响其余候选
    for (const fromId of candidates) {
      try {
        this.onConnect?.(fromId, nodeId)
      } catch {
        // 宿主连线回调异常不阻断其余候选连线与收尾
      }
    }
    // 3. 连线变化后刷新参考区缩略图
    this.refreshReferences()
  }

  /** 标记模式是否进行中（manager 在节点点击/空白点击回调中查询） */
  isMarkMode(): boolean {
    return !!this.markMode
  }

  /** 标记模式下点击节点：加入/移出候选集合并同步高亮（选中态不变） */
  markClick(nodeId: string): void {
    if (!this.markMode || nodeId === this.markMode.nodeId) return
    const { candidates } = this.markMode
    if (candidates.has(nodeId)) {
      candidates.delete(nodeId)
      this.operations.setMarkCandidate(nodeId, false)
    } else {
      candidates.add(nodeId)
      this.operations.setMarkCandidate(nodeId, true)
    }
  }

  /** 某节点是否为标记候选（manager 在节点重建后恢复高亮） */
  isMarkCandidate(nodeId: string): boolean {
    return !!this.markMode?.candidates.has(nodeId)
  }

  /* -------------------- 提示词编辑弹窗（展开按钮） -------------------- */

  /**
   * 打开提示词编辑弹窗。
   *
   * 不重建第二份 UI：直接把当前节点的属性面板容器搬进弹窗内放大展示，因此
   * 标记 / 风格 / 参考 / 输入框 / 模型 / 运行 与属性面板完全一致，@ 引用、
   * 参考缩略图、模型参数也沿用同一份 DOM 与事件。关闭时容器放回原位。
   */
  private openPromptEditor(nodeId: string): void {
    this.closePromptEditor()
    const entry = this.entries.get(nodeId)
    if (!entry || !entry.visible) return

    const overlay = document.createElement('div')
    overlay.className = 'mc-node-prompt-editor'
    Object.assign(overlay.style, {
      position: 'fixed',
      inset: '0',
      zIndex: String(CANVAS_Z_INDEX.CONTEXT_MENU),
      background: 'rgba(0,0,0,0.55)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '40px',
      boxSizing: 'border-box'
    } as Partial<CSSStyleDeclaration>)
    // 点击遮罩空白处关闭
    overlay.addEventListener('pointerdown', e => {
      if (e.target === overlay) this.closePromptEditor()
    })

    const panel = document.createElement('div')
    Object.assign(panel.style, {
      width: '860px',
      maxWidth: '100%',
      maxHeight: '100%',
      display: 'flex',
      flexDirection: 'column',
      boxSizing: 'border-box',
      borderRadius: '10px',
      border: '1px solid var(--mc-card-stroke-active, #5b8ff9)',
      background: 'var(--mc-card-bg, #262626)',
      padding: '16px',
      boxShadow: '0 8px 24px rgba(0,0,0,0.35)'
    } as Partial<CSSStyleDeclaration>)

    // 标题 + 操作说明 + 关闭按钮
    const header = document.createElement('div')
    Object.assign(header.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '12px',
      marginBottom: '10px'
    } as Partial<CSSStyleDeclaration>)
    const titleBox = document.createElement('div')
    titleBox.style.display = 'flex'
    titleBox.style.alignItems = 'baseline'
    titleBox.style.gap = '10px'
    titleBox.style.minWidth = '0'
    const title = document.createElement('div')
    title.textContent = '提示词编辑'
    Object.assign(title.style, {
      color: 'var(--mc-text-primary, #e5e7eb)',
      fontSize: '14px',
      fontWeight: 'bold',
      whiteSpace: 'nowrap'
    } as Partial<CSSStyleDeclaration>)
    const subtitle = document.createElement('div')
    subtitle.textContent = '风格、参考、输入框、模型、运行与属性面板一致；输入 @ 可引用素材，点击运行后自动关闭'
    Object.assign(subtitle.style, {
      color: 'var(--mc-text-tertiary, #737373)',
      fontSize: '11px',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap'
    } as Partial<CSSStyleDeclaration>)
    titleBox.appendChild(title)
    titleBox.appendChild(subtitle)
    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.title = '关闭'
    closeBtn.textContent = '×'
    Object.assign(closeBtn.style, {
      width: '26px',
      height: '26px',
      flexShrink: '0',
      border: 'none',
      borderRadius: '6px',
      background: 'rgba(255,255,255,0.06)',
      color: 'var(--mc-text-primary, #e5e7eb)',
      fontSize: '16px',
      lineHeight: '1',
      cursor: 'pointer'
    } as Partial<CSSStyleDeclaration>)
    closeBtn.addEventListener('click', () => this.closePromptEditor())
    header.appendChild(titleBox)
    header.appendChild(closeBtn)

    // 弹窗内容：直接搬入属性面板容器（临时改相对定位，关闭时恢复并重新贴合节点）
    const host = document.createElement('div')
    Object.assign(host.style, {
      flex: '1',
      minHeight: '0',
      overflow: 'auto',
      display: 'flex',
      flexDirection: 'column'
    } as Partial<CSSStyleDeclaration>)
    entry.inputContainer.classList.add('is-prompt-editor-mode')
    entry.inputContainer.style.position = 'relative'
    entry.inputContainer.style.left = '0'
    entry.inputContainer.style.top = '0'
    entry.inputContainer.style.width = '100%'
    entry.inputContainer.style.height = 'auto'
    entry.inputContainer.style.display = 'block'
    host.appendChild(entry.inputContainer)

    panel.appendChild(header)
    panel.appendChild(host)
    overlay.appendChild(panel)
    document.body.appendChild(overlay)
    this.promptOverlay = overlay
    this.promptEditNodeId = nodeId

    // @ 候选弹层需高于遮罩，否则会被弹窗盖住（关闭时恢复默认层级）
    this.mention.setPopupZIndex(CANVAS_Z_INDEX.CONTEXT_MENU + 100)

    // 运行：调用模型后自动关闭弹窗回到普通状态；空提示词仍由面板内校验拦截，弹窗保持
    const submitEl = entry.inputContainer.querySelector('[data-panel-submit]') as HTMLButtonElement | null
    if (submitEl) {
      const onClick = () => {
        // 与面板内提交校验保持一致：空提示词 / 未配置模型调用时不关闭，避免误收起
        const prompt = this.mention.buildPlainPrompt().trim()
        if (!prompt && entry.node.kind !== 'skill') return
        if (!this.onInvokeModel) return
        // 让面板自身提交处理先执行（写回 prompt / 调用模型），随后关闭弹窗
        window.setTimeout(() => this.closePromptEditor(), 0)
      }
      submitEl.addEventListener('click', onClick)
      this.promptSubmitEl = submitEl
      this.promptSubmitHandler = onClick
    }

    // Esc 关闭；@ 候选弹层已消费的 Esc（defaultPrevented）不再关闭弹窗
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      this.closePromptEditor()
    }
    document.addEventListener('keydown', onKey)
    this.promptKeyHandler = onKey

    // 聚焦输入框并把光标移到末尾，打开即可继续输入 / 输入 @
    entry.textarea.focus()
    const sel = window.getSelection()
    if (sel) {
      const range = document.createRange()
      range.selectNodeContents(entry.textarea)
      range.collapse(false)
      sel.removeAllRanges()
      sel.addRange(range)
    }
  }

  /** 关闭提示词编辑弹窗：属性面板容器放回画布原位（编辑内容保留） */
  private closePromptEditor(): void {
    const nodeId = this.promptEditNodeId
    this.promptEditNodeId = null
    // 恢复 @ 候选弹层默认层级
    this.mention.setPopupZIndex(CANVAS_Z_INDEX.MENTION_POPUP)
    // 解绑弹窗内临时添加的监听
    if (this.promptSubmitEl && this.promptSubmitHandler) {
      this.promptSubmitEl.removeEventListener('click', this.promptSubmitHandler)
    }
    this.promptSubmitEl = null
    this.promptSubmitHandler = null
    // 面板容器搬回 body，恢复固定定位并重新贴合节点
    if (nodeId) {
      const entry = this.entries.get(nodeId)
      if (entry) {
        entry.inputContainer.classList.remove('is-prompt-editor-mode')
        entry.inputContainer.style.position = 'fixed'
        document.body.appendChild(entry.inputContainer)
        if (entry.visible) this.updatePosition(nodeId)
      }
    }
    if (this.promptOverlay) {
      this.promptOverlay.remove()
      this.promptOverlay = null
    }
    if (this.promptKeyHandler) {
      document.removeEventListener('keydown', this.promptKeyHandler)
      this.promptKeyHandler = null
    }
  }

  /** 下载：媒体节点下载 mediaUrl，文本节点导出文本为 .txt */
  private async handleDownload(node: CanvasNodeData): Promise<void> {
    if (node.mediaUrl) {
      const kind: NodeKind = node.kind === 'video' ? 'video' : node.kind === 'audio' ? 'audio' : 'image'
      // 代理地址（访问时 302 跳 COS 直链、签名会过期）直接交给 <a download> 常因跨域/跳转失败，
      // 先解析成同源 blob / 最新直链再下载
      let href = node.mediaUrl
      try {
        href = await resolveMediaUrl(node.mediaUrl, kind)
      } catch {
        href = node.mediaUrl
      }
      const a = document.createElement('a')
      a.href = href
      a.download = this.downloadName(node)
      document.body.appendChild(a)
      a.click()
      a.remove()
    } else if (node.kind === 'text') {
      const entry = this.entries.get(node.id)
      const content = (node.props?.textContent as string) || entry?.textarea.textContent || ''
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${node.name || '文本'}.txt`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    }
  }

  /** 下载文件名（按节点类型给定默认扩展名） */
  private downloadName(node: CanvasNodeData): string {
    const ext =
      node.kind === 'image' ? '.png' : node.kind === 'video' ? '.mp4' : node.kind === 'audio' ? '.mp3' : '.bin'
    return `${node.name || node.kind}${ext}`
  }

  /** 打开全屏预览弹窗（图片/视频/文本） */
  private openPreview(node: CanvasNodeData): void {
    this.closePreview()
    // 先暂停画布内正在播放的媒体：预览视频与画布视频同时解码会互相抢 GPU，导致大屏预览卡顿/首帧慢
    this.onPreviewOpen?.()
    const overlay = document.createElement('div')
    overlay.className = 'mc-node-preview'
    Object.assign(overlay.style, {
      position: 'fixed',
      inset: '0',
      zIndex: String(CANVAS_Z_INDEX.WORKSPACE),
      background: 'rgba(0,0,0,0.85)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '40px',
      boxSizing: 'border-box'
    })

    const bodyEl = document.createElement('div')
    bodyEl.style.maxWidth = '100%'
    bodyEl.style.maxHeight = '100%'
    bodyEl.style.display = 'flex'
    bodyEl.style.alignItems = 'center'
    bodyEl.style.justifyContent = 'center'

    if (node.kind === 'image' && node.mediaUrl) {
      const img = document.createElement('img')
      img.alt = node.name || 'image'
      Object.assign(img.style, {
        maxWidth: '100%',
        maxHeight: 'calc(100vh - 80px)',
        objectFit: 'contain',
        borderRadius: '8px',
        display: 'block'
      })
      // 加载失败（坏链/空图）回退占位图标 + 提示，不显示浏览器破图
      img.onerror = () => {
        img.remove()
        const box = document.createElement('div')
        box.style.cssText =
          'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;color:#71717a;font-size:13px'
        box.innerHTML =
          '<svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="#5a5f66" stroke-width="1.4" ' +
          'stroke-linecap="round" stroke-linejoin="round">' +
          '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/>' +
          '<path d="M5 18l5-5 3 3 3-3 3 3"/></svg>'
        const tip = document.createElement('span')
        tip.textContent = '图片加载失败'
        box.appendChild(tip)
        bodyEl.appendChild(box)
      }
      // 先显示加载提示，再把地址解析成 blob / 最新直链后赋给 src：
      // 上传返回的代理地址访问时 302 跳 COS 直链，直连可能因缓存了过期签名而白屏
      const loading = document.createElement('div')
      loading.textContent = '加载中…'
      loading.style.cssText = 'color:#a1a1aa;font-size:13px'
      bodyEl.appendChild(loading)
      bodyEl.appendChild(img)
      void resolveMediaUrl(node.mediaUrl, 'image')
        .catch(() => node.mediaUrl as string)
        .then(src => {
          loading.remove()
          img.src = src
        })
    } else if (node.kind === 'video' && node.mediaUrl) {
      const video = document.createElement('video')
      video.controls = true
      video.autoplay = true
      video.playsInline = true
      // 主动预加载：大屏首帧更快（画布内的媒体已暂停，不会有并发解码争抢）
      video.preload = 'auto'
      Object.assign(video.style, {
        maxWidth: '100%',
        maxHeight: 'calc(100vh - 80px)',
        borderRadius: '8px',
        background: '#000'
      })
      // 素材失效（地址过期/跨域被拒）时给出明确提示，而不是一直黑屏
      video.onerror = () => {
        video.remove()
        const tip = document.createElement('div')
        tip.textContent = '视频加载失败，素材地址可能已失效'
        tip.style.cssText = 'color:#a1a1aa;font-size:13px'
        bodyEl.appendChild(tip)
      }
      bodyEl.appendChild(video)
      this.previewVideo = video
      // 同图片：先解析（同源代理地址会转成本地 blob），避免直连 302/签名失效导致黑屏
      void resolveMediaUrl(node.mediaUrl, 'video')
        .catch(() => node.mediaUrl as string)
        .then(src => {
          video.src = src
        })
    } else if (node.kind === 'text') {
      const entry = this.entries.get(node.id)
      const text = (node.props?.textContent as string) || entry?.textarea.textContent || ''
      // 文档卡片式预览：标题 + 正文，更接近阅读体验
      const card = document.createElement('div')
      Object.assign(card.style, {
        display: 'flex',
        flexDirection: 'column',
        width: '720px',
        maxWidth: '82vw',
        maxHeight: '84vh',
        background: '#fff',
        borderRadius: '12px',
        boxShadow: '0 12px 40px rgba(0,0,0,0.4)',
        overflow: 'hidden'
      })
      const header = document.createElement('div')
      header.textContent = node.name || '文本内容'
      Object.assign(header.style, {
        padding: '16px 24px',
        fontSize: '16px',
        fontWeight: '600',
        color: '#1f2937',
        borderBottom: '1px solid #e5e7eb',
        background: '#f9fafb',
        flexShrink: '0'
      })
      const pre = document.createElement('pre')
      pre.textContent = text
      Object.assign(pre.style, {
        margin: '0',
        padding: '24px',
        fontSize: '15px',
        lineHeight: '1.9',
        color: '#374151',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        overflowY: 'auto',
        flex: '1',
        minHeight: '120px',
        fontFamily: '"PingFang SC","Microsoft YaHei",sans-serif'
      })
      card.appendChild(header)
      card.appendChild(pre)
      bodyEl.appendChild(card)
    }

    const close = document.createElement('button')
    close.textContent = '✕'
    Object.assign(close.style, {
      position: 'absolute',
      top: '16px',
      right: '16px',
      width: '36px',
      height: '36px',
      border: 'none',
      borderRadius: '50%',
      background: 'rgba(255,255,255,0.15)',
      color: '#fff',
      fontSize: '16px',
      cursor: 'pointer',
      lineHeight: '1'
    })
    close.addEventListener('click', e => {
      e.stopPropagation()
      this.closePreview()
    })

    overlay.appendChild(bodyEl)
    overlay.appendChild(close)
    overlay.addEventListener('click', e => {
      if (e.target === overlay) this.closePreview()
    })
    document.body.appendChild(overlay)
    this.previewOverlay = overlay

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') this.closePreview()
    }
    document.addEventListener('keydown', onKey)
    this.previewKeyHandler = onKey
  }

  /** 关闭全屏预览弹窗并释放媒体资源 */
  private closePreview(): void {
    if (this.previewVideo) {
      this.previewVideo.pause()
      this.previewVideo.src = ''
      this.previewVideo = null
    }
    if (this.previewOverlay) {
      this.previewOverlay.remove()
      this.previewOverlay = null
    }
    if (this.previewKeyHandler) {
      document.removeEventListener('keydown', this.previewKeyHandler)
      this.previewKeyHandler = null
    }
  }

  /** 构建输入面板 HTML 容器，返回容器、textarea、thumbs、modeHint、paramsContainer、modelState、refreshModelUI、setSubmitting */
  private buildInputContainer(node: CanvasNodeData): {
    inputContainer: HTMLDivElement
    textarea: HTMLElement
    thumbs: HTMLDivElement
    modeHint: HTMLDivElement
    paramsContainer: HTMLDivElement
    modelState: { modelId: string; params: Record<string, string>; userSelected: boolean }
    refreshModelUI: () => void
    setSubmitting: (on: boolean) => void
  } {
    ensurePanelScrollbarStyle()
    // 视频编辑节点与视频节点共用同一套属性面板（含参考缩略图/生成路径/运镜/镜头参数/
    // 模型/综合参数/积分/提交），仅画面框选/标注/画笔结果为输入框内容的来源不同。
    const isVideoLike = node.kind === 'video' || node.kind === 'videoedit'
    const isToolNode = node.kind === 'videoedit'
    const container = document.createElement('div')
    container.className = 'mc-node-input-panel'
    container.style.position = 'fixed'
    container.style.zIndex = String(CANVAS_Z_INDEX.NODE_INPUT_PANEL)
    container.style.display = 'none'
    container.style.boxSizing = 'border-box'
    container.style.borderRadius = '8px'
    container.style.border = '1px solid var(--mc-card-stroke-active, #5b8ff9)'
    container.style.background = 'var(--mc-card-bg, #262626)'
    container.style.padding = `${PADDING}px`
    container.style.overflow = 'visible'
    container.style.pointerEvents = 'auto'

    container.addEventListener('pointerdown', e => e.stopPropagation())
    container.addEventListener('wheel', e => e.stopPropagation())

    // ---- 第一行：快捷功能按钮（标记/风格等）+ 展开图标 ----
    const row1 = document.createElement('div')
    row1.style.display = 'flex'
    row1.style.alignItems = 'center'
    row1.style.justifyContent = 'space-between'
    row1.style.marginBottom = `${GAP}px`

    const actions = document.createElement('div')
    actions.style.display = 'flex'
    actions.style.gap = `${GAP}px`
    const markBtn = this.buildActionButton('标记')
    markBtn.dataset.markBtn = '1'
    // 标记模式进行中且正是当前节点时，按钮高亮提示
    if (this.markMode?.nodeId === node.id) this.setMarkBtnState(markBtn, true)
    markBtn.addEventListener('click', () => this.toggleMark(node.id, markBtn))
    actions.appendChild(markBtn)
    // 视频节点的「风格」按钮改为「运镜」下拉，在下方提示词输入框就绪后构建并追加到本容器
    if (!isVideoLike) actions.appendChild(this.buildActionButton('风格'))
    row1.appendChild(actions)

    // 展开编辑按钮：图标 + 文字说明，明确这是「打开更大的提示词编辑面板」
    const expand = document.createElement('button')
    expand.type = 'button'
    expand.dataset.panelExpand = '1'
    expand.title = '打开更大的提示词编辑面板（标记、风格、参考、输入框、模型、运行都可用）'
    expand.style.display = 'inline-flex'
    expand.style.alignItems = 'center'
    expand.style.gap = '4px'
    expand.style.height = `${ROW1_H}px`
    expand.style.padding = '0 10px'
    expand.style.border = 'none'
    expand.style.borderRadius = '6px'
    expand.style.background = 'rgba(255,255,255,0.06)'
    expand.style.color = 'var(--mc-text-primary, #e5e7eb)'
    expand.style.fontSize = '12px'
    expand.style.cursor = 'pointer'
    expand.style.flexShrink = '0'
    expand.innerHTML =
      `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" ` +
      'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block">' +
      `${EXPAND_ICON_SVG}</svg><span>展开编辑</span>`
    expand.addEventListener('click', () => this.openPromptEditor(node.id))
    // Skill 节点：标记/风格/展开均为提示词编辑入口，只读面板下整体隐藏
    if (node.kind === 'skill') row1.style.display = 'none'
    row1.appendChild(expand)
    container.appendChild(row1)

    // ---- 资产节点（角色/场景/道具）：选择本次生成写入第几个视图（追加或替换指定变体）----
    if (isAssetKind(node.kind)) {
      const meta = ASSET_KIND_META[node.kind as AssetKind]
      const targetRow = document.createElement('div')
      targetRow.style.display = 'flex'
      targetRow.style.alignItems = 'center'
      targetRow.style.gap = `${GAP}px`
      targetRow.style.marginBottom = `${GAP}px`

      const targetLabel = document.createElement('div')
      targetLabel.textContent = '生成到'
      targetLabel.style.fontSize = '12px'
      targetLabel.style.color = 'var(--mc-text-secondary, #a3a3a3)'
      targetLabel.style.flexShrink = '0'

      const targetSelect = document.createElement('select')
      targetSelect.style.flex = '1'
      targetSelect.style.minWidth = '0'
      targetSelect.style.height = `${SELECTOR_H}px`
      targetSelect.style.boxSizing = 'border-box'
      targetSelect.style.borderRadius = '6px'
      targetSelect.style.border = '1px solid var(--mc-border, rgba(255,255,255,0.14))'
      targetSelect.style.background = 'var(--mc-bg-secondary, #1f1f1f)'
      targetSelect.style.color = 'var(--mc-text-primary, #e5e7eb)'
      targetSelect.style.fontSize = '12px'
      targetSelect.style.padding = '0 8px'

      /** 依据最新节点数据刷新下拉项（变体数量会随上传/生成变化） */
      const refreshTarget = () => {
        const latest = this.getNode?.(node.id) ?? node
        const list = getAssetVariants(latest)
        const current = String(latest.props?.genTarget ?? 'new')
        targetSelect.innerHTML = ''
        const newOpt = document.createElement('option')
        newOpt.value = 'new'
        newOpt.textContent = `新增${meta.unit}`
        targetSelect.appendChild(newOpt)
        list.forEach((v, i) => {
          const opt = document.createElement('option')
          opt.value = String(i + 1)
          opt.textContent = `${i + 1}. ${v.name || `${meta.unit} ${i + 1}`}`
          targetSelect.appendChild(opt)
        })
        targetSelect.value = Array.from(targetSelect.options).some(o => o.value === current)
          ? current
          : 'new'
      }
      targetSelect.addEventListener('change', () => {
        this.onSyncProps(node.id, { genTarget: targetSelect.value })
      })
      refreshTarget()
      // 复用连线变化刷新通道：重新选中面板时同步刷新变体选项
      this.controlTypeRefreshers.set(node.id, refreshTarget)

      targetRow.appendChild(targetLabel)
      targetRow.appendChild(targetSelect)
      container.appendChild(targetRow)
    }

    // ---- 第二行：参考类型与缩略图（动态渲染连线接入的源节点预览），右侧实时展示将命中的生成路径 ----
    const row2 = document.createElement('div')
    row2.style.marginBottom = `${GAP}px`

    const refHeader = document.createElement('div')
    refHeader.style.display = 'flex'
    refHeader.style.alignItems = 'center'
    refHeader.style.justifyContent = 'space-between'
    refHeader.style.marginBottom = '4px'

    const refLabel = document.createElement('div')
    refLabel.textContent = '参考'
    refLabel.style.color = 'var(--mc-text-secondary, #9ca3af)'
    refLabel.style.fontSize = '11px'

    const modeHint = document.createElement('div')
    modeHint.style.color = 'var(--mc-card-stroke-active, #5b8ff9)'
    modeHint.style.fontSize = '11px'
    modeHint.style.whiteSpace = 'nowrap'
    modeHint.style.textOverflow = 'ellipsis'
    modeHint.style.overflow = 'hidden'
    modeHint.style.maxWidth = '60%'

    refHeader.appendChild(refLabel)
    refHeader.appendChild(modeHint)
    row2.appendChild(refHeader)

    const thumbs = document.createElement('div')
    thumbs.style.display = 'flex'
    thumbs.style.gap = `${GAP}px`
    thumbs.style.minHeight = `${THUMB_SIZE}px`
    thumbs.style.position = 'relative'
    thumbs.style.flexWrap = 'wrap'
    row2.appendChild(thumbs)
    container.appendChild(row2)

    // ---- 第三行：输入框（contenteditable，支持 @ 引用 chip 标签） ----
    // Skill 节点：输入框只读，仅展示当前 Skill 的描述；所有文本输入一律来自连线接入的文本节点
    const isSkill = node.kind === 'skill'
    const textarea = document.createElement('div')
    textarea.className = 'mc-panel-textarea'
    textarea.contentEditable = isSkill ? 'false' : 'true'
    if (!isSkill) {
      // 视频编辑节点：输入框展示画面框选/标注/画笔结果的序列化文本，可直接手动编辑
      textarea.dataset.placeholder = isToolNode
        ? '在画面（视频区）上框选目标区域 / 标注位置 / 画笔绘制路线，结果会自动填入此处；也可直接手动编辑'
        : '可直接文字生图，或上传图片输入文字指令对图片进行编辑，如：将背景改为雪夜'
    }
    textarea.style.display = 'block'
    textarea.style.width = '100%'
    textarea.style.height = `${ROW3_H}px`
    textarea.style.overflowY = 'auto'
    textarea.style.border = '1px solid var(--mc-card-stroke, #3a3a3a)'
    textarea.style.background = 'rgba(0,0,0,0.15)'
    textarea.style.color = 'var(--mc-text-primary, #e5e7eb)'
    textarea.style.borderRadius = '8px'
    textarea.style.padding = '8px 10px'
    textarea.style.fontSize = '12px'
    textarea.style.fontFamily = 'inherit'
    textarea.style.outline = 'none'
    textarea.style.lineHeight = '1.5'
    textarea.style.boxSizing = 'border-box'
    textarea.style.marginBottom = `${GAP}px`
    textarea.style.textAlign = 'left'
    textarea.style.cursor = isSkill ? 'default' : 'text'
    textarea.style.wordBreak = 'break-word'
    textarea.addEventListener('pointerdown', e => e.stopPropagation())
    textarea.addEventListener('wheel', e => e.stopPropagation())
    // 命令内容变更时静默持久化到 node.props.prompt（含用户指令与 @ 引用标记），
    // 节点序列化时随 props 保存，下次加载可直接复用（防抖避免每次按键都写）
    let promptSaveTimer: number | null = null
    // 提示词输入高度自适应：随内容在 [ROW3_H, TEXTAREA_MAX_H] 之间变化，超过上限后内部滚动；
    // 高度变化后刷新面板定位（面板整体跟随抬高/降低，且视口钳制不溢出）。
    const autoResizeTextarea = () => {
      const next = Math.min(TEXTAREA_MAX_H, Math.max(ROW3_H, textarea.scrollHeight))
      textarea.style.height = `${next}px`
      textarea.style.overflowY = next >= TEXTAREA_MAX_H ? 'auto' : 'hidden'
      this.updateAllPositions()
    }
    textarea.addEventListener('input', () => {
      autoResizeTextarea()
      if (promptSaveTimer !== null) window.clearTimeout(promptSaveTimer)
      promptSaveTimer = window.setTimeout(() => {
        promptSaveTimer = null
        this.onSyncProps(node.id, { prompt: this.mention.getText(textarea) })
      }, 400)
    })
    // 首次展示按已有内容自适应高度
    autoResizeTextarea()
    container.appendChild(textarea)

    // ---- 视频节点：运镜 / 镜头参数 下拉（替换原「风格」按钮）----
    // 两者交互一致：单选预置项，选中后把对应描述写入提示词输入框，
    // 切换时先移除上一次写入的描述再追加；选「不使用」即清除。
    const presetPopups: HTMLDivElement[] = []
    const presetTriggers: HTMLButtonElement[] = []
    if (isVideoLike) {
      // 面板内所有预置下拉的选择状态（写入 props.panelPresets 持久化）
      const presetState: Record<string, string> = {
        ...((node.props?.panelPresets as Record<string, string> | undefined) ?? {})
      }

      /**
       * 构建一个预置下拉（按钮 + 列表）。
       * @param key   在 props.panelPresets 中的存储键（用于记住当前选择）
       * @param title 按钮文案
       * @param items 预置项；连续同 group 的项聚合为一个分组标题
       */
      const buildPresetDropdown = (
        key: string,
        title: string,
        items: { label: string; phrase: string; group?: string }[]
      ) => {
        const popup = document.createElement('div')
        popup.className = 'mc-preset-popup'
        Object.assign(popup.style, {
          position: 'absolute',
          left: `${PADDING}px`,
          top: `${PADDING + ROW1_H + GAP}px`,
          minWidth: '180px',
          maxHeight: '320px',
          overflow: 'auto',
          padding: '6px',
          boxSizing: 'border-box',
          borderRadius: '8px',
          background: 'var(--mc-card-bg, #262626)',
          border: '1px solid var(--mc-card-stroke, #3a3a3a)',
          boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
          display: 'none',
          zIndex: String(CANVAS_Z_INDEX.IN_PANEL_POPUP)
        } as Partial<CSSStyleDeclaration>)
        popup.addEventListener('pointerdown', e => e.stopPropagation())
        popup.addEventListener('wheel', e => e.stopPropagation())
        presetPopups.push(popup)

        const btn = this.buildActionButton(title)
        btn.dataset.presetBtn = key
        presetTriggers.push(btn)

        // 按标签精确还原上次选择（不依赖提示词文本猜测）
        let selected = items.find(item => item.phrase && item.label === presetState[key]) || null
        let insertedPhrase: string | null = selected ? selected.phrase : null

        const refreshBtn = () => {
          btn.textContent = selected ? `${title} · ${selected.label}` : title
          this.setMarkBtnState(btn, !!selected)
        }
        refreshBtn()

        /** 写入 / 替换 / 清除提示词中的描述，并把选择状态同步到 props */
        const apply = (item: { label: string; phrase: string }) => {
          const current = this.mention.getText(textarea)
          let next = insertedPhrase ? current.replace(insertedPhrase, '') : current
          // 清理上一次拼接残留的分隔符
          next = next.replace(/[，,、\s]+$/, '').replace(/^[，,、\s]+/, '')
          selected = item.phrase ? item : null
          insertedPhrase = item.phrase || null
          if (item.phrase) next = next ? `${next}，${item.phrase}` : item.phrase
          this.mention.setText(next)
          autoResizeTextarea()
          if (item.phrase) presetState[key] = item.label
          else delete presetState[key]
          this.onSyncProps(node.id, {
            prompt: this.mention.getText(textarea),
            panelPresets: { ...presetState }
          })
          refreshBtn()
        }

        let lastGroup: string | undefined
        items.forEach(item => {
          // 分组标题（景别 / 视角 / 焦段 / 景深），仅展示不可点击
          if (item.group && item.group !== lastGroup) {
            const groupTitle = document.createElement('div')
            groupTitle.textContent = item.group
            groupTitle.className = 'mc-preset-group'
            Object.assign(groupTitle.style, {
              padding: '6px 10px 3px',
              color: 'var(--mc-text-secondary, #9ca3af)',
              fontSize: '11px',
              lineHeight: '1.2'
            } as Partial<CSSStyleDeclaration>)
            popup.appendChild(groupTitle)
          }
          lastGroup = item.group

          const row = document.createElement('button')
          row.type = 'button'
          row.textContent = item.label
          row.className = 'mc-preset-item'
          Object.assign(row.style, {
            display: 'block',
            width: '100%',
            padding: '7px 10px',
            marginBottom: '2px',
            border: 'none',
            borderRadius: '6px',
            background: 'transparent',
            color: 'var(--mc-text-primary, #e5e7eb)',
            fontSize: '12px',
            textAlign: 'left',
            cursor: 'pointer'
          } as Partial<CSSStyleDeclaration>)
          row.addEventListener('pointerenter', () => {
            row.style.background = 'rgba(255,255,255,0.06)'
          })
          row.addEventListener('pointerleave', () => {
            row.style.background = 'transparent'
          })
          row.addEventListener('click', () => {
            apply(item)
            closeAllPopups()
          })
          popup.appendChild(row)
        })
        container.appendChild(popup)

        btn.addEventListener('click', () => {
          const isOpen = popup.style.display === 'block'
          closeAllPopups()
          if (!isOpen) openPopup(popup)
        })
        // 与「标记」同排显示：追加到第一行按钮容器
        actions.appendChild(btn)
      }

      buildPresetDropdown('cameraMove', '运镜', CAMERA_MOVE_PRESETS)
      buildPresetDropdown('shotParam', '镜头参数', SHOT_PARAM_PRESETS)

      // ---- 视频节点：控制类型（文生视频 / 首尾帧 / 参考生视频）----
      // 与「标记/运镜/镜头参数」同排；选择结果写入 props.controlType + props.controlTypeManual。
      // 未显式选择时按连线自动判定：接入图像/视频节点即自动切到「参考生视频」，否则「文生视频」；
      // 用户显式选择后以选择项为准（连线变化不再覆盖）。可用性：首尾帧需图像节点；参考生视频需图像或视频节点。
      // 音频参考不参与可用性判定：三种控制类型下音频参考都会下发给宿主。
      if (node.kind === 'video') {
        const CONTROL_OPTIONS: { value: VideoControlType; label: string; hint: string }[] = [
          { value: 'text', label: '文生视频', hint: '不使用图像/视频参考（音频参考保留）' },
          { value: 'keyframe', label: '首尾帧', hint: '前两张图作首/尾帧，不支持视频参考（音频参考保留）' },
          { value: 'reference', label: '参考生视频', hint: '图像/视频/音频参考一并下发' }
        ]
        const popup = document.createElement('div')
        popup.className = 'mc-preset-popup'
        Object.assign(popup.style, {
          position: 'absolute',
          left: `${PADDING}px`,
          top: `${PADDING + ROW1_H + GAP}px`,
          minWidth: '240px',
          padding: '6px',
          boxSizing: 'border-box',
          borderRadius: '8px',
          background: 'var(--mc-card-bg, #262626)',
          border: '1px solid var(--mc-card-stroke, #3a3a3a)',
          boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
          display: 'none',
          zIndex: String(CANVAS_Z_INDEX.IN_PANEL_POPUP)
        } as Partial<CSSStyleDeclaration>)
        popup.addEventListener('pointerdown', e => e.stopPropagation())
        popup.addEventListener('wheel', e => e.stopPropagation())
        presetPopups.push(popup)

        const btn = this.buildActionButton('控制类型')
        btn.dataset.presetBtn = 'controlType'
        presetTriggers.push(btn)

        /** 当前可用性：按连线接入的源节点 kind 判定（不要求源节点已产出媒体） */
        const availability = () => {
          const kinds = this.collectRefs(node.id).map(r => r.kind)
          return { hasImage: kinds.includes('image'), hasVideo: kinds.includes('video') }
        }
        const refreshBtn = () => {
          const current = this.getVideoControlType ? this.getVideoControlType(node.id) : 'text'
          const label = CONTROL_OPTIONS.find(o => o.value === current)?.label ?? '文生视频'
          btn.textContent = `控制类型 · ${label}`
          this.setMarkBtnState(btn, current !== 'text')
        }
        refreshBtn()

        const rows = CONTROL_OPTIONS.map(opt => {
          const row = document.createElement('button')
          row.type = 'button'
          row.className = 'mc-preset-item'
          Object.assign(row.style, {
            display: 'block',
            width: '100%',
            padding: '7px 10px',
            marginBottom: '2px',
            border: 'none',
            borderRadius: '6px',
            background: 'transparent',
            color: 'var(--mc-text-primary, #e5e7eb)',
            fontSize: '12px',
            textAlign: 'left',
            cursor: 'pointer'
          } as Partial<CSSStyleDeclaration>)
          const name = document.createElement('span')
          name.textContent = opt.label
          const hint = document.createElement('span')
          hint.textContent = ` · ${opt.hint}`
          hint.style.color = 'var(--mc-text-secondary, #9ca3af)'
          hint.style.fontSize = '11px'
          row.appendChild(name)
          row.appendChild(hint)
          row.addEventListener('pointerenter', () => {
            if (!row.disabled) row.style.background = 'rgba(255,255,255,0.06)'
          })
          row.addEventListener('pointerleave', () => {
            row.style.background = 'transparent'
          })
          row.addEventListener('click', () => {
            if (row.disabled) return
            // controlTypeManual 标记为「用户显式选择」，此后连线变化不再自动覆盖，
            // 除非所选前提不再满足（由 manager.resolveVideoControlType 回退）
            this.onSyncProps(node.id, { controlType: opt.value, controlTypeManual: true })
            refreshBtn()
            // 控制类型变化会改变「将调用」提示（文生视频 / 首尾帧 / 参考生视频）
            this.updateModeHint(node.id)
            closeAllPopups()
          })
          popup.appendChild(row)
          return { opt, row }
        })
        container.appendChild(popup)

        btn.addEventListener('click', () => {
          const isOpen = popup.style.display === 'block'
          closeAllPopups()
          if (isOpen) return
          // 打开前刷新可用性：前提不满足的选项置灰不可选
          const { hasImage, hasVideo } = availability()
          const current = this.getVideoControlType ? this.getVideoControlType(node.id) : 'text'
          rows.forEach(({ opt, row }) => {
            const disabled =
              opt.value === 'keyframe'
                ? !hasImage
                : opt.value === 'reference'
                  ? !(hasImage || hasVideo)
                  : false
            row.disabled = disabled
            row.style.opacity = disabled ? '0.45' : '1'
            row.style.cursor = disabled ? 'not-allowed' : 'pointer'
            row.title = disabled
              ? opt.value === 'keyframe'
                ? '需要连接图像节点（首尾帧取接入的前两张图）'
                : '需要连接图像节点或视频节点'
              : ''
            // 当前生效项高亮（accent）
            const active = opt.value === current
            row.style.background = active ? 'rgba(91,255,180,0.12)' : 'transparent'
            row.style.color = active
              ? 'var(--mc-card-stroke-active, #5b8ff9)'
              : 'var(--mc-text-primary, #e5e7eb)'
          })
          openPopup(popup)
        })
        actions.appendChild(btn)
        // 连线变化时刷新按钮（可用性与默认值随之变化）
        this.controlTypeRefreshers.set(node.id, refreshBtn)
      }
    }

    // 当前节点模型配置与状态
    // 从 node.props.model 恢复上次保存的模型选择/参数（序列化时随节点一起持久化），
    // 仅当保存的 modelId 仍存在于当前配置时才采用，否则回落默认模型
    const dashboardKind: NodeKind = isVideoLike ? 'video' : resolveModelKind(node.kind)
    const kindConfig = getModelKindConfig(dashboardKind)
    const savedModel = (node.props?.model ?? null) as {
      modelId?: string
      params?: Record<string, string>
      userSelected?: boolean
    } | null
    const savedModelId = savedModel?.modelId
    const modelState = {
      modelId:
        savedModelId && kindConfig.models.some(m => m.id === savedModelId)
          ? savedModelId
          : kindConfig.defaultModelId,
      params: { ...(savedModel?.params ?? {}) } as Record<string, string>,
      userSelected: savedModel?.userSelected ?? false
    }
    /** 模型/参数状态写回节点 props（静默同步，供序列化保存） */
    const syncModelToNode = () => {
      this.onSyncProps(node.id, { model: { ...modelState } })
    }
    const currentModel = () => kindConfig.models.find(m => m.id === modelState.modelId)!

    // ---- 第四行：模型选择 + 综合参数 + 提交 ----
    const row4 = document.createElement('div')
    row4.style.display = 'flex'
    row4.style.alignItems = 'center'
    row4.style.justifyContent = 'space-between'
    row4.style.gap = `${GAP}px`

    const left = document.createElement('div')
    left.style.display = 'flex'
    left.style.alignItems = 'center'
    left.style.gap = `${GAP}px`
    left.style.flex = '1'
    left.style.minWidth = '0'
    left.style.overflow = 'hidden'

    let outsideCloseHandler: ((e: PointerEvent) => void) | null = null
    let escapeCloseHandler: ((e: KeyboardEvent) => void) | null = null

    /** 释放外部点击/Escape 关闭监听（弹窗关闭时调用，避免监听泄漏） */
    const releaseOutsideClose = () => {
      if (outsideCloseHandler) {
        document.removeEventListener('pointerdown', outsideCloseHandler, true)
        outsideCloseHandler = null
      }
      if (escapeCloseHandler) {
        document.removeEventListener('keydown', escapeCloseHandler, true)
        escapeCloseHandler = null
      }
    }

    const closeAllPopups = () => {
      modelPopup.style.display = 'none'
      paramPopup.style.display = 'none'
      presetPopups.forEach(popup => {
        popup.style.display = 'none'
      })
      releaseOutsideClose()
    }

    /** 打开弹窗并注册"点击面板任意位置/Escape 失焦自动关闭"监听 */
    const openPopup = (popup: HTMLElement) => {
      popup.style.display = 'block'
      if (!outsideCloseHandler) {
        outsideCloseHandler = (e: PointerEvent) => {
          const target = e.target as Node
          // 点击弹窗内部：保持打开
          if (paramPopup.contains(target) || modelPopup.contains(target)) return
          if (presetPopups.some(popup => popup.contains(target))) return
          // 点击模型/参数/预置下拉触发按钮：交给 click 做开合切换
          if (modelBtn.contains(target) || paramBtn.contains(target)) return
          if (presetTriggers.some(btn => btn.contains(target))) return
          // 点击属性面板任意位置（或面板之外）：关闭弹窗
          closeAllPopups()
        }
        document.addEventListener('pointerdown', outsideCloseHandler, true)
      }
      if (!escapeCloseHandler) {
        escapeCloseHandler = (e: KeyboardEvent) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            closeAllPopups()
          }
        }
        document.addEventListener('keydown', escapeCloseHandler, true)
      }
    }

    // 模型选择触发按钮（显示当前模型名）
    const modelBtn = document.createElement('button')
    modelBtn.type = 'button'
    modelBtn.className = 'mc-model-trigger'
    modelBtn.style.display = 'flex'
    modelBtn.style.alignItems = 'center'
    modelBtn.style.gap = '4px'
    modelBtn.style.height = `${SELECTOR_H}px`
    modelBtn.style.padding = '0 10px'
    modelBtn.style.border = '1px solid var(--mc-card-stroke, #3a3a3a)'
    modelBtn.style.borderRadius = '6px'
    modelBtn.style.background = 'var(--mc-card-bg, #262626)'
    modelBtn.style.color = 'var(--mc-text-primary, #e5e7eb)'
    modelBtn.style.fontSize = '12px'
    modelBtn.style.cursor = 'pointer'
    modelBtn.style.boxSizing = 'border-box'
    modelBtn.style.flexShrink = '0'
    const refreshModelBtn = () => {
      modelBtn.innerHTML = ''
      modelBtn.appendChild(document.createTextNode(currentModel().name))
      const arrow = document.createElement('span')
      arrow.textContent = '▾'
      arrow.style.fontSize = '10px'
      arrow.style.color = 'var(--mc-text-secondary, #9ca3af)'
      modelBtn.appendChild(arrow)
    }
    refreshModelBtn()
    left.appendChild(modelBtn)

    // 综合参数触发按钮：纯文字，汇总当前模型所有参数值
    const paramBtn = document.createElement('button')
    paramBtn.type = 'button'
    paramBtn.className = 'mc-param-trigger'
    paramBtn.style.display = 'flex'
    paramBtn.style.alignItems = 'center'
    paramBtn.style.gap = '4px'
    paramBtn.style.height = `${SELECTOR_H}px`
    paramBtn.style.padding = '0 10px'
    paramBtn.style.border = '1px solid var(--mc-card-stroke, #3a3a3a)'
    paramBtn.style.borderRadius = '6px'
    paramBtn.style.background = 'var(--mc-card-bg, #262626)'
    paramBtn.style.color = 'var(--mc-text-primary, #e5e7eb)'
    paramBtn.style.fontSize = '12px'
    paramBtn.style.cursor = 'pointer'
    paramBtn.style.boxSizing = 'border-box'
    paramBtn.style.flexShrink = '0'
    paramBtn.style.maxWidth = '160px'
    paramBtn.style.overflow = 'hidden'
    paramBtn.style.textOverflow = 'ellipsis'
    paramBtn.style.whiteSpace = 'nowrap'
    /**
     * 当前取值下应展示的参数组：visibleWhen 条件不满足的隐藏。
     * 注意：默认值补全仍按全量 model.params 处理，保证切回条件组时保留上次选择。
     */
    const visibleParamsOf = (model = currentModel()) => {
      return model.params.filter(param => {
        const cond = param.visibleWhen
        if (!cond) return true
        const cur = String(modelState.params[cond.key] ?? '')
        return cond.in.includes(cur)
      })
    }
    const refreshParamBtn = () => {
      const model = currentModel()
      if (model.params.length === 0) {
        paramBtn.style.display = 'none'
        return
      }
      paramBtn.style.display = 'flex'
      paramBtn.innerHTML = ''

      const appendDot = () => {
        const dot = document.createElement('span')
        dot.textContent = ' · '
        dot.style.color = 'var(--mc-text-secondary, #9ca3af)'
        dot.style.fontSize = '12px'
        dot.style.margin = '0 2px'
        paramBtn.appendChild(dot)
      }

      visibleParamsOf(model).forEach((param, idx) => {
        const value = modelState.params[param.key] ?? param.defaultValue
        if (idx > 0) appendDot()

        if (param.kind === 'switch') {
          if (param.key === 'useAudio') {
            const icon = this.buildAudioIcon(value === 'on')
            icon.style.flexShrink = '0'
            paramBtn.appendChild(icon)
          } else {
            const span = document.createElement('span')
            span.textContent = value === 'on' ? (param.onLabel ?? '开启') : (param.offLabel ?? '静音')
            paramBtn.appendChild(span)
          }
        } else {
          const label = param.options?.find(o => o.value === value)?.label ?? ''
          const span = document.createElement('span')
          span.textContent = label
          paramBtn.appendChild(span)
        }
      })
    }
    refreshParamBtn()
    left.appendChild(paramBtn)

    // ---- 积分徽标：提交按钮前展示本次生成的积分消耗（随模型/参数自动计算，可外部覆盖） ----
    const createCreditIcon = (): SVGSVGElement => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      svg.setAttribute('viewBox', '0 0 24 24')
      svg.setAttribute('width', '13')
      svg.setAttribute('height', '13')
      svg.setAttribute('fill', 'none')
      svg.style.display = 'block'
      svg.style.flexShrink = '0'
      // 金币徽章：外环金币 + 中心菱形宝石，更贴合"积分/金币"语义
      const ring = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      ring.setAttribute(
        'd',
        'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 3a7 7 0 1 1 0 14 7 7 0 0 1 0-14z'
      )
      ring.setAttribute('fill', 'currentColor')
      const gem = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      gem.setAttribute('d', 'M12 7.6 L16.4 12 L12 16.4 L7.6 12 Z')
      gem.setAttribute('fill', 'currentColor')
      svg.appendChild(ring)
      svg.appendChild(gem)
      return svg
    }
    const creditBadge = document.createElement('div')
    creditBadge.style.display = 'flex'
    creditBadge.style.alignItems = 'center'
    creditBadge.style.gap = '3px'
    creditBadge.style.height = `${SELECTOR_H}px`
    creditBadge.style.padding = '0 7px'
    creditBadge.style.borderRadius = '6px'
    creditBadge.style.boxSizing = 'border-box'
    creditBadge.style.color = 'var(--mc-accent, #f5b942)'
    creditBadge.style.background = 'color-mix(in srgb, transparent 88%, var(--mc-accent, #f5b942))'
    creditBadge.style.fontSize = '12px'
    creditBadge.style.fontWeight = '600'
    creditBadge.style.whiteSpace = 'nowrap'
    creditBadge.style.flexShrink = '0'
    const creditIcon = createCreditIcon()
    const creditValue = document.createElement('span')
    creditBadge.appendChild(creditIcon)
    creditBadge.appendChild(creditValue)
    const refreshCredit = () => {
      const model = currentModel()
      const cost = calculateCredits({
        kind: isVideoLike ? 'video' : resolveModelKind(node.kind),
        modelId: model.id,
        params: { ...modelState.params }
      })
      creditValue.textContent = String(cost)
      creditBadge.title = `本次生成预计消耗 ${cost} 积分`
      // 同步刷新模型卡片 cost（costTable 动态计分；无 costTable 的模型回落静态 cost）
      container.querySelectorAll('.mc-model-card').forEach(c => {
        const ref = (c as unknown as { __refreshCost?: () => void }).__refreshCost
        if (typeof ref === 'function') ref()
      })
    }
    refreshCredit()

    const submit = document.createElement('button')
    submit.type = 'button'
    submit.dataset.panelSubmit = '1'
    submit.title = '生成'
    submit.style.width = `${SELECTOR_H}px`
    submit.style.height = `${SELECTOR_H}px`
    submit.style.border = 'none'
    submit.style.borderRadius = '50%'
    submit.style.background = 'var(--mc-card-stroke-active, #85ce61)'
    submit.style.color = '#ffffff'
    submit.style.cursor = 'pointer'
    submit.style.display = 'flex'
    submit.style.alignItems = 'center'
    submit.style.justifyContent = 'center'
    submit.style.flexShrink = '0'
    submit.style.boxShadow = '0 2px 8px rgba(0, 0, 0, 0.28)'
    // 发送图标：纸飞机水平朝右（Material send），比纯文本箭头更精致
    submit.innerHTML =
      '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" style="display:block;transform:translateX(1px)">' +
      '<path d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z"/>' +
      '</svg>'
    // hover 加深 + 按下缩小，形成明确的按钮反馈（不做渐变/滤镜，保持干净）
    const idleBg = 'var(--mc-card-stroke-active, #85ce61)'
    const hoverBg = 'color-mix(in srgb, var(--mc-card-stroke-active, #85ce61) 76%, #000)'
    const onHover = (enter: boolean) => {
      if (submit.disabled) return
      submit.style.background = enter ? hoverBg : idleBg
    }
    submit.addEventListener('mouseenter', () => onHover(true))
    submit.addEventListener('mouseleave', () => onHover(false))
    submit.addEventListener('pointerdown', () => {
      if (!submit.disabled) submit.style.transform = 'scale(0.9)'
    })
    submit.addEventListener('pointerup', () => {
      submit.style.transform = 'scale(1)'
    })
    submit.addEventListener('pointercancel', () => {
      submit.style.transform = 'scale(1)'
    })

    // 调用中禁用按钮，防止生成期间重复提交（由 setGenerating 统一驱动）
    const setSubmitting = (on: boolean) => {
      submit.disabled = on
      submit.style.opacity = on ? '0.5' : '1'
      submit.style.cursor = on ? 'not-allowed' : 'pointer'
    }

    // 输入面板"调用"：读取输入内容 → 调模型 API → 写回节点内容。
    // 生成中动效与错误原因由 manager 统一在节点卡片上展示（卡片遮罩 loading / 错误）。
    submit.addEventListener('click', async () => {
      // 获取纯文本提示词：@[类别|名称|id] 引用替换为「文本1」「图像1」等纯文本名称，
      // 素材本体由参考数组按同序传给模型侧解析
      const prompt = this.mention.buildPlainPrompt().trim()
      // Skill：只读框展示的是描述而非提示词，提示词由画布侧从连线文本节点组装，允许为空
      if (!prompt && node.kind !== 'skill') {
        ElMessage.warning('请输入生成内容')
        return
      }
      if (!this.onInvokeModel) {
        ElMessage.warning('未配置模型调用能力')
        return
      }
      // 提交前把当前命令（含用户指令与 @ 引用）持久化到节点 props，下次加载可直接复用
      if (node.kind !== 'skill') this.onSyncProps(node.id, { prompt: this.mention.getText(textarea) })
      try {
        await this.onInvokeModel(node.id, prompt)
        ElMessage.success('生成完成')
      } catch (err) {
        // 错误原因已由 manager 写入面板错误区，toast 兜底提示
        ElMessage.error((err as Error).message || '生成失败')
      } finally {
        // 无论成功/失败都保留命令框内容，方便调整后再次调用
        if (node.kind !== 'skill') this.onSyncProps(node.id, { prompt: this.mention.getText(textarea) })
      }
    })

    row4.appendChild(left)
    row4.appendChild(creditBadge)
    row4.appendChild(submit)
    container.appendChild(row4)

    // ---- 模型选择弹窗（卡片列表，窄面板）----
    const modelPopup = document.createElement('div')
    modelPopup.className = 'mc-model-popup'
    modelPopup.style.position = 'absolute'
    modelPopup.style.left = `${PADDING}px`
    modelPopup.style.bottom = `${SELECTOR_H + GAP}px`
    modelPopup.style.width = '320px'
    modelPopup.style.maxHeight = '360px'
    modelPopup.style.overflow = 'auto'
    modelPopup.style.padding = '10px'
    modelPopup.style.boxSizing = 'border-box'
    modelPopup.style.borderRadius = '8px'
    modelPopup.style.background = 'var(--mc-card-bg, #262626)'
    modelPopup.style.border = '1px solid var(--mc-card-stroke, #3a3a3a)'
    modelPopup.style.boxShadow = '0 8px 24px rgba(0,0,0,0.35)'
    modelPopup.style.display = 'none'
    modelPopup.style.zIndex = String(CANVAS_Z_INDEX.IN_PANEL_POPUP)
    modelPopup.addEventListener('pointerdown', e => e.stopPropagation())
    container.appendChild(modelPopup)

    kindConfig.models.forEach(model => {
      const card = this.buildModelCard(model, model.id === modelState.modelId, () => ({ ...modelState.params }))
      card.addEventListener('click', () => {
        modelState.modelId = model.id
        modelState.userSelected = true
        modelState.params = {}
        model.params.forEach(p => {
          modelState.params[p.key] = p.defaultValue
        })
        syncModelToNode()
        refreshModelBtn()
        refreshModelPopup()
        refreshParamBtn()
        refreshParamPopup()
        refreshCredit()
        // Skill：只读框描述随 Skill 切换同步刷新（否则需重新选中面板才生效）
        if (isSkill) {
          textarea.textContent = currentModel().description || '该 Skill 暂无描述'
          autoResizeTextarea()
        }
        modelPopup.style.display = 'none'
      })
      modelPopup.appendChild(card)
    })

    const refreshModelPopup = () => {
      Array.from(modelPopup.children).forEach((child, idx) => {
        const active = kindConfig.models[idx]?.id === modelState.modelId
        child.classList.toggle('active', active)
        ;(child as HTMLElement).style.borderColor = active
          ? 'var(--mc-card-stroke-active, #5b8ff9)'
          : 'transparent'
      })
    }

    modelBtn.addEventListener('click', () => {
      const isOpen = modelPopup.style.display === 'block'
      closeAllPopups()
      if (!isOpen) openPopup(modelPopup)
    })

    // ---- 综合参数弹窗：按当前模型动态渲染所有参数分组 ----
    const paramPopup = document.createElement('div')
    paramPopup.className = 'mc-param-popup'
    paramPopup.style.position = 'absolute'
    paramPopup.style.left = `${PADDING}px`
    paramPopup.style.bottom = `${SELECTOR_H + GAP}px`
    paramPopup.style.width = 'calc(100% - 24px)'
    paramPopup.style.maxHeight = 'min(400px, calc(100% - 56px))'
    // 外层弹窗自身不滚动（打开时切为 flex 纵向布局，音色列表自动收缩内滚，保证只有一条滚动条）
    paramPopup.style.overflow = 'hidden'
    paramPopup.style.padding = '12px'
    paramPopup.style.boxSizing = 'border-box'
    paramPopup.style.borderRadius = '10px'
    paramPopup.style.background = 'var(--mc-card-bg, #262626)'
    paramPopup.style.border = '1px solid var(--mc-card-stroke, #3a3a3a)'
    paramPopup.style.boxShadow = '0 8px 24px rgba(0,0,0,0.35)'
    paramPopup.style.display = 'none'
    paramPopup.style.zIndex = String(CANVAS_Z_INDEX.IN_PANEL_POPUP)
    paramPopup.addEventListener('pointerdown', e => e.stopPropagation())
    container.appendChild(paramPopup)

    const refreshParamPopup = () => {
      paramPopup.innerHTML = ''
      const model = currentModel()
      // visibleWhen：只渲染当前取值下生效的参数组（切格式后弹层自动增减组）
      const params = visibleParamsOf(model)
      if (params.length === 0) {
        paramPopup.style.display = 'none'
        return
      }
      params.forEach(param => {
        const value = modelState.params[param.key] ?? param.defaultValue
        // 选项带试听音频时自动升级为音色列表（保留试听能力，不受宿主注入 kind 影响）
        const opts = param.options ?? param.selectOpt
        const hasPreview = !!opts && opts.some(opt => !!opt.previewUrl)
        if (param.kind === 'switch') {
          const group = this.buildParamSwitchGroup(param, value, newValue => {
            modelState.params[param.key] = newValue
            syncModelToNode()
            refreshParamBtn()
            refreshParamPopup()
            refreshCredit()
          })
          group.style.flexShrink = '0'
          paramPopup.appendChild(group)
        } else if (param.kind === 'voice-list' || hasPreview) {
          const group = this.buildParamVoiceListGroup(param, value, newValue => {
            modelState.params[param.key] = newValue
            syncModelToNode()
            refreshParamBtn()
            refreshParamPopup()
            refreshCredit()
          })
          // 音色组可收缩：空间不足时压缩列表高度由列表内部滚动
          group.style.flex = '1 1 auto'
          group.style.minHeight = '0'
          paramPopup.appendChild(group)
        } else {
          const group = this.buildParamChipGroup(param, value, newValue => {
            modelState.params[param.key] = newValue
            syncModelToNode()
            refreshParamBtn()
            refreshParamPopup()
            refreshCredit()
          })
          group.style.flexShrink = '0'
          paramPopup.appendChild(group)
        }
      })
    }

    paramBtn.addEventListener('click', () => {
      const isOpen = paramPopup.style.display !== 'none'
      closeAllPopups()
      if (!isOpen) {
        refreshParamPopup()
        openPopup(paramPopup)
        // 切为 flex 纵向布局：音色列表可自动收缩内滚，外层不出现滚动条
        paramPopup.style.display = 'flex'
        paramPopup.style.flexDirection = 'column'
        // 含音色列表的节点（音频）保持仅列表内滚；其余节点（图像/视频比例/分辨率等）参数组外层可滚动，确保内容全部可见
        paramPopup.style.overflow = paramPopup.querySelector('.mc-param-voice-list') ? 'hidden' : 'auto'
      }
    })

    // 初始化：仅补充缺失参数的默认值，避免覆盖从 node.props.model 恢复的已保存参数
    currentModel().params.forEach(p => {
      if (!(p.key in modelState.params)) {
        modelState.params[p.key] = p.defaultValue
      }
    })
    refreshParamBtn()

    // ---- 视频编辑节点：画面框选/标注/画笔结果为输入框内容（随画面操作实时回填） ----
    // 读取当前 videoedit 扩展 state（实时取 store，重绘后仍拿到最新数据）
    const readVE = (): {
      boxes: VideoEditRegionBox[]
      pins: VideoEditPin[]
      brushes: VideoEditBrush[]
      veDraw: boolean
      vePin: boolean
      veBrush: boolean
    } => {
      const live = this.getNode?.(node.id) ?? node
      const ve = (live.props as Record<string, unknown> | undefined | null)?.videoedit as
        | { regionBoxes?: VideoEditRegionBox[]; pins?: VideoEditPin[]; brushes?: VideoEditBrush[]; veDraw?: boolean; vePin?: boolean; veBrush?: boolean }
        | undefined
        | null
      return {
        boxes: ve?.regionBoxes ?? [],
        pins: ve?.pins ?? [],
        brushes: ve?.brushes ?? [],
        veDraw: !!ve?.veDraw,
        vePin: !!ve?.vePin,
        veBrush: !!ve?.veBrush
      }
    }
    const fmtNum = (v: number | undefined | null): string =>
      v == null || Number.isNaN(v) ? '—' : String(Number(Number(v).toFixed(2)))
    const serializeVE = (): string => {
      const { boxes, pins, brushes } = readVE()
      const lines: string[] = []
      if (boxes.length) {
        lines.push('【区域框】')
        boxes.forEach((b, i) => {
          lines.push(
            `${i + 1}. 位置(${fmtNum(b.x)}, ${fmtNum(b.y)}) 尺寸(${fmtNum(b.w)}×${fmtNum(b.h)})`
          )
        })
      }
      if (pins.length) {
        lines.push('【位置标记】')
        pins.forEach((p, i) => {
          lines.push(`${i + 1}. ${p.label || '未命名'} 位置(${fmtNum(p.x)}, ${fmtNum(p.y)})`)
        })
      }
      if (brushes.length) {
        lines.push('【画笔路线】')
        brushes.forEach((b, i) => {
          lines.push(
            `${i + 1}. ${b.points?.length ?? 0} 个描点 线宽 ${fmtNum(b.strokeWidth)} 颜色 ${b.color || VE_BRUSH_STROKE}`
          )
        })
      }
      return lines.join('\n')
    }
    /** 当前画面工具模式的提示文案（框选模式/标注模式/画笔模式/空闲） */
    const toolModeText = (): string => {
      const { veDraw, vePin, veBrush } = readVE()
      return veDraw ? '框选模式' : vePin ? '标注模式' : veBrush ? '画笔模式' : '空闲'
    }

    const refreshModelUI = () => {
      // 同步当前模型配置：补充新增参数的默认值
      const model = currentModel()
      model.params.forEach(p => {
        if (!(p.key in modelState.params)) {
          modelState.params[p.key] = p.defaultValue
        }
      })
      // Skill：只读输入框展示当前 Skill 的描述，随模型（Skill）切换刷新
      if (isSkill) {
        textarea.textContent = model.description || '该 Skill 暂无描述'
        autoResizeTextarea()
      }
      refreshModelBtn()
      refreshParamBtn()
      refreshCredit()
      // 视频编辑节点：刷新模式提示 + 把画面框选/标注/画笔结果序列化回填输入框
      if (isToolNode) {
        modeHint.textContent = toolModeText()
        // 正在焦点编辑时跳过，避免覆盖用户手动输入
        if (document.activeElement !== textarea) {
          const next = serializeVE()
          if (textarea.textContent !== next) {
            textarea.textContent = next
            autoResizeTextarea()
          }
        }
      }
    }

    return {
      inputContainer: container,
      textarea,
      thumbs,
      modeHint,
      paramsContainer: paramPopup,
      modelState,
      refreshModelUI,
      setSubmitting
    }
  }

  // -------------------- 内部方法 --------------------

  /** 绘制比例小矩形图标（canvas） */
  private buildRatioIconCanvas(ratio: string, width: number, height: number): HTMLCanvasElement {
    const parsed = parseRatio(ratio)
    const canvas = document.createElement('canvas')
    canvas.width = width * 2
    canvas.height = height * 2
    const ctx = canvas.getContext('2d')
    if (!ctx || !parsed) return canvas
    const { w, h } = parsed
    const rectW = w >= h ? width * 2 - 4 : ((width * 2 - 4) * w) / h
    const rectH = h >= w ? height * 2 - 4 : ((height * 2 - 4) * h) / w
    const x = (canvas.width - rectW) / 2
    const y = (canvas.height - rectH) / 2
    ctx.scale(2, 2)
    ctx.clearRect(0, 0, width, height)
    ctx.strokeStyle = 'currentColor'
    ctx.lineWidth = 1
    ctx.strokeRect(x / 2, y / 2, rectW / 2, rectH / 2)
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
    return canvas
  }

  /** 构建音频开关图标（on/off） */
  private buildAudioIcon(on: boolean): SVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('width', '14')
    svg.setAttribute('height', '14')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '2')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
    svg.style.display = 'block'

    const polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon')
    polygon.setAttribute('points', '11 5 6 9 2 9 2 15 6 15 11 19 11 5')
    svg.appendChild(polygon)

    if (on) {
      const wave = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      wave.setAttribute('d', 'M15.54 8.46a5 5 0 0 1 0 7.07')
      svg.appendChild(wave)
    } else {
      const line1 = document.createElementNS('http://www.w3.org/2000/svg', 'line')
      line1.setAttribute('x1', '23')
      line1.setAttribute('y1', '9')
      line1.setAttribute('x2', '17')
      line1.setAttribute('y2', '15')
      svg.appendChild(line1)
      const line2 = document.createElementNS('http://www.w3.org/2000/svg', 'line')
      line2.setAttribute('x1', '17')
      line2.setAttribute('y1', '9')
      line2.setAttribute('x2', '23')
      line2.setAttribute('y2', '15')
      svg.appendChild(line2)
    }

    return svg
  }

  /** 开始试听指定音色。返回是否成功开始播放 */
  private playVoicePreview(url: string, value: string, onChange: () => void): boolean {
    if (!url) return false
    if (this.previewAudio && this.previewVoiceValue === value) {
      this.stopVoicePreview()
      return false
    }
    this.stopVoicePreview()
    const audio = new Audio(url)
    audio.addEventListener('ended', () => this.stopVoicePreview())
    audio.addEventListener('pause', () => this.stopVoicePreview())
    audio.addEventListener('error', () => this.stopVoicePreview())
    audio.play().catch(() => this.stopVoicePreview())
    this.previewAudio = audio
    this.previewVoiceValue = value
    onChange()
    return true
  }

  /** 停止当前音色试听 */
  private stopVoicePreview(): void {
    if (this.previewAudio) {
      this.previewAudio.pause()
      this.previewAudio.src = ''
      this.previewAudio = null
    }
    this.previewVoiceValue = null
  }

  /** 构建音色试听图标（播放中/未播放） */
  private buildVoicePreviewIcon(playing: boolean): SVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('width', '14')
    svg.setAttribute('height', '14')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '2')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
    svg.style.display = 'block'

    if (playing) {
      // 播放中 → 暂停图标
      const line1 = document.createElementNS('http://www.w3.org/2000/svg', 'line')
      line1.setAttribute('x1', '9')
      line1.setAttribute('y1', '6')
      line1.setAttribute('x2', '9')
      line1.setAttribute('y2', '18')
      svg.appendChild(line1)
      const line2 = document.createElementNS('http://www.w3.org/2000/svg', 'line')
      line2.setAttribute('x1', '15')
      line2.setAttribute('y1', '6')
      line2.setAttribute('x2', '15')
      line2.setAttribute('y2', '18')
      svg.appendChild(line2)
    } else {
      // 未播放 → 播放三角
      svg.setAttribute('fill', 'currentColor')
      svg.setAttribute('stroke', 'none')
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      path.setAttribute('d', 'M8 5.5v13l11-6.5z')
      svg.appendChild(path)
    }

    return svg
  }

  /**
   * 构建模型卡片。cost 位按 model.costTable + 当前参数快照动态计算；无 costTable 时回落到静态 cost。
   * 返回的卡片挂载 __refreshCost，参数变更后由 refreshCredit 统一刷新，避免多节点串档（始终以当前面板参数快照为准）。
   */
  private buildModelCard(
    model: import('./hbcanvas-model-config').ModelConfig,
    active: boolean,
    getParams: () => Record<string, string>
  ): HTMLDivElement {
    const card = document.createElement('div')
    card.className = 'mc-model-card'
    card.style.display = 'flex'
    card.style.alignItems = 'center'
    card.style.justifyContent = 'space-between'
    card.style.gap = '8px'
    card.style.padding = '10px 12px'
    card.style.marginBottom = '8px'
    card.style.borderRadius = '8px'
    card.style.background = active ? 'rgba(133,206,97,0.12)' : 'rgba(255,255,255,0.04)'
    card.style.border = `1px solid ${active ? 'var(--mc-card-stroke-active, #5b8ff9)' : 'transparent'}`
    card.style.cursor = 'pointer'
    card.style.transition = 'background 0.15s ease'

    const main = document.createElement('div')
    main.style.display = 'flex'
    main.style.flexDirection = 'column'
    main.style.gap = '2px'
    main.style.minWidth = '0'
    main.style.flex = '1'

    const titleRow = document.createElement('div')
    titleRow.style.display = 'flex'
    titleRow.style.alignItems = 'center'
    titleRow.style.gap = '6px'
    titleRow.style.minWidth = '0'

    const icon = document.createElement('span')
    icon.textContent = '◆'
    icon.style.color = 'var(--mc-card-stroke-active, #5b8ff9)'
    icon.style.fontSize = '12px'
    icon.style.flexShrink = '0'
    titleRow.appendChild(icon)

    const name = document.createElement('span')
    name.textContent = model.name
    name.title = model.name
    name.style.color = 'var(--mc-text-primary, #e5e7eb)'
    name.style.fontSize = '13px'
    name.style.fontWeight = '500'
    // 长名单行省略（注入 Skill 名可能很长），悬停经 title 显示全名
    name.style.minWidth = '0'
    name.style.overflow = 'hidden'
    name.style.textOverflow = 'ellipsis'
    name.style.whiteSpace = 'nowrap'
    titleRow.appendChild(name)

    if (model.tag) {
      const tag = document.createElement('span')
      tag.textContent = model.tag
      tag.style.padding = '0 5px'
      tag.style.height = '16px'
      tag.style.lineHeight = '16px'
      tag.style.borderRadius = '4px'
      tag.style.background = 'rgba(91, 143, 249, 0.2)'
      tag.style.color = '#7eb8ff'
      tag.style.fontSize = '10px'
      tag.style.whiteSpace = 'nowrap'
      tag.style.flexShrink = '0'
      titleRow.appendChild(tag)
    }

    main.appendChild(titleRow)

    if (model.description) {
      const desc = document.createElement('span')
      desc.textContent = model.description
      desc.title = model.description
      desc.style.color = 'var(--mc-text-secondary, #9ca3af)'
      desc.style.fontSize = '11px'
      desc.style.overflow = 'hidden'
      desc.style.textOverflow = 'ellipsis'
      desc.style.whiteSpace = 'nowrap'
      main.appendChild(desc)
    }

    card.appendChild(main)

    // 成本展示：优先按 costTable + 参数快照动态计算，未配置时回落静态 cost
    if (model.cost || model.costTable) {
      const cost = document.createElement('span')
      const refreshCost = () => {
        cost.textContent = formatModelCost(computeModelCost(model, getParams()), model)
      }
      refreshCost()
      cost.style.color = 'var(--mc-text-secondary, #9ca3af)'
      cost.style.fontSize = '11px'
      cost.style.whiteSpace = 'nowrap'
      cost.style.flexShrink = '0'
      card.appendChild(cost)
      // 供参数变更后统一刷新（挂在卡片上，由 refreshCredit 批量调用）
      ;(card as unknown as { __refreshCost?: () => void }).__refreshCost = refreshCost
    }

    card.addEventListener('mouseenter', () => {
      if (!card.classList.contains('active')) {
        card.style.background = 'rgba(255,255,255,0.08)'
      }
    })
    card.addEventListener('mouseleave', () => {
      if (!card.classList.contains('active')) {
        card.style.background = 'rgba(255,255,255,0.04)'
      }
    })

    return card
  }

  /** 构建参数分组按钮网格（可折叠：标题行显示当前选中值，点击展开/收起；select 形态归一化后也走此渲染） */
  private buildParamChipGroup(
    param: import('./hbcanvas-model-config').ModelParamGroup,
    currentValue: string,
    onChange: (value: string) => void
  ): HTMLDivElement {
    const group = document.createElement('div')
    group.style.marginBottom = '12px'

    // 兼容宿主注入的 select/selectOpt 形态：归一化到 options
    const options = param.options ?? param.selectOpt
    if (!options || options.length === 0) {
      const titleFallback = document.createElement('div')
      titleFallback.textContent = param.label
      titleFallback.style.color = 'var(--mc-text-secondary, #9ca3af)'
      titleFallback.style.fontSize = '12px'
      group.appendChild(titleFallback)
      console.warn(`[mirror-canvas] 参数 "${param.label}"(${param.key}) 缺少可选项 options/selectOpt，已跳过选项渲染`)
      return group
    }

    // 可折叠标题行：参数名 + 当前选中值 + 展开箭头
    const header = document.createElement('button')
    header.type = 'button'
    header.style.display = 'flex'
    header.style.alignItems = 'center'
    header.style.justifyContent = 'space-between'
    header.style.width = '100%'
    header.style.padding = '0'
    header.style.border = 'none'
    header.style.background = 'transparent'
    header.style.cursor = 'pointer'
    header.style.marginBottom = '8px'

    const title = document.createElement('span')
    title.textContent = param.label
    title.style.color = 'var(--mc-text-secondary, #9ca3af)'
    title.style.fontSize = '12px'
    header.appendChild(title)

    const right = document.createElement('span')
    right.style.display = 'flex'
    right.style.alignItems = 'center'
    right.style.gap = '6px'

    const selected = options.find(opt => opt.value === currentValue)
    const selectedLabel = document.createElement('span')
    selectedLabel.textContent = selected ? selected.label : '默认'
    selectedLabel.style.color = 'var(--mc-text-primary, #e5e7eb)'
    selectedLabel.style.fontSize = '12px'
    right.appendChild(selectedLabel)

    const arrow = document.createElement('span')
    arrow.textContent = '▸'
    arrow.style.color = 'var(--mc-text-secondary, #9ca3af)'
    arrow.style.fontSize = '10px'
    arrow.style.transition = 'transform 0.15s ease'
    right.appendChild(arrow)
    header.appendChild(right)
    group.appendChild(header)

    const grid = document.createElement('div')
    // 默认展开（点击标题可折叠），比例/分辨率等参数分组始终平铺展示
    grid.style.display = 'grid'
    grid.style.gridTemplateColumns = `repeat(auto-fill, minmax(56px, 1fr))`
    grid.style.gap = '8px'
    group.appendChild(grid)

    header.addEventListener('click', () => {
      const expanded = grid.style.display !== 'none'
      grid.style.display = expanded ? 'none' : 'grid'
      arrow.style.transform = expanded ? '' : 'rotate(90deg)'
    })
    if (grid.style.display !== 'none') arrow.style.transform = 'rotate(90deg)'

    const isRatio = param.key === 'ratio'

    options.forEach(opt => {
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.style.display = 'flex'
      chip.style.flexDirection = 'column'
      chip.style.alignItems = 'center'
      chip.style.justifyContent = 'center'
      chip.style.gap = '2px'
      chip.style.height = isRatio ? '40px' : '30px'
      chip.style.padding = '4px'
      chip.style.border = `1px solid ${opt.value === currentValue ? 'var(--mc-text-primary, #e5e7eb)' : 'var(--mc-card-stroke, #3a3a3a)'}`
      chip.style.borderRadius = '6px'
      chip.style.background = opt.value === currentValue ? 'rgba(255,255,255,0.12)' : 'transparent'
      chip.style.color = 'var(--mc-text-primary, #e5e7eb)'
      chip.style.fontSize = '12px'
      chip.style.cursor = 'pointer'
      chip.style.boxSizing = 'border-box'

      if (isRatio && opt.ratio) {
        const icon = this.buildRatioIconCanvas(opt.ratio, 14, 14)
        chip.appendChild(icon)
      }

      const label = document.createElement('span')
      label.textContent = opt.label
      label.style.whiteSpace = 'nowrap'
      chip.appendChild(label)

      chip.addEventListener('click', () => {
        // 点击当前已选中的 chip：取消选中，回落默认值
        if (opt.value === currentValue) onChange(param.defaultValue)
        else onChange(opt.value)
      })
      grid.appendChild(chip)
    })

    return group
  }

  /** 构建开关参数组 */
  private buildParamSwitchGroup(
    param: import('./hbcanvas-model-config').ModelParamGroup,
    currentValue: string,
    onChange: (value: string) => void
  ): HTMLDivElement {
    const group = document.createElement('div')
    group.style.marginBottom = '12px'
    group.style.display = 'flex'
    group.style.alignItems = 'center'
    group.style.justifyContent = 'space-between'

    const title = document.createElement('div')
    title.textContent = param.label
    title.style.color = 'var(--mc-text-secondary, #9ca3af)'
    title.style.fontSize = '12px'
    group.appendChild(title)

    const isOn = currentValue === 'on'
    const track = document.createElement('button')
    track.type = 'button'
    track.style.display = 'flex'
    track.style.alignItems = 'center'
    track.style.width = '44px'
    track.style.height = '24px'
    track.style.padding = '2px'
    track.style.border = 'none'
    track.style.borderRadius = '12px'
    track.style.background = isOn ? 'var(--mc-card-stroke-active, #5b8ff9)' : 'var(--mc-card-stroke, #3a3a3a)'
    track.style.cursor = 'pointer'
    track.style.transition = 'background 0.15s ease'
    track.style.boxSizing = 'border-box'

    const knob = document.createElement('span')
    knob.style.display = 'block'
    knob.style.width = '20px'
    knob.style.height = '20px'
    knob.style.borderRadius = '50%'
    knob.style.background = '#ffffff'
    knob.style.transform = isOn ? 'translateX(20px)' : 'translateX(0)'
    knob.style.transition = 'transform 0.15s ease'
    track.appendChild(knob)

    const label = document.createElement('span')
    label.textContent = isOn ? (param.onLabel ?? '开启') : (param.offLabel ?? '静音')
    label.style.color = 'var(--mc-text-primary, #e5e7eb)'
    label.style.fontSize = '12px'
    label.style.marginLeft = '8px'
    label.style.minWidth = '36px'
    label.style.textAlign = 'right'

    track.addEventListener('click', () => {
      const next = isOn ? 'off' : 'on'
      onChange(next)
    })

    const right = document.createElement('div')
    right.style.display = 'flex'
    right.style.alignItems = 'center'
    right.appendChild(track)
    right.appendChild(label)
    group.appendChild(right)

    return group
  }

  /** 构建音色列表参数组（组可弹性收缩 + 列表内部滚动，避免外层弹窗出现第二条滚动条） */
  private buildParamVoiceListGroup(
    param: import('./hbcanvas-model-config').ModelParamGroup,
    currentValue: string,
    onChange: (value: string) => void
  ): HTMLDivElement {
    const group = document.createElement('div')
    group.style.marginBottom = '12px'
    group.style.display = 'flex'
    group.style.flexDirection = 'column'
    group.style.overflow = 'hidden'

    if (!param.options || param.options.length === 0) {
      const titleFallback = document.createElement('div')
      titleFallback.textContent = param.label
      titleFallback.style.color = 'var(--mc-text-secondary, #9ca3af)'
      titleFallback.style.fontSize = '12px'
      group.appendChild(titleFallback)
      console.warn(`[mirror-canvas] 音色参数 "${param.label}"(${param.key}) 缺少可选项 options/selectOpt，已跳过列表渲染`)
      return group
    }
    // 兼容宿主注入的 selectOpt 形态：归一化到 options
    const options = param.options.length > 0 ? param.options : param.selectOpt
    if (!options || options.length === 0) {
      console.warn(`[mirror-canvas] 音色参数 "${param.label}"(${param.key}) 缺少可选项 options/selectOpt，已跳过列表渲染`)
      return group
    }

    // 可折叠标题行：参数名 + 当前选中音色 + 展开箭头
    const selectedOpt = options.find(opt => opt.value === currentValue)
    const header = document.createElement('button')
    header.type = 'button'
    header.style.display = 'flex'
    header.style.alignItems = 'center'
    header.style.justifyContent = 'space-between'
    header.style.width = '100%'
    header.style.padding = '0'
    header.style.border = 'none'
    header.style.background = 'transparent'
    header.style.cursor = 'pointer'
    header.style.marginBottom = '8px'

    const title = document.createElement('span')
    title.textContent = param.label
    title.style.color = 'var(--mc-text-secondary, #9ca3af)'
    title.style.fontSize = '12px'
    header.appendChild(title)

    const right = document.createElement('span')
    right.style.display = 'flex'
    right.style.alignItems = 'center'
    right.style.gap = '6px'

    const selectedLabel = document.createElement('span')
    selectedLabel.textContent = selectedOpt ? selectedOpt.label : '默认'
    selectedLabel.style.color = 'var(--mc-text-primary, #e5e7eb)'
    selectedLabel.style.fontSize = '12px'
    right.appendChild(selectedLabel)

    const arrow = document.createElement('span')
    arrow.textContent = '▾'
    arrow.style.color = 'var(--mc-text-secondary, #9ca3af)'
    arrow.style.fontSize = '10px'
    right.appendChild(arrow)
    header.appendChild(right)
    header.style.flexShrink = '0'
    group.appendChild(header)

    const list = document.createElement('div')
    list.className = 'mc-param-voice-list'
    list.style.display = 'flex'
    list.style.flexDirection = 'column'
    list.style.gap = '8px'
    // 列表弹性填充剩余空间并内部滚动：外层弹窗永远只有这一条滚动条
    list.style.flex = '1 1 auto'
    list.style.minHeight = '0'
    list.style.overflowY = 'auto'
    // 给滚动条留出呼吸空间，避免 thumb 贴住音色卡片
    list.style.paddingRight = '4px'
    group.appendChild(list)

    header.addEventListener('click', () => {
      const expanded = list.style.display !== 'none'
      list.style.display = expanded ? 'none' : 'flex'
      arrow.textContent = expanded ? '▸' : '▾'
    })

    const refreshList = () => {
      list.innerHTML = ''
      options.forEach(opt => {
        const active = opt.value === currentValue
        const isPlaying = this.previewVoiceValue === opt.value

        const row = document.createElement('div')
        row.style.display = 'flex'
        row.style.alignItems = 'center'
        row.style.justifyContent = 'space-between'
        row.style.gap = '10px'
        row.style.padding = '10px 12px'
        row.style.borderRadius = '8px'
        row.style.background = active ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.04)'
        row.style.border = `1px solid ${active ? 'var(--mc-card-stroke-active, #5b8ff9)' : 'transparent'}`
        row.style.cursor = 'pointer'
        row.style.transition = 'background 0.15s ease'

        // 左侧：试听图标 + 音色名
        const left = document.createElement('div')
        left.style.display = 'flex'
        left.style.alignItems = 'center'
        left.style.gap = '10px'
        left.style.minWidth = '0'

        const previewBtn = document.createElement('button')
        previewBtn.type = 'button'
        previewBtn.style.display = 'flex'
        previewBtn.style.alignItems = 'center'
        previewBtn.style.justifyContent = 'center'
        previewBtn.style.width = '30px'
        previewBtn.style.height = '30px'
        previewBtn.style.border = '1px solid var(--mc-card-stroke, #3a3a3a)'
        previewBtn.style.borderRadius = '6px'
        previewBtn.style.background = 'rgba(255,255,255,0.1)'
        previewBtn.style.color = 'var(--mc-text-primary, #e5e7eb)'
        previewBtn.style.cursor = opt.previewUrl ? 'pointer' : 'not-allowed'
        previewBtn.style.flexShrink = '0'
        previewBtn.style.opacity = opt.previewUrl ? '1' : '0.4'
        previewBtn.title = opt.previewUrl ? '试听' : '暂无试听'
        const icon = this.buildVoicePreviewIcon(isPlaying)
        icon.style.color = 'inherit'
        previewBtn.appendChild(icon)
        previewBtn.addEventListener('click', e => {
          e.stopPropagation()
          if (!opt.previewUrl) return
          const started = this.playVoicePreview(opt.previewUrl, opt.value, refreshList)
          if (!started) refreshList()
        })
        left.appendChild(previewBtn)

        const name = document.createElement('span')
        name.textContent = opt.label
        name.style.color = 'var(--mc-text-primary, #e5e7eb)'
        name.style.fontSize = '13px'
        name.style.fontWeight = active ? '500' : '400'
        name.style.whiteSpace = 'nowrap'
        name.style.overflow = 'hidden'
        name.style.textOverflow = 'ellipsis'
        left.appendChild(name)

        // 右侧：meta + 选择按钮
        const right = document.createElement('div')
        right.style.display = 'flex'
        right.style.alignItems = 'center'
        right.style.gap = '10px'
        right.style.flexShrink = '0'

        if (opt.meta) {
          const meta = document.createElement('span')
          meta.textContent = opt.meta
          meta.style.color = 'var(--mc-text-secondary, #9ca3af)'
          meta.style.fontSize = '11px'
          meta.style.whiteSpace = 'nowrap'
          right.appendChild(meta)
        }

        const selectBtn = document.createElement('button')
        selectBtn.type = 'button'
        selectBtn.style.height = '26px'
        selectBtn.style.padding = '0 12px'
        selectBtn.style.border = active ? 'none' : '1px solid var(--mc-card-stroke, #3a3a3a)'
        selectBtn.style.borderRadius = '13px'
        selectBtn.style.background = active ? 'var(--mc-text-primary, #e5e7eb)' : 'transparent'
        selectBtn.style.color = active ? 'var(--mc-card-bg, #262626)' : 'var(--mc-text-primary, #e5e7eb)'
        selectBtn.style.fontSize = '12px'
        selectBtn.style.cursor = 'pointer'
        selectBtn.textContent = active ? '已选' : '选择'
        right.appendChild(selectBtn)

        row.appendChild(left)
        row.appendChild(right)

        row.addEventListener('mouseenter', () => {
          if (!active) row.style.background = 'rgba(255,255,255,0.08)'
        })
        row.addEventListener('mouseleave', () => {
          if (!active) row.style.background = 'rgba(255,255,255,0.04)'
        })
        row.addEventListener('click', () => {
          this.stopVoicePreview()
          onChange(opt.value)
        })

        list.appendChild(row)
      })
    }

    refreshList()
    return group
  }

  /**
   * 渲染当前节点的参考素材缩略图（仅连线接入的源节点，只读展示）：
   * 生成调用时这些节点的媒体作为参考素材（有图像参考 → 图生图/图生视频；无 → 文生图/文生视频）。
   */
  private renderReferences(nodeId: string): void {
    const entry = this.entries.get(nodeId)
    if (!entry) return
    const refs = this.getReferenceNodes ? this.getReferenceNodes(nodeId) : []
    // 资产节点（角色/场景/道具）：勾选了多张参考图时展开为多个缩略图
    const items: RefThumbItem[] = []
    for (const ref of refs) {
      if (isAssetKind(ref.kind)) {
        const list = getAssetRefVariants(ref)
        if (list.length > 1) {
          list.forEach(v => items.push({ node: ref, src: v.url }))
        } else {
          items.push({ node: ref, src: list[0]?.url })
        }
        continue
      }
      items.push({ node: ref })
    }
    entry.thumbs.innerHTML = ''
    if (items.length === 0) {
      const empty = document.createElement('div')
      empty.textContent = '暂无参考'
      empty.style.color = 'var(--mc-text-secondary, #9ca3af)'
      empty.style.fontSize = '11px'
      empty.style.lineHeight = `${THUMB_SIZE}px`
      entry.thumbs.appendChild(empty)
    } else if (items.length <= MAX_VISIBLE_THUMBS) {
      items.forEach(item => {
        entry.thumbs.appendChild(this.buildReferenceThumb(item.node, nodeId, false, item.src))
      })
    } else {
      // 参考数量超出展示区域：只展示前 MAX_VISIBLE_THUMBS-1 个，其余折叠进"+N"占位，hover 浮窗查看
      const visible = items.slice(0, MAX_VISIBLE_THUMBS - 1)
      const hidden = items.slice(MAX_VISIBLE_THUMBS - 1)
      visible.forEach(item => {
        entry.thumbs.appendChild(this.buildReferenceThumb(item.node, nodeId, false, item.src))
      })
      entry.thumbs.appendChild(this.buildMoreThumb(hidden, nodeId))
    }
    this.updateModeHint(nodeId)
    // 控制类型按钮与参考可用性联动刷新（连线变化 / 重新选中面板时都会走到这里）
    this.controlTypeRefreshers.get(nodeId)?.()
  }

  /** 刷新"将调用"生成路径提示（与当前参考素材实时联动） */
  private updateModeHint(nodeId: string): void {
    const entry = this.entries.get(nodeId)
    if (!entry) return
    entry.modeHint.textContent = this.getGenModeHint
      ? `将调用：${this.getGenModeHint(nodeId)}`
      : ''
  }

  /** 构建单个参考节点的缩略图元素（srcOverride：资产节点勾选的多张参考图各自指定图片） */
  private buildReferenceThumb(
    node: CanvasNodeData,
    activeNodeId: string,
    readOnly = false,
    srcOverride?: string
  ): HTMLDivElement {
    const thumb = document.createElement('div')
    thumb.style.width = `${THUMB_SIZE}px`
    thumb.style.height = `${THUMB_SIZE}px`
    thumb.style.borderRadius = '6px'
    thumb.style.border = '1px solid var(--mc-card-stroke, #3a3a3a)'
    thumb.style.overflow = 'hidden'
    thumb.style.position = 'relative'
    thumb.style.display = 'flex'
    thumb.style.alignItems = 'center'
    thumb.style.justifyContent = 'center'
    thumb.style.background = 'rgba(255,255,255,0.06)'
    thumb.title = node.name || node.kind

    switch (node.kind) {
      case 'text':
        thumb.appendChild(this.buildIconThumb('T', 'var(--mc-text-primary, #e5e7eb)', 22, 700))
        break
      case 'image':
      case 'character':
      case 'scene':
      case 'prop': {
        // 资产节点（角色/场景/道具）：缩略图取勾选的参考图；未勾选回落当前选中变体/封面
        const src =
          srcOverride ?? (node.kind === 'image' ? node.mediaUrl : getAssetActiveVariant(node)?.url)
        if (src) {
          const img = document.createElement('img')
          img.src = src
          img.style.width = '100%'
          img.style.height = '100%'
          img.style.objectFit = 'cover'
          img.alt = node.name || 'image'
          img.draggable = false
          // 加载失败（坏链/空图）回退图标，不显示浏览器破图
          img.onerror = () => {
            img.remove()
            thumb.appendChild(this.buildSvgThumb(IMAGE_ICON_SVG))
          }
          thumb.appendChild(img)
        } else {
          thumb.appendChild(this.buildSvgThumb(IMAGE_ICON_SVG))
        }
        break
      }
      case 'video': {
        const cover = node.cover || node.mediaUrl
        if (cover) {
          const img = document.createElement('img')
          img.src = cover
          img.style.width = '100%'
          img.style.height = '100%'
          img.style.objectFit = 'cover'
          img.alt = node.name || 'video'
          img.draggable = false
          // 封面加载失败（坏链/空图）回退图标，不显示浏览器破图
          img.onerror = () => {
            img.remove()
            thumb.appendChild(this.buildSvgThumb(VIDEO_ICON_SVG))
          }
          thumb.appendChild(img)
        } else {
          thumb.appendChild(this.buildSvgThumb(VIDEO_ICON_SVG))
        }
        // 叠加播放三角标识，区分视频与图片
        thumb.appendChild(this.buildPlayOverlay())
        break
      }
      case 'audio':
        thumb.appendChild(this.buildSvgThumb(AUDIO_ICON_SVG))
        break
      case 'script':
        // 脚本节点参考项：笔记本图标（表格式脚本，无媒体预览）
        thumb.appendChild(this.buildSvgThumb(SCRIPT_ICON_SVG))
        break
      case 'group':
        thumb.appendChild(this.buildIconThumb('G', 'var(--mc-text-secondary, #9ca3af)', 20, 600))
        break
      case 'start':
        thumb.appendChild(this.buildIconThumb('▶', 'var(--mc-accent, #22c55e)', 20, 700))
        break
      case 'skill':
        thumb.appendChild(this.buildIconThumb('✦', 'var(--mc-accent, #22c55e)', 20, 700))
        break
      case 'storyboard':
        thumb.appendChild(this.buildIconThumb('故', 'var(--mc-accent, #22c55e)', 20, 700))
        break
    }
    // 右上角小关闭按钮：hover 缩略图时显示，点击断开当前节点与该参考节点的连接
    // 只读模式（浮窗内展示）不显示断开按钮
    if (!readOnly) {
      const closeBtn = this.buildRemoveRefButton(activeNodeId, node.id)
      thumb.appendChild(closeBtn)
      thumb.addEventListener('mouseenter', () => {
        closeBtn.style.opacity = '1'
      })
      thumb.addEventListener('mouseleave', () => {
        closeBtn.style.opacity = '0'
      })
    }
    return thumb
  }

  /** 参考数量超出展示区域时的"+N"占位，hover 浮窗展示全部被折叠的缩略图 */
  private buildMoreThumb(hiddenRefs: RefThumbItem[], activeNodeId: string): HTMLDivElement {
    const more = document.createElement('div')
    more.style.width = `${THUMB_SIZE}px`
    more.style.height = `${THUMB_SIZE}px`
    more.style.borderRadius = '6px'
    more.style.border = '1px dashed var(--mc-card-stroke, #3a3a3a)'
    more.style.display = 'flex'
    more.style.alignItems = 'center'
    more.style.justifyContent = 'center'
    more.style.background = 'rgba(255,255,255,0.04)'
    more.style.cursor = 'pointer'
    more.style.color = 'var(--mc-text-secondary, #9ca3af)'
    more.style.fontSize = `${THUMB_SIZE / 3}px`
    more.style.fontWeight = '700'
    more.style.position = 'relative'
    more.title = `更多参考（${hiddenRefs.length}）`
    more.textContent = `+${hiddenRefs.length}`

    // 浮窗：hover 时在"更多"占位上方展示全部被折叠的参考
    const pop = document.createElement('div')
    pop.className = 'mc-ref-popup'
    pop.style.display = 'none'
    pop.style.position = 'absolute'
    pop.style.zIndex = '999'
    pop.style.background = 'var(--mc-surface, #1f1f1f)'
    pop.style.border = '1px solid var(--mc-card-stroke, #3a3a3a)'
    pop.style.borderRadius = '8px'
    pop.style.padding = `${GAP}px`
    pop.style.boxShadow = '0 8px 24px rgba(0,0,0,0.45)'
    pop.style.flexWrap = 'wrap'
    pop.style.bottom = `calc(100% + ${GAP}px)`
    pop.style.left = '50%'
    pop.style.transform = 'translateX(-50%)'

    const popInner = document.createElement('div')
    popInner.style.display = 'flex'
    popInner.style.flexWrap = 'wrap'
    popInner.style.gap = `${GAP}px`
    popInner.style.maxWidth = '280px'
    hiddenRefs.forEach(ref => {
      popInner.appendChild(this.buildReferenceThumb(ref.node, activeNodeId, true, ref.src))
    })
    pop.appendChild(popInner)
    more.appendChild(pop)

    more.addEventListener('mouseenter', () => {
      pop.style.display = 'block'
    })
    more.addEventListener('mouseleave', () => {
      pop.style.display = 'none'
    })
    return more
  }

  /** 构建参考缩略图右上角"断开连接"小关闭按钮（hover 时显示） */
  private buildRemoveRefButton(activeNodeId: string, refNodeId: string): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.style.position = 'absolute'
    btn.style.top = '2px'
    btn.style.right = '2px'
    btn.style.width = '14px'
    btn.style.height = '14px'
    btn.style.padding = '0'
    btn.style.border = 'none'
    btn.style.borderRadius = '50%'
    btn.style.background = 'rgba(0,0,0,0.62)'
    btn.style.display = 'flex'
    btn.style.alignItems = 'center'
    btn.style.justifyContent = 'center'
    btn.style.cursor = 'pointer'
    btn.style.opacity = '0'
    btn.style.transition = 'opacity 0.15s'
    btn.style.zIndex = '2'
    btn.title = '断开连接'
    btn.innerHTML =
      '<svg width="7" height="7" viewBox="0 0 8 8"><path d="M1.5 1.5 L6.5 6.5 M6.5 1.5 L1.5 6.5" stroke="#fff" stroke-width="1.3" stroke-linecap="round"/></svg>'
    btn.addEventListener('mouseenter', () => {
      btn.style.background = 'rgba(180,40,40,0.85)'
    })
    btn.addEventListener('mouseleave', () => {
      btn.style.background = 'rgba(0,0,0,0.62)'
    })
    btn.addEventListener('click', e => {
      e.stopPropagation()
      this.onRemoveReference?.(activeNodeId, refNodeId)
    })
    return btn
  }

  /** 构建文字图标缩略图（如 "T" / "G"） */
  private buildIconThumb(
    char: string,
    color: string,
    fontSize: number,
    fontWeight: number
  ): HTMLSpanElement {
    const span = document.createElement('span')
    span.textContent = char
    span.style.color = color
    span.style.fontSize = `${fontSize}px`
    span.style.fontWeight = String(fontWeight)
    span.style.lineHeight = '1'
    return span
  }

  /** 构建 SVG 图标缩略图 */
  private buildSvgThumb(svg: string): HTMLSpanElement {
    const span = document.createElement('span')
    span.style.display = 'flex'
    span.style.alignItems = 'center'
    span.style.justifyContent = 'center'
    span.style.width = '24px'
    span.style.height = '24px'
    span.style.color = 'var(--mc-text-secondary, #9ca3af)'
    span.innerHTML = svg
    return span
  }

  /** 视频缩略图右下角播放三角叠加层 */
  private buildPlayOverlay(): HTMLDivElement {
    const overlay = document.createElement('div')
    overlay.style.position = 'absolute'
    overlay.style.right = '2px'
    overlay.style.bottom = '2px'
    overlay.style.width = '14px'
    overlay.style.height = '14px'
    overlay.style.borderRadius = '3px'
    overlay.style.background = 'rgba(0,0,0,0.55)'
    overlay.style.display = 'flex'
    overlay.style.alignItems = 'center'
    overlay.style.justifyContent = 'center'
    overlay.innerHTML =
      '<svg width="8" height="8" viewBox="0 0 8 8" fill="white"><path d="M2 1 L7 4 L2 7 Z"/></svg>'
    return overlay
  }

  /**
   * 获取节点卡片左上角在视口中的屏幕坐标（position:fixed 基准）。
   *
   * 坐标换算链路（与 operations.clientToWorld 严格互逆，与 getTitleScreenRect 同源）：
   *  1. getCardBounds 读取卡片真实存储位置 group.__.x / __.y（= node.x/y 同一空间）；
   *  2. worldToClient 把世界坐标转为视口坐标（world * scale + leafer.x/y + canvas 偏移），
   *     内部用 Leafer 的 getClientPointByWorld，自动叠加 canvas 在页面中的偏移。
   *
   * ⚠️ 禁止使用 group.getWorldPoint({0,0})：它走 Leafer 的 layout 变换，含标题(y=-28)、
   *    连接点感应区(x=-48) 扩展出的 boxBounds 偏移，会让面板相对卡片出现系统性偏移
   *    （约 28px 垂直 / 48px 水平）。也不能用 group.x/y（同样含 boxBounds 偏移），
   *    必须走 getCardBounds -> __.x/__.y。
   */
  private getCardScreenPosition(group: Group): { x: number; y: number } | null {
    const bounds = this.operations.getCardBounds(group)
    return this.operations.worldToClient(bounds.x, bounds.y)
  }
}
