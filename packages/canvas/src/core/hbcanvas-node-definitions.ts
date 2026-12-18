/**
 * 画布内置节点定义
 * 每种节点类型（text/image/audio/video/group）在此声明：
 *  - 元信息（名称、图标、默认尺寸）
 *  - build 方法：根据 CanvasNodeData + 主题色，构造对应的 Leafer Group
 *
 * 设计约定（参考图风格）：
 *  - 所有节点统一尺寸（480 x 300），新增类型时保持一致
 *  - 标题作为 Group 子元素浮在卡片**正上方外侧**，随节点拖动/移动一起变化
 *  - 卡片默认填充为**灰色**（不带蓝色调），仅在选中时切换为 accent 描边
 *  - Group 整体 hittable，可被点击和拖动
 */
import { Group, Rect, Text, Path, Image, Canvas, Line, Ellipse, Box } from 'leafer-ui'
import { resolveImageSource, getVideoPosterSource, computeImageTarget } from './hbcanvas-image-cache'
import { isGifNodePaused, isGifSource } from './hbcanvas-gif-player'
import { getAudioPeaks, peekAudioPeaks } from './hbcanvas-audio-wave'
import type {
  AssetVariant,
  CanvasNodeData,
  CanvasThemeColors,
  GenHistoryEntry,
  NodeKind,
  ScriptTableData,
  ScriptTableRow,
  StoryAssetItem,
  StoryStageData,
  StoryStageKey,
  StoryboardProps,
  VideoEditProps,
  VideoEditRegionBox,
  VideoEditPin,
  VideoEditBrush
} from './hbcanvas-types'
import { marked } from 'marked'

/** 统一卡片尺寸 */
export const UNIFIED_CARD_SIZE = { width: 480, height: 300 } as const

/** 资产节点（角色/场景/道具）默认尺寸：左侧封面 + 右侧变体网格的大面板 */
export const ASSET_CARD_SIZE = { width: 620, height: 380 } as const

/** 资产节点类型 */
export type AssetKind = 'character' | 'scene' | 'prop'

/** 资产节点的信息字段（名称/性别/年龄/设定 等，按类型定制；存于 props.info） */
export interface AssetInfoField {
  key: string
  label: string
  placeholder: string
}

/** 资产节点元信息：标题、变体单位、属性名与提示、信息字段（绘制与编辑弹窗共用） */
export const ASSET_KIND_META: Record<
  AssetKind,
  {
    title: string
    unit: string
    attrLabel: string
    attrPlaceholder: string
    /** 信息字段：首个为名称，其余为属性（性别/年龄/设定 等） */
    fields: AssetInfoField[]
  }
> = {
  character: {
    title: '角色节点',
    unit: '视图',
    attrLabel: '年龄 / 服装',
    attrPlaceholder: '如：少年 · 常服',
    fields: [
      { key: 'name', label: '名称', placeholder: '如：林小满' },
      { key: 'gender', label: '性别', placeholder: '如：女' },
      { key: 'age', label: '年龄', placeholder: '如：16' },
      { key: 'setting', label: '设定', placeholder: '性格 / 背景 / 外观等' }
    ]
  },
  scene: {
    title: '场景节点',
    unit: '视角',
    attrLabel: '视角',
    attrPlaceholder: '如：俯视 / 夜景',
    fields: [
      { key: 'name', label: '名称', placeholder: '如：旧城夜市' },
      { key: 'time', label: '时间', placeholder: '如：深夜' },
      { key: 'mood', label: '氛围', placeholder: '如：喧闹 / 潮湿' },
      { key: 'setting', label: '设定', placeholder: '环境 / 材质 / 光影等' }
    ]
  },
  prop: {
    title: '道具节点',
    unit: '状态',
    attrLabel: '状态',
    attrPlaceholder: '如：破损 / 发光',
    fields: [
      { key: 'name', label: '名称', placeholder: '如：青铜罗盘' },
      { key: 'category', label: '类型', placeholder: '如：法器' },
      { key: 'material', label: '材质', placeholder: '如：青铜' },
      { key: 'setting', label: '设定', placeholder: '用途 / 来历 / 细节等' }
    ]
  }
}

/** 是否为资产节点类型（角色/场景/道具） */
export function isAssetKind(kind: NodeKind): kind is AssetKind {
  return kind === 'character' || kind === 'scene' || kind === 'prop'
}

/** 读取节点的变体列表（缺失/非法时返回空数组） */
export function getAssetVariants(node: CanvasNodeData): AssetVariant[] {
  const list = node.props?.variants
  return Array.isArray(list) ? (list as AssetVariant[]) : []
}

/** 读取封面变体（props.coverId 优先，缺省取第一个） */
export function getAssetCoverVariant(node: CanvasNodeData): AssetVariant | null {
  const list = getAssetVariants(node)
  if (list.length === 0) return null
  const coverId = node.props?.coverId as string | undefined
  return list.find(v => v.id === coverId) ?? list[0]
}

/** 读取节点信息字段（props.info；缺失/非法时返回空对象） */
export function getAssetInfo(node: CanvasNodeData): Record<string, string> {
  const raw = node.props?.info
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

/**
 * 当前选中的变体（点击网格中的图即选中，供下游节点作为参考素材）。
 * 未选中时回落到封面变体。
 */
export function getAssetActiveVariant(node: CanvasNodeData): AssetVariant | null {
  const list = getAssetVariants(node)
  if (list.length === 0) return null
  const activeId = node.props?.activeId as string | undefined
  return list.find(v => v.id === activeId) ?? getAssetCoverVariant(node)
}

/** 读取勾选为「参考图」的变体 id 列表（props.refIds） */
export function getAssetRefIds(node: CanvasNodeData): string[] {
  const raw = node.props?.refIds
  if (!Array.isArray(raw)) return []
  return (raw as unknown[]).filter((x): x is string => typeof x === 'string')
}

/** 某变体是否已勾选为参考图 */
export function isAssetRefVariant(node: CanvasNodeData, variantId: string): boolean {
  return getAssetRefIds(node).includes(variantId)
}

/**
 * 收集资产节点勾选为参考图的变体（过滤无 URL 的项）。
 * 下游连线取参考素材：勾选了多张时全部作为参考图；未勾选时回落当前选中变体（再回落封面）。
 */
export function getAssetRefVariants(node: CanvasNodeData): AssetVariant[] {
  const ids = getAssetRefIds(node)
  const list = getAssetVariants(node).filter(v => ids.includes(v.id) && !!v.url)
  if (list.length > 0) return list
  const active = getAssetActiveVariant(node)
  return active?.url ? [active] : []
}

/** 资产节点变体网格命中信息（写入节点 Group.data，供 operations 用卡片本地坐标判定点击了第几张图） */
export const ASSET_GRID_HIT_KEY = 'assetGridHit'

/** 标题与卡片顶部的间距 */
export const TITLE_OFFSET_Y = -34

/** 控件栏高度（位于卡片底部） */
export const CONTROL_BAR_HEIGHT = 44

/** 节点内嵌操作按钮（上传/更换）角色标记：值为此前的 target 命中 data 键 */
export const ACTION_BTN_ROLE_KEY = 'nodeActionBtn'

/** 故事板环节命中标记：值即环节 key（outline/script/asset/board/composite），用于 tap 识别就地编辑 */
export const STORYBOARD_STAGE_ROLE_KEY = 'storyboardStageKey'
/** 节点四角缩放手柄角色标记（文本/图像/视频/音频通用）：容器组值为 true，单个手柄值为其锚定角点（nw/ne/se/sw） */
export const NODE_RESIZE_HANDLE_ROLE = 'nodeResizeHandle'
/** 节点四角缩放：最小宽/高 */
export const NODE_MIN_WIDTH = 120
export const NODE_MIN_HEIGHT = 70
/** 节点四角缩放手柄视觉尺寸 */
export const NODE_HANDLE_SIZE = 12

/** 故事板标题条「详情」按钮：点击放大打开详情面板 */
export const STORYBOARD_EXPAND_ROLE_KEY = 'storyboardExpandBtn'
/** 详情（B 模式）顶部环节 tab 命中标记：值即环节 key，用于切换当前详情 tab */
export const STORYBOARD_TAB_ROLE_KEY = 'storyboardTabKey'

/* -------------------- 生成历史卡牌叠层（文本/图像/视频/音频节点通用） -------------------- */
/** 生成历史命中标记：值为 'open'，点击后由 operations 分发 onGenHistoryOpen 打开外部历史卡片 */
export const GEN_HISTORY_ROLE_KEY = 'genHistory'
/** 单层卡牌错位偏移：每多一版在主卡后方向外偏移一个该值（露出右下角边缘）。
 *  偏移太小会导致露出边缘过窄、点击不易命中，甚至反复点不中触发空白双击菜单，故取 10px */
export const GH_STACK_OFFSET = 10
/** 最多绘制的叠层数（不含主卡本身） */
export const GH_STACK_MAX = 3
/** 命中区在卡片内额外内收的尺寸（让卡片右下角也能点击展开，提升可点击性） */
export const GH_HIT_INSET = 24
/** 命中区外扩边距，容忍轻微点击偏差 */
export const GH_HIT_PAD = 8
/** 叠层命中区（卡片本地坐标）标记：节点 Group.data 上存在该键时，operations 可用本地坐标兜底判定命中 */
export const GEN_HISTORY_HIT_KEY = 'genHistoryHitRect'
/** 生成历史入口按钮（卡片右上角时钟图标）角色标记：值为 'open'，点击后由 operations 分发 onGenHistoryOpen */
export const GEN_HISTORY_BTN_ROLE_KEY = 'genHistoryBtn'
/** 生成历史入口按钮尺寸（正方形） */
export const GH_BTN_SIZE = 30
/** 卡片右上角按钮区内「上传/更换」按钮与历史入口图标之间的间距 */
const GH_BTN_GAP = 8
/** 卡片右上角按钮距卡片右边缘的距离 */
const CARD_BTN_MARGIN = 12
/** 「上传/更换」文字按钮尺寸 */
const ACTION_BTN_W = 76
const ACTION_BTN_H = 30

/** 节点是否存在生成历史（>=1 条） */
export function hasGenHistory(node: CanvasNodeData): boolean {
  return ((node.props?.genHistory as GenHistoryEntry[] | undefined) ?? []).length > 0
}

/** 卡片右上角「上传/更换」按钮的 x 坐标：存在历史入口图标时为其让出右侧空间 */
export function actionButtonX(node: CanvasNodeData): number {
  if (!hasGenHistory(node)) return node.width - CARD_BTN_MARGIN - ACTION_BTN_W
  return node.width - CARD_BTN_MARGIN - GH_BTN_SIZE - GH_BTN_GAP - ACTION_BTN_W
}

/** 卡片右上角历史入口图标的 x 坐标（贴卡片右边缘，位于「上传/更换」按钮右侧） */
export function genHistoryButtonX(node: CanvasNodeData): number {
  return node.width - CARD_BTN_MARGIN - GH_BTN_SIZE
}

/** 叠层所需层数；历史条目不足 2 条（仅当前版本）时返回 0，不呈现叠层 */
export function genHistoryStackLayers(node: CanvasNodeData): number {
  const hist = (node.props?.genHistory as GenHistoryEntry[] | undefined) ?? []
  if (hist.length < 2) return 0
  return Math.min(hist.length - 1, GH_STACK_MAX)
}

/** 计算叠层角标命中区（卡片本地坐标，卡片右下角外侧的方形区域）；无叠层返回 null */
export function genHistoryStackHitRect(
  node: CanvasNodeData
): { x: number; y: number; width: number; height: number } | null {
  const layers = genHistoryStackLayers(node)
  if (!layers) return null
  const outer = layers * GH_STACK_OFFSET + GH_HIT_PAD
  // 覆盖卡片右下角外侧边缘 + 卡片自身右下角 GH_HIT_INSET 见方，保证角标处易点中
  return {
    x: node.width - GH_HIT_INSET,
    y: node.height - GH_HIT_INSET,
    width: outer + GH_HIT_INSET,
    height: outer + GH_HIT_INSET
  }
}

/* -------------------- 播放控件图标路径（20x20 视框） -------------------- */
export const PLAY_PATH = 'M 5 3 L 17 10 L 5 17 Z'
export const PAUSE_PATH = 'M 5 3 L 8.5 3 L 8.5 17 L 5 17 Z M 11.5 3 L 15 3 L 15 17 L 11.5 17 Z'
export const VOLUME_PATH = 'M 3 7 L 7 7 L 11 3 L 11 17 L 7 13 L 3 13 Z'
export const MUTE_PATH = 'M 3 7 L 7 7 L 11 3 L 11 17 L 7 13 L 3 13 Z M 14 7 L 18 11 M 18 7 L 14 11'

/* -------------------- 控件栏布局常量（与 NodeMediaUI 共享） -------------------- */
/** 控件栏 y 起点（卡片底部往上 CONTROL_BAR_HEIGHT） */
export const CONTROL_BAR_Y = UNIFIED_CARD_SIZE.height - CONTROL_BAR_HEIGHT // 256

/**
 * 控件栏缩放比：控件按 480 宽的设计稿绝对定位，节点被缩小时（宽 < 480）
 * 整体同比缩小，保证播放条/按钮不溢出、跟着节点一起变小；节点放大时保持原始尺寸不放大。
 */
export function getControlBarScale(node: { width?: number }): number {
  const w = node.width || UNIFIED_CARD_SIZE.width
  // 仅限制上限（不放大）与非法值，不设下限：保证控件缩放后始终不超出节点宽度
  return Math.max(0.2, Math.min(1, w / UNIFIED_CARD_SIZE.width))
}
/** 媒体显示区高度（控件栏以上） */
export const MEDIA_AREA_HEIGHT = CONTROL_BAR_Y // 256

/** 播放按钮中心 x/y（32x32 命中区，y 相对于控件栏 Group） */
export const PLAY_BTN_X = 8
export const PLAY_BTN_Y = 6
export const PLAY_BTN_SIZE = 32
export const PLAY_ICON_OFFSET = { x: 6, y: 6 } // 图标在命中区内偏移

/** 进度条（y 相对于控件栏 Group） */
export const PROGRESS_X = 44
export const PROGRESS_WIDTH = 284
export const PROGRESS_Y = 21
export const PROGRESS_HIT_TOP = 13 // 命中区上沿（相对控件栏）
export const PROGRESS_HIT_HEIGHT = 18

/** 时间文字（y 相对于控件栏 Group）；x 在进度条右端（44+284=328）之后留间隙，避免与进度条重叠 */
export const TIME_X = 336
export const TIME_Y = 12

/** 音量按钮中心 x/y（32x32 命中区，y 相对于控件栏 Group） */
export const VOLUME_BTN_X = 400
export const VOLUME_BTN_Y = 6
export const VOLUME_BTN_SIZE = 28

/** 相机按钮（仅视频节点，用于取帧）：位于控件栏最右 */
export const CAMERA_BTN_X = 436
export const CAMERA_BTN_Y = 6
export const CAMERA_BTN_SIZE = 28
export const CAMERA_PATH = 'M 3 3 H 6 L 8 1 H 12 L 14 3 H 17 V 17 H 3 Z M 10 6 A 3 3 0 1 0 13 9.5'

/** 控件元素 data.role 标记（NodeMediaUI 按此查找元素） */
export const MEDIA_ROLE_KEY = 'role'
export const MediaRole = {
  controlBar: 'controlBar',
  playIcon: 'playIcon',
  playHit: 'playHit',
  progressTrack: 'progressTrack',
  progressFill: 'progressFill',
  progressKnob: 'progressKnob',
  progressHit: 'progressHit',
  timeText: 'timeText',
  volumeIcon: 'volumeIcon',
  volumeHit: 'volumeHit',
  cameraIcon: 'cameraIcon',
  cameraHit: 'cameraHit',
  videoCanvas: 'videoCanvas'
} as const

/* -------------------- 视频融合节点布局常量 -------------------- */
/** 序列区顶部标题高度 */
export const VF_SEQ_HEADER_H = 24
/** 序列缩略图尺寸 / 间距 */
export const VF_THUMB_W = 96
export const VF_THUMB_H = 60
export const VF_THUMB_GAP = 10
export const VF_THUMB_PAD = 10
/** 拖拽排序时交换垫片宽 */
export const VF_THUMB_OFFSET = VF_THUMB_W + VF_THUMB_GAP
/** 序列缩略图命中标记：值即该项在序列中的下标（0 起），用于 tap 选中 / 拖拽排序 */
export const VIDEO_FUSION_SEQ_ROLE_KEY = 'vfSeq'
/** 「融合」提交按钮命中标记：点击后触发 onVideoFusionSubmit */
export const VIDEO_FUSION_SUBMIT_ROLE_KEY = 'vfSubmit'
/** 「融合」按钮尺寸（渲染与 operations 坐标命中共用） */
export const VF_SUBMIT_W = 64
export const VF_SUBMIT_H = 20
/** 「导出」按钮命中标记：点击后导出融合结果（下载 mediaUrl） */
export const VIDEO_FUSION_EXPORT_ROLE_KEY = 'vfExport'
/** 「导出」按钮尺寸与相邻按钮间距（渲染与 operations 坐标命中共用） */
export const VF_EXPORT_W = 56
export const VF_EXPORT_H = 20
export const VF_BTN_GAP = 8
/** 播放器区中央播放按钮命中标记（NodeMediaUI playHit 播放/暂停） */
export const VF_PLAY_OVERLAY_SIZE = 56
/**
 * 序列区固定高度：标题行 + 缩略图行 + 底部留白。
 * 播放器区高度 = 卡片高度 - 序列区高度，使融合节点与普通卡片同高（480×300）时
 * 播放器自动占满剩余空间，不再出现底部空白条或播放器溢出。
 */
export const VF_SEQ_AREA_H = VF_SEQ_HEADER_H + VF_THUMB_H + 12
/** 视频融合节点默认尺寸（与普通卡片统一） */
export const VF_DEFAULT_SIZE = { ...UNIFIED_CARD_SIZE } as const
/** 旧版视频融合节点默认高度：历史工程载入时把恰好等于该尺寸的节点升级为统一卡片高度 */
export const VF_LEGACY_HEIGHT = 286
/** 由卡片高度换算播放器区高度（渲染与 operations 坐标命中共用） */
export function videoFusionPlayerHeight(cardHeight: number): number {
  return Math.max(120, Math.round(cardHeight - VF_SEQ_AREA_H))
}

/* -------------------- 视频编辑节点布局与角色常量 -------------------- */
/** 视频编辑节点默认尺寸（复用统一卡片） */
export const VE_DEFAULT_SIZE = { ...UNIFIED_CARD_SIZE } as const
/** 视频编辑节点视频画面区高度 = 卡片高 - 控件栏高 */
export const VE_AREA_H = UNIFIED_CARD_SIZE.height - CONTROL_BAR_HEIGHT // 256
/** 区域框最小归一化尺寸（防误触拖出零尺寸/负尺寸框） */
export const VE_MIN_BOX = 0.04
/** 区域框描边色（编辑态强调色，复制于 accent，避免依赖运行时颜色） */
export const VE_BOX_STROKE = '#ff6b3d'
export const VE_BOX_DELETE_FILL = '#e5484d'
/** 位置标记（标注点）主色与文本色 */
export const VE_PIN_FILL = '#22c55e'
export const VE_PIN_FILL_TEXT = '#a7f3d0'
/** 画笔路线主色与文本色 */
export const VE_BRUSH_STROKE = '#22d3ee'
export const VE_BRUSH_ACTIVE = 'rgba(34,211,238,0.22)'

/** 区域框绘制层角色键：值 true；编辑态覆盖整个画面区，「点击空白新建」命中层 */
export const VIDEOEDIT_DRAW_ROLE_KEY = 'veDrawLayer'
/** 区域框容器角色键：值 true */
export const VIDEOEDIT_REGION_LAYER_ROLE_KEY = 'veRegionLayer'
/** 每个区域框 Group 角色键：值即该框 id，供区域框交互模块定位与更新 */
export const VIDEOEDIT_BOX_ROLE_KEY = 'veBox'
/** 区域框「拖拽移动」命中区角色键：值即框 id */
export const VIDEOEDIT_BOX_BODY_ROLE_KEY = 'veBoxBody'
/** 区域框「右下角缩放」命中区角色键：值即框 id */
export const VIDEOEDIT_BOX_RESIZE_ROLE_KEY = 'veBoxResize'
/** 区域框「右上角删除」命中区角色键：值即框 id */
export const VIDEOEDIT_BOX_DELETE_ROLE_KEY = 'veBoxDelete'
/** 区域框「绘制/编辑模式」切换按钮角色键：值 true（点按进入/退出框选模式） */
export const VIDEOEDIT_TOGGLE_ROLE_KEY = 'veToggle'
/** 位置标记「标注/标签模式」切换按钮角色键：值 true（点按进入/退出标注模式） */
export const VIDEOEDIT_PIN_TOGGLE_ROLE_KEY = 'vePinToggle'
/** 位置标记放置命中层角色键：值即模式标记，标注态覆盖画面区，点空白放置 */
export const VIDEOEDIT_PIN_DRAW_ROLE_KEY = 'vePinDrawLayer'
/** 位置标记容器角色键：值 true */
export const VIDEOEDIT_PIN_LAYER_ROLE_KEY = 'vePinLayer'
/** 单个位置标记 Group 角色键：值即该标记 id */
export const VIDEOEDIT_PIN_ROLE_KEY = 'vePin'
/** 位置标记「拖拽移动」命中区角色键：值即标记 id */
export const VIDEOEDIT_PIN_BODY_ROLE_KEY = 'vePinBody'
/** 位置标记「删除」命中区角色键：值即标记 id */
export const VIDEOEDIT_PIN_DELETE_ROLE_KEY = 'vePinDelete'
/** 画笔路线「画笔模式」切换按钮角色键：值 true（点按进入/退出画笔绘制模式） */
export const VIDEOEDIT_BRUSH_TOGGLE_ROLE_KEY = 'veBrushToggle'
/** 画笔路线容器角色键：值 true */
export const VIDEOEDIT_BRUSH_LAYER_ROLE_KEY = 'veBrushLayer'
/** 单个画笔路线 Group 角色键：值即该路线 id */
export const VIDEOEDIT_BRUSH_ROLE_KEY = 'veBrush'
/** 画笔路线「删除」命中区角色键：值即路线 id */
export const VIDEOEDIT_BRUSH_DELETE_ROLE_KEY = 'veBrushDelete'
/** 时间轴区间容器角色键：值 true（展示各区域框的生效时间段色块） */
export const VIDEOEDIT_SEGMENT_LAYER_ROLE_KEY = 'veSegmentLayer'
/** 时间轴区间单个色块角色键：值即区域框 id */
export const VIDEOEDIT_SEGMENT_ROLE_KEY = 'veSegment'
/** 区域框时间轴色块数据键：存该框的生效时间段 */
export const VE_BOX_TIMES_KEY = 'veBoxTimes'
/** 时间轴区间轨道高度 */
export const VE_SEG_TRACK_H = 10

export interface NodeDefinition {
  kind: NodeKind
  /** 展示名称 */
  name: string
  /** Element Plus 图标名（供 UI 工具栏使用） */
  icon: string
  /** 默认尺寸（统一） */
  defaultSize: { width: number; height: number }
  /** 构造 Leafer Group */
  build(node: CanvasNodeData, colors: CanvasThemeColors, active: boolean): Group
}

/** 公共：创建节点 Group（统一 hittable / draggable，标题浮在卡片上方） */
function createNodeGroup(
  node: CanvasNodeData,
  c: CanvasThemeColors,
  active: boolean,
  options: { withPorts?: boolean; ports?: 'both' | 'input' | 'output' | 'none' } = {}
): Group {
  // 兼容旧调用：withPorts:false 等价于 ports:'none'
  const ports = options.withPorts === false ? 'none' : options.ports ?? 'both'
  const group = new Group({
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    draggable: true,
    editable: false,
    hittable: true,
    // hitBox 让 Group 自身包围盒参与命中测试，
    // 即使所有子元素都 hittable:false 也能被点击/拖拽
    hitBox: true,
    cursor: 'default',
    // data 中记录卡片真实尺寸：标题浮在 y=-28 处会使 Group 的 boxBounds
    // 向上扩展（boxBounds.y=-28, height=328），导致 group.y/height 取值
    // 与卡片不一致。多选框、连线锚点、拖拽 delta 等场景需要卡片真实坐标，
    // 因此这里缓存 cardWidth/cardHeight 供 operations 层读取。
    data: {
      id: node.id,
      kind: node.kind,
      active,
      cardWidth: node.width,
      cardHeight: node.height
    }
  } as any)

  if (ports === 'both' || ports === 'input') {
    // 左侧感应区：默认隐藏，hover 时由 operations 显示
    const inputZone = buildPortZone(node, c, 'left')
    group.add(inputZone)

    // 左侧连接点：默认隐藏，位置由 operations 根据鼠标动态更新
    const inputPort = buildPort(node, c, 'left')
    group.add(inputPort)
  }
  if (ports === 'both' || ports === 'output') {
    // 右侧感应区：默认隐藏，hover 时由 operations 显示
    const outputZone = buildPortZone(node, c, 'right')
    group.add(outputZone)

    // 右侧连接点：默认隐藏，位置由 operations 根据鼠标动态更新
    const outputPort = buildPort(node, c, 'right')
    group.add(outputPort)
  }

  return group
}

/** 公共：标题文字（浮在卡片正上方，可双击编辑） */
function buildTitle(node: CanvasNodeData, c: CanvasThemeColors, fallback: string): Text {
  return new Text({
    x: 0,
    y: TITLE_OFFSET_Y,
    text: node.name || fallback,
    fill: c.textPrimary,
    fontSize: 14,
    fontWeight: 'bold',
    textAlign: 'left',
    width: node.width,
    hittable: true,
    cursor: 'text',
    data: { isTitle: true }
  })
}

/** 标题栏右侧信息：文本节点字数 / 图片视频原始尺寸 / 音频时长（元数据缺失时不显示） */
function buildTitleInfo(node: CanvasNodeData, c: CanvasThemeColors): Text | null {
  const props = node.props ?? {}
  let text = ''
  if (node.kind === 'text') {
    const content = (props.textContent as string) || ''
    if (content) text = `${content.length}字`
  } else if (node.kind === 'image' || node.kind === 'video') {
    const w = props.mediaWidth as number | undefined
    const h = props.mediaHeight as number | undefined
    if (typeof w === 'number' && typeof h === 'number' && w > 0 && h > 0) {
      text = `${w}×${h}`
    }
  } else if (node.kind === 'audio') {
    const d = props.mediaDuration as number | undefined
    if (typeof d === 'number' && isFinite(d) && d > 0) {
      const m = Math.floor(d / 60)
      const s = Math.floor(d % 60)
      text = `${m}:${s.toString().padStart(2, '0')}`
    }
  } else if (isAssetKind(node.kind)) {
    text = `${getAssetVariants(node).length} 个${ASSET_KIND_META[node.kind].unit}`
  }
  if (!text) return null
  return new Text({
    x: 0,
    y: TITLE_OFFSET_Y,
    width: node.width,
    text,
    fill: c.textSecondary,
    fontSize: 12,
    textAlign: 'right',
    // 与标题同行，非命中区域：点击穿透到下方标题（双击重命名不受影响）
    hittable: false
  } as any)
}

/** 公共：卡片底板（统一灰色，选中时描边换色） */
function buildCardBase(
  node: CanvasNodeData,
  c: CanvasThemeColors,
  active: boolean
): Rect {
  return new Rect({
    x: 0,
    y: 0,
    width: node.width,
    height: node.height,
    fill: c.cardBg,
    stroke: active ? c.cardStrokeActive : c.cardStroke,
    strokeWidth: active ? 2 : 1,
    cornerRadius: 12,
    shadow: { x: 0, y: 2, blur: 8, color: 'rgba(0,0,0,0.15)' } as any,
    // 卡片作为主命中区域，点击/拖拽事件冒泡到 Group
    hittable: true,
    cursor: 'default',
    data: { isCardBase: true }
  })
}

/**
 * 节点内嵌操作按钮（"上传" / "更换"，文字形式）。
 * 点击通过 data[ACTION_BTN_ROLE_KEY] 在节点 group 的 tap 事件中识别并触发 onNodeActionTap。
 * ⚠️ 命中实现：Leafer 拾取时纯 Group 自身的 hitBox 不会被检测（仅 isBranchLeaf 分支会），
 * 且子元素若全部 hittable:false 则整组不可点。因此把可点击区放在带填充的背景 Rect（叶子）上，
 * 与媒体控件透明命中层同思路。options.visible 用于"选中时才显示上传按钮"。
 */
function buildActionButton(
  node: CanvasNodeData,
  c: CanvasThemeColors,
  label: string,
  action: 'upload' | 'change' | 'gifToggle',
  x: number,
  y: number,
  options: { visible?: boolean } = {}
): Group {
  const W = ACTION_BTN_W
  const H = ACTION_BTN_H
  const btn = new Group({
    x,
    y,
    width: W,
    height: H,
    hittable: true,
    cursor: 'pointer',
    visible: options.visible ?? true,
    data: { [ACTION_BTN_ROLE_KEY]: action }
  } as any)
  const bg = new Rect({
    x: 0,
    y: 0,
    width: W,
    height: H,
    fill: c.accent,
    cornerRadius: 6,
    shadow: { x: 0, y: 1, blur: 4, color: 'rgba(0,0,0,0.25)' } as any,
    hittable: true,
    cursor: 'pointer',
    data: { [ACTION_BTN_ROLE_KEY]: action }
  })
  const text = new Text({
    x: 0,
    y: 0,
    width: W,
    height: H,
    text: label,
    fill: '#ffffff',
    fontSize: 13,
    textAlign: 'center',
    verticalAlign: 'middle',
    hittable: false,
    // 标记文案节点：GIF 播放/暂停切换时就地改文案，无需重建节点
    data: { isActionBtnLabel: true }
  } as any)
  btn.add(bg)
  btn.add(text)
  return btn
}

/**
 * 生成历史入口按钮（时钟图标）。
 * 位置：卡片右上角、「上传/更换」按钮的右侧（贴卡片右边缘），常显不依赖选中态。
 * 点击通过 data[GEN_HISTORY_BTN_ROLE_KEY]='open' 在节点 group 的 tap 事件中识别，
 * 由 operations 分发 onGenHistoryOpen 打开历史版本平铺面板。
 * 命中实现同 buildActionButton：可点击区放在带填充的背景 Rect（叶子）上。
 */
function buildGenHistoryButton(c: CanvasThemeColors, x: number, y: number): Group {
  const S = GH_BTN_SIZE
  const btn = new Group({
    x,
    y,
    width: S,
    height: S,
    hittable: true,
    cursor: 'pointer',
    data: { [GEN_HISTORY_BTN_ROLE_KEY]: 'open' }
  } as any)
  const bg = new Rect({
    x: 0,
    y: 0,
    width: S,
    height: S,
    fill: 'rgba(16,16,16,0.55)',
    stroke: c.cardStroke,
    strokeWidth: 1,
    cornerRadius: 8,
    hittable: true,
    cursor: 'pointer',
    data: { [GEN_HISTORY_BTN_ROLE_KEY]: 'open' }
  })
  // 时钟图标：外圈圆环 + 时针分针（均 hittable:false，避免抢走背景 Rect 的命中）
  const ring = new Ellipse({
    x: 7,
    y: 7,
    width: 16,
    height: 16,
    fill: 'transparent',
    stroke: c.accent,
    strokeWidth: 1.6,
    hittable: false
  } as any)
  const hand = new Path({
    path: 'M 15 9.5 L 15 15 L 19 17.2',
    fill: 'transparent',
    stroke: c.accent,
    strokeWidth: 1.6,
    strokeLineCap: 'round',
    strokeLineJoin: 'round',
    hittable: false
  } as any)
  btn.add(bg)
  btn.add(ring)
  btn.add(hand)
  return btn
}

/**
 * 节点右上角按钮区：返回「上传/更换」按钮 + 生成历史入口图标。
 * 两者成对出现，历史上传/更换按钮让出右侧空间给历史图标。
 * ⚠️ 不能用 hittable:false 的分组包裹按钮：Leafer 拾取时 worldHittable 会沿父链向上校验，
 * 父组不可命中会导致子元素整体拾取不到（按钮点不动）。故直接返回元素数组由调用方逐个加入节点组。
 */
function buildTopRightButtons(
  node: CanvasNodeData,
  c: CanvasThemeColors,
  label: string,
  action: 'upload' | 'change',
  options: { visible?: boolean } = {}
): Group[] {
  const list: Group[] = [buildActionButton(node, c, label, action, actionButtonX(node), 12, options)]
  if (hasGenHistory(node)) {
    list.push(buildGenHistoryButton(c, genHistoryButtonX(node), 12))
  }
  return list
}

/* -------------------- 连接点（输入/输出） -------------------- */

/** 连接点视觉尺寸 */
export const PORT_SIZE = 16
/** 连接点视觉半径 */
export const PORT_RADIUS = PORT_SIZE / 2
/** 连接点距离卡片边缘的偏移（视觉中心位置，含 8px 间隙避免紧贴卡片） */
export const PORT_OFFSET = PORT_SIZE / 2 + 8
/** 连接点感应区尺寸（正方形） */
export const PORT_HIT_SIZE = 64

/** 连接点角色标记 */
export const PORT_ROLE_KEY = 'portRole'
export const PortRole = {
  input: 'input',
  output: 'output'
} as const

/** 感应区角色标记 */
export const PORT_ZONE_ROLE_KEY = 'portZoneRole'

/** 绘制左右连接点感应区（透明正方形，默认隐藏，用于命中测试） */
function buildPortZone(
  node: CanvasNodeData,
  _c: CanvasThemeColors,
  side: 'left' | 'right'
): Rect {
  const isLeft = side === 'left'
  const cx = isLeft ? -PORT_OFFSET : node.width + PORT_OFFSET
  const cy = node.height / 2
  return new Rect({
    x: cx - PORT_HIT_SIZE / 2,
    y: cy - PORT_HIT_SIZE / 2,
    width: PORT_HIT_SIZE,
    height: PORT_HIT_SIZE,
    fill: 'transparent',
    stroke: 'transparent',
    hittable: true,
    cursor: 'crosshair',
    visible: false,
    data: {
      [PORT_ROLE_KEY]: isLeft ? PortRole.input : PortRole.output,
      [PORT_ZONE_ROLE_KEY]: true,
      portSide: side
    }
  } as any)
}

/** 绘制单个连接点：外圆 + 加号图标；脚本节点行端子通过 opts 传入 rowId 与行中线 y */
function buildPort(
  node: CanvasNodeData,
  c: CanvasThemeColors,
  side: 'left' | 'right',
  opts: { rowId?: string; cy?: number } = {}
): Group {
  const isLeft = side === 'left'
  const cx = isLeft ? -PORT_OFFSET : node.width + PORT_OFFSET
  const cy = opts.cy ?? node.height / 2
  const group = new Group({
    x: cx - PORT_RADIUS,
    y: cy - PORT_RADIUS,
    width: PORT_SIZE,
    height: PORT_SIZE,
    hittable: true,
    cursor: 'crosshair',
    visible: false,
    data: {
      [PORT_ROLE_KEY]: isLeft ? PortRole.input : PortRole.output,
      portSide: side,
      rowId: opts.rowId,
      nodeWidth: node.width,
      nodeHeight: node.height
    }
  } as any)

  // 外圆
  const circle = new Path({
    path: `M ${PORT_RADIUS} 0 A ${PORT_RADIUS} ${PORT_RADIUS} 0 1 1 ${PORT_RADIUS} ${PORT_SIZE} A ${PORT_RADIUS} ${PORT_RADIUS} 0 1 1 ${PORT_RADIUS} 0`,
    fill: c.cardBg,
    stroke: c.cardStrokeActive,
    strokeWidth: 1.5,
    hittable: false,
    data: { [PORT_ROLE_KEY]: 'portCircle' }
  } as any)

  // 加号图标
  const plus = new Path({
    path: `M ${PORT_RADIUS - 4} ${PORT_RADIUS} L ${PORT_RADIUS + 4} ${PORT_RADIUS} M ${PORT_RADIUS} ${PORT_RADIUS - 4} L ${PORT_RADIUS} ${PORT_RADIUS + 4}`,
    stroke: c.cardStrokeActive,
    strokeWidth: 1.5,
    hittable: false,
    data: { [PORT_ROLE_KEY]: 'portPlus' }
  } as any)

  group.add(circle)
  group.add(plus)
  return group
}

/* -------------------- 占位图标（灰色 SVG 风格，模仿参考图） -------------------- */

/** 图片占位：山形 + 圆（参考图图标） */
function buildImageIcon(width: number, height: number, c: CanvasThemeColors): Group {
  const g = new Group({
    x: width / 2 - 24,
    y: height / 2 - 24,
    hittable: false
  })
  // 山
  const mountain = new Path({
    path:
      'M 0 32 L 18 8 L 30 24 L 38 16 L 48 32 Z',
    fill: c.placeholderIcon,
    hittable: false
  })
  // 太阳
  const sun = new Path({
    path: 'M 38 8 m -4 0 a 4 4 0 1 0 8 0 a 4 4 0 1 0 -8 0',
    fill: c.placeholderIcon,
    hittable: false
  })
  g.add(mountain)
  g.add(sun)
  return g
}

/** 视频占位：三角播放按钮（参考图图标），仅用于"无媒体"空节点占位提示 */
function buildVideoIcon(width: number, height: number, c: CanvasThemeColors): Group {
  const g = new Group({
    x: width / 2 - 22,
    y: height / 2 - 22,
    hittable: false
  })
  // 三角
  const triangle = new Path({
    path: 'M 0 0 L 36 22 L 0 44 Z',
    fill: c.placeholderIcon,
    hittable: false
  })
  g.add(triangle)
  return g
}

/** 音频占位：声波弧形 */
function buildAudioIcon(width: number, height: number, c: CanvasThemeColors): Group {
  const g = new Group({
    x: width / 2 - 30,
    y: height / 2 - 24,
    hittable: false
  })
  // 三条横线
  for (let i = 0; i < 3; i++) {
    const line = new Rect({
      x: i * 12,
      y: 12,
      width: 6,
      height: 24,
      fill: c.placeholderIcon,
      cornerRadius: 3,
      hittable: false
    })
    g.add(line)
  }
  return g
}

/**
 * 音频波形（音频线）：按峰值数组绘制等宽柱条，水平居中、垂直居中于控件栏上方的内容区。
 * 柱条数量固定（缓存桶），宽度/间距随节点尺寸自适应，节点缩放重绘后密度自动匹配。
 */
function buildAudioWaveform(
  peaks: number[],
  width: number,
  height: number,
  c: CanvasThemeColors
): Group {
  const g = new Group({ x: 0, y: 0, hittable: false })
  const paddingX = 28
  // 底部控件栏会盖住卡片下缘，波形只占其上方的可用高度
  const contentBottom = height - CONTROL_BAR_HEIGHT
  const availW = Math.max(60, width - paddingX * 2)
  const availH = Math.max(20, contentBottom - 16)
  const cx = width / 2
  const cy = contentBottom / 2
  const step = availW / peaks.length
  const barW = Math.max(1.5, Math.min(5, step * 0.62))
  peaks.forEach((p, i) => {
    const h = Math.max(2, p * availH)
    g.add(
      new Rect({
        x: cx - availW / 2 + i * step + (step - barW) / 2,
        y: cy - h / 2,
        width: barW,
        height: h,
        fill: c.accent,
        cornerRadius: barW / 2,
        opacity: 0.85,
        hittable: false
      })
    )
  })
  return g
}

/**
 * 音频内容：解析出真实波形后展示音频线；解析中/失败时先显示居中声波占位图标。
 * 解码是异步的，拿到峰值后直接替换占位图标（节点已被移除时放弃，避免操作游离节点）。
 */
function buildAudioWaveContent(
  node: CanvasNodeData,
  c: CanvasThemeColors,
  mediaUrl: string
): Group {
  const holder = new Group({ x: 0, y: 0, hittable: false })
  const cached = peekAudioPeaks(mediaUrl)
  if (cached && cached.length) {
    holder.add(buildAudioWaveform(cached, node.width, node.height, c))
    return holder
  }
  const placeholder = buildAudioIcon(node.width, node.height, c)
  holder.add(placeholder)
  void getAudioPeaks(mediaUrl).then(peaks => {
    if (!peaks || !peaks.length) return
    // 重建后旧 holder 已脱离画布，避免向已销毁的元素追加
    if (!holder.parent) return
    placeholder.remove()
    holder.add(buildAudioWaveform(peaks, node.width, node.height, c))
  })
  return holder
}

/** 文本占位：四条长短不一的横线（文本文档图标） */
function buildTextIcon(width: number, height: number, c: CanvasThemeColors): Group {
  const g = new Group({
    x: width / 2 - 28,
    y: height / 2 - 22,
    hittable: false
  })
  const lines = [56, 38, 48, 28] // 每条横线长度，水平居中排列
  lines.forEach((len, i) => {
    g.add(
      new Rect({
        x: (56 - len) / 2,
        y: i * 12,
        width: len,
        height: 8,
        fill: c.placeholderIcon,
        cornerRadius: 4,
        hittable: false
      } as any)
    )
  })
  return g
}

/**
 * 生成历史卡牌叠层（文本/图像/视频/音频基础节点通用）。
 * - 存在多个版本（genHistory ≥ 2 条）时，在主卡后方向外错位叠放 1~GH_STACK_MAX 层同尺寸卡牌，
 *   只露出右下角的边缘，直观表达"该节点有多版结果"
 * - 露出的叠层边缘本身为命中区（data[GEN_HISTORY_ROLE_KEY]='open'），点击后在节点外部
 *   以网格平铺展开只读历史卡片（由宿主渲染，失去焦点自动收缩）
 * - 仅有一个版本（无历史）时不渲染、不占位；命中区同时写入节点 Group.data 供本地坐标兜底判定
 */
function buildGenHistoryStack(node: CanvasNodeData, c: CanvasThemeColors, parent: Group): void {
  const layers = genHistoryStackLayers(node)
  if (!layers) return

  // 由近及远依次插到最底层：偏移越大越靠后，被主卡遮挡后只露出右下角边缘；
  // 叠层边缘可点击（hittable + 角色标记），点击处不会被主卡遮挡的空白区域正好是角标
  for (let i = 1; i <= layers; i++) {
    parent.addAt(
      new Rect({
        x: i * GH_STACK_OFFSET,
        y: i * GH_STACK_OFFSET,
        width: node.width,
        height: node.height,
        fill: c.cardBg,
        stroke: c.cardStroke,
        strokeWidth: 1,
        cornerRadius: 12,
        hittable: true,
        cursor: 'pointer',
        data: { [GEN_HISTORY_ROLE_KEY]: 'open' }
      } as any),
      0
    )
  }

  // 命中区（卡片本地坐标）写入节点 Group.data，供 operations 本地坐标兜底判定
  const rect = genHistoryStackHitRect(node)
  const gd = (parent as unknown as { data?: Record<string, unknown> }).data
  if (gd && rect) gd[GEN_HISTORY_HIT_KEY] = rect

  // 叠层露出的边缘（卡片右下外侧 0~outer px）与 se 缩放手柄外半区（卡片外 0~8px）重叠：
  // 手柄在 pointer.down 即 stop() 接管缩放，tap 不再触发，点击第一层边缘（7px）会被手柄
  // 拦截导致历史面板打不开（表现为"点击叠层无反应"）。故在 group 顶层加透明命中 Rect
  // 覆盖卡片外露出区——pick 优先于手柄，点击叠层边缘稳定触发 tap → 打开历史面板；
  // 手柄位于卡片内侧的半区不受影响，se 拖拽缩放仍可用。
  const outer = layers * GH_STACK_OFFSET + GH_HIT_PAD
  parent.add(
    new Rect({
      x: node.width,
      y: node.height,
      width: outer,
      height: outer,
      fill: 'rgba(255,255,255,0)',
      hittable: true,
      cursor: 'pointer',
      data: { [GEN_HISTORY_ROLE_KEY]: 'open' }
    } as any)
  )
}

/** Markdown 源 → 纯文本兜底（块级解析异常时整段显示，保留段落/列表结构） */
function markdownToPlainText(md: string): string {
  if (!md) return ''
  let t = md
  // 代码块：保留代码内容本身
  t = t.replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
  // 图片 → alt 文本；链接 → 显示文本
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  // 标题/引用/列表等块级标记
  t = t.replace(/^#{1,6}\s+/gm, '')
  t = t.replace(/^\s*>\s?/gm, '')
  t = t.replace(/^\s*[-*+]\s+/gm, '- ')
  // 行内样式标记
  t = t.replace(/\*\*([^*]+)\*\*/g, '$1')
  t = t.replace(/\*([^*]+)\*/g, '$1')
  t = t.replace(/__([^_]+)__/g, '$1')
  t = t.replace(/~~([^~]+)~~/g, '$1')
  t = t.replace(/`([^`]+)`/g, '$1')
  // 分隔线 → 空行
  t = t.replace(/^\s*(---|\*\*\*|___)\s*$/gm, '')
  // 行尾空白 + 压缩连续空行
  t = t.split('\n').map(l => l.replace(/\s+$/, '')).join('\n')
  t = t.replace(/\n{3,}/g, '\n\n')
  return t.trim()
}

/** 行内 Markdown 标记清理（纯文本兜底时忽略行内样式：粗体/斜体/行内代码/链接等） */
function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
}

/** 行内样式片段：同一片段内样式一致，由 marked 行内 token 递归收集（支持加粗/斜体/行内代码/链接/删除线） */
interface InlineRun {
  text?: string
  bold?: boolean
  italic?: boolean
  mono?: boolean
  color?: string
}

/** 用 marked 行内解析把一段 markdown 文本拆成带样式片段序列（画布 Text 单样式，需逐段渲染） */
function collectInlineRuns(mdText: string, base: InlineRun = {}): InlineRun[] {
  const runs: InlineRun[] = []
  try {
    const tokens = marked.Lexer.lexInline(mdText) as any[]
    const walk = (list: any[], cur: InlineRun) => {
      for (const t of list) {
        switch (t.type) {
          case 'text':
            if (t.text) runs.push({ ...cur, text: t.text })
            break
          case 'strong':
            walk(t.tokens, { ...cur, bold: true })
            break
          case 'em':
            walk(t.tokens, { ...cur, italic: true })
            break
          case 'del':
            walk(t.tokens, { ...cur })
            break
          case 'codespan':
            runs.push({ ...cur, text: t.text ?? '', mono: true })
            break
          case 'link':
            walk(t.tokens, { ...cur, color: 'link' })
            break
          case 'image':
            if (t.text) runs.push({ ...cur, text: t.text })
            break
          case 'br':
            runs.push({ ...cur, text: '\n' })
            break
          default:
            if (t.text) runs.push({ ...cur, text: t.text })
        }
      }
    }
    walk(tokens, { ...base })
  } catch {
    runs.push({ ...base, text: stripInlineMarkdown(mdText) })
  }
  if (!runs.length) runs.push({ ...base, text: stripInlineMarkdown(mdText) })
  return runs
}

let measureCtx: CanvasRenderingContext2D | null = null

const ESTIMATE_FONT_FAMILY = '-apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'

/** 按字符宽度换行（近似 Leafer textWrap='break'），返回换行后的行数组，供滚动切片 */
function wrapTextLines(text: string, fontSize: number, width: number, family = ESTIMATE_FONT_FAMILY): string[] {
  if (!text) return []
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')
  if (!measureCtx) return text.split('\n')
  measureCtx.font = `${fontSize}px ${family}`
  const out: string[] = []
  for (const src of text.split('\n')) {
    if (!src) {
      out.push('')
      continue
    }
    let cur = ''
    for (const ch of src) {
      if (cur && measureCtx.measureText(cur + ch).width > width) {
        out.push(cur)
        cur = ch
      } else {
        cur += ch
      }
    }
    out.push(cur)
  }
  return out
}

/** 测量单行文本宽度（字体与内容渲染一致），供表格列宽分配使用 */
function measureTextWidth(text: string, fontSize: number, family = ESTIMATE_FONT_FAMILY): number {
  if (!text) return 0
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')
  if (!measureCtx) return text.length * fontSize * 0.6
  measureCtx.font = `${fontSize}px ${family}`
  return measureCtx.measureText(text).width
}

/** 文本节点内容滚动状态（按节点 id）：scrollY 当前滚动量 / total 内容总高 / viewport 视口高 */
interface TextScrollState {
  scrollY: number
  total: number
  viewport: number
}
const textScrollStates = new Map<string, TextScrollState>()

/** 读取文本节点滚动状态（无可滚动内容时为 undefined） */
export function getTextScrollState(id: string): TextScrollState | undefined {
  return textScrollStates.get(id)
}

/** 设置文本节点滚动量（自动按内容总高夹取），供滚轮交互调用 */
export function setTextScrollY(id: string, scrollY: number): void {
  const st = textScrollStates.get(id)
  if (!st) return
  st.scrollY = Math.max(0, Math.min(scrollY, Math.max(0, st.total - st.viewport)))
}

/**
 * 块级 Markdown 渲染：按 marked token 生成标题/段落/列表/引用/代码块/分隔线/表格等 Leafer 元素，
 * 垂直流式布局。行内格式（加粗/斜体/行内代码/链接）按 marked 行内 token 拆分为带样式的
 * 多个 Text 片段横向排布，超宽自动换行。
 *
 * 支持滚动：布局在"内容空间"进行（y 从 0 累加），渲染时按 scrollY 平移；
 *  - measureOnly=true：纯度量布局（不创建元素，contentHeight 传 Infinity），box.data.totalHeight 返回内容总高
 *  - 顶部滚出的行不渲染（逐行切片），底部渲染到视口底为止
 */
function buildContentBlocks(
  md: string,
  c: CanvasThemeColors,
  contentWidth: number,
  contentHeight: number,
  scrollY = 0,
  measureOnly = false
): Group {
  const box = new Group({ x: 12, y: 10, hittable: false, data: { isTextContent: true } })
  const baseSize = 13
  const gap = 6
  let y = 0
  let hasSpace = true
  // 视口在内容空间中的底部边界（度量模式 contentHeight=Infinity → 全量布局）
  const viewportBottom = scrollY + contentHeight
  const sansFamily = '-apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
  const monoFamily = 'Consolas, "Courier New", monospace'
  const add = (el: unknown): void => {
    if (!measureOnly) box.add(el as any)
  }

  /** 渲染一个文本块；返回 false 表示视口已到底，停止后续渲染 */
  const pushText = (text: string, opts: { size?: number; bold?: boolean; indent?: number; color?: string; mono?: boolean }): boolean => {
    if (!text) {
      y += gap * 0.5
      return y < viewportBottom
    }
    if (viewportBottom - y <= baseSize * 0.8) return false
    const size = opts.size || baseSize
    const lineH = size * 1.6
    const indent = opts.indent || 0
    const usableWidth = Math.max(1, contentWidth - indent)
    const lines = wrapTextLines(text, size, usableWidth, opts.mono ? monoFamily : sansFamily)
    const fullH = Math.max(lineH, lines.length * lineH)
    // 块整体滚出视口顶部：仅推进光标不渲染
    if (y + fullH <= scrollY) {
      y += fullH
      return y < viewportBottom
    }
    // 顶部被滚出的行数（整行对齐：只渲染完整位于视口顶界之下的行，避免溢出卡片）
    const skip =
      y < scrollY ? Math.min(lines.length, Math.max(0, Math.ceil((scrollY - y) / lineH))) : 0
    const renderTop = y + skip * lineH
    // 底部最多渲染完整位于视口底界之上的行
    const maxCount = Math.max(0, Math.floor((viewportBottom - renderTop) / lineH))
    const renderLines = lines.slice(skip, skip + maxCount)
    if (!renderLines.length) {
      y += fullH
      return y < viewportBottom
    }
    add(
      new Text({
        x: indent,
        y: renderTop - scrollY,
        width: usableWidth,
        height: renderLines.length * lineH,
        text: renderLines.join('\n'),
        fill: opts.color || c.textPrimary,
        fontSize: size,
        fontWeight: opts.bold ? 'bold' : 'normal',
        fontFamily: opts.mono ? monoFamily : sansFamily,
        textWrap: 'break',
        lineHeight: { type: 'percent', value: 1.6 },
        textAlign: 'left',
        verticalAlign: 'top',
        textOverflow: 'ellipsis',
        hittable: false
      } as any)
    )
    y += fullH
    return y < viewportBottom
  }

  /**
   * 行内片段布局：逐段测量宽度横向排布，超宽自动换行，支持加粗/斜体/行内代码/链接；
   * 返回是否仍有剩余空间（false 表示视口已到底，停止后续渲染）。
   * 滚动支持：滚出视口顶部的行只布局不渲染；行顶越过视口底即停止。
   */
  const pushInlineRuns = (runs: InlineRun[], c: CanvasThemeColors, opts: { size?: number; indent?: number; color?: string }): boolean => {
    if (!runs.length) {
      y += gap * 0.5
      return y < viewportBottom
    }
    if (viewportBottom - y <= baseSize * 0.8) return false
    const size = opts.size || baseSize
    const lineH = size * 1.6
    const indent = opts.indent || 0
    const usableWidth = Math.max(1, contentWidth - indent)
    const measure = (text: string, run: InlineRun): number => {
      if (!measureCtx) return text.length * size
      measureCtx.font = `${run.italic ? 'italic ' : ''}${run.bold ? 'bold ' : ''}${size}px ${run.mono ? monoFamily : sansFamily}`
      return measureCtx.measureText(text).width
    }
    let x = indent
    let lineTop = y
    let lineCount = 1
    let blocked = false
    outer: for (const run of runs) {
      const parts = (run.text || '').split('\n')
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) {
          x = indent
          lineTop += lineH
          lineCount++
        }
        let rest = parts[i]
        if (!rest) {
          x += size * 0.4
          continue
        }
        // 逐段消费该 run 的剩余文本：当前行放不下的部分自动折到下一行
        while (rest.length) {
          const remaining = indent + usableWidth - x
          if (remaining <= 0) {
            x = indent
            lineTop += lineH
            lineCount++
            continue
          }
          const restW = measure(rest, run)
          // 剩余文本本可独占一行、只是当前行尾放不下：整体换行，不拆断片段
          if (x > indent && restW > remaining && restW <= usableWidth) {
            x = indent
            lineTop += lineH
            lineCount++
            continue
          }
          // 取当前行能容纳的最大前缀（超长文本按字符折叠，而非溢出省略）
          let segText = rest
          let segW = restW
          if (segW > remaining) {
            let cur = ''
            let curW = 0
            for (const ch of rest) {
              const w = measure(cur + ch, run)
              if (cur && w > remaining) break
              cur += ch
              curW = w
            }
            // 单个字符都放不下时强制占一个字符，避免死循环
            if (!cur) {
              cur = rest.charAt(0)
              curW = measure(cur, run)
            }
            segText = cur
            segW = curW
          }
          if (lineTop + lineH > viewportBottom) {
            blocked = true
            break outer
          }
          // 整行滚出视口顶部：只推进布局不渲染
          if (lineTop >= scrollY) {
            add(
              new Text({
                x,
                y: lineTop - scrollY,
                width: segW + 2,
                height: lineH,
                text: segText,
                fill: run.color === 'link' ? c.cardStrokeActive : opts.color || run.color || c.textPrimary,
                fontSize: size,
                fontWeight: run.bold ? 'bold' : 'normal',
                italic: run.italic || undefined,
                fontFamily: run.mono ? monoFamily : sansFamily,
                textWrap: 'none',
                lineHeight: { type: 'percent', value: 1.6 },
                textAlign: 'left',
                verticalAlign: 'top',
                textOverflow: 'ellipsis',
                hittable: false
              } as any)
            )
          }
          x += segW
          rest = rest.slice(segText.length)
          if (rest.length) {
            x = indent
            lineTop += lineH
            lineCount++
          }
        }
      }
    }
    y += lineCount * lineH
    return !blocked && y < viewportBottom
  }

  try {
    const tokens = marked.lexer(md) as any[]
    for (const t of tokens) {
      if (!hasSpace || y >= viewportBottom) break
      switch (t.type) {
        case 'space':
          y += gap * 0.5
          break
        case 'heading': {
          const size = t.depth <= 2 ? 16 : t.depth === 3 ? 14.5 : 13.5
          if (!pushInlineRuns(collectInlineRuns(t.text || '', { bold: true }), c, { size })) hasSpace = false
          y += gap * 0.5
          break
        }
        case 'paragraph': {
          if (!pushInlineRuns(collectInlineRuns(t.text || ''), c, {})) hasSpace = false
          y += gap
          break
        }
        case 'list': {
          const ordered = !!t.ordered
          for (let i = 0; i < (t.items || []).length; i++) {
            const prefix = ordered ? `${i + 1}. ` : '- '
            const runs = collectInlineRuns(t.items[i].text || '')
            runs.unshift({ text: prefix })
            if (!pushInlineRuns(runs, c, { indent: 14 })) {
              hasSpace = false
              break
            }
          }
          y += gap
          break
        }
        case 'blockquote': {
          if (!pushInlineRuns(collectInlineRuns(t.text || ''), c, { indent: 8, color: c.textSecondary })) hasSpace = false
          y += gap
          break
        }
        case 'code': {
          const size = 12
          const lineH = size * 1.6
          if (viewportBottom - y <= lineH * 0.5) {
            hasSpace = false
            break
          }
          const lines = wrapTextLines(t.text || '', size, contentWidth - 12, monoFamily)
          const fullH = Math.max(lineH, lines.length * lineH)
          // 块整体滚出视口顶部：仅推进光标不渲染
          if (y + fullH <= scrollY) {
            y += fullH + gap
            break
          }
          // 顶部整行对齐切片（同 pushText）
          const skip =
            y < scrollY ? Math.min(lines.length, Math.max(0, Math.ceil((scrollY - y) / lineH))) : 0
          const renderTop = y + skip * lineH
          const maxCount = Math.max(0, Math.floor((viewportBottom - renderTop) / lineH))
          const renderLines = lines.slice(skip, skip + maxCount)
          if (renderLines.length) {
            const blockH = renderLines.length * lineH + 8
            add(
              new Rect({
                x: 0,
                y: renderTop - scrollY,
                width: contentWidth,
                height: blockH,
                fill: withAlpha(c.cardBg, 0.35),
                radius: 6,
                hittable: false
              } as any)
            )
            add(
              new Text({
                x: 6,
                y: renderTop - scrollY + 4,
                width: contentWidth - 12,
                height: renderLines.length * lineH,
                text: renderLines.join('\n'),
                fill: c.textPrimary,
                fontSize: size,
                fontFamily: monoFamily,
                textWrap: 'break',
                lineHeight: { type: 'percent', value: 1.6 },
                textOverflow: 'ellipsis',
                hittable: false
              } as any)
            )
          }
          y += fullH + gap
          break
        }
        case 'hr': {
          const fullH = baseSize * 1.6
          // 整行对齐：完整位于视口内才渲染
          if (y >= scrollY && y + fullH <= viewportBottom) {
            add(
              new Line({
                points: [0, y - scrollY + baseSize * 0.8, contentWidth, y - scrollY + baseSize * 0.8],
                stroke: c.connectionLine,
                strokeWidth: 1,
                hittable: false
              } as any)
            )
          }
          y += fullH
          break
        }
        case 'table': {
          // marked 的表格单元格是对象（{ text, tokens, header, align }），必须取 text，
          // 否则 join 后得到 "[object Object]"，表格数据无法展示。
          const pickCell = (cell: unknown): string =>
            typeof cell === 'string' ? cell : String((cell as { text?: unknown } | null)?.text ?? '')
          const headerRow = ((t.header || []) as unknown[]).map(pickCell)
          const bodyRows = ((t.rows || []) as unknown[][]).map(r => (r || []).map(pickCell))
          const colCount = Math.max(headerRow.length, ...bodyRows.map(r => r.length), 1)
          const size = baseSize
          const lineH = size * 1.6
          const rowPadY = 5
          const cellPadX = 8
          const minColWidth = 44
          const rowH = lineH + rowPadY * 2
          // 列宽：按各列内容测量宽度等比分配，并归一化铺满内容区
          const colContent: number[] = new Array(colCount).fill(0)
          for (const row of [headerRow, ...bodyRows]) {
            for (let ci = 0; ci < colCount; ci++) {
              colContent[ci] = Math.max(colContent[ci], measureTextWidth(row[ci] || '', size, sansFamily))
            }
          }
          const contentSum = colContent.reduce((a, b) => a + b, 0) || 1
          const rawWidths = colContent.map(w => Math.max(minColWidth, (w / contentSum) * contentWidth))
          const rawSum = rawWidths.reduce((a, b) => a + b, 0) || 1
          const colWidths = rawWidths.map(w => (w / rawSum) * contentWidth)
          const colX: number[] = []
          for (let ci = 0, acc = 0; ci < colCount; ci++) {
            colX.push(acc)
            acc += colWidths[ci]
          }
          const rowsToDraw = [
            { cells: headerRow, header: true },
            ...bodyRows.map(cells => ({ cells, header: false }))
          ]
          for (const row of rowsToDraw) {
            // 整行滚出视口顶部：只推进布局不渲染
            if (y + rowH <= scrollY) {
              y += rowH
              continue
            }
            if (y + rowH > viewportBottom) {
              hasSpace = false
              break
            }
            const top = y - scrollY
            add(
              new Rect({
                x: 0,
                y: top,
                width: contentWidth,
                height: rowH,
                fill: withAlpha(c.cardBg, row.header ? 0.6 : 0.22),
                hittable: false
              } as any)
            )
            // 行底线 + 列分隔线
            add(
              new Line({
                points: [0, top + rowH, contentWidth, top + rowH],
                stroke: withAlpha(c.connectionLine, 0.45),
                strokeWidth: 1,
                hittable: false
              } as any)
            )
            for (let ci = 1; ci < colCount; ci++) {
              add(
                new Line({
                  points: [colX[ci], top, colX[ci], top + rowH],
                  stroke: withAlpha(c.connectionLine, 0.3),
                  strokeWidth: 1,
                  hittable: false
                } as any)
              )
            }
            for (let ci = 0; ci < colCount; ci++) {
              const cellText = row.cells[ci] || ''
              if (!cellText) continue
              add(
                new Text({
                  x: colX[ci] + cellPadX,
                  y: top + rowPadY,
                  width: Math.max(1, colWidths[ci] - cellPadX * 2),
                  height: lineH,
                  text: cellText,
                  fill: c.textPrimary,
                  fontSize: size,
                  fontWeight: row.header ? 'bold' : 'normal',
                  fontFamily: sansFamily,
                  textWrap: 'none',
                  lineHeight: { type: 'percent', value: 1.6 },
                  textAlign: 'left',
                  verticalAlign: 'top',
                  textOverflow: 'ellipsis',
                  hittable: false
                } as any)
              )
            }
            y += rowH
          }
          y += gap
          break
        }
        default:
          break // html/图片等块在画布内忽略
      }
    }
  } catch {
    // 解析异常兜底：整段纯文本
    pushText(markdownToPlainText(md), {})
  }
  // 记录内容总高（内容空间布局光标终值），供度量滚动范围
  ;(box.data as Record<string, unknown>).totalHeight = y
  return box
}

/** 文本节点内容滚动条（卡片右缘细条轨道 + 位置指示 thumb，纯展示不可交互） */
function buildTextScrollbar(node: CanvasNodeData, c: CanvasThemeColors, st: TextScrollState): Group {
  const bar = new Group({ hittable: false })
  const trackH = node.height - 20
  const x = node.width - 9
  bar.add(
    new Rect({
      x,
      y: 10,
      width: 4,
      height: trackH,
      fill: withAlpha(c.textSecondary, 0.12),
      radius: 2,
      hittable: false
    } as any)
  )
  const maxScroll = Math.max(1, st.total - st.viewport)
  const thumbH = Math.max(24, Math.min(trackH, (trackH * st.viewport) / st.total))
  const thumbY = 10 + ((trackH - thumbH) * st.scrollY) / maxScroll
  bar.add(
    new Rect({
      x,
      y: thumbY,
      width: 4,
      height: thumbH,
      fill: withAlpha(c.textSecondary, 0.4),
      radius: 2,
      hittable: false
    } as any)
  )
  return bar
}

/**
 * 节点四角缩放热区：4 个全透明的角点命中区（对角点锚定）。
 * 无需选中——鼠标直接 hover 节点四角即出现 resize 光标、按下即可拖拽缩放；
 * 平时完全不可见，不残留任何方块。命中 pointer.down 由 CanvasManager 绑定并驱动缩放。
 */
function buildNodeResizeHandles(node: CanvasNodeData): Group {
  const s = NODE_HANDLE_SIZE
  const half = s / 2
  const anchors: Array<{ corner: 'nw' | 'ne' | 'se' | 'sw'; x: number; y: number; cursor: string }> = [
    { corner: 'nw', x: -half, y: -half, cursor: 'nwse-resize' },
    { corner: 'ne', x: node.width - half, y: -half, cursor: 'nesw-resize' },
    { corner: 'se', x: node.width - half, y: node.height - half, cursor: 'nwse-resize' },
    { corner: 'sw', x: -half, y: node.height - half, cursor: 'nesw-resize' }
  ]
  const handles = new Group({
    hittable: true,
    data: { [NODE_RESIZE_HANDLE_ROLE]: true }
  } as any)
  for (const a of anchors) {
    // fill 全透明仍可命中（Leafer 按图元区域判定），hover 时经 cursor 反馈 resize 光标
    const rect = new Rect({
      x: a.x,
      y: a.y,
      width: s,
      height: s,
      fill: 'rgba(255,255,255,0)',
      hittable: true,
      cursor: a.cursor,
      data: { [NODE_RESIZE_HANDLE_ROLE]: a.corner }
    } as any)
    handles.add(rect)
  }
  return handles
}

/** 文本节点：卡片 + 标题 + 画布内内容（Markdown 渲染：标题/列表/引用/代码块 + 行内加粗/斜体/行内代码/链接）。
 * 内容渲染进画布节点内部（Leafer 元素），参与节点层级，可被上层节点正常遮挡；
 * 行内格式拆分为多个带样式的 Text 片段渲染，完整样式可在编辑弹窗预览查看。 */
function buildTextNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  const group = createNodeGroup(node, c, active)
  const card = buildCardBase(node, c, active)
  const title = buildTitle(node, c, '文本节点')
  const content = (node.props?.textContent as string) || ''
  group.add(card)
  group.add(title)
  if (content) {
    const contentWidth = node.width - 24
    const contentHeight = node.height - 20
    // 度量内容总高（不创建元素），决定是否可滚动
    const measured = buildContentBlocks(content, c, contentWidth, Infinity, 0, true)
    const total = (measured.data as Record<string, unknown>).totalHeight as number
    if (Number.isFinite(total) && total > contentHeight) {
      // 滚动状态跨渲染保持（按节点 id），内容变化时夹取到有效范围
      let st = textScrollStates.get(node.id)
      if (!st) {
        st = { scrollY: 0, total, viewport: contentHeight }
        textScrollStates.set(node.id, st)
      }
      st.total = total
      st.viewport = contentHeight
      st.scrollY = Math.max(0, Math.min(st.scrollY, total - contentHeight))
      group.add(buildContentBlocks(content, c, contentWidth, contentHeight, st.scrollY))
      group.add(buildTextScrollbar(node, c, st))
    } else {
      // 内容未溢出：清理残留滚动状态，全量渲染
      textScrollStates.delete(node.id)
      group.add(buildContentBlocks(content, c, contentWidth, contentHeight))
    }
    for (const btn of buildTopRightButtons(node, c, '更换', 'change')) group.add(btn)
  } else {
    // 空文本节点：默认横线图标（右上角"上传"按钮仅在选中时显示）
    group.add(buildTextIcon(node.width, node.height, c))
    for (const btn of buildTopRightButtons(node, c, '上传', 'upload', { visible: active })) group.add(btn)
  }
  const info = buildTitleInfo(node, c)
  if (info) group.add(info)
  // 节点四角缩放热区：始终存在（全透明），hover 四角即出现 resize 光标可拖拽
  const resizeHandles = buildNodeResizeHandles(node)
  group.add(resizeHandles)
  // 生成历史卡牌叠层（多版本时在主卡后方露出右下角边缘，点击展开外部历史卡片）
  buildGenHistoryStack(node, c, group)
  return group
}

/**
 * 控件栏（视频/音频节点底部，浮动在视频上方）：播放/暂停 + 进度条 + 时间 + 音量
 * 视觉元素 hittable:false；在最上层添加透明 hit Rect 拦截点击。
 * NodeMediaUI 直接在 hit Rect 上绑定 tap/pointer.down 事件，并通过 stopPropagation
 * 阻止冒泡到节点 group（避免触发节点选中/拖拽）。
 */
function buildControlBar(
  node: CanvasNodeData,
  c: CanvasThemeColors,
  options?: { showCamera?: boolean }
): Group {
  const showCamera = options?.showCamera ?? false
  // 控件栏按设计稿（480 宽）绝对定位；节点缩小后整体同比缩放，
  // 否则播放条/按钮仍按原尺寸绘制，会超出节点或显得"不跟着变小"
  const barScale = getControlBarScale(node)
  // 设计坐标宽度：缩小时固定 480（缩放后正好铺满节点宽度）；放大时用节点实际宽度（保持原有布局）
  const designW = barScale < 1 ? UNIFIED_CARD_SIZE.width : node.width
  // 注意：Leafer 的 worldHittable 会向上遍历整条父链，
  // 只要任一祖先 hittable:false，子元素即使 hittable:true 也不会被命中。
  // 因此控件栏 Group 必须 hittable:true，其内的透明 hit Rect 才能响应点击。
  // Group 自身无填充且未设 hitBox，不会成为命中目标，空白区仍会穿透到下层卡片。
  const bar = new Group({
    x: 0,
    y: node.height - CONTROL_BAR_HEIGHT * barScale,
    width: designW,
    height: CONTROL_BAR_HEIGHT,
    scaleX: barScale,
    scaleY: barScale,
    hittable: true,
    data: { [MEDIA_ROLE_KEY]: MediaRole.controlBar }
  })

  // 控件栏半透明背景（仅底部圆角），hittable:false 让非控件区穿透到视频/卡片
  const bg = new Rect({
    x: 0,
    y: 0,
    width: designW,
    height: CONTROL_BAR_HEIGHT,
    fill: 'rgba(0,0,0,0.55)',
    cornerRadius: [0, 0, 12, 12] as any,
    hittable: false
  })

  // 播放图标（初始为播放三角）
  const playIcon = new Path({
    x: PLAY_BTN_X + PLAY_ICON_OFFSET.x,
    y: PLAY_BTN_Y + PLAY_ICON_OFFSET.y,
    path: PLAY_PATH,
    fill: '#ffffff',
    hittable: false,
    data: { [MEDIA_ROLE_KEY]: MediaRole.playIcon }
  })

  // 进度条轨道
  const track = new Rect({
    x: PROGRESS_X,
    y: PROGRESS_Y,
    width: PROGRESS_WIDTH,
    height: 3,
    fill: 'rgba(255,255,255,0.25)',
    cornerRadius: 1.5,
    hittable: false,
    data: { [MEDIA_ROLE_KEY]: MediaRole.progressTrack }
  })

  // 进度条已播放填充（初始宽度 0）
  const fill = new Rect({
    x: PROGRESS_X,
    y: PROGRESS_Y,
    width: 0,
    height: 3,
    fill: c.accent,
    cornerRadius: 1.5,
    hittable: false,
    data: { [MEDIA_ROLE_KEY]: MediaRole.progressFill }
  })

  // 进度条拖拽手柄（初始隐藏，播放时显示）
  const knob = new Rect({
    x: PROGRESS_X - 4,
    y: PROGRESS_Y - 3,
    width: 9,
    height: 9,
    fill: '#ffffff',
    cornerRadius: 4.5,
    visible: false,
    hittable: false,
    data: { [MEDIA_ROLE_KEY]: MediaRole.progressKnob }
  })

  // 时间显示
  const timeText = new Text({
    x: TIME_X,
    y: TIME_Y,
    text: '0:00/0:00',
    fill: 'rgba(255,255,255,0.8)',
    fontSize: 10,
    hittable: false,
    data: { [MEDIA_ROLE_KEY]: MediaRole.timeText }
  })

  // 音量图标（初始为有声音状态）。
  // ⚠️ 必须同时带 stroke：MUTE_PATH 的静音"X"是开放线段，仅 fill 时零面积不可见，
  // 导致静音/有声图标看起来一样（开关无视觉变化）；加同色描边后 X 以线条形式可见。
  const volumeIcon = new Path({
    x: VOLUME_BTN_X + PLAY_ICON_OFFSET.x,
    y: VOLUME_BTN_Y + PLAY_ICON_OFFSET.y,
    path: VOLUME_PATH,
    fill: '#ffffff',
    stroke: '#ffffff',
    strokeWidth: 1.5,
    strokeCap: 'round',
    hittable: false,
    data: { [MEDIA_ROLE_KEY]: MediaRole.volumeIcon }
  })

  // ---- 透明命中层（最上层，hittable:true 拦截点击） ----
  const playHit = new Rect({
    x: PLAY_BTN_X,
    y: PLAY_BTN_Y,
    width: PLAY_BTN_SIZE,
    height: PLAY_BTN_SIZE,
    fill: 'transparent',
    hittable: true,
    cursor: 'pointer',
    data: { [MEDIA_ROLE_KEY]: MediaRole.playHit }
  })
  const progressHit = new Rect({
    x: PROGRESS_X,
    y: PROGRESS_HIT_TOP,
    width: PROGRESS_WIDTH,
    height: PROGRESS_HIT_HEIGHT,
    fill: 'transparent',
    hittable: true,
    cursor: 'pointer',
    data: { [MEDIA_ROLE_KEY]: MediaRole.progressHit }
  })
  const volumeHit = new Rect({
    x: VOLUME_BTN_X,
    y: VOLUME_BTN_Y,
    width: VOLUME_BTN_SIZE,
    height: VOLUME_BTN_SIZE,
    fill: 'transparent',
    hittable: true,
    cursor: 'pointer',
    data: { [MEDIA_ROLE_KEY]: MediaRole.volumeHit }
  })

  // 相机镜头图标 + 命中层（仅视频节点，用于取帧）
  let cameraIcon: Path | null = null
  let cameraHit: Rect | null = null
  if (showCamera) {
    cameraIcon = new Path({
      x: CAMERA_BTN_X + PLAY_ICON_OFFSET.x - 2,
      y: CAMERA_BTN_Y + PLAY_ICON_OFFSET.y - 2,
      path: CAMERA_PATH,
      fill: '#ffffff',
      hittable: false,
      data: { [MEDIA_ROLE_KEY]: MediaRole.cameraIcon }
    })
    cameraHit = new Rect({
      x: CAMERA_BTN_X,
      y: CAMERA_BTN_Y,
      width: CAMERA_BTN_SIZE,
      height: CAMERA_BTN_SIZE,
      fill: 'transparent',
      hittable: true,
      cursor: 'pointer',
      data: { [MEDIA_ROLE_KEY]: MediaRole.cameraHit }
    })
  }

  // 添加顺序：背景 → 视觉元素 → 命中层（命中层在最上方）
  bar.add(bg)
  bar.add(playIcon)
  bar.add(track)
  bar.add(fill)
  bar.add(knob)
  bar.add(timeText)
  bar.add(volumeIcon)
  if (cameraIcon) bar.add(cameraIcon)
  bar.add(playHit)
  bar.add(progressHit)
  bar.add(volumeHit)
  if (cameraHit) bar.add(cameraHit)
  return bar
}

/** 公共：媒体占位（无内容时，仅居中图标，不带提示文字） */
function addMediaPlaceholder(
  group: Group,
  node: CanvasNodeData,
  c: CanvasThemeColors,
  icon: Group
): void {
  group.add(icon)
}

/**
 * 媒体加载失败提示（居中覆盖层）：
 * 节点明明有 mediaUrl 却取不到图（跨域被沙箱中止 / 签名过期 / 地址形态不对）时，
 * 只显示"无媒体"占位图标会让人误以为内容被清空，必须明确标出是加载失败。
 */
function buildMediaLoadErrorBadge(c: CanvasThemeColors, width: number, height: number): Group {
  const g = new Group({
    x: 0,
    y: 0,
    width,
    height,
    hittable: false
  } as any)
  const box = new Rect({
    x: width / 2 - 78,
    y: height / 2 - 18,
    width: 156,
    height: 36,
    fill: 'rgba(0,0,0,0.62)',
    stroke: 'rgba(252,165,165,0.5)',
    strokeWidth: 1,
    cornerRadius: 8,
    hittable: false
  } as any)
  const text = new Text({
    x: width / 2 - 78,
    y: height / 2 - 18,
    width: 156,
    height: 36,
    text: '媒体加载失败',
    fill: '#fca5a5',
    fontSize: 13,
    textAlign: 'center',
    verticalAlign: 'middle',
    hittable: false
  } as any)
  g.add(box)
  g.add(text)
  void c
  return g
}

/** 图片节点：有 mediaUrl 显示真实图片，否则占位 */
function buildImageNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  const group = createNodeGroup(node, c, active)
  const card = buildCardBase(node, c, active)
  const title = buildTitle(node, c, '图片节点')
  if (node.mediaUrl) {
    const isGif = isGifSource(node.mediaUrl)
    if (isGif) {
      // GIF 动图：用 Leafer Canvas 承载逐帧画面（浏览器解码器逐帧推进，由 manager 驱动重绘）。
      // 不能用 Leafer Image：其绘制走 CanvasPattern 缓存，只能显示首帧快照，无法播放动图。
      const gifCanvas = new Canvas({
        x: 0,
        y: 0,
        width: node.width,
        height: node.height,
        cornerRadius: 12,
        hittable: false,
        data: { isImageContent: true, isGifCanvas: true }
      } as any)
      // 加载失败/空图：移除画布，回退居中占位图标并标记加载失败
      ;(gifCanvas as unknown as { gifLoad?: Promise<string | null> }).gifLoad = resolveImageSource(
        node.mediaUrl,
        computeImageTarget(node.width, node.height)
      ).then(res => {
        if (!res.ok || !res.src) {
          console.warn('[imgLoad] GIF 加载失败，回退占位图标', node.id, node.mediaUrl)
          gifCanvas.remove()
          group.add(buildImageIcon(node.width, node.height, c))
          group.add(buildMediaLoadErrorBadge(c, node.width, node.height))
          return null
        }
        return res.src
      })
      group.add(card)
      group.add(gifCanvas)
      for (const btn of buildTopRightButtons(node, c, '更换', 'change')) group.add(btn)
      // GIF：在「更换」左侧加播放/暂停按钮（默认播放，暂停后画布停在当前帧）
      group.add(
        buildActionButton(
          node,
          c,
          isGifNodePaused(node.id) ? '播放' : '暂停',
          'gifToggle',
          actionButtonX(node) - ACTION_BTN_W - 8,
          12
        )
      )
    } else {
      // 真实图片，填满卡片（降采样异步加载，避免大图全分辨率常驻导致大量媒体画布卡顿）
      const img = new Image({
        x: 0,
        y: 0,
        width: node.width,
        height: node.height,
        cornerRadius: 12,
        hittable: false,
        // 标记图片内容元素：便于按内容定位
        data: { isImageContent: true }
      } as any)
      // 加载失败/空图（坏链接、破图、空源）：从卡片移除坏图，回退居中占位图标，避免显示破图
      resolveImageSource(node.mediaUrl, computeImageTarget(node.width, node.height)).then(res => {
        if (!res.ok || !res.src) {
          console.warn('[imgLoad] 图片加载失败，回退占位图标', node.id, node.mediaUrl)
          img.remove()
          group.add(buildImageIcon(node.width, node.height, c))
          // 明确标出"加载失败"（而非"无内容"），避免用户误以为图片被清空
          group.add(buildMediaLoadErrorBadge(c, node.width, node.height))
          return
        }
        img.url = res.src
      })
      group.add(card)
      group.add(img)
      for (const btn of buildTopRightButtons(node, c, '更换', 'change')) group.add(btn)
    }
  } else {
    group.add(card)
    addMediaPlaceholder(group, node, c, buildImageIcon(node.width, node.height, c))
    for (const btn of buildTopRightButtons(node, c, '上传', 'upload', { visible: active })) group.add(btn)
  }
  group.add(title)
  const info = buildTitleInfo(node, c)
  if (info) group.add(info)
  // 四角缩放热区（全透明）：切分/裁剪产出的子节点可自由拖拽缩放
  group.add(buildNodeResizeHandles(node))
  // 生成历史卡牌叠层（多版本时在主卡后方露出右下角边缘，点击展开外部历史卡片）
  buildGenHistoryStack(node, c, group)
  return group
}

/**
 * 3D 模型节点：卡片展示静态封面（由模型渲染截帧生成）；
 * 悬停若干秒后由工具宿主在卡片上叠加 3D 视口（可拖拽旋转），失焦后回写封面。
 * 无封面时展示立方体占位图标 + 上传提示。
 */
function buildModel3dNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  const group = createNodeGroup(node, c, active)
  const card = buildCardBase(node, c, active)
  const title = buildTitle(node, c, '3D 模型节点')
  if (node.cover) {
    const img = new Image({
      x: 0,
      y: 0,
      width: node.width,
      height: node.height,
      cornerRadius: 12,
      hittable: false
    } as any)
    resolveImageSource(node.cover, computeImageTarget(node.width, node.height)).then(res => {
      if (!res.ok || !res.src) {
        img.remove()
        group.add(buildModel3dIcon(node.width, node.height, c))
        return
      }
      img.url = res.src
    })
    group.add(card)
    group.add(img)
    group.add(buildModel3dHoverHint(node))
    for (const btn of buildTopRightButtons(node, c, '更换', 'change')) group.add(btn)
  } else {
    group.add(card)
    group.add(buildModel3dIcon(node.width, node.height, c))
    const hint = new Text({
      x: 0,
      y: node.height / 2 + 32,
      width: node.width,
      text: '上传 .glb / .gltf 模型',
      fontSize: 13,
      fill: c.textSecondary,
      textAlign: 'center',
      hittable: false
    } as any)
    group.add(hint)
    for (const btn of buildTopRightButtons(node, c, '上传', 'upload', { visible: active })) group.add(btn)
  }
  group.add(title)
  const info = buildTitleInfo(node, c)
  if (info) group.add(info)
  group.add(buildNodeResizeHandles(node))
  buildGenHistoryStack(node, c, group)
  return group
}

/**
 * 卡片上的「悬停进入 3D」提示条：常驻卡片底部，明确告知这张卡还能切到 3D 操作模式，
 * 避免用户把静态封面误认为「只是张图」。
 */
function buildModel3dHoverHint(node: CanvasNodeData): Group {
  const W = 120
  const H = 22
  // 卡片被缩得很小时不展示，避免提示条溢出卡片
  if (node.width < W + 24 || node.height < H * 4) return new Group({ hittable: false } as any)
  const g = new Group({
    x: (node.width - W) / 2,
    y: node.height - H - 10,
    width: W,
    height: H,
    hittable: false
  } as any)
  g.add(
    new Rect({
      x: 0,
      y: 0,
      width: W,
      height: H,
      cornerRadius: H / 2,
      fill: 'rgba(12,14,18,0.55)',
      stroke: 'rgba(255,255,255,0.16)',
      strokeWidth: 1,
      hittable: false
    } as any)
  )
  // 迷你等轴测立方体：与占位图标的同一套三面结构，缩小到 12x14 作为「3D」语义符号
  const cube = new Group({ x: 10, y: (H - 14) / 2, hittable: false } as any)
  cube.add(
    new Path({
      path: 'M 6 0 L 12 3.5 L 6 7 L 0 3.5 Z',
      fill: 'rgba(255,255,255,0.9)',
      hittable: false
    } as any)
  )
  cube.add(
    new Path({
      path: 'M 0 3.5 L 6 7 L 6 14 L 0 10.5 Z',
      fill: 'rgba(255,255,255,0.62)',
      hittable: false
    } as any)
  )
  cube.add(
    new Path({
      path: 'M 12 3.5 L 12 10.5 L 6 14 L 6 7 Z',
      fill: 'rgba(255,255,255,0.42)',
      hittable: false
    } as any)
  )
  g.add(cube)
  g.add(
    new Text({
      x: 30,
      y: 0,
      width: W - 38,
      height: H,
      text: '悬停进入 3D',
      fontSize: 11,
      fill: 'rgba(255,255,255,0.9)',
      textAlign: 'left',
      verticalAlign: 'middle',
      hittable: false
    } as any)
  )
  return g
}

/** 3D 模型占位图标：等轴测立方体（三面深浅区分，示意 3D） */
function buildModel3dIcon(width: number, height: number, c: CanvasThemeColors): Group {
  const g = new Group({
    x: width / 2 - 26,
    y: height / 2 - 46,
    hittable: false
  })
  const top = new Path({
    path: 'M 26 0 L 52 15 L 26 30 L 0 15 Z',
    fill: c.placeholderIcon,
    opacity: 0.9,
    hittable: false
  })
  const left = new Path({
    path: 'M 0 15 L 26 30 L 26 60 L 0 45 Z',
    fill: c.placeholderIcon,
    opacity: 0.6,
    hittable: false
  })
  const right = new Path({
    path: 'M 52 15 L 52 45 L 26 60 L 26 30 Z',
    fill: c.placeholderIcon,
    opacity: 0.4,
    hittable: false
  })
  g.add(top)
  g.add(left)
  g.add(right)
  return g
}

/**
 * 视频节点：有 mediaUrl 时显示视频帧画布 + 底部控件栏，否则占位。
 * 视频帧通过 Leafer Canvas 元素绘制（NodeMediaUI 在播放时每帧 drawImage），
 * 暂停/未播放时显示封面图覆盖在画布上方。
 */
function buildVideoNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  const group = createNodeGroup(node, c, active)
  const card = buildCardBase(node, c, active)
  const title = buildTitle(node, c, '视频节点')
  if (node.mediaUrl) {
    // 封面图填满整个卡片（播放开始后由 NodeMediaUI 隐藏），降采样异步加载避免大图全分辨率常驻
    // 封面地址必须是真正的图片：node.cover 缺失、或与视频地址相同（视频文件不是图片）时，
    // 改为提取视频首帧作为封面——否则把视频当图片交给 Leafer Image，会先整段下载再解码失败，
    // 既得不到封面黑屏，又会和其它视频节点的加载抢带宽。
    const coverIsImage = !!node.cover && node.cover !== node.mediaUrl
    const cover = new Image({
      x: 0,
      y: 0,
      width: node.width,
      height: node.height,
      cornerRadius: 12,
      hittable: false,
      data: { [MEDIA_ROLE_KEY]: 'cover' }
    } as any)
    // 封面加载失败/空图：移除坏封面即可，不要回退三角占位图标。
    // 节点既然已有 mediaUrl，视频可正常播放到帧画布上，占位三角应只用于"无媒体"空节点，
    // 否则三角会叠加在视频画面中央一直常驻。
    const coverSource = coverIsImage
      ? resolveImageSource(node.cover as string, computeImageTarget(node.width, node.height)).then(
          res => (res.ok ? res.src : '')
        )
      : getVideoPosterSource(node.mediaUrl, computeImageTarget(node.width, node.height))
    coverSource.then(src => {
      if (!src) {
        console.warn('[imgLoad] 视频封面获取失败（封面图/首帧取不到）', node.id, {
          cover: node.cover,
          mediaUrl: node.mediaUrl
        })
        cover.remove()
        return
      }
      cover.url = src
    })
    const controls = buildControlBar(node, c, { showCamera: true })
    group.add(card)
    // 视频帧画布（填满整个卡片，透明背景，播放时由 NodeMediaUI 绘制帧）
    try {
      const videoCanvas = new Canvas({
        x: 0,
        y: 0,
        width: node.width,
        height: node.height,
        pixelRatio: 1,
        fill: 'transparent',
        // 用软件画布承接视频帧：drawImage(video) 走 GPU 2D 画布时，
        // Edge 偶发整块画布色块/花屏（与视频硬件解码缓冲互相干扰），小尺寸帧画布改用 CPU 画布规避
        contextSettings: { willReadFrequently: true },
        // 与底板圆角一致，避免播放帧绘制后四角方角超出底板圆角范围
        cornerRadius: 12,
        hittable: false,
        data: { [MEDIA_ROLE_KEY]: MediaRole.videoCanvas }
      } as any)
      group.add(videoCanvas)
    } catch {
      // Canvas 创建失败时跳过帧画布，封面 + 控件栏仍可用
    }
    group.add(cover)
    group.add(controls)
    for (const btn of buildTopRightButtons(node, c, '更换', 'change')) group.add(btn)
  } else {
    group.add(card)
    addMediaPlaceholder(group, node, c, buildVideoIcon(node.width, node.height, c))
    for (const btn of buildTopRightButtons(node, c, '上传', 'upload', { visible: active })) group.add(btn)
  }
  group.add(title)
  const info = buildTitleInfo(node, c)
  if (info) group.add(info)
  // 四角缩放热区（全透明）：视频节点可自由拖拽缩放
  group.add(buildNodeResizeHandles(node))
  // 生成历史卡牌叠层（多版本时在主卡后方露出右下角边缘，点击展开外部历史卡片）
  buildGenHistoryStack(node, c, group)
  return group
}

/**
 * 视频融合节点：仅可接入视频节点，组成一个有序播放序列。
 * 上半部分为视频播放器（播放当前选中序列项，复用 NodeMediaUI 帧绘制），
 * 下半部分为视频序列缩略图（仅展示首帧图），支持点击选中与拖拽排序。
 */
function buildVideoFusionNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  const group = createNodeGroup(node, c, active, { ports: 'none' })
  const card = buildCardBase(node, c, active)
  const title = buildTitle(node, c, '视频融合')
  group.add(card)
  group.add(title)

  const W = node.width
  // 播放器区高度随卡片高度自适应：卡片高 - 序列区固定高度，保证与普通卡片同尺寸时布局完整
  const playerH = videoFusionPlayerHeight(node.height)
  // 序列：有序的视频源节点 [{ id, url }]，由 manager 在连线变化时同步
  const seq = ((node.props as Record<string, unknown> | undefined)?.sequence as
    | Array<{ id: string; url: string }>
    | undefined) ?? []
  // 播放器当前选中项（按 id 跟踪，拖拽排序后仍稳定）
  const selId = (node.props as Record<string, unknown> | undefined)?.selectedId as
    | string
    | undefined
  // 播放器只播放融合结果（宿主融合完成后写回 mediaUrl），不回放序列中的源视频
  const activeUrl = node.mediaUrl ?? ''
  const activeCoverUrl = activeUrl

  // ---- 播放器区（顶部）----
  // 深色底
  group.add(
    new Rect({
      x: 1,
      y: 1,
      width: W - 2,
      height: playerH,
      fill: withAlpha('#000000', 0.55),
      cornerRadius: [12, 12, 0, 0],
      hittable: false
    } as any)
  )
  if (activeUrl) {
    // 视频帧画布（透明背景，播放时由 NodeMediaUI 绘制帧）
    try {
      const videoCanvas = new Canvas({
        x: 0,
        y: 0,
        width: W,
        height: playerH,
        pixelRatio: 1,
        fill: 'transparent',
        contextSettings: { willReadFrequently: true },
        cornerRadius: 12,
        hittable: false,
        data: { [MEDIA_ROLE_KEY]: MediaRole.videoCanvas }
      } as any)
      group.add(videoCanvas)
    } catch {
      // 创建失败时跳过帧画布，封面仍可用
    }
    // 封面（视频首帧图，异步提取；未播放时展示）
    const cover = new Image({
      x: 0,
      y: 0,
      width: W,
      height: playerH,
      cornerRadius: [12, 12, 0, 0],
      hittable: false,
      data: { [MEDIA_ROLE_KEY]: 'cover' }
    } as any)
    getVideoPosterSource(activeCoverUrl, computeImageTarget(W, playerH)).then(src => {
      if (src) cover.url = src
    })
    group.add(cover)
    // 中央播放按钮（透明命中区 + 播放图标，NodeMediaUI 绑定播放/暂停）
    const cx = W / 2
    const cy = playerH / 2
    group.add(
      new Rect({
        x: cx - VF_PLAY_OVERLAY_SIZE / 2,
        y: cy - VF_PLAY_OVERLAY_SIZE / 2,
        width: VF_PLAY_OVERLAY_SIZE,
        height: VF_PLAY_OVERLAY_SIZE,
        cornerRadius: VF_PLAY_OVERLAY_SIZE / 2,
        fill: 'transparent',
        hittable: true,
        cursor: 'pointer',
        data: { [MEDIA_ROLE_KEY]: MediaRole.playHit }
      } as any)
    )
    group.add(
      new Path({
        x: cx - VF_PLAY_OVERLAY_SIZE / 4,
        y: cy - VF_PLAY_OVERLAY_SIZE / 3,
        path: PLAY_PATH,
        fill: 'transparent',
        stroke: 'rgba(255,255,255,0.9)',
        strokeWidth: 2,
        data: { [MEDIA_ROLE_KEY]: MediaRole.playIcon }
      } as any)
    )
  } else {
    // 无融合结果时占位提示
    group.add(
      new Text({
        x: 0,
        y: 0,
        width: W,
        height: playerH,
        text: '连接视频节点 → 点击「融合」\n融合结果将在此播放',
        fill: withAlpha(c.textSecondary, 0.65),
        fontSize: 12,
        fontFamily: SCRIPT_SANS_FAMILY,
        textAlign: 'center',
        verticalAlign: 'middle',
        hittable: false
      } as any)
    )
  }

  // ---- 序列区（底部）----
  const seqTop = playerH
  group.add(
    new Text({
      x: VF_THUMB_PAD,
      y: seqTop + 4,
      width: W - VF_THUMB_PAD * 2,
      height: VF_SEQ_HEADER_H - 4,
      text: '视频序列（拖动排序）',
      fill: c.textPrimary,
      fontSize: 11,
      fontWeight: 'bold',
      fontFamily: SCRIPT_SANS_FAMILY,
      textAlign: 'left',
      verticalAlign: 'middle',
      hittable: false
    } as any)
  )
  const gridTop = seqTop + VF_SEQ_HEADER_H
  // 「融合」提交按钮（标题行右侧）：点击触发 onVideoFusionSubmit
  const accentColor = (c as unknown as { accent?: string }).accent ?? '#4f7cff'
  const btnW = VF_SUBMIT_W
  const btnH = VF_SUBMIT_H
  const btnX = W - VF_THUMB_PAD - btnW
  const btnY = seqTop + 4
  group.add(
    new Rect({
      x: btnX,
      y: btnY,
      width: btnW,
      height: btnH,
      cornerRadius: btnH / 2,
      fill: withAlpha(accentColor, 0.16),
      stroke: accentColor,
      strokeWidth: 1,
      hittable: false
    } as any)
  )
  group.add(
    new Text({
      x: btnX,
      y: btnY,
      width: btnW,
      height: btnH,
      text: '融合',
      fill: accentColor,
      fontSize: 12,
      fontWeight: 'bold',
      fontFamily: SCRIPT_SANS_FAMILY,
      textAlign: 'center',
      verticalAlign: 'middle',
      hittable: false
    } as any)
  )
  group.add(
    new Rect({
      x: btnX,
      y: btnY,
      width: btnW,
      height: btnH,
      cornerRadius: btnH / 2,
      fill: 'transparent',
      hittable: true,
      cursor: 'pointer',
      data: { [VIDEO_FUSION_SUBMIT_ROLE_KEY]: true }
    } as any)
  )

  // 「导出」按钮（「融合」按钮左侧）：导出当前融合结果（下载 mediaUrl），
  // 无融合结果时置灰（点击仍会给出提示，由上层处理）。
  const exportX = btnX - VF_BTN_GAP - VF_EXPORT_W
  const hasResult = !!node.mediaUrl
  const exportStroke = hasResult ? c.cardStroke : withAlpha(c.cardStroke, 0.5)
  const exportTextColor = hasResult ? c.textPrimary : withAlpha(c.textPrimary, 0.5)
  group.add(
    new Rect({
      x: exportX,
      y: btnY,
      width: VF_EXPORT_W,
      height: VF_EXPORT_H,
      cornerRadius: VF_EXPORT_H / 2,
      fill: withAlpha(c.cardBg, 0.35),
      stroke: exportStroke,
      strokeWidth: 1,
      hittable: false
    } as any)
  )
  group.add(
    new Text({
      x: exportX,
      y: btnY,
      width: VF_EXPORT_W,
      height: VF_EXPORT_H,
      text: '导出',
      fill: exportTextColor,
      fontSize: 12,
      fontFamily: SCRIPT_SANS_FAMILY,
      textAlign: 'center',
      verticalAlign: 'middle',
      hittable: false
    } as any)
  )
  group.add(
    new Rect({
      x: exportX,
      y: btnY,
      width: VF_EXPORT_W,
      height: VF_EXPORT_H,
      cornerRadius: VF_EXPORT_H / 2,
      fill: 'transparent',
      hittable: true,
      cursor: 'pointer',
      data: { [VIDEO_FUSION_EXPORT_ROLE_KEY]: true }
    } as any)
  )
  const cols = Math.max(1, Math.floor((W - VF_THUMB_PAD * 2) / VF_THUMB_OFFSET))
  seq.forEach((item, i) => {
    const row = Math.floor(i / cols)
    const col = i % cols
    const gx = VF_THUMB_PAD + col * VF_THUMB_OFFSET
    const gy = gridTop + row * (VF_THUMB_H + VF_THUMB_GAP)
    const shell = new Group({
      x: gx,
      y: gy,
      draggable: false,
      hittable: false
    } as any)
    // 底板
    shell.add(
      new Rect({
        x: 0,
        y: 0,
        width: VF_THUMB_W,
        height: VF_THUMB_H,
        fill: withAlpha(c.cardStroke, 0.35),
        cornerRadius: 8,
        hittable: false
      } as any)
    )
    // 首帧图（视频首帧异步提取，视频 URL 不能直接当图片加载）
    const thumbImg = new Image({
      x: 2,
      y: 2,
      width: VF_THUMB_W - 4,
      height: VF_THUMB_H - 4,
      cornerRadius: 6,
      hittable: false
    } as any)
    getVideoPosterSource(item.url, computeImageTarget(VF_THUMB_W, VF_THUMB_H)).then(src => {
      if (src) thumbImg.url = src
    })
    shell.add(thumbImg)
    // 序号角标
    shell.add(
      new Rect({
        x: 2,
        y: 2,
        width: 16,
        height: 16,
        cornerRadius: 6,
        fill: 'rgba(0,0,0,0.55)',
        hittable: false
      } as any)
    )
    shell.add(
      new Text({
        x: 2,
        y: 2,
        width: 16,
        height: 16,
        text: String(i + 1),
        fill: '#ffffff',
        fontSize: 10,
        textAlign: 'center',
        verticalAlign: 'middle',
        fontFamily: SCRIPT_SANS_FAMILY,
        hittable: false
      } as any)
    )
    // 选中高亮描边
    if (item.id === selId) {
      shell.add(
        new Rect({
          x: 0,
          y: 0,
          width: VF_THUMB_W,
          height: VF_THUMB_H,
          fill: 'transparent',
          stroke: (c as unknown as { accent?: string }).accent ?? '#4f7cff',
          strokeWidth: 2,
          cornerRadius: 8,
          hittable: false
        } as any)
      )
    }
    // 命中区（选中 + 拖拽排序；data.index 由 operations 在拖拽重排时更新）
    shell.add(
      new Rect({
        x: 0,
        y: 0,
        width: VF_THUMB_W,
        height: VF_THUMB_H,
        fill: 'transparent',
        hittable: true,
        cursor: 'grab',
        data: { [VIDEO_FUSION_SEQ_ROLE_KEY]: i, videoId: item.id }
      } as any)
    )
    group.add(shell)
  })
  // 空序列占位
  if (seq.length === 0) {
    group.add(
      new Text({
        x: VF_THUMB_PAD,
        y: gridTop,
        width: W - VF_THUMB_PAD * 2,
        height: VF_THUMB_H,
        text: '暂无内容，连接视频节点后自动加入',
        fill: withAlpha(c.textSecondary, 0.6),
        fontSize: 12,
        fontFamily: SCRIPT_SANS_FAMILY,
        textAlign: 'left',
        verticalAlign: 'middle',
        hittable: false
      } as any)
    )
  }

  // 左侧输入端子（播放器区垂直居中）：视频源从此接入
  group.add(buildPort(node, c, 'left', { cy: playerH / 2 }))

  return group
}

/** 区域框交互元素角色名 → 数据键（供 VideoEditRegionUI 定位与更新） */
const VE_BOX_KEYS = {
  group: VIDEOEDIT_BOX_ROLE_KEY,
  body: VIDEOEDIT_BOX_BODY_ROLE_KEY,
  resize: VIDEOEDIT_BOX_RESIZE_ROLE_KEY,
  del: VIDEOEDIT_BOX_DELETE_ROLE_KEY
} as const

/** 构建单个区域框的 Leafer 视觉 + 命中元素（追加到 regionLayer） */
function addVideoEditBoxEl(
  layer: Group,
  box: VideoEditRegionBox,
  w: number,
  h: number,
  editMode: boolean,
  boxStroke: string
): void {
  const px = box.x * w
  const py = box.y * h
  const pw = Math.max(2, box.w * w)
  const ph = Math.max(2, box.h * h)
  const boxG = new Group({
    x: px,
    y: py,
    width: pw,
    height: ph,
    hittable: editMode,
    cursor: editMode ? 'move' : 'default',
    data: { [VE_BOX_KEYS.group]: box.id, [VE_BOX_TIMES_KEY]: { s: box.startTime, e: box.endTime } }
  } as any)
  // 描边（编辑态粗描边，非编辑态细高亮）
  boxG.add(
    new Rect({
      x: 0,
      y: 0,
      width: pw,
      height: ph,
      fill: 'transparent',
      stroke: boxStroke,
      strokeWidth: editMode ? 2 : 1,
      cornerRadius: 2,
      hittable: false
    } as any)
  )
  if (editMode) {
    // 移动命中区（透明，覆盖框体，drag 移动）
    boxG.add(
      new Rect({
        x: 0,
        y: 0,
        width: pw,
        height: ph,
        fill: 'transparent',
        hittable: true,
        cursor: 'move',
        data: { [VE_BOX_KEYS.body]: box.id }
      } as any)
    )
    // 右下角缩放手柄
    const hs = 12
    boxG.add(
      new Group({
        x: pw - hs,
        y: ph - hs,
        width: hs,
        height: hs,
        hittable: true,
        cursor: 'nwse-resize',
        data: { [VE_BOX_KEYS.resize]: box.id }
      } as any)
    )
    boxG.add(
      new Rect({
        x: 0,
        y: 0,
        width: hs,
        height: hs,
        fill: '#ffffff',
        stroke: boxStroke,
        strokeWidth: 1.5,
        hittable: false
      } as any)
    )
    // 右上角删除按钮
    const ds = 14
    boxG.add(
      new Group({
        x: pw - ds,
        y: -1,
        width: ds,
        height: ds,
        hittable: true,
        cursor: 'pointer',
        data: { [VE_BOX_KEYS.del]: box.id }
      } as any)
    )
    boxG.add(
      new Rect({
        x: 0,
        y: 0,
        width: ds,
        height: ds,
        cornerRadius: ds / 2,
        fill: VE_BOX_DELETE_FILL,
        hittable: false
      } as any)
    )
    boxG.add(
      new Text({
        x: 0,
        y: 0,
        width: ds,
        height: ds,
        text: '×',
        fill: '#ffffff',
        fontSize: 12,
        fontWeight: 'bold',
        textAlign: 'center',
        verticalAlign: 'middle',
        fontFamily: SCRIPT_SANS_FAMILY,
        hittable: false
      } as any)
    )
  }
  layer.add(boxG)
}

/** 位置标记交互元素角色名 → 数据键（供 VideoEditRegionUI 定位与更新） */
const VE_PIN_KEYS = {
  group: VIDEOEDIT_PIN_ROLE_KEY,
  body: VIDEOEDIT_PIN_BODY_ROLE_KEY,
  del: VIDEOEDIT_PIN_DELETE_ROLE_KEY
} as const

/** 标注点视觉尺寸 */
const VE_PIN_DOT = 8

/** 构建单个位置标记的 Leafer 视觉 + 命中元素（追加到 pinLayer） */
function addVideoEditPinEl(
  layer: Group,
  pin: VideoEditPin,
  w: number,
  h: number,
  editMode: boolean,
  pinFill: string,
  pinFillText: string
): void {
  const px = pin.x * w
  const py = pin.y * h
  const label = (pin.label && pin.label.trim()) ? pin.label : '标注'
  const labelW = Math.max(30, label.length * 13 + 16)
  const dot = VE_PIN_DOT
  // 标注点：圆形定位符 + 标签（标签可拖拽）。以点赞点为中心，标签浮于右上方。
  const pinG = new Group({
    x: px,
    y: py,
    width: Math.max(labelW + dot, dot + 6),
    height: Math.max(34, dot + 18),
    hittable: editMode,
    cursor: editMode ? 'move' : 'default',
    data: { [VE_PIN_KEYS.group]: pin.id } as any
  })
  // 定位圆点
  pinG.add(
    new Ellipse({
      x: 0,
      y: Math.max(12, dot),
      width: dot,
      height: dot,
      fill: pinFill,
      stroke: '#ffffff',
      strokeWidth: 1.5,
      hittable: false
    } as any)
  )
  // 标签底色块（仅编辑态显示背景，便于辨识）
  pinG.add(
    new Rect({
      x: -3,
      y: 0,
      width: labelW,
      height: 20,
      radius: 10,
      fill: editMode ? 'rgba(34,197,94,0.18)' : 'transparent',
      stroke: editMode ? pinFill : 'transparent',
      strokeWidth: 1,
      hittable: false
    } as any)
  )
  // 标签文本
  pinG.add(
    new Text({
      x: 0,
      y: 1,
      width: labelW,
      height: 20,
      text: label,
      fill: pinFillText,
      fontSize: 11,
      lineHeight: 20,
      textAlign: 'left',
      verticalAlign: 'middle',
      fontFamily: SCRIPT_SANS_FAMILY,
      hittable: false,
      textOverflow: 'ellipsis'
    } as any)
  )
  if (editMode) {
    // 拖拽命中区（覆盖圆点+标签的大范围，drag 移动）
    pinG.add(
      new Rect({
        x: -8,
        y: -6,
        width: Math.max(labelW + dot, dot + 6) + 16,
        height: 46,
        fill: 'transparent',
        hittable: true,
        cursor: 'move',
        data: { [VE_PIN_KEYS.body]: pin.id }
      } as any)
    )
    // 右上角删除钮
    const ds = 14
    pinG.add(
      new Group({
        x: Math.max(labelW - ds + 2, dot + 2),
        y: -8,
        width: ds,
        height: ds,
        hittable: true,
        cursor: 'pointer',
        data: { [VE_PIN_KEYS.del]: pin.id }
      } as any)
    )
    pinG.add(
      new Rect({
        x: 0,
        y: 0,
        width: ds,
        height: ds,
        cornerRadius: ds / 2,
        fill: VE_BOX_DELETE_FILL,
        hittable: false
      } as any)
    )
    pinG.add(
      new Text({
        x: 0,
        y: 0,
        width: ds,
        height: ds,
        text: '×',
        fill: '#ffffff',
        fontSize: 12,
        fontWeight: 'bold',
        textAlign: 'center',
        verticalAlign: 'middle',
        fontFamily: SCRIPT_SANS_FAMILY,
        hittable: false
      } as any)
    )
  }
  layer.add(pinG)
}

/** 画笔路线交互元素角色名 → 数据键（供 VideoEditRegionUI 定位与更新） */
const VE_BRUSH_KEYS = {
  group: VIDEOEDIT_BRUSH_ROLE_KEY,
  del: VIDEOEDIT_BRUSH_DELETE_ROLE_KEY
} as const

/** 把归一化描点序列转为 Leafer Path 的 path 字符串（像素坐标） */
function buildBrushPathString(points: { x: number; y: number }[], w: number, h: number): string {
  if (!points.length) return ''
  let d = `M ${(points[0].x * w).toFixed(2)} ${(points[0].y * h).toFixed(2)}`
  for (let i = 1; i < points.length; i++) {
    d += ` L ${(points[i].x * w).toFixed(2)} ${(points[i].y * h).toFixed(2)}`
  }
  return d
}

/** 构建单个画笔路线的 Leafer 视觉 + 命中元素（追加到 brushLayer）。
 *  dissolve showDelete 独立于层命中态：绘制框与画笔模式下均可显示删除按钮。
 *  color/strokeWidth 一并写入 Group.data，供删除后回读样式，避免样式丢失。 */
function addVideoEditBrushEl(
  layer: Group,
  brush: VideoEditBrush,
  w: number,
  h: number,
  showDelete: boolean,
  defaultStroke: string
): void {
  const pts = Array.isArray(brush.points) ? brush.points : []
  const color = brush.color || defaultStroke
  const sw = Math.max(1, brush.strokeWidth ?? 3)
  if (pts.length < 2) return
  const pathD = buildBrushPathString(pts, w, h)
  const brushG = new Group({
    width: w,
    height: h,
    hittable: true,
    data: {
      [VE_BRUSH_KEYS.group]: brush.id,
      veBrushColor: color,
      veBrushWidth: sw
    }
  } as any)
  brushG.add(
    new Path({
      path: pathD,
      x: 0,
      y: 0,
      fill: 'transparent',
      stroke: color,
      strokeWidth: sw,
      strokeLineCap: 'round',
      strokeLineJoin: 'round',
      hittable: false
    } as any)
  )
  if (showDelete) {
    // 在首个描点处放置删除按钮
    const ds = 14
    const bx = Math.min(1, Math.max(0, pts[0].x)) * w - ds / 2
    const by = Math.min(1, Math.max(0, pts[0].y)) * h - ds / 2
    const delG = new Group({
      x: bx,
      y: by,
      width: ds,
      height: ds,
      hittable: true,
      cursor: 'pointer',
      data: { [VE_BRUSH_KEYS.del]: brush.id }
    } as any)
    delG.add(
      new Rect({
        x: 0,
        y: 0,
        width: ds,
        height: ds,
        cornerRadius: ds / 2,
        fill: VE_BOX_DELETE_FILL,
        stroke: '#ffffff',
        strokeWidth: 1,
        hittable: false
      } as any)
    )
    delG.add(
      new Text({
        x: 0,
        y: -1,
        width: ds,
        height: ds,
        text: '×',
        fill: '#ffffff',
        fontSize: 12,
        fontWeight: 'bold',
        textAlign: 'center',
        verticalAlign: 'middle',
        fontFamily: SCRIPT_SANS_FAMILY,
        hittable: false
      } as any)
    )
    brushG.add(delG)
  }
  layer.add(brushG)
}

/** 时间轴区间轨道：按各区域框生效时间段在底部绘制色块（只读展示，区间编辑在属性面板） */
function buildVideoEditSegmentStrip(
  boxes: VideoEditRegionBox[],
  W: number,
  areaH: number,
  dur: number,
  boxStroke: string
): Group {
  const sH = VE_SEG_TRACK_H
  const gap = 4
  const x = 4
  const y = areaH - sH - gap
  const stripW = Math.max(10, W - 8)
  const g = new Group({
    x,
    y,
    width: stripW,
    height: sH,
    hittable: false,
    data: { [VIDEOEDIT_SEGMENT_LAYER_ROLE_KEY]: true, veDur: dur || 0 }
  } as any)
  g.add(
    new Rect({
      x: 0,
      y: 0,
      width: stripW,
      height: sH,
      fill: 'rgba(255,255,255,0.16)',
      cornerRadius: sH / 2,
      hittable: false
    } as any)
  )
  if (dur > 0 && boxes.length) {
    boxes.forEach(bx => {
      const s = bx.startTime ?? 0
      const e = bx.endTime ?? dur
      const sN = Math.min(Math.max(s / dur, 0), 1)
      const eN = Math.min(Math.max(e / dur, 0), 1)
      const left = Math.min(sN, eN) * stripW
      const bw = Math.max(2, Math.abs(eN - sN) * stripW)
      g.add(
        new Rect({
          x: left,
          y: 1,
          width: bw,
          height: Math.max(1, sH - 2),
          fill: boxStroke,
          cornerRadius: Math.max(1, (sH - 2) / 2),
          hittable: false,
          data: { [VIDEOEDIT_SEGMENT_ROLE_KEY]: bx.id, [VE_BOX_TIMES_KEY]: { s, e } }
        } as any)
      )
    })
  }
  return g
}

/** 视频编辑节点：可播放入边视频（时间轴）+ 在画面上绘制区域框 */
function buildVideoEditNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  const group = createNodeGroup(node, c, active, { ports: 'none' })
  const card = buildCardBase(node, c, active)
  const title = buildTitle(node, c, '视频编辑')
  group.add(card)
  group.add(title)

  const W = node.width
  const areaH = Math.max(160, node.height - CONTROL_BAR_HEIGHT)
  const ve = ((node.props as Record<string, unknown> | undefined | null)?.videoedit as
    | VideoEditProps
    | undefined) ?? ({} as VideoEditProps)
  const boxes: VideoEditRegionBox[] = ve?.regionBoxes ?? []
  const editMode = !!ve?.veDraw
  const pins: VideoEditPin[] = ve?.pins ?? []
  const pinMode = !!ve?.vePin
  const brushes: VideoEditBrush[] = ve?.brushes ?? []
  const brushMode = !!ve?.veBrush
  // 编辑模式（绘制框/标注/画笔）下持久禁用节点组拖拽：Leafer 在指针按下瞬间即锁定
  // 可拖拽组，绘制/标记过程中再临时置 draggable:false 已无法阻止整个节点被拖走。
  // 进入任一编辑模式即在节点重建时置为 false，退出编辑模式恢复 true（重建后生效）。
  if (editMode || pinMode || brushMode) {
    ;(group as unknown as { draggable: boolean }).draggable = false
  }
  const activeUrl = node.mediaUrl ?? ''
  const rawProps = node.props as Record<string, unknown> | undefined
  const dur = typeof rawProps?.mediaDuration === 'number' ? (rawProps.mediaDuration as number) : 0

  // 画面区深色底（顶部圆角，与卡片贴合）
  group.add(
    new Rect({
      x: 1,
      y: 1,
      width: W - 2,
      height: areaH - 1,
      fill: withAlpha('#000000', 0.55),
      cornerRadius: [12, 12, 0, 0],
      hittable: false
    } as any)
  )

  if (activeUrl) {
    // 视频帧画布（NodeMediaUI 播放时绘制帧）
    try {
      group.add(
        new Canvas({
          x: 0,
          y: 0,
          width: W,
          height: areaH,
          pixelRatio: 1,
          fill: 'transparent',
          contextSettings: { willReadFrequently: true },
          cornerRadius: 12,
          hittable: false,
          data: { [MEDIA_ROLE_KEY]: MediaRole.videoCanvas }
        } as any)
      )
    } catch {
      // 创建失败则跳过帧画布，封面仍可用
    }
    // 封面（首帧图，未播放/暂停时展示）
    const cover = new Image({
      x: 0,
      y: 0,
      width: W,
      height: areaH,
      cornerRadius: [12, 12, 0, 0],
      hittable: false,
      data: { [MEDIA_ROLE_KEY]: 'cover' }
    } as any)
    getVideoPosterSource(activeUrl, computeImageTarget(W, areaH)).then(src => {
      if (src) cover.url = src
    })
    group.add(cover)
  } else {
    // 未连接视频：提示文字置于交互层之下（hittable:false 不影响继续绘制/时间轴）
    group.add(
      new Text({
        x: 0,
        y: 0,
        width: W,
        height: areaH - VE_SEG_TRACK_H - 6,
        text: '连接视频节点 → 画面显示于此\n仍可在下方绘制区域框',
        fill: withAlpha(c.textSecondary, 0.65),
        fontSize: 12,
        fontFamily: SCRIPT_SANS_FAMILY,
        textAlign: 'center',
        verticalAlign: 'middle',
        hittable: false
      } as any)
    )
  }

  // 空白交互层（置于区域框/标注层之下）：框选模式点击空白新建区域框，标注模式点击空白放置位置标记，画笔模式点击画笔绘制路线。
  // ⚠️ 必须先于 regionLayer/pinLayer add，才能位于其下方（后 add 的元素叠在上方）。
  group.add(
    new Rect({
      x: 1,
      y: 1,
      width: W - 2,
      height: areaH - 1,
      fill: 'transparent',
      hittable: editMode || pinMode || brushMode,
      cursor: editMode || pinMode || brushMode ? 'crosshair' : 'default',
      visible: editMode || pinMode || brushMode,
      data: {
        [VIDEOEDIT_DRAW_ROLE_KEY]: true,
        veMode: editMode ? 'box' : pinMode ? 'pin' : brushMode ? 'brush' : 'none'
      }
    } as any)
  )

  // 画笔路线层（置于绘图层之上、位置标记之下）：展示各手绘路线
  const brushLayer = new Group({
    width: W,
    height: areaH,
    hittable: editMode || brushMode,
    data: { [VIDEOEDIT_BRUSH_LAYER_ROLE_KEY]: true }
  } as any)
  brushes.forEach(bh => addVideoEditBrushEl(brushLayer, bh, W, areaH, editMode || brushMode, c.veBrushStroke))
  group.add(brushLayer)

  // 位置标记层（置于区域框之下、画笔路线层之上）：展示各标注点与标签
  const pinLayer = new Group({
    width: W,
    height: areaH,
    hittable: editMode || pinMode,
    data: { [VIDEOEDIT_PIN_LAYER_ROLE_KEY]: true }
  } as any)
  pins.forEach(pn => addVideoEditPinEl(pinLayer, pn, W, areaH, editMode || pinMode, c.vePinFill, c.vePinFillText))
  group.add(pinLayer)

  // 区域框容器（最上层，非编辑态整层不可命中，避免挡住画面/拖动节点）
  const regionLayer = new Group({
    width: W,
    height: areaH,
    hittable: editMode,
    data: { [VIDEOEDIT_REGION_LAYER_ROLE_KEY]: true }
  } as any)
  boxes.forEach(bx => addVideoEditBoxEl(regionLayer, bx, W, areaH, editMode, c.veBoxStroke))
  group.add(regionLayer)

  // 「绘制框」切换按钮（画面区右上角）：进入/退出框选编辑模式
  const tgW = 64
  const tgH = 24
  const tgY = 8

  // 三个模式切换按钮（右→左：绘制框、标注、画笔），宽度一致
  const ptW = 56
  const btW = 56
  const btX = W - tgW - ptW - 20 - btW - 10

  // 「画笔」切换按钮（最左侧）：进入/退出画笔绘制路线模式
  const bt = new Group({
    x: btX,
    y: tgY,
    width: btW,
    height: tgH,
    hittable: true,
    cursor: 'pointer',
    data: { [VIDEOEDIT_BRUSH_TOGGLE_ROLE_KEY]: true }
  } as any)
  bt.add(
    new Rect({
      x: 0,
      y: 0,
      width: btW,
      height: tgH,
      cornerRadius: tgH / 2,
      fill: brushMode ? c.veBrushActive : 'rgba(0,0,0,0.45)',
      stroke: brushMode ? c.veBrushStroke : 'rgba(255,255,255,0.5)',
      strokeWidth: 1,
      hittable: true,
      data: { [VIDEOEDIT_BRUSH_TOGGLE_ROLE_KEY]: true }
    } as any)
  )
  bt.add(
    new Text({
      x: 0,
      y: 0,
      width: btW,
      height: tgH,
      text: brushMode ? '完成画笔' : '画笔',
      fill: brushMode ? c.veBrushStroke : '#ffffff',
      fontSize: 11,
      textAlign: 'center',
      verticalAlign: 'middle',
      fontFamily: SCRIPT_SANS_FAMILY,
      hittable: false
    } as any)
  )
  group.add(bt)

  // 「标注」切换按钮（挨着画笔/绘制框按钮之间）：进入/退出标注模式
  const ptX = W - tgW - ptW - 20
  const pt = new Group({
    x: ptX,
    y: tgY,
    width: ptW,
    height: tgH,
    hittable: true,
    cursor: 'pointer',
    data: { [VIDEOEDIT_PIN_TOGGLE_ROLE_KEY]: true }
  } as any)
  pt.add(
    new Rect({
      x: 0,
      y: 0,
      width: ptW,
      height: tgH,
      cornerRadius: tgH / 2,
      fill: pinMode ? withAlpha(c.vePinFill, 0.22) : 'rgba(0,0,0,0.45)',
      stroke: pinMode ? c.vePinFill : 'rgba(255,255,255,0.5)',
      strokeWidth: 1,
      hittable: true,
      data: { [VIDEOEDIT_PIN_TOGGLE_ROLE_KEY]: true }
    } as any)
  )
  pt.add(
    new Text({
      x: 0,
      y: 0,
      width: ptW,
      height: tgH,
      text: pinMode ? '完成标注' : '标注',
      fill: pinMode ? c.vePinFillText : '#ffffff',
      fontSize: 11,
      textAlign: 'center',
      verticalAlign: 'middle',
      fontFamily: SCRIPT_SANS_FAMILY,
      hittable: false
    } as any)
  )
  group.add(pt)

  const tgX = W - tgW - 10
  const tg = new Group({
    x: tgX,
    y: tgY,
    width: tgW,
    height: tgH,
    hittable: true,
    cursor: 'pointer',
    data: { [VIDEOEDIT_TOGGLE_ROLE_KEY]: true }
  } as any)
  tg.add(
    new Rect({
      x: 0,
      y: 0,
      width: tgW,
      height: tgH,
      cornerRadius: tgH / 2,
      fill: editMode ? withAlpha(c.veBoxStroke, 0.22) : 'rgba(0,0,0,0.45)',
      stroke: editMode ? c.veBoxStroke : 'rgba(255,255,255,0.5)',
      strokeWidth: 1,
      hittable: true,
      data: { [VIDEOEDIT_TOGGLE_ROLE_KEY]: true }
    } as any)
  )
  tg.add(
    new Text({
      x: 0,
      y: 0,
      width: tgW,
      height: tgH,
      text: editMode ? '完成' : '绘制框',
      fill: editMode ? c.veBoxStroke : '#ffffff',
      fontSize: 11,
      textAlign: 'center',
      verticalAlign: 'middle',
      fontFamily: SCRIPT_SANS_FAMILY,
      hittable: false
    } as any)
  )
  group.add(tg)

  // 底部：时间轴区间轨道（各区域框生效时间段）
  group.add(buildVideoEditSegmentStrip(boxes, W, areaH, dur, c.veBoxStroke))

  // 底部播放控件栏（即「播放时间轴」）
  group.add(buildControlBar(node, c, { showCamera: false }))
  // 左侧输入端子（画面区垂直居中）：视频源从此接入
  group.add(buildPort(node, c, 'left', { cy: areaH / 2 }))

  return group
}

/**
 * 音频节点：有 mediaUrl 时显示波形图标 + 底部控件栏，否则占位。
 * 音频无视频帧，媒体区域居中显示波形图标。
 */
function buildAudioNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  const group = createNodeGroup(node, c, active)
  const card = buildCardBase(node, c, active)
  const title = buildTitle(node, c, '音频节点')
  if (node.mediaUrl) {
    // 解析出音频后展示真实波形（音频线），解析中先显示声波图标；控件栏浮动在卡片底部
    const icon = buildAudioWaveContent(node, c, node.mediaUrl)
    const controls = buildControlBar(node, c)
    group.add(card)
    group.add(icon)
    group.add(controls)
    for (const btn of buildTopRightButtons(node, c, '更换', 'change')) group.add(btn)
  } else {
    group.add(card)
    addMediaPlaceholder(group, node, c, buildAudioIcon(node.width, node.height, c))
    for (const btn of buildTopRightButtons(node, c, '上传', 'upload', { visible: active })) group.add(btn)
  }
  group.add(title)
  const info = buildTitleInfo(node, c)
  if (info) group.add(info)
  // 四角缩放热区（全透明）：音频节点可自由拖拽缩放
  group.add(buildNodeResizeHandles(node))
  // 生成历史卡牌叠层（多版本时在主卡后方露出右下角边缘，点击展开外部历史卡片）
  buildGenHistoryStack(node, c, group)
  return group
}

/**
 * 分组容器
 * - 不创建连接点（withPorts: false）
 * - 灰色半透明背景 + 虚线描边，与普通卡片视觉区分
 */
function buildGroupNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  const group = createNodeGroup(node, c, active, { withPorts: false })
  const card = new Rect({
    x: 0,
    y: 0,
    width: node.width,
    height: node.height,
    fill: { type: 'solid', color: c.groupBg } as any,
    stroke: active ? c.cardStrokeActive : c.groupStroke,
    strokeWidth: active ? 2 : 1,
    strokeDasharray: [8, 4],
    cornerRadius: 14,
    hittable: true,
    cursor: 'default',
    data: { isCardBase: true }
  } as any)
  const title = buildTitle(node, c, '分组')
  group.add(card)
  group.add(title)
  return group
}

/* -------------------- 扩展节点 -------------------- */

/** 开始节点图标：accent 圆 + 白色播放三角，以 (26,26) 为几何中心 */
function buildStartIcon(width: number, height: number, c: CanvasThemeColors): Group {
  const g = new Group({
    x: width / 2 - 26,
    y: height / 2 - 26,
    hittable: false
  })
  // accent 圆底（居中，几何中心 (26,26)）
  g.add(
    new Ellipse({
      x: 0,
      y: 0,
      width: 52,
      height: 52,
      fill: c.accent,
      hittable: false
    })
  )
  // 白色播放三角：重心 (26,26)，18x22 竖长比例，自然不拉伸
  g.add(
    new Path({
      path: 'M 20 15 L 38 26 L 20 37 Z',
      fill: '#ffffff',
      hittable: false
    })
  )
  return g
}

/** Skill 节点图标：accent 齿轮（cog），由多边形近似（仅 M/L/Z，无弧线命令），以 (26,26) 为几何中心 */
function buildSkillIcon(width: number, height: number, c: CanvasThemeColors): Group {
  const g = new Group({
    x: width / 2 - 26,
    y: height / 2 - 26,
    hittable: false
  })
  const cx = 26
  const cy = 26
  const outer = 24 // 齿顶半径
  const inner = 16 // 齿根半径
  const teeth = 8
  const seg = 360 / teeth
  const steps = 3 // 每段弧的采样点数（越多越平滑）
  const pt = (r: number, deg: number): string => {
    const rad = (deg * Math.PI) / 180
    return `${(cx + r * Math.cos(rad)).toFixed(2)} ${(cy + r * Math.sin(rad)).toFixed(2)}`
  }
  // 单齿轮廓：外齿顶弧 → 径向内收 → 内齿谷弧；齿谷与下一齿由「径向外出」自然闭合
  let d = ''
  for (let i = 0; i < teeth; i++) {
    const a0 = i * seg // 齿起始角（外）
    const aMid = i * seg + seg / 2 // 齿峰角（外）
    for (let k = 0; k <= steps; k++) {
      const a = a0 + ((aMid - a0) * k) / steps
      d += (k === 0 && i === 0 ? 'M' : 'L') + ` ${pt(outer, a)}`
    }
    d += ` L ${pt(inner, aMid)}`
    for (let k = 1; k <= steps; k++) {
      const a = aMid + ((a0 + seg - aMid) * k) / steps
      d += ` L ${pt(inner, a)}`
    }
  }
  d += ' Z' // 关闭：最后一个齿谷（内半径，角度=360°）连回外齿顶起点，即最后一条径向外出线
  g.add(new Path({ path: d, fill: c.accent, hittable: false }))
  // 中心孔（露出卡片底色，增强齿轮质感）
  g.add(
    new Ellipse({
      x: cx - 6.5,
      y: cy - 6.5,
      width: 13,
      height: 13,
      fill: c.cardBg,
      hittable: false
    })
  )
  return g
}

/**
 * 开始节点（扩展节点1）：流程起始标记。
 * - 只有一个输出端子（右侧），无输入端子
 * - 一个画布只能有一个（唯一性由 CanvasManager.addNode 保证）
 * - 居中显示 accent 播放圆钮 + 「开始」文案
 */
function buildStartNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  const group = createNodeGroup(node, c, active, { ports: 'output' })
  const card = buildCardBase(node, c, active)
  const title = buildTitle(node, c, '开始节点')
  const icon = buildStartIcon(node.width, node.height, c)
  group.add(card)
  group.add(icon)
  // 描述文字（图标下方，仅保留描述）
  const descText = new Text({
    x: 0,
    y: node.height / 2 + 36,
    text: '流程起始节点',
    fill: c.textSecondary,
    fontSize: 12,
    textAlign: 'center',
    width: node.width,
    hittable: false
  })
  group.add(descText)
  group.add(title)
  return group
}

/**
 * Skill 节点（扩展节点2）：
 * - 输入端子（左侧）+ 输出端子（右侧），连接不受限制（输入输出均可自由连接）
 * - 模型参数只能选择 Skill（由 skill 类型的模型配置约束）
 */
function buildSkillNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  const group = createNodeGroup(node, c, active, { ports: 'both' })
  const card = buildCardBase(node, c, active)
  const title = buildTitle(node, c, 'Skill节点')
  const icon = buildSkillIcon(node.width, node.height, c)
  group.add(card)
  group.add(icon)
  // 描述文字（图标下方，仅保留描述）
  const descText = new Text({
    x: 0,
    y: node.height / 2 + 36,
    text: '每一个技能都是一个创意',
    fill: c.textSecondary,
    fontSize: 12,
    textAlign: 'center',
    width: node.width,
    hittable: false
  })
  group.add(descText)
  group.add(title)
  return group
}

/* -------------------- 资产节点（角色 / 场景 / 道具） -------------------- */

/** 资产节点网格单元格最小边长（决定列数/行数） */
const ASSET_CELL_MIN = 88

/** 图片宽高比缓存（等比自适应显示需要原始比例） */
const imageAspectCache = new Map<string, number>()

/** 读取图片宽高比（失败回退 1:1） */
function loadImageAspect(src: string): Promise<number> {
  const hit = imageAspectCache.get(src)
  if (hit !== undefined) return Promise.resolve(hit)
  return new Promise(resolve => {
    const img = new globalThis.Image()
    const done = (aspect: number) => {
      imageAspectCache.set(src, aspect)
      resolve(aspect)
    }
    img.onload = () => {
      const w = img.naturalWidth
      const h = img.naturalHeight
      done(w && h ? w / h : 1)
    }
    img.onerror = () => done(1)
    img.src = src
  })
}

/**
 * 等比自适应显示图片（contain）：外层 Box 限定显示区域 + 内层 Image 按原始比例缩放，
 * 完整显示整张图（不裁剪），多余空间留白居中。竖图/横图都不会被拉伸变形。
 */
function buildFittedImage(
  url: string,
  x: number,
  y: number,
  width: number,
  height: number,
  cornerRadius: number
): Box {
  const box = new Box({
    x,
    y,
    width,
    height,
    cornerRadius,
    overflow: 'hide',
    fill: withAlpha('#000000', 0.14),
    hittable: false
  } as any)
  const img = new Image({ x: 0, y: 0, width, height, hittable: false } as any)
  box.add(img)
  resolveImageSource(url, computeImageTarget(width, height)).then(res => {
    if (!res.ok || !res.src) return
    img.url = res.src
    loadImageAspect(res.src).then(aspect => {
      if (aspect >= width / height) {
        // 图片更宽：等宽缩放，上下留白居中
        const h = width / aspect
        img.x = 0
        img.y = (height - h) / 2
        img.width = width
        img.height = h
      } else {
        // 图片更高：等高缩放，左右留白居中
        const w = height * aspect
        img.x = (width - w) / 2
        img.y = 0
        img.width = w
        img.height = height
      }
    })
  })
  return box
}

/**
 * 资产节点：左侧封面 + 右侧信息字段 + 变体图像网格。
 * 三类节点结构一致，仅元信息（标题/变体单位/属性名/信息字段）不同；
 * 变体图像按网格等比裁剪显示（cover），变体过多时以「+N」提示。
 */
function buildAssetNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  const meta = ASSET_KIND_META[node.kind as AssetKind]
  const group = createNodeGroup(node, c, active, { ports: 'both' })
  group.add(buildCardBase(node, c, active))

  const pad = 12
  const variants = getAssetVariants(node)
  const cover = getAssetCoverVariant(node)
  const refIds = getAssetRefIds(node)
  const info = getAssetInfo(node)

  // 顶部信息区（整行宽度）：名称 + 信息字段，占满卡片宽度后与下方封面/网格分隔
  const headerH = 48
  const bodyY = pad + headerH
  const bodyH = Math.max(60, node.height - bodyY - pad)
  // 左侧封面：宽度自适应，高度与右侧网格带一致（上下对齐，避免视觉不均）
  const coverW = Math.max(140, Math.min(200, Math.round(node.width * 0.3)))
  const coverH = bodyH
  group.add(
    new Rect({
      x: pad,
      y: bodyY,
      width: coverW,
      height: coverH,
      cornerRadius: 10,
      fill: withAlpha(c.textSecondary, 0.06),
      stroke: withAlpha(c.cardStroke, 0.55),
      strokeWidth: 1,
      hittable: false
    } as any)
  )
  // 顶部/底部对齐参考线：信息区与内容区分隔，整卡呼吸更均匀
  group.add(
    new Line({
      x: pad,
      y: bodyY - 6,
      points: [0, 0, node.width - pad * 2, 0],
      stroke: withAlpha(c.cardStroke, 0.35),
      strokeWidth: 1,
      hittable: false
    } as any)
  )

  if (cover?.url) {
    // 封面：等比自适应显示（完整显示整图，不裁剪）
    group.add(buildFittedImage(cover.url, pad + 2, bodyY + 2, coverW - 4, coverH - 4, 8))
    // 封面角标
    const badgeW = 40
    const badgeH = 22
    const badge = new Group({
      x: pad + 8,
      y: bodyY + coverH - badgeH - 8,
      width: badgeW,
      height: badgeH,
      hittable: false
    } as any)
    badge.add(
      new Rect({
        x: 0,
        y: 0,
        width: badgeW,
        height: badgeH,
        cornerRadius: 6,
        fill: withAlpha('#000000', 0.55),
        hittable: false
      } as any)
    )
    badge.add(
      new Text({
        x: 0,
        y: 0,
        width: badgeW,
        height: badgeH,
        text: '封面',
        fill: '#ffffff',
        fontSize: 11,
        textAlign: 'center',
        verticalAlign: 'middle',
        hittable: false
      } as any)
    )
    group.add(badge)
  } else {
    // 空封面：居中图标 + 提示
    const icon = buildImageIcon(coverW, coverH, c)
    icon.x = pad + coverW / 2 - 24
    icon.y = bodyY + coverH / 2 - 34
    group.add(icon)
    group.add(
      new Text({
        x: pad,
        y: bodyY + coverH / 2 + 20,
        width: coverW,
        text: `暂无${meta.unit}`,
        fill: c.textSecondary,
        fontSize: 12,
        textAlign: 'center',
        hittable: false
      } as any)
    )
  }

  // 顶部信息区：名称（左）+ 添加按钮（右）+ 信息字段行（整卡宽度，双击可编辑）
  const headerW = node.width - pad * 2
  group.add(
    new Text({
      x: pad,
      y: pad - 2,
      width: Math.max(0, headerW - ACTION_BTN_W - 8),
      height: 22,
      text: (info.name || '').trim() || `未命名${meta.title.replace('节点', '')}`,
      fill: c.textPrimary,
      fontSize: 15,
      fontWeight: 'bold',
      verticalAlign: 'middle',
      textWrap: 'no-wrap',
      textOverflow: 'ellipsis',
      hittable: false
    } as any)
  )
  // 添加按钮：点击后由宿主上传图片并追加为新变体
  group.add(
    buildActionButton(node, c, '添加', 'upload', node.width - pad - ACTION_BTN_W, pad - 2)
  )
  // 信息字段一行显示：标签 + 值（未填写用「—」占位）
  const infoText = meta.fields
    .filter(f => f.key !== 'name')
    .map(f => `${f.label} ${String(info[f.key] || '').trim() || '—'}`)
    .join('   ·   ')
  group.add(
    new Text({
      x: pad,
      y: pad + 20,
      width: Math.max(0, headerW - ACTION_BTN_W - 8),
      height: 16,
      text: infoText,
      fill: c.textSecondary,
      fontSize: 11,
      textWrap: 'no-wrap',
      textOverflow: 'ellipsis',
      hittable: false
    } as any)
  )

  // 右侧变体网格区：与左侧封面共用同一内容带（上下边缘对齐）
  const gridX = pad + coverW + 12
  const gridW = node.width - gridX - pad
  const gridY = bodyY
  const gridH = bodyH

  if (variants.length === 0) {
    // 空状态：虚线框 + 提示
    group.add(
      new Rect({
        x: gridX,
        y: gridY,
        width: gridW,
        height: gridH,
        cornerRadius: 8,
        fill: withAlpha(c.cardStrokeActive, 0.05),
        stroke: withAlpha(c.cardStrokeActive, 0.4),
        strokeWidth: 1,
        dashPattern: [4, 4],
        hittable: false
      } as any)
    )
    group.add(
      new Text({
        x: gridX,
        y: gridY + gridH / 2 - 8,
        width: gridW,
        text: `点击「添加」上传，双击卡片编辑信息`,
        fill: c.textSecondary,
        fontSize: 12,
        textAlign: 'center',
        hittable: false
      } as any)
    )
  } else {
    const gap = 8
    const maxRows = Math.max(1, Math.floor((gridH + gap) / (ASSET_CELL_MIN + gap)))
    // 自适应选列：在「铺满内容带」的前提下，优先让单元格接近方形（避免细长条/大片留白）
    let cols = 1
    let rows = Math.min(maxRows, variants.length)
    let visible = Math.min(variants.length, cols * rows)
    let cellW = gridW
    let cellH = (gridH - gap * (rows - 1)) / rows
    let bestScore = -1
    for (let c = 1; c <= Math.min(variants.length, 6); c++) {
      const r = Math.min(maxRows, Math.ceil(variants.length / c))
      const v = Math.min(variants.length, c * r)
      const w = (gridW - gap * (c - 1)) / c
      const h = (gridH - gap * (r - 1)) / r
      const aspect = w / h
      const score = w * h * Math.max(0, 1 - Math.abs(aspect - 1) * 1.5)
      if (score > bestScore) {
        bestScore = score
        cols = c
        rows = r
        visible = v
        cellW = w
        cellH = h
      }
    }
    const nameH = 18
    const visibleIds: string[] = []

    variants.slice(0, visible).forEach((v, i) => {
      const x = gridX + (i % cols) * (cellW + gap)
      const y = gridY + Math.floor(i / cols) * (cellH + gap)
      const isCover = cover?.id === v.id
      const isRef = refIds.includes(v.id)
      visibleIds.push(v.id)
      group.add(
        new Rect({
          x,
          y,
          width: cellW,
          height: cellH,
          cornerRadius: 8,
          fill: withAlpha(c.cardStroke, 0.16),
          stroke: withAlpha(c.cardStroke, 0.5),
          strokeWidth: 1,
          hittable: false
        } as any)
      )
      const imgX = x + 3
      const imgY = y + 3
      const imgW = cellW - 6
      const imgH = Math.max(20, cellH - nameH - 6)
      // 等比自适应显示（完整显示整图，不裁剪）
      group.add(buildFittedImage(v.url, imgX, imgY, imgW, imgH, 6))
      // 封面标记（图片右下角小圆点）
      if (isCover) {
        group.add(
          new Ellipse({
            x: imgX + imgW - 12,
            y: imgY + imgH - 12,
            width: 6,
            height: 6,
            fill: c.accent,
            hittable: false
          } as any)
        )
      }
      // 参考图勾选框（图片右上角）：勾选后该视图作为下游节点的参考图（可多选）
      const boxSize = 16
      const boxX = imgX + imgW - boxSize - 4
      const boxY = imgY + 4
      group.add(
        new Rect({
          x: boxX,
          y: boxY,
          width: boxSize,
          height: boxSize,
          cornerRadius: 4,
          fill: isRef ? c.accent : withAlpha('#000000', 0.55),
          stroke: isRef ? c.accent : withAlpha('#ffffff', 0.7),
          strokeWidth: 1,
          hittable: false
        } as any)
      )
      // 勾选状态的对勾
      if (isRef) {
        group.add(
          new Line({
            x: boxX,
            y: boxY,
            width: boxSize,
            height: boxSize,
            points: [4, 8.5, 7, 11.5, 12, 5],
            stroke: '#ffffff',
            strokeWidth: 1.6,
            hittable: false
          } as any)
        )
      }
      // 属性角标（有属性时展示在图片左上角，右侧让位给参考图勾选框）
      if (v.attr) {
        const badgeW = Math.min(Math.max(20, imgW - 26), Math.max(28, v.attr.length * 9 + 10))
        group.add(
          new Rect({
            x: imgX + 4,
            y: imgY + 4,
            width: badgeW,
            height: 15,
            cornerRadius: 4,
            fill: withAlpha('#000000', 0.6),
            hittable: false
          } as any)
        )
        group.add(
          new Text({
            x: imgX + 4,
            y: imgY + 4,
            width: badgeW,
            height: 15,
            text: v.attr,
            fill: '#ffffff',
            fontSize: 9,
            textAlign: 'center',
            verticalAlign: 'middle',
            textWrap: 'no-wrap',
            textOverflow: 'ellipsis',
            hittable: false
          } as any)
        )
      }
      // 变体名称
      group.add(
        new Text({
          x: x + 4,
          y: y + cellH - nameH,
          width: cellW - 8,
          height: nameH - 2,
          text: v.name || '未命名',
          fill: c.textPrimary,
          fontSize: 11,
          verticalAlign: 'middle',
          textWrap: 'no-wrap',
          textOverflow: 'ellipsis',
          hittable: false
        } as any)
      )
    })

    // 记录网格布局：operations 用卡片本地坐标判定点中了第几张图（选中作为下游参考）
    ;(group as unknown as { data: Record<string, unknown> }).data[ASSET_GRID_HIT_KEY] = {
      x: gridX,
      y: gridY,
      cellW,
      cellH,
      gap,
      cols,
      ids: visibleIds
    }

    // 超出可视范围的变体数量提示
    if (variants.length > visible) {
      const moreW = 40
      const moreX = gridX + gridW - moreW - 6
      const moreY = gridY + gridH - 24
      group.add(
        new Rect({
          x: moreX,
          y: moreY,
          width: moreW,
          height: 18,
          cornerRadius: 9,
          fill: withAlpha('#000000', 0.6),
          hittable: false
        } as any)
      )
      group.add(
        new Text({
          x: moreX,
          y: moreY,
          width: moreW,
          height: 18,
          text: `+${variants.length - visible}`,
          fill: '#ffffff',
          fontSize: 10,
          textAlign: 'center',
          verticalAlign: 'middle',
          hittable: false
        } as any)
      )
    }
  }

  const titleInfo = buildTitleInfo(node, c)
  if (titleInfo) group.add(titleInfo)
  group.add(buildTitle(node, c, meta.title))
  return group
}

/* -------------------- 脚本节点（分镜表格） -------------------- */

/** 脚本节点卡片宽度（≈图像节点 480 的 2.5 倍，让提示词类输入列宽度合适） */
export const SCRIPT_CARD_WIDTH = 1200
/** 脚本节点表头行高 */
export const SCRIPT_HEADER_H = 40
/** 脚本节点数据行高 */
export const SCRIPT_ROW_H = 88
/** 脚本节点底部「添加行」区高 */
export const SCRIPT_ADD_ROW_H = 36
/** 脚本节点表格左右内边距 */
export const SCRIPT_TABLE_PAD = 8

/** 卡片底部「输出引用」展示区高度（恒定预留，避免有无输出时高度抖动） */
export const SCRIPT_OUTPUT_H = 64
/** 脚本节点「输出引用」预览缓存键（Symbol 非枚举，不参与导出/序列化） */
const SCRIPT_OUTPUT_KEY = Symbol('mirror.scriptOutput')

/** 脚本节点「输出引用」展示内容：引用清单行 + 检测警示行 */
export interface ScriptOutputPreview {
  /** 引用清单行（角色/场景/道具 → 参考图像N…），用于卡片底部展示 */
  lines: string[]
  /** 检测警示行（如同名不同参考图导致的 参考图像N 错位提醒） */
  warnings: string[]
}

/** 读取脚本节点缓存的输出展示（无则 undefined） */
export function scriptOutputOf(node: CanvasNodeData): ScriptOutputPreview | undefined {
  return (node as unknown as Record<symbol, ScriptOutputPreview | undefined>)[SCRIPT_OUTPUT_KEY]
}

/** 写入脚本节点输出展示（非枚举、可覆盖，不进入节点导出 JSON） */
export function setScriptOutput(node: CanvasNodeData, out: ScriptOutputPreview | undefined): void {
  Object.defineProperty(node, SCRIPT_OUTPUT_KEY, {
    value: out,
    writable: true,
    enumerable: false,
    configurable: true
  })
}

/** 脚本节点行操作角色标记（delete / add），tap 事件经 data 识别 */
export const SCRIPT_ROW_ACTION_ROLE_KEY = 'scriptRowAction'

/** 脚本节点单元格命中区角色标记（edit）：tap 直读 data 打开单元格编辑器，免坐标换算 */
export const SCRIPT_CELL_ROLE_KEY = 'scriptCell'

/** 脚本节点列定义（顺序即列序，宽度总和 + 左右内边距 = 卡片宽） */
export const SCRIPT_COLUMNS: { key: string; title: string; width: number }[] = [
  { key: 'index', title: '编号', width: 40 },
  { key: 'duration', title: '时长', width: 78 },
  { key: 'role', title: '角色', width: 120 },
  { key: 'scene', title: '场景', width: 120 },
  { key: 'prop', title: '道具', width: 120 },
  { key: 'shotSize', title: '景别', width: 58 },
  { key: 'camera', title: '运镜', width: 58 },
  { key: 'picture', title: '画面描述', width: 246 },
  { key: 'dialogue', title: '对白/旁白', width: 220 },
  { key: 'sound', title: '音效/音频', width: 84 },
  { key: 'action', title: '操作', width: 40 }
]

/** 表格内容区总宽（各列宽之和） */
export const SCRIPT_TABLE_W = SCRIPT_COLUMNS.reduce((s, col) => s + col.width, 0)

/** 可编辑列 key（双击进入编辑；编号/操作列除外） */
export const SCRIPT_EDITABLE_KEYS = [
  'duration', 'role', 'scene', 'prop', 'shotSize', 'camera', 'picture', 'dialogue', 'sound'
]

/** 图像列 key（角色/场景/道具）：值为图片 URL 数组，点击打开图像编辑器（上传/从画布选择/删除） */
export const SCRIPT_IMAGE_COLUMNS = ['role', 'scene', 'prop'] as const

/** 图像列每张图片对应的"名称"存储 key（与 SCRIPT_IMAGE_COLUMNS 一一对应，平行数组） */
export const SCRIPT_IMAGE_NAME_COLUMNS: Record<string, string> = {
  role: 'roleNames',
  scene: 'sceneNames',
  prop: 'propNames'
}

/** 音频列 key（音效/音频）：值为音频 URL 数组，点击打开音频编辑器（上传/从画布选择/删除） */
export const SCRIPT_AUDIO_COLUMNS = ['sound'] as const

/** 读取媒体列（图像/音频）的 URL 数组（兼容历史字符串数据：单个字符串视为一条） */
export function scriptImageList(row: ScriptTableRow, col: string): string[] {
  const v = (row as unknown as Record<string, unknown>)[col]
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && !!x)
  if (typeof v === 'string') return v ? [v] : []
  return []
}

/** 读取图像列（角色/场景/道具）每张图片对应的名称数组（平行的 names 字段，缺省返回空数组） */
export function scriptImageNameList(row: ScriptTableRow, col: string): string[] {
  const nameCol = SCRIPT_IMAGE_NAME_COLUMNS[col]
  if (!nameCol) return []
  const v = (row as unknown as Record<string, unknown>)[nameCol]
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string')
  return []
}

/** 构建图像列每一张图的显示名：优先用为其单独填的名称，其次回退从 URL 解析的文件名（data URL/超长名不显示，避免乱码） */
export function scriptImageDisplayName(row: ScriptTableRow, col: string, index: number): string {
  const names = scriptImageNameList(row, col)
  const n = names[index]
  if (n && n.trim()) return n.trim()
  const url = scriptImageList(row, col)[index]
  if (!url || url.startsWith('data:')) return ''
  const base = (() => {
    try {
      return decodeURIComponent(url.split('/').pop() ?? '').split('?')[0] || ''
    } catch {
      return (url.split('/').pop() ?? '').split('?')[0] || ''
    }
  })()
  return base.length > 24 ? '' : base
}

/** 单元格占位文案（值为空时展示，HTML 浮层 / 编辑器复用） */
export const SCRIPT_CELL_PLACEHOLDER: Record<string, string> = {
  duration: '如5秒',
  shotSize: '输入景别',
  camera: '输入运镜',
  picture: '输入画面描述',
  dialogue: '输入对白/旁白内容'
}

/** 读取节点脚本表格数据（无数据时返回空表） */
export function getScriptTable(node: CanvasNodeData): ScriptTableData {
  const rows =
    (node.props?.scriptTable as ScriptTableData | undefined)?.rows ?? []
  return { rows }
}

/** 表格卡片高度 = 表头 + max(行数,1)×行高 + 添加行区 + 底部「输出引用」展示区 */
export function scriptCardHeight(rows: ScriptTableRow[]): number {
  const n = Math.max(rows.length, 1)
  return SCRIPT_HEADER_H + n * SCRIPT_ROW_H + SCRIPT_ADD_ROW_H + SCRIPT_OUTPUT_H
}

/** 第 index 行的纵向中心（卡片本地坐标，含表头偏移） */
export function scriptRowLocalY(index: number): number {
  return SCRIPT_HEADER_H + SCRIPT_ROW_H * (index + 0.5)
}

/** 行端子 x（卡片本地坐标：卡片右缘 + 间隙，与默认右侧端子同 x） */
export function scriptPortLocalX(node: CanvasNodeData): number {
  return node.width + PORT_OFFSET
}

/** 根据卡片本地坐标反查命中的可编辑单元格（双击编辑用）；编号/操作列不可编辑 */
export function scriptCellAt(
  rowIds: string[],
  localX: number,
  localY: number
): { rowId: string; col: string } | null {
  if (localY < SCRIPT_HEADER_H) return null
  const relY = localY - SCRIPT_HEADER_H
  const rowIndex = Math.floor(relY / SCRIPT_ROW_H)
  if (rowIndex < 0 || rowIndex >= rowIds.length) return null
  let x = SCRIPT_TABLE_PAD
  for (const col of SCRIPT_COLUMNS) {
    if (localX >= x && localX < x + col.width) {
      if (!SCRIPT_EDITABLE_KEYS.includes(col.key)) return null
      return { rowId: rowIds[rowIndex], col: col.key }
    }
    x += col.width
  }
  return null
}

/** 生成新行 id */
export function newScriptRowId(): string {
  return `row_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

/** 脚本图像列值是否为可用媒体地址（非 URL 视为「名称占位条目」，渲染为文字标签而非缩略图） */
function isScriptImageUrl(v: string): boolean {
  const s = (v ?? '').trim()
  return /^(https?:\/\/|data:|blob:|asset:|\/)/i.test(s)
}

/**
 * 图像列中性占位图标（线框）：角色=人形、场景=景框、道具=盒子。
 * 用于「只有名称还没有图像」的条目，取代此前的灰色山形破图图标——山形图看着像图片加载失败，
 * 且与画布其他节点的空态图标重复，缺少类别辨识度。
 */
function buildScriptPlaceholderIcon(colKey: string, size: number, c: CanvasThemeColors): Group {
  const g = new Group({ x: 0, y: 0, hittable: false })
  const s = size / 24
  const stroke = withAlpha(c.textSecondary, 0.62)
  const add = (path: string) => {
    g.add(
      new Path({
        path,
        stroke,
        strokeWidth: 1.4,
        strokeCap: 'round',
        strokeJoin: 'round',
        hittable: false
      } as any)
    )
  }
  if (colKey === 'role') {
    // 人形：头 + 肩
    add('M 12 10.2 A 2.9 2.9 0 1 1 11.99 10.2')
    add('M 5.6 19.6 C 5.6 15.8 8.5 13.4 12 13.4 C 15.5 13.4 18.4 15.8 18.4 19.6')
  } else if (colKey === 'scene') {
    // 景框：外框 + 太阳 + 地平线
    add('M 3.6 5.2 H 20.4 V 18.8 H 3.6 Z')
    add('M 8.6 9.6 A 2 2 0 1 1 8.59 9.6')
    add('M 5.4 15.2 L 9.8 11 L 13 14.2 L 15.8 11.8 L 18.8 14.8')
  } else {
    // 道具：立体盒
    add('M 4 8.2 L 12 4.2 L 20 8.2 L 12 12.2 Z')
    add('M 4 8.2 V 15.8 L 12 19.8 V 12.2')
    add('M 20 8.2 V 15.8 L 12 19.8')
  }
  ;(g as unknown as { scaleX: number }).scaleX = s
  ;(g as unknown as { scaleY: number }).scaleY = s
  return g
}

/**
 * 图像列单元格渲染：横向排布参考图缩略图（可多张，超出换行）。
 * 空格时整格绘制中性虚线占位框 + 居中「＋」+ 提示文案；有图未满时在末尾追加缩略图尺寸的「＋」格。
 * 仅做视觉展示（hittable:false），点击命中由 buildScriptNode 中覆盖整格的透明命中区处理。
 */
function buildScriptImageCell(
  group: Group,
  c: CanvasThemeColors,
  row: ScriptTableRow,
  colKey: string,
  cx: number,
  ry: number
): void {
  const images = scriptImageList(row, colKey)
  const cellW = SCRIPT_COLUMNS.find(cc => cc.key === colKey)?.width ?? 128
  // 缩略图尺寸：角色/场景/道具列宽 112、内边距 4 → 可用 104px，
  // 取 36 + 间隙 8 每行排 2 个（2×36 + 8 = 80）；行高 88 内可放 2 行（2×36 + 8 = 80）
  const thumb = 36
  const gap = 8
  const pad = 4
  const innerW = cellW - pad * 2
  const innerH = SCRIPT_ROW_H - pad * 2
  // 每行 2 个、最多 2 行（共 4 格）
  const perRow = Math.max(1, Math.floor((innerW + gap) / (thumb + gap)))
  const maxRows = Math.min(2, Math.max(1, Math.floor((innerH + gap) / (thumb + gap))))
  const maxShown = perRow * maxRows
  const total = images.length
  // 超过 3 张时：前 3 张正常展示，末位格固定为「更多」入口（显示剩余张数）
  const overflow = total > 3
  const visibleCount = overflow ? Math.min(3, maxShown - 1) : Math.min(total, maxShown)
  const shown = images.slice(0, visibleCount)
  // 2 列整体在单元格内水平居中（避免右侧留白）
  const rowW = perRow * thumb + (perRow - 1) * gap
  const offsetX = Math.max(0, (innerW - rowW) / 2)

  const slot = (idx: number) => {
    return {
      x: cx + pad + offsetX + (idx % perRow) * (thumb + gap),
      y: ry + pad + Math.floor(idx / perRow) * (thumb + gap)
    }
  }

  /**
   * 生成缩略图底部名称条元素（不直接加入 group，由调用方决定加入时机以保证叠放顺序）：
   * 深色底 + 白色加粗小字，真实图像与「仅名称占位」条目统一使用，保证名称可读。
   */
  const makeNameBar = (p: { x: number; y: number }, label: string) => {
    if (!label) return null
    return {
      bar: new Rect({
        x: p.x,
        y: p.y + thumb - 13,
        width: thumb,
        height: 13,
        fill: withAlpha('#000000', 0.68),
        hittable: false
      } as any) as unknown as Rect,
      txt: new Text({
        x: p.x + 2,
        y: p.y + thumb - 13,
        width: thumb - 4,
        height: 13,
        text: label,
        fill: '#ffffff',
        fontSize: 9,
        fontWeight: 'bold',
        fontFamily: SCRIPT_SANS_FAMILY,
        textWrap: 'no-wrap',
        textOverflow: 'ellipsis',
        verticalAlign: 'middle',
        hittable: false
      } as any) as unknown as Text
    }
  }

  /** 把名称条抬到最上层（异步插入的占位图标会盖住它） */
  const raiseNameBar = (nb: { bar: Rect; txt: Text } | null): void => {
    if (!nb) return
    group.remove(nb.bar)
    group.remove(nb.txt)
    group.add(nb.bar)
    group.add(nb.txt)
  }

  // 有图时：逐格绘制缩略图（含轻微描边与圆角，清晰可辨）
  shown.forEach((url, i) => {
    const p = slot(i)
    // 名称占位条目（skill 落地时把角色/场景/道具名称暂存于图列）：非媒体地址不加载图片，
    // 改为中性占位——虚线框 + 类别线框图标（角色人形 / 场景景框 / 道具盒子）+ 底部名称条，
    // 既避免「图片加载失败」的破图观感，也让名称清晰可读
    if (!isScriptImageUrl(url)) {
      const label = scriptImageDisplayName(row, colKey, i) || url
      group.add(
        new Rect({
          x: p.x,
          y: p.y,
          width: thumb,
          height: thumb,
          cornerRadius: 6,
          fill: withAlpha(c.textSecondary, 0.07),
          stroke: withAlpha(c.textSecondary, 0.3),
          strokeWidth: 1,
          dashPattern: [3, 3],
          hittable: false
        } as any)
      )
      const icon = buildScriptPlaceholderIcon(colKey, 18, c)
      icon.x = p.x + thumb / 2 - 9
      icon.y = p.y + 3
      group.add(icon)
      const nb = makeNameBar(p, label)
      if (nb) {
        group.add(nb.bar)
        group.add(nb.txt)
      }
      return
    }
    group.add(
      new Rect({
        x: p.x - 1,
        y: p.y - 1,
        width: thumb + 2,
        height: thumb + 2,
        fill: withAlpha(c.cardStroke, 0.25),
        cornerRadius: 6,
        hittable: false
      } as any)
    )
    const img = new Image({
      x: p.x,
      y: p.y,
      width: thumb,
      height: thumb,
      cornerRadius: 5,
      hittable: false
    } as any)
    // 缩略图底部名称条：与「仅名称占位」条目统一（深色底 + 白色加粗小字），空名不渲染
    const dispName = scriptImageDisplayName(row, colKey, i)
    const nameBar = makeNameBar(p, dispName)
    // 加载失败/空图：移除坏图，格内回退灰色占位图标（按合适比例缩放并居中，避免溢出挤压相邻格）
    resolveImageSource(url, computeImageTarget(thumb, thumb)).then(res => {
      if (!res.ok || !res.src) {
        img.remove()
        // 加载失败：回退中性占位（虚线框 + 类别图标），与「仅名称占位」条目视觉一致
        group.add(
          new Rect({
            x: p.x,
            y: p.y,
            width: thumb,
            height: thumb,
            cornerRadius: 6,
            fill: withAlpha(c.textSecondary, 0.07),
            stroke: withAlpha(c.textSecondary, 0.3),
            strokeWidth: 1,
            dashPattern: [3, 3],
            hittable: false
          } as any)
        )
        const ph = buildScriptPlaceholderIcon(colKey, 18, c)
        ph.x = p.x + thumb / 2 - 9
        ph.y = p.y + 3
        group.add(ph)
        // 异步插入的占位图标会盖住名称条，故必要时把名称条重新抬到最上层
        raiseNameBar(nameBar)
        return
      }
      img.url = res.src
    })
    group.add(img)
    if (nameBar) {
      group.add(nameBar.bar)
      group.add(nameBar.txt)
    }
  })

  // 空格占位格（虚线框 + 居中「＋」）
  const slotPlus = (x: number, y: number, w: number, h: number, r: number, arm: number) => {
    group.add(
      new Rect({
        x,
        y,
        width: w,
        height: h,
        cornerRadius: r,
        fill: withAlpha(c.cardStrokeActive, 0.06),
        stroke: withAlpha(c.cardStrokeActive, 0.45),
        strokeWidth: 1,
        dashPattern: [4, 4],
        hittable: false
      } as any)
    )
    group.add(
      new Path({
        path: `M ${x + w / 2} ${y + h / 2 - arm} V ${y + h / 2 + arm} M ${x + w / 2 - arm} ${y + h / 2} H ${x + w / 2 + arm}`,
        stroke: withAlpha(c.cardStrokeActive, 0.9),
        strokeWidth: 1.5,
        hittable: false
      })
    )
  }

  if (!shown.length) {
    // 空态：中性虚线占位框 + 居中「＋」+ 提示文案
    // （此前是「灰色山形破图 + 左上角绿色小角标」：角标悬在格角、图标像图片加载失败，观感突兀）
    const boxW = Math.min(innerW - 12, 104)
    const boxH = 40
    const bx = cx + pad + (innerW - boxW) / 2
    // 垂直居中：占位框 + 提示文字整体（56px）在 88px 行高中居中，避免上重下轻
    const by = ry + (SCRIPT_ROW_H - (boxH + 16)) / 2
    group.add(
      new Rect({
        x: bx,
        y: by,
        width: boxW,
        height: boxH,
        cornerRadius: 8,
        fill: withAlpha(c.cardStrokeActive, 0.05),
        stroke: withAlpha(c.cardStrokeActive, 0.3),
        strokeWidth: 1,
        dashPattern: [4, 4],
        hittable: false
      } as any)
    )
    const arm = 8
    group.add(
      new Path({
        path: `M ${bx + boxW / 2} ${by + boxH / 2 - arm} V ${by + boxH / 2 + arm} M ${bx + boxW / 2 - arm} ${by + boxH / 2} H ${bx + boxW / 2 + arm}`,
        stroke: withAlpha(c.cardStrokeActive, 0.8),
        strokeWidth: 1.5,
        hittable: false
      })
    )
    const hint =
      colKey === 'role' ? '点击添加角色' : colKey === 'scene' ? '点击添加场景' : '点击添加道具'
    group.add(
      new Text({
        x: cx + pad,
        y: by + boxH + 3,
        width: innerW,
        height: 13,
        text: hint,
        fill: withAlpha(c.textSecondary, 0.9),
        fontSize: 10,
        fontFamily: SCRIPT_SANS_FAMILY,
        textAlign: 'center',
        verticalAlign: 'middle',
        hittable: false
      } as any)
    )
  } else if (overflow) {
    // 超过 3 张：前 3 张正常展示，末位格为「更多」入口（显示剩余张数；双击单元格 / hover 查看全部）
    const p = slot(visibleCount)
    const rest = total - visibleCount
    group.add(
      new Rect({
        x: p.x,
        y: p.y,
        width: thumb,
        height: thumb,
        cornerRadius: 6,
        fill: withAlpha(c.cardStrokeActive, 0.08),
        stroke: withAlpha(c.cardStrokeActive, 0.5),
        strokeWidth: 1,
        dashPattern: [4, 4],
        hittable: false
      } as any)
    )
    group.add(
      new Text({
        x: p.x,
        y: p.y + 5,
        width: thumb,
        height: 13,
        text: '更多',
        fill: c.textPrimary,
        fontSize: 10,
        fontWeight: 'bold',
        fontFamily: SCRIPT_SANS_FAMILY,
        textAlign: 'center',
        verticalAlign: 'middle',
        hittable: false
      } as any)
    )
    group.add(
      new Text({
        x: p.x,
        y: p.y + 19,
        width: thumb,
        height: 12,
        text: `+${rest}`,
        fill: withAlpha(c.cardStrokeActive, 0.95),
        fontSize: 9,
        fontWeight: 'bold',
        fontFamily: SCRIPT_SANS_FAMILY,
        textAlign: 'center',
        verticalAlign: 'middle',
        hittable: false
      } as any)
    )
  } else if (shown.length < maxShown) {
    // 有图未满：末尾追加缩略图尺寸「＋」格（超出部分交给编辑器管理）
    const p = slot(shown.length)
    slotPlus(p.x, p.y, thumb, thumb, 6, 9)
  }
}

/**
 * 脚本节点（分镜表格）：
 * - 整表（表头 + 数据行 + 底部添加行）由画布原生渲染，内容直接绘制在卡面上，
 *   与其他节点一致参与画布叠放（可被遮挡/拖拽），无常驻 HTML 浮层
 * - 可编辑单元格覆盖透明命中区：单击选中节点，双击打开 ScriptCellEditor；
 *   行删除/底部添加行走 onScriptRowAction；每行保留右侧独立输出端子
 */
function buildScriptNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  // 脚本节点：不需要左侧输入端子，仅保留每行右侧输出端子（下方逐行 buildPort 添加）
  const group = createNodeGroup(node, c, active, { ports: 'none' })
  const card = buildCardBase(node, c, active)
  const title = buildTitle(node, c, '脚本节点')
  group.add(card)
  group.add(title)

  const { rows } = getScriptTable(node)
  // 行 id 序列缓存到 group.data：行端子连线锚点定位复用
  ;(group.data as Record<string, unknown>).scriptRowIds = rows.map(r => r.id)

  const W = node.width
  const PAD = SCRIPT_TABLE_PAD

  // ---- 表头（列标题 + 底部分隔线）----
  group.add(
    new Rect({
      x: 1,
      y: 1,
      width: W - 2,
      height: SCRIPT_HEADER_H,
      fill: withAlpha(c.cardStroke, 0.26),
      hittable: false
    } as any)
  )
  {
    let cx = PAD
    for (const col of SCRIPT_COLUMNS) {
      const centered = col.key === 'index' || col.key === 'action'
      group.add(
        new Text({
          x: centered ? cx : cx + 6,
          y: 0,
          width: centered ? col.width : col.width - 6,
          height: SCRIPT_HEADER_H,
          text: col.title,
          fill: c.textPrimary,
          fontSize: 12,
          fontWeight: 'bold',
          fontFamily: SCRIPT_SANS_FAMILY,
          textAlign: centered ? 'center' : 'left',
          verticalAlign: 'middle',
          hittable: false
        } as any)
      )
      cx += col.width
    }
  }
  group.add(
    new Rect({
      x: 1,
      y: SCRIPT_HEADER_H,
      width: W - 2,
      height: 1,
      fill: withAlpha(c.cardStroke, 0.7),
      hittable: false
    } as any)
  )

  // ---- 数据行 ----
  const isImageCol = (key: string) => (SCRIPT_IMAGE_COLUMNS as readonly string[]).includes(key)
  const isAudioCol = (key: string) => (SCRIPT_AUDIO_COLUMNS as readonly string[]).includes(key)
  rows.forEach((row, ri) => {
    const top = SCRIPT_HEADER_H + ri * SCRIPT_ROW_H
    let cx = PAD
    for (const col of SCRIPT_COLUMNS) {
      if (col.key === 'index') {
        // 行号
        group.add(
          new Text({
            x: cx,
            y: top,
            width: col.width,
            height: SCRIPT_ROW_H,
            text: String(ri + 1),
            fill: c.textSecondary,
            fontSize: 12,
            fontFamily: SCRIPT_SANS_FAMILY,
            textAlign: 'center',
            verticalAlign: 'middle',
            hittable: false
          } as any)
        )
      } else if (col.key === 'action') {
        // 删除按钮：垃圾桶图标 + 覆盖整格命中区（data 标记 delete 行操作）
        group.add(
          new Rect({
            x: cx,
            y: top,
            width: col.width,
            height: SCRIPT_ROW_H,
            fill: 'transparent',
            hittable: true,
            cursor: 'pointer',
            data: { [SCRIPT_ROW_ACTION_ROLE_KEY]: 'delete', rowId: row.id }
          } as any)
        )
        group.add(buildScriptTrashIcon(cx + col.width / 2, top + SCRIPT_ROW_H / 2, c))
      } else if (isImageCol(col.key)) {
        buildScriptImageCell(group, c, row, col.key, cx, top)
      } else if (isAudioCol(col.key)) {
        buildScriptAudioCell(group, c, row, col.key, cx, top)
      } else {
        // 文本列：值/占位（短列单行不换行，长列最多 3 行省略）
        const value = ((row as unknown as Record<string, unknown>)[col.key] as string) ?? ''
        // 时长/景别/运镜是极短值（如「5秒」「中景」），必须单行显示：
        // 换行会看起来像两行内容，视觉上像被截断
        const noWrap = col.key === 'duration' || col.key === 'shotSize' || col.key === 'camera'
        group.add(
          new Text({
            x: cx + 4,
            y: top,
            width: col.width - 8,
            height: SCRIPT_ROW_H,
            text: value || SCRIPT_CELL_PLACEHOLDER[col.key] || '',
            fill: value ? c.textPrimary : withAlpha(c.textSecondary, 0.8),
            fontSize: 11,
            lineHeight: 16,
            fontFamily: SCRIPT_SANS_FAMILY,
            textWrap: noWrap ? 'no-wrap' : 'break',
            textAlign: 'left',
            verticalAlign: 'middle',
            textOverflow: 'ellipsis',
            hittable: false
          } as any)
        )
      }
      // 可编辑列覆盖整格透明命中区：单击选中节点、双击打开编辑器（operations 读 data 分发）
      if (SCRIPT_EDITABLE_KEYS.includes(col.key)) {
        group.add(
          new Rect({
            x: cx,
            y: top,
            width: col.width,
            height: SCRIPT_ROW_H,
            fill: 'transparent',
            hittable: true,
            cursor: 'pointer',
            data: { [SCRIPT_CELL_ROLE_KEY]: 'edit', rowId: row.id, col: col.key }
          } as any)
        )
      }
      cx += col.width
    }
    // 行底部分隔线 + 行右侧输出端子
    // 分隔线刻意压得很淡（0.2）：表格密度高，线一重就会把行切碎成条状块，显脏
    group.add(
      new Rect({
        x: 1,
        y: top + SCRIPT_ROW_H,
        width: W - 2,
        height: 1,
        fill: withAlpha(c.cardStroke, 0.2),
        hittable: false
      } as any)
    )
    group.add(buildPort(node, c, 'right', { rowId: row.id, cy: scriptRowLocalY(ri) }))
  })

  // ---- 底部添加行（整条命中区 + 居中文字）----
  const addTop = SCRIPT_HEADER_H + Math.max(rows.length, 1) * SCRIPT_ROW_H
  group.add(
    new Rect({
      x: 1,
      y: addTop,
      width: W - 2,
      height: SCRIPT_ADD_ROW_H,
      fill: 'transparent',
      hittable: true,
      cursor: 'pointer',
      data: { [SCRIPT_ROW_ACTION_ROLE_KEY]: 'add' }
    } as any)
  )
  group.add(
    new Text({
      x: 0,
      y: addTop,
      width: W,
      height: SCRIPT_ADD_ROW_H,
      text: '＋ 添加行',
      fill: c.textSecondary,
      fontSize: 12,
      fontFamily: SCRIPT_SANS_FAMILY,
      textAlign: 'center',
      verticalAlign: 'middle',
      hittable: false
    } as any)
  )

  // ---- 底部「输出引用」展示区（含同名不同参考图检测预警）----
  const out = scriptOutputOf(node)
  const footerTop = addTop + SCRIPT_ADD_ROW_H
  const hasWarn = !!out && out.warnings.length > 0
  const hasLines = !!out && out.lines.length > 0
  group.add(
    new Rect({
      x: 1,
      y: footerTop,
      width: W - 2,
      height: SCRIPT_OUTPUT_H,
      fill: withAlpha(c.cardStroke, 0.07),
      hittable: false
    } as any)
  )
  group.add(
    new Rect({
      x: 1,
      y: footerTop,
      width: W - 2,
      height: 1,
      fill: withAlpha(c.cardStroke, 0.7),
      hittable: false
    } as any)
  )
  const OUT_WARN = '#e6a23c'
  group.add(
    new Text({
      x: 6,
      y: footerTop + 3,
      width: W - 12,
      height: 15,
      text: hasWarn ? `输出引用 · ${out.warnings.length} 处同名不同图` : '输出引用',
      fill: hasWarn ? OUT_WARN : c.textSecondary,
      fontSize: 11,
      fontWeight: '700',
      fontFamily: SCRIPT_SANS_FAMILY,
      verticalAlign: 'middle',
      hittable: false
    } as any)
  )
  const bodyTop = footerTop + 22
  const rowH = 14
  if (hasWarn) {
    out.warnings.slice(0, Math.max(1, Math.floor((SCRIPT_OUTPUT_H - 24) / rowH))).forEach((w, wi) => {
      group.add(
        new Text({
          x: 6,
          y: bodyTop + wi * rowH,
          width: W - 12,
          height: rowH,
          text: w,
          fill: OUT_WARN,
          fontSize: 10,
          fontFamily: SCRIPT_SANS_FAMILY,
          textWrap: 'no-wrap',
          textOverflow: 'ellipsis',
          verticalAlign: 'middle',
          hittable: false
        } as any)
      )
    })
  } else if (hasLines) {
    out.lines.slice(0, Math.max(1, Math.floor((SCRIPT_OUTPUT_H - 24) / rowH))).forEach((ln, li) => {
      group.add(
        new Text({
          x: 6,
          y: bodyTop + li * rowH,
          width: W - 12,
          height: rowH,
          text: ln,
          fill: c.textSecondary,
          fontSize: 10,
          fontFamily: SCRIPT_SANS_FAMILY,
          textWrap: 'no-wrap',
          textOverflow: 'ellipsis',
          verticalAlign: 'middle',
          hittable: false
        } as any)
      )
    })
  } else {
    group.add(
      new Text({
        x: 6,
        y: bodyTop,
        width: W - 12,
        height: rowH,
        text: '生成/连线后展示输出引用',
        fill: withAlpha(c.textSecondary, 0.5),
        fontSize: 10,
        fontFamily: SCRIPT_SANS_FAMILY,
        verticalAlign: 'middle',
        hittable: false
      } as any)
    )
  }

  return group
}

/** 脚本表格 UI 字体（与内容块渲染一致） */
const SCRIPT_SANS_FAMILY = '-apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'

/** 行删除垃圾桶图标（24 视箱线性图标，居中放置，hittable:false） */
function buildScriptTrashIcon(cx: number, cy: number, c: CanvasThemeColors): Group {
  const g = new Group({
    x: cx - 12,
    y: cy - 12,
    width: 24,
    height: 24,
    hittable: false
  })
  g.add(
    new Path({
      path: 'M 3 6 H 21 M 8 6 V 4 H 16 V 6 M 6 6 L 7 20 H 17 L 18 6',
      stroke: c.textSecondary,
      strokeWidth: 1.6,
      strokeCap: 'round',
      strokeJoin: 'round',
      hittable: false
    })
  )
  return g
}

/**
 * 音频列单元格渲染：横向排布音频块（音符图标 + 文件名，accent 绿主题色）。
 * 空格时整格绘制虚线占位框 + 居中「＋」；有块未满时在末尾追加「＋」格。
 * 仅做视觉展示（hittable:false），点击命中由 buildScriptNode 中覆盖整格的透明命中区处理。
 */
function buildScriptAudioCell(
  group: Group,
  c: CanvasThemeColors,
  row: ScriptTableRow,
  colKey: string,
  cx: number,
  ry: number
): void {
  const audios = scriptImageList(row, colKey)
  const cellW = SCRIPT_COLUMNS.find(cc => cc.key === colKey)?.width ?? 84
  const chip = 46
  const gap = 8
  const pad = 6
  const innerW = cellW - pad * 2
  const innerH = SCRIPT_ROW_H - pad * 2
  const perRow = Math.max(1, Math.floor((innerW + gap) / (chip + gap)))
  const maxRows = Math.max(1, Math.floor((innerH + gap) / (chip + gap)))
  const maxShown = perRow * maxRows
  const shown = audios.slice(0, maxShown)
  const total = audios.length

  const slot = (idx: number) => {
    return {
      x: cx + pad + (idx % perRow) * (chip + gap),
      y: ry + pad + Math.floor(idx / perRow) * (chip + gap)
    }
  }

  shown.forEach((url, i) => {
    const p = slot(i)
    // 底板
    group.add(
      new Rect({
        x: p.x,
        y: p.y,
        width: chip,
        height: chip,
        fill: withAlpha('#000000', 0.3),
        cornerRadius: 6,
        hittable: false
      } as any)
    )
    // 音符图标（符头 + 笔杆 + 尾钩）
    const ncx = p.x + chip / 2 - 2
    const ncy = p.y + 15
    group.add(
      new Path({
        path: `M ${ncx - 3} ${ncy + 7} m -3.5 0 a 3.5 3.5 0 1 0 7 0 a 3.5 3.5 0 1 0 -7 0`,
        fill: c.cardStrokeActive,
        hittable: false
      })
    )
    group.add(
      new Rect({
        x: ncx - 0.5,
        y: ncy - 9,
        width: 2,
        height: 16,
        fill: c.cardStrokeActive,
        cornerRadius: 1,
        hittable: false
      } as any)
    )
    group.add(
      new Path({
        path: `M ${ncx + 1.5} ${ncy - 9} Q ${ncx + 9} ${ncy - 7} ${ncx + 9} ${ncy + 1}`,
        stroke: c.cardStrokeActive,
        strokeWidth: 2,
        hittable: false
      })
    )
    // 文件名（单行省略）
    const name = decodeURIComponent(url.split('/').pop() ?? '').split('?')[0] || '音频'
    group.add(
      new Text({
        x: p.x + 2,
        y: p.y + chip - 15,
        width: chip - 4,
        height: 12,
        text: name,
        fill: c.textSecondary,
        fontSize: 8,
        fontFamily: SCRIPT_SANS_FAMILY,
        textAlign: 'center',
        verticalAlign: 'middle',
        textOverflow: 'ellipsis',
        hittable: false
      } as any)
    )
  })

  // 超出可视网格的尾数：右下角「+N」角标提示
  if (total > maxShown) {
    const p = slot(maxShown - 1)
    const badgeX = p.x + chip - 13
    const badgeY = p.y + chip - 13
    group.add(
      new Rect({
        x: badgeX,
        y: badgeY,
        width: 18,
        height: 18,
        fill: withAlpha('#000000', 0.66),
        cornerRadius: 9,
        hittable: false
      } as any)
    )
    group.add(
      new Text({
        x: badgeX,
        y: badgeY - 0.5,
        width: 18,
        height: 18,
        text: `+${total - maxShown + 1}`,
        fill: '#ffffff',
        fontSize: 10,
        fontWeight: 'bold',
        textAlign: 'center',
        verticalAlign: 'middle',
        hittable: false
      } as any)
    )
  }

  const slotPlus = (x: number, y: number, w: number, h: number, r: number, arm: number) => {
    group.add(
      new Rect({
        x,
        y,
        width: w,
        height: h,
        cornerRadius: r,
        fill: withAlpha(c.cardStrokeActive, 0.06),
        stroke: withAlpha(c.cardStrokeActive, 0.45),
        strokeWidth: 1,
        dashPattern: [4, 4],
        hittable: false
      } as any)
    )
    group.add(
      new Path({
        path: `M ${x + w / 2} ${y + h / 2 - arm} V ${y + h / 2 + arm} M ${x + w / 2 - arm} ${y + h / 2} H ${x + w / 2 + arm}`,
        stroke: withAlpha(c.cardStrokeActive, 0.9),
        strokeWidth: 1.5,
        hittable: false
      })
    )
  }

  if (!shown.length) {
    // 空态与图像列保持一致：小尺寸虚线框 + 居中「＋」+ 提示文案
    // （此前是整格大虚线框，几乎占满单元格，与旁边图像列的缩略图格完全不在一个量级，显脏）
    const boxW = Math.min(innerW, 46)
    const boxH = 40
    const bx = cx + pad + (innerW - boxW) / 2
    // 与图像列一致：占位框 + 提示文字整体在行高中居中
    const by = ry + (SCRIPT_ROW_H - (boxH + 16)) / 2
    group.add(
      new Rect({
        x: bx,
        y: by,
        width: boxW,
        height: boxH,
        cornerRadius: 8,
        fill: withAlpha(c.cardStrokeActive, 0.05),
        stroke: withAlpha(c.cardStrokeActive, 0.3),
        strokeWidth: 1,
        dashPattern: [4, 4],
        hittable: false
      } as any)
    )
    const arm = 8
    group.add(
      new Path({
        path: `M ${bx + boxW / 2} ${by + boxH / 2 - arm} V ${by + boxH / 2 + arm} M ${bx + boxW / 2 - arm} ${by + boxH / 2} H ${bx + boxW / 2 + arm}`,
        stroke: withAlpha(c.cardStrokeActive, 0.8),
        strokeWidth: 1.5,
        hittable: false
      })
    )
    group.add(
      new Text({
        x: cx + pad,
        y: by + boxH + 3,
        width: innerW,
        height: 13,
        text: '点击添加音效',
        fill: withAlpha(c.textSecondary, 0.9),
        fontSize: 10,
        fontFamily: SCRIPT_SANS_FAMILY,
        textAlign: 'center',
        verticalAlign: 'middle',
        hittable: false
      } as any)
    )
  } else if (shown.length < maxShown) {
    const p = slot(shown.length)
    slotPlus(p.x, p.y, chip, chip, 6, 8)
  }
}

/* -------------------- 注册表 -------------------- */

/** 超级故事板缩略卡尺寸（常态展示态：与普通文本/图像卡同尺寸，点击展开详情） */
export const STORYBOARD_CARD_SIZE = { ...UNIFIED_CARD_SIZE } as const
/** 超级故事板详情（B 模式）尺寸：节点原地放大后的画布尺寸 */
export const STORYBOARD_DETAIL_SIZE = { width: 1800, height: 1200 } as const

/** 故事板环节编排：key 与默认标题/说明（顺序即生产流水） */
export const STORYBOARD_STAGE_ORDER: { key: StoryStageKey; title: string; desc: string }[] = [
  { key: 'script', title: '脚本', desc: '视觉风格 · 人物 · 场次' },
  { key: 'asset', title: '资产', desc: '角色 · 道具 · 场景' },
  { key: 'board', title: '分镜视频', desc: '场次 · 镜头表 · 视频生成' },
  { key: 'composite', title: '合成', desc: '剪辑合成 · 成片输出' }
]

/**
 * demo：未接入真实数据时的内置演示数据，便于查看讲故事板渲染效果。
 * 接入真实数据后，节点 props 会覆盖同名环节，此 mock 可作为兜底或移除。
 */
/** 资产/分镜 mock 参考图（文生图直链，便于演示图卡效果） */
const MOCK_IMG = (prompt: string, size: 'portrait_4_3' | 'landscape_4_3' = 'portrait_4_3') =>
  `https://trae-api-cn.mchost.guru/api/ide/v1/text_to_image?prompt=${encodeURIComponent(prompt)}&image_size=${size}`

const STORYBOARD_MOCK: StoryboardProps = {
  stages: {
    outline: {
      status: 'done',
      summary: '深夜加班，工作被否，心生绝望，在便利店偶遇陌生人鼓励，重拾希望',
      content:
        '深夜加班，方案再次被否，林晓独自走在回家的路上，心生绝望。\n楼下便利店里，一碗热汤面和陌生大叔的一句「辛苦了」，让她在城市的冰冷夜里重拾希望。\n第二天清晨，林晓把新的方案放上桌，眼里有了光。',
      items: ['林晓', '陌生大叔', '办公室', '便利店']
    },
    script: {
      status: 'done',
      summary: '2 场 · 3 镜头 · 深夜便利店温暖救赎',
      content: '深夜加班，工作被否，心生绝望，在便利店偶遇陌生人鼓励，重拾希望',
      visual: { style: '写实', color: '暖黄逆光，低饱和', camera: '压抑、希望', aspect: '16:9 横屏' },
      persons: [
        {
          name: '林晓',
          gender: '女',
          age: '24',
          desc: '参考图像布局，设计一个新的角色，风格写实，姓名林晓，年龄24岁，是女性角色，职业是职场新人，性格内向坚韧，外观细节特征描述：齐肩短发，面容清秀，眼神疲惫，身穿深色职业装，带着工牌，无特殊要求'
        },
        {
          name: '陌生大叔',
          gender: '男',
          age: '45',
          desc: '参考图像布局，设计一个新的角色，风格写实，姓名陌生大叔，年龄45岁，是男性角色，职业是便利店员，性格温和、热心，外观细节特征描述：身材微胖，面带笑容，穿着便利店制服，头发略花白，无特殊要求'
        }
      ],
      episodes: [
        { badge: 'EP01', name: '第1镜', hook: '又是这样……', desc: '开场的钩子，展现职场挫折和主角的疲惫情绪' },
        { badge: 'EP02', name: '第2镜', hook: '一句话钩子', desc: '深夜便利店的偶遇，陌生人的善意点亮希望' }
      ]
    },
    asset: {
      status: 'running',
      progress: 55,
      summary: '角色 2 · 场景 1 · 道具 1',
      assets: [
        {
          group: '角色',
          name: '林晓',
          desc: '24 岁职场新人，内向坚韧',
          attrs: { 性别: '女', 年龄: '24', 人类: '是', 种族: '人类', 职业: '职场新人', 性格: '内向、坚韧、细腻' },
          prompt: '参考图像布局，设计一个新的角色，风格写实，姓名林晓，年龄24岁，是女性角色，职业是职场新人，性格内向坚韧，外观细节特征描述：齐肩短发，面容清秀，眼神疲惫，身穿深色职业装，带着工牌，无特殊要求',
          image: MOCK_IMG('realistic portrait of a young chinese office woman, 24 years old, shoulder-length black hair, tired eyes, dark business suit with work badge, cinematic lighting')
        },
        {
          group: '角色',
          name: '陌生大叔',
          desc: '45 岁便利店员，温和热心',
          attrs: { 性别: '男', 年龄: '45', 人类: '是', 种族: '人类', 职业: '便利店员', 性格: '温和、热心' },
          prompt: '参考图像布局，设计一个新的角色，风格写实，姓名陌生大叔，年龄45岁，是男性角色，职业是便利店员，性格温和热心，外观细节特征描述：身材微胖，面带笑容，穿着便利店制服，头发略花白，无特殊要求',
          image: MOCK_IMG('realistic portrait of a kind middle-aged chinese convenience store clerk, 45 years old, slightly plump, warm smile, store uniform, greying hair')
        },
        {
          group: '场景',
          name: '深夜便利店',
          desc: '城市街角的便利店，暖黄灯光',
          attrs: { 时间: '深夜', 氛围: '温暖、安静' },
          prompt: '深夜便利店内景，暖黄灯光，货架整齐，玻璃窗外是安静的城市街道，写实风格场景图',
          image: MOCK_IMG('inside of a convenience store at night, warm yellow lighting, neat shelves, quiet city street outside the glass window, realistic', 'landscape_4_3')
        },
        {
          group: '道具',
          name: '热汤面',
          desc: '便利店的热汤面，冒着热气',
          attrs: { 类型: '食物' },
          prompt: '便利店热汤面特写，冒着热气，暖光，写实风格道具图',
          image: MOCK_IMG('close-up of a steaming bowl of instant noodles with egg, warm light, realistic food photography', 'landscape_4_3')
        }
      ]
    },
    board: {
      status: 'idle',
      scenes: [
        {
          name: '场1',
          shot: '第1镜',
          place: '办公室',
          desc: '开场的钩子，展现职场挫折和主角的疲惫情绪',
          shots: [{ size: '中景', camera: '固定', seconds: 2, content: '画面里发生了什么' }],
          assets: [{ group: '角色', name: '林晓', image: MOCK_IMG('realistic portrait of a young chinese office woman, tired eyes, dark business suit') }],
          prompt: '近景，林晓独自在办公室工位前，电脑屏幕显示修改意见，她频繁地抓着头发，桌上文件杂乱，窗外城市灯火模糊，她无奈地叹了口气',
          video: ''
        },
        {
          name: '场2',
          shot: '第2镜',
          place: '便利店',
          desc: '深夜便利店，陌生人的善意点亮希望',
          shots: [
            { size: '全景', camera: '缓推', seconds: 3, content: '林晓推门进入便利店，暖光洒在身上' },
            { size: '近景', camera: '固定', seconds: 4, content: '大叔递上热汤面：「辛苦了」' }
          ],
          assets: [
            { group: '角色', name: '陌生大叔', image: MOCK_IMG('realistic portrait of a kind middle-aged convenience store clerk, warm smile') },
            { group: '场景', name: '深夜便利店', image: MOCK_IMG('inside of a convenience store at night, warm yellow lighting, realistic', 'landscape_4_3') }
          ],
          prompt: '深夜便利店，林晓坐在窗边吧台，大叔递上一碗冒着热气的汤面，两人相视一笑，暖黄灯光，低饱和写实风格',
          video: ''
        },
        {
          name: '场3',
          shot: '第3镜',
          place: '末班公交',
          desc: '归途的疲惫与微光',
          shots: [{ size: '中景', camera: '缓摇', seconds: 3, content: '林晓靠窗睡着，街灯掠过脸颊' }],
          assets: [{ group: '角色', name: '林晓', image: MOCK_IMG('realistic portrait of a young chinese office woman, tired eyes, dark business suit') }],
          prompt: '中景，末班公交车上，林晓靠窗睡着，窗外街灯流动掠过她的脸，夜色低饱和写实风格',
          video: ''
        },
        {
          name: '场4',
          shot: '第4镜',
          place: '便利店',
          desc: '一碗热汤面递到面前',
          shots: [{ size: '近景', camera: '固定', seconds: 3, content: '大叔端出热汤面放在吧台上，热气升腾' }],
          assets: [
            { group: '角色', name: '陌生大叔', image: MOCK_IMG('realistic portrait of a kind middle-aged convenience store clerk, warm smile') },
            { group: '道具', name: '热汤面', image: MOCK_IMG('close-up of a steaming bowl of instant noodles with egg, warm light', 'landscape_4_3') }
          ],
          prompt: '近景，便利店吧台，大叔端出一碗冒着热气的汤面轻轻放下，暖黄灯光，写实风格',
          video: ''
        },
        {
          name: '场5',
          shot: '第5镜',
          place: '办公室',
          desc: '清晨，眼里有了光',
          shots: [{ size: '特写', camera: '缓推', seconds: 2, content: '林晓把新方案放上桌，抬头望向窗外晨光' }],
          assets: [{ group: '角色', name: '林晓', image: MOCK_IMG('realistic portrait of a young chinese office woman, tired eyes, dark business suit') }],
          prompt: '特写，清晨办公室，林晓把新方案轻轻放上桌，抬眼望向窗外晨光，眼里有了光，暖调写实',
          video: ''
        }
      ]
    },
    composite: { status: 'idle', items: ['粗剪 5 场', '配乐：夜色温柔', '混音对白轨', '调色：冷暖对比', '字幕：中文'] }
  }
}

/**
 * 根据环节状态取主题色：已完成→绿 / 失败→红 / 生成中→accent / 待生成→accent(浅)。
 * 画布内 storyboard 整体以主体色（accent）为辅助色，不引入黑/灰面板。
 * 传入明亮状态色，保证在深/浅主题下都清晰。
 */
/**
 * #rrggbb → rgba 字符串。
 * 注意：当前 Leafer 版本 fill/stroke 对象上的 opacity 字段不生效（会按实色渲染），
 * 半透明色必须用 rgba 字符串；非 hex 格式原样返回。
 */
function withAlpha(hex: string, alpha: number): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec((hex ?? '').trim())
  if (!m) return hex
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

/** 各环节的空结构：无保存数据时初始为空（status: idle），用户可在详情面板手动添加内容 */
function emptyStoryStage(key: StoryStageKey): StoryStageData {
  switch (key) {
    case 'outline': return { status: 'idle', summary: '', content: '', items: [] }
    case 'asset': return { status: 'idle', summary: '', assets: [] }
    case 'board': return { status: 'idle', scenes: [] }
    case 'composite': return { status: 'idle', items: [] }
    case 'script':
    default: return { status: 'idle', summary: '', content: '', visual: {}, persons: [], episodes: [] }
  }
}

/**
 * 读取节点故事板环节数据：props.storyboard 同名覆盖；无保存数据时各环节为空结构，
 * 便于详情面板手动添加。卡片渲染与详情面板共用，保证两处看到的数据一致。
 */
export function getStoryboardStageMap(
  node: { props?: Record<string, unknown> } | null | undefined
): Partial<Record<StoryStageKey, StoryStageData>> {
  const sp = ((node?.props?.storyboard ?? {}) as StoryboardProps)
  const spStages = sp.stages ?? {}
  const stageMap: Partial<Record<StoryStageKey, StoryStageData>> = {}
  for (const o of STORYBOARD_STAGE_ORDER) {
    const saved = spStages[o.key]
    // 有真实保存数据才覆盖；空对象/无记录时保持空初始结构
    stageMap[o.key] = saved && Object.keys(saved).length ? saved : emptyStoryStage(o.key)
  }
  return stageMap
}

/**
 * 超级故事板（扩展节点）：大型复合节点。
 * - 输入端子（左侧，可接 Skill 等），无输出端子
 * - 数据驱动渲染：各环节内容/状态/进度读 节点.props.storyboard
 *   （宿主或上游 skill 用 manager.updateNode(id, { props }) 写入后节点自动重建刷新）
 * - 环节：大纲 / 剧本 / 资产(角色·道具·场景) / 分镜视频 / 合成
 */
function buildStoryboardNode(node: CanvasNodeData, c: CanvasThemeColors, active: boolean): Group {
  const group = createNodeGroup(node, c, active, { ports: 'input' })
  const card = buildCardBase(node, c, active)
  const title = buildTitle(node, c, '超级故事板')
  group.add(card)
  group.add(title)

  const W = node.width
  const H = node.height

  // 详情（B 模式）：节点原地放大展示各环节详情；否则为摘要（A 模式）总览
  const isDetail = (node.props?.storyboardView ?? 'summary') === 'detail'

  if (isDetail) {
    // 顶部标题条（accent 浅色调，标识复合节点身份，仅详情模式）
    group.add(
      new Rect({
        x: 0,
        y: 0,
        width: W,
        height: 46,
        fill: withAlpha(c.accent, 0.14),
        cornerRadius: [12, 12, 0, 0] as any,
        hittable: false
      } as any)
    )
    buildStoryboardDetail(group, node, c, H)
    return group
  }

  // ===== 缩略卡（常态 A 模式）：与图片/视频卡一致的极简占位——图标 + 「展开详情」=====
  // 整卡为点击热区（带展开角色标记），点击原地放大为详情（B 模式）
  group.add(
    new Rect({
      x: 1,
      y: 1,
      width: W - 2,
      height: H - 2,
      fill: withAlpha(c.placeholderIcon, 0.05),
      cornerRadius: 12,
      cursor: 'pointer',
      data: { [STORYBOARD_EXPAND_ROLE_KEY]: '1' }
    } as any)
  )

  // 封面占位图标：圆角矩形 + 播放三角（同图片/视频占位风格，居中略偏上）
  const addPlaceholderIcon = () => {
    const iconW = 44
    const iconH = 34
    const iconX = W / 2 - iconW / 2
    const iconY = H / 2 - iconH / 2 - 16
    group.add(
      new Rect({
        x: iconX,
        y: iconY,
        width: iconW,
        height: iconH,
        fill: c.placeholderIcon,
        cornerRadius: 6,
        hittable: false
      } as any)
    )
    group.add(
      new Path({
        path: `M ${iconX + 17} ${iconY + 9} L ${iconX + 29} ${iconY + 17} L ${iconX + 17} ${iconY + 25} Z`,
        fill: c.cardBg,
        hittable: false
      } as any)
    )
  }
  const assets = (node.props?.storyboard as { stages?: Partial<Record<StoryStageKey, StoryStageData>> } | undefined)
    ?.stages?.asset?.assets as StoryAssetItem[] | undefined
  const coverUrl = assets?.find(a => a.cover)?.image ?? assets?.find(a => a.image)?.image
  if (coverUrl) {
    const cover = new Image({
      x: 0,
      y: 0,
      width: W,
      height: H,
      cornerRadius: 12,
      hittable: false
    } as any)
    // 封面加载失败/空图：移除坏封面，回退占位图标（缩略卡保持可点击热区）
    resolveImageSource(coverUrl, computeImageTarget(W, H)).then(res => {
      if (!res.ok || !res.src) {
        cover.remove()
        addPlaceholderIcon()
        return
      }
      cover.url = res.src
    })
    group.add(cover)
    return group
  }

  // 无封面资产：视频风格占位图标
  addPlaceholderIcon()

  // 「展开详情」提示
  group.add(
    new Text({
      x: W / 2 - 24,
      y: H / 2 + 13, // 占位图标底部（H/2 - 17 - 16 + 34）+ 12 间距
      text: '展开详情',
      fill: withAlpha(c.textPrimary, 0.45),
      fontSize: 12,
      hittable: false
    } as any)
  )

  return group
}

/**
 * 故事板详情（B 模式）：顶部 tab + 当前环节详情内容（纯画布渲染，无 DOM 面板）。
 * 当前环节点击（STORYBOARD_STAGE_ROLE_KEY）复用「就地编辑」入口；tab 点击（STORYBOARD_TAB_ROLE_KEY）
 * 由 tool-host 切换节点 activeStage 并重建。右上「总览」按钮复用展开角色标记切回 A 模式。
 */
function buildStoryboardDetail(
  group: Group,
  node: CanvasNodeData,
  c: CanvasThemeColors,
  H: number
): void {
  const W = node.width
  const activeKey = ((node.props?.activeStage as StoryStageKey) ?? 'script') as StoryStageKey

  // 标题 + 右上「总览」收起按钮
  group.add(
    new Text({
      x: 16,
      y: 13,
      text: '超级故事板 · 详情',
      fill: c.textPrimary,
      fontSize: 15,
      fontWeight: 'bold',
      hittable: false
    } as any)
  )
  group.add(
    new Rect({
      x: W - 66,
      y: 10,
      width: 52,
      height: 24,
      fill: withAlpha(c.accent, 0.16),
      stroke: withAlpha(c.accent, 0.55),
      cornerRadius: 6,
      cursor: 'pointer',
      data: { [STORYBOARD_EXPAND_ROLE_KEY]: '1' }
    } as any)
  )
  group.add(
    new Text({
      x: W - 66 + (52 - 30) / 2,
      y: 15,
      text: '收起 ▸',
      fill: c.accent,
      fontSize: 11,
      fontWeight: 'bold',
      hittable: false
    } as any)
  )

  // 环节 tab（五个横排，active 高亮；每个 tab 带线性小图标，图标+文字整体居中）
  const tabTop = 56
  const tabH = 30
  const tabGap = 6
  const tabAreaW = W - 24
  const tabW = Math.floor((tabAreaW - tabGap * (STORYBOARD_STAGE_ORDER.length - 1)) / STORYBOARD_STAGE_ORDER.length)
  // 各环节 14×14 线性图标（SVG path，stroke 绘制）
  const STAGE_ICON_PATHS: Record<string, string[]> = {
    outline: ['M3.5 1.5h7v11h-7z', 'M5 4.5h4', 'M5 7h4', 'M5 9.5h2.5'], // 文档
    script: ['M2 12l1.2-3.2L10 2l2 2-6.8 6.8z', 'M8.8 3.2l2 2'], // 笔
    asset: ['M1.5 2.5h11v9h-11z', 'M1.5 9.5l3-3 2.5 2.5 2-2 3.5 3.5', 'M5.5 5a1 1 0 11-2 0 1 1 0 012 0'], // 图片
    board: ['M1.5 2.5h11v9h-11z', 'M6 5.2v3.6l3.2-1.8z'], // 播放
    composite: ['M7 1.5l5.5 3L7 7.5 1.5 4.5z', 'M2.5 7.5L7 10l4.5-2.5', 'M2.5 10.5L7 13l4.5-2.5'] // 层叠
  }
  STORYBOARD_STAGE_ORDER.forEach((order, i) => {
    const active = order.key === activeKey
    const tx = 12 + i * (tabW + tabGap)
    group.add(
      new Rect({
        x: tx,
        y: tabTop,
        width: tabW,
        height: tabH,
        fill: active ? c.accent : withAlpha(c.accent, 0.06),
        cornerRadius: 8,
        cursor: 'pointer',
        data: { [STORYBOARD_TAB_ROLE_KEY]: order.key }
      } as any)
    )
    const label = `${i + 1} ${order.title}`
    // 估算文本宽度（fontSize 12：数字≈7、空格≈4、CJK≈12），图标+文字整体居中
    const textW = 7 + 4 + order.title.length * 12
    const totalW = 14 + 4 + textW
    const leftX = tx + Math.max(0, (tabW - totalW) / 2)
    const iconColor = active ? '#ffffff' : withAlpha(c.accent, 0.85)
    for (const d of STAGE_ICON_PATHS[order.key] ?? []) {
      group.add(
        new Path({
          path: d,
          x: leftX,
          y: tabTop + (tabH - 14) / 2,
          stroke: iconColor,
          strokeWidth: 1.2,
          fill: 'none',
          hittable: false
        } as any)
      )
    }
    group.add(
      new Text({
        x: leftX + 18,
        y: tabTop + (tabH - 18) / 2,
        text: label,
        fill: active ? '#ffffff' : withAlpha(c.accent, 0.85),
        fontSize: 12,
        fontWeight: active ? 'bold' : 'normal',
        hittable: false
      } as any)
    )
  })

  // 内容区：整块可点触发该环节就地编辑
  const cTop = tabTop + tabH + 8
  const cBottom = H - 12
  const contentRect = new Rect({
    x: 12,
    y: cTop,
    width: W - 24,
    height: cBottom - cTop,
    fill: withAlpha(c.accent, 0.05),
    cornerRadius: 10,
    cursor: 'pointer',
    data: { [STORYBOARD_STAGE_ROLE_KEY]: activeKey }
  } as any)
  group.add(contentRect)

  // 内容区由 HTML 覆盖编辑组件（PdCanvasStoryboardDetailEditor）接管展示与编辑，
  // 画布内仅保留内容区底盘，避免文字堆积且支持富文本/图卡编辑。
  contentRect.data = { [STORYBOARD_STAGE_ROLE_KEY]: activeKey }

  // 未选中（HTML 内容层未挂载）时的提示文案；选中后 HTML 覆盖层盖住此文案
  group.add(
    new Text({
      x: 12 + (W - 24 - 104) / 2,
      y: cTop + (cBottom - cTop) / 2 - 8,
      text: '点击节点展开内容',
      fill: withAlpha(c.textPrimary, 0.35),
      fontSize: 13,
      hittable: false
    } as any)
  )
}



export const nodeDefinitions: Record<NodeKind, NodeDefinition> = {
  text: {
    kind: 'text',
    name: '文本',
    icon: 'EditPen',
    defaultSize: { ...UNIFIED_CARD_SIZE },
    build: buildTextNode
  },
  image: {
    kind: 'image',
    name: '图片',
    icon: 'Picture',
    defaultSize: { ...UNIFIED_CARD_SIZE },
    build: buildImageNode
  },
  audio: {
    kind: 'audio',
    name: '音频',
    icon: 'Headset',
    // 音频节点内容单一（波形 + 底部控件栏），高度取普通卡片的一半，避免大片空白
    defaultSize: { width: UNIFIED_CARD_SIZE.width, height: UNIFIED_CARD_SIZE.height / 2 },
    build: buildAudioNode
  },
  video: {
    kind: 'video',
    name: '视频',
    icon: 'VideoPlay',
    defaultSize: { ...UNIFIED_CARD_SIZE },
    build: buildVideoNode
  },
  group: {
    kind: 'group',
    name: '分组',
    icon: 'Files',
    defaultSize: { ...UNIFIED_CARD_SIZE },
    build: buildGroupNode
  },
  start: {
    kind: 'start',
    name: '开始',
    icon: 'CaretRight',
    defaultSize: { ...UNIFIED_CARD_SIZE },
    build: buildStartNode
  },
  skill: {
    kind: 'skill',
    name: 'Skill',
    icon: 'MagicStick',
    defaultSize: { ...UNIFIED_CARD_SIZE },
    build: buildSkillNode
  },
  storyboard: {
    kind: 'storyboard',
    name: '超级故事板',
    icon: 'Film',
    defaultSize: { ...STORYBOARD_CARD_SIZE },
    build: buildStoryboardNode
  },
  script: {
    kind: 'script',
    name: '脚本',
    icon: 'Grid',
    defaultSize: {
      width: SCRIPT_CARD_WIDTH,
      height: scriptCardHeight([{ id: 'default' } as ScriptTableRow])
    },
    build: buildScriptNode
  },
  videofusion: {
    kind: 'videofusion',
    name: '视频融合',
    icon: 'Film',
    defaultSize: { ...VF_DEFAULT_SIZE },
    build: buildVideoFusionNode
  },
  videoedit: {
    kind: 'videoedit',
    name: '视频编辑',
    icon: 'VideoPlay',
    defaultSize: { ...VE_DEFAULT_SIZE },
    build: buildVideoEditNode
  },
  character: {
    kind: 'character',
    name: '角色',
    icon: 'User',
    defaultSize: { ...ASSET_CARD_SIZE },
    build: buildAssetNode
  },
  scene: {
    kind: 'scene',
    name: '场景',
    icon: 'Picture',
    defaultSize: { ...ASSET_CARD_SIZE },
    build: buildAssetNode
  },
  prop: {
    kind: 'prop',
    name: '道具',
    icon: 'Box',
    defaultSize: { ...ASSET_CARD_SIZE },
    build: buildAssetNode
  },
  model3d: {
    kind: 'model3d',
    name: '3D 模型',
    icon: 'Coordinate',
    defaultSize: { ...UNIFIED_CARD_SIZE },
    build: buildModel3dNode
  }
}

export function getNodeDefinition(kind: NodeKind): NodeDefinition {
  return nodeDefinitions[kind]
}

export function listNodeDefinitions(): NodeDefinition[] {
  return Object.values(nodeDefinitions)
}

/**
 * 根据节点数据构建 Leafer Group（统一入口）
 * @param active 是否处于选中态，影响描边颜色
 */
export function buildNode(
  node: CanvasNodeData,
  colors: CanvasThemeColors,
  active = false
): Group {
  const def = getNodeDefinition(node.kind)
  const group = def.build(node, colors, active)
  // 上下属性面板改为 HTML overlay（PanelUI），不再作为 Leafer 子节点渲染，
  // 以避免反向缩放/原点计算导致的错位，并支持真实输入框与下拉列表。
  return group
}
