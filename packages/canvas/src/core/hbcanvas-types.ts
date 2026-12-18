/**
 * 画布内部类型定义
 * 该文件独立维护画布运行时的数据结构，与外部 store/项目模型解耦，
 * 通过 serializer 与 Project/Scene/Branch 进行相互转换。
 */

/** 内置节点类型（含扩展节点：start 开始节点 / skill Skill 节点，是否启用由扩展配置控制） */
export type NodeKind =
  | 'text'
  | 'image'
  | 'audio'
  | 'video'
  | 'group'
  | 'start'
  | 'skill'
  | 'storyboard'
  | 'script'
  | 'videofusion'
  | 'videoedit'
  | 'model3d'
  | 'character'
  | 'scene'
  | 'prop'

/** 连线类型 */
export type EdgeKind = 'branch' | 'flow' | 'reference'

/** 节点对齐方式：左/水平居中/右/顶/垂直居中/底 */
export type AlignType = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'

/** 画布节点数据（画布内部源数据） */
export interface CanvasNodeData {
  id: string
  kind: NodeKind
  name: string
  x: number
  y: number
  width: number
  height: number
  description?: string
  mediaUrl?: string
  cover?: string
  /** 所属分组节点的 id（成组功能使用） */
  groupId?: string
  /** 节点扩展属性，供不同节点类型存放额外字段 */
  props?: Record<string, unknown>
  createdAt: number
  updatedAt: number
}

/**
 * 资产变体（角色视图 / 场景视角 / 道具状态通用）。
 * 存于 node.props.variants，封面由 node.props.coverId 指向其中的 id（缺省取第一个）。
 */
export interface AssetVariant {
  /** 变体唯一 id */
  id: string
  /** 变体名称（可修改） */
  name: string
  /** 属性补充（角色的年龄/服装、场景的视角、道具的状态） */
  attr?: string
  /** 变体图片地址 */
  url: string
}

/** 画布连线数据 */
export interface CanvasEdgeData {
  id: string
  kind: EdgeKind
  fromId: string
  toId: string
  /** 源端子标识：脚本节点行端子时为行 id（fromId 节点内定位行输出端子） */
  fromPort?: string
  label?: string
  condition?: string
}

/**
 * 生成历史条目（文本/图像/视频/音频基础节点通用）。
 * 每次生成成功追加一条，存于 node.props.genHistory；扇面据此折叠展示，
 * 展开后可回切任意历史版本（写回 mediaUrl / textContent）。
 */
export interface GenHistoryEntry {
  /** 条目唯一 id */
  id: string
  /** 生成产出的媒体地址（文本节点为 undefined） */
  url?: string
  /** 该版本对应的封面地址（视频/图像节点在写入 mediaUrl 时一并带上的封面图；无封面则 undefined） */
  cover?: string
  /** 文本节点的生成文本（媒体节点为 undefined） */
  text?: string
  /** 生成时间戳（ms） */
  createdAt: number
  /** 生成时使用的提示词（列表展示用，已截断） */
  prompt?: string
  /** 生成模式（text / audio / text-to-image / image-to-image / text-to-video / image-to-video） */
  mode?: string
  /** 生成使用的模型 id */
  modelId?: string
}

/**
 * 视频节点控制类型（面板可选，存入 node.props.controlType）：
 * - text：文生视频（不下发图像/视频参考，音频参考保留）
 * - keyframe：首尾帧（取接入的前两张图作为首/尾帧，不支持视频参考，音频参考保留）
 * - reference：参考生视频（图像/视频/音频参考一并下发）
 */
export type VideoControlType = 'text' | 'keyframe' | 'reference'

/** 视频节点生成类型（输出参数扩展字段 videoGenType，供宿主区分调用分支） */
export type VideoGenType = 'text-to-video' | 'keyframe-to-video' | 'reference-to-video'

/** 脚本节点表格行 */
export interface ScriptTableRow {
  /** 行稳定 id（输出端子/连线 fromPort 引用） */
  id: string
  /** 时长（如 5s） */
  duration?: string
  /** 角色（图像列：多张参考图 URL） */
  role?: string[]
  /** 角色名称（与 role 图片一一对应的显示名，可编辑） */
  roleNames?: string[]
  /** 场景（图像列：多张参考图 URL） */
  scene?: string[]
  /** 场景名称（与 scene 图片一一对应的显示名，可编辑） */
  sceneNames?: string[]
  /** 道具（图像列：多张参考图 URL） */
  prop?: string[]
  /** 道具名称（与 prop 图片一一对应的显示名，可编辑） */
  propNames?: string[]
  /** 景别 */
  shotSize?: string
  /** 运镜 */
  camera?: string
  /** 画面描述 */
  picture?: string
  /** 对白/旁白 */
  dialogue?: string
  /** 音效/音频 */
  sound?: string
}

/** 脚本节点表格数据（存于 node.props.scriptTable） */
export interface ScriptTableData {
  rows: ScriptTableRow[]
}

/** 故事板环节 key：大纲 / 剧本 / 资产 / 分镜视频 / 合成 */
export type StoryStageKey = 'outline' | 'script' | 'asset' | 'board' | 'composite'

/** 故事板环节状态：待生成 / 生成中 / 已完成 / 失败 */
export type StoryStageStatus = 'idle' | 'running' | 'done' | 'error'

/** 故事板资产条目（角色 / 场景 / 道具）：图 + 简述 + 属性 + 生图提示词 */
export interface StoryAssetItem {
  /** 类别：角色 / 场景 / 道具 */
  group?: string
  name?: string
  /** 人物/场景简述 */
  desc?: string
  /** 属性键值（角色：性别/年龄/人类/种族/职业/性格 等） */
  attrs?: Record<string, string>
  /** 生图提示词 */
  prompt?: string
  /** 主图 URL（未生成时为空，展示占位） */
  image?: string
  /** 配音/声音（角色资产可绑定音频 URL；分镜视频提交时随角色一起带上） */
  audio?: string
  /** 是否作为故事板封面（收起时展示；全资产单选） */
  cover?: boolean
  /** 稳定条目 ID：媒体生成/上传运行态跨组件卸载跟踪用 */
  _k?: string
}

/** 脚本环节：视觉风格 */
export interface StoryVisualStyle {
  /** 风格 */
  style?: string
  /** 色彩 */
  color?: string
  /** 运镜 */
  camera?: string
  /** 画幅 */
  aspect?: string
}

/** 脚本环节：人物概要条目 */
export interface StoryPersonItem {
  name?: string
  /** 性别 */
  gender?: string
  /** 年龄 */
  age?: string
  /** 人物描述（生图提示词参考） */
  desc?: string
}

/** 脚本环节：场次简述条目 */
export interface StoryEpisodeItem {
  /** 场次编号徽标：EP01 */
  badge?: string
  /** 场次名：第1镜 */
  name?: string
  /** 一句话钩子 */
  hook?: string
  /** 场次描述 */
  desc?: string
}

/** 分镜环节：镜头表行（编号自动生成） */
export interface StoryShotRow {
  /** 景别：中景 */
  size?: string
  /** 运镜：固定 */
  camera?: string
  /** 时长（秒） */
  seconds?: number
  /** 画面内容 */
  content?: string
}

/** 分镜环节：场次卡（每场一张卡：镜头表 + 资产表 + 提示词 + 视频） */
export interface StorySceneItem {
  /** 场次名：场1 */
  name?: string
  /** 镜头/场次标题：第1镜 */
  shot?: string
  /** 场所：办公室 */
  place?: string
  /** 场次描述（开场钩子等） */
  desc?: string
  /** 镜头表 */
  shots?: StoryShotRow[]
  /** 资产表（引用资产环节条目） */
  assets?: { group?: string; name?: string; image?: string }[]
  /** 视频生成提示词 */
  prompt?: string
  /** 视频生成时长（秒，与该场次视频生成搭配） */
  duration?: number
  /** 视频 URL（未生成时为空，展示占位） */
  video?: string
  /** 稳定条目 ID：媒体生成/上传运行态跨组件卸载跟踪用 */
  _k?: string
}

/** 故事板分镜条目：提示词 + 视频（参考图方式：每条一卡） */
export interface StoryShotItem {
  name?: string
  /** 场景/地点 */
  scene?: string
  /** 镜头描述 */
  desc?: string
  /** 视频生成提示词 */
  prompt?: string
  /** 参考图 URL */
  image?: string
  /** 视频 URL（未生成时为空，展示占位） */
  video?: string
  /** 时长（秒） */
  seconds?: number
}

/** 故事板单个环节的数据（写入 节点.props.storyboard.stages[key]） */
export interface StoryStageData {
  status?: StoryStageStatus
  /** 覆盖默认环节标题（渲染在环节左侧） */
  title?: string
  /** 一句话摘要：替换环节默认说明（大纲梗概 / 剧本场次 / 资产构成 / 分镜数 / 成片信息） */
  summary?: string
  /** 正文内容：大纲全文 / 剧本文本等（详情面板展示与编辑，总览摘要优先取它截断） */
  content?: string
  /** 细项列表：资产类环节可放 角色/道具/场景，分镜类可放镜头条目 */
  items?: string[]
  /** 资产条目（资产环节）：角色/场景/道具 图卡 */
  assets?: StoryAssetItem[]
  /** 分镜条目（分镜视频环节，旧结构）：每条一卡（提示词 + 视频占位） */
  shots?: StoryShotItem[]
  /** 脚本环节：视觉风格 + 人物概要 + 场次简述 */
  visual?: StoryVisualStyle
  persons?: StoryPersonItem[]
  episodes?: StoryEpisodeItem[]
  /** 分镜环节：场次卡（新结构，每场一卡） */
  scenes?: StorySceneItem[]
  /** 当前环节进度 0-100（running 时显示进度条） */
  progress?: number
  /** 合成环节：最终成片视频 URL（「合成」成功后写回，供合成页预览） */
  video?: string
}

/** 超级故事板扩展属性（写入 节点.props.storyboard） */
export interface StoryboardProps {
  /** 整体进度 0-100 */
  progress?: number
  /** 各环节数据 */
  stages?: Partial<Record<StoryStageKey, StoryStageData>>
  /** 故事板选用的图像生成模型 id（仅该故事板生效，资产「生成生图」透传宿主） */
  imageModelId?: string
  /** 故事板资产生成图像的宽高比例（如 1:1 / 16:9 / 9:16），默认 1:1 */
  imageRatio?: string
  /** 故事板选用的视频生成模型 id（仅该故事板生效，生成生视频时透传宿主） */
  videoModelId?: string
  /** 故事板视频生成分辨率（480P / 720P / 1080P），默认 480P；覆盖脚本画幅的短边基准 */
  videoResolution?: string
}

/** 视频编辑节点：单个区域框（坐标 0~1 归一化，相对视频画面区） */
export interface VideoEditRegionBox {
  id: string
  x: number
  y: number
  w: number
  h: number
  /** 生效时间段起点（秒，相对节点总时长）。缺省视为 0 */
  startTime?: number
  /** 生效时间段终点（秒，相对节点总时长）。缺省视为铺满到末尾 */
  endTime?: number
}

/** 视频编辑节点：单个位置标记（坐标 0~1 归一化，相对视频画面区；带可编辑标签） */
export interface VideoEditPin {
  id: string
  x: number
  y: number
  /** 标签文本（可为空，画布上以默认「标注 N」展示） */
  label?: string
}

/** 视频编辑节点：单个画笔路线（连续手写描点的折线，坐标 0~1 归一化，相对视频画面区） */
export interface VideoEditBrush {
  id: string
  /** 描点列表（至少 2 个点，归一化坐标 0~1） */
  points: { x: number; y: number }[]
  /** 描边颜色（可选，缺省用默认画笔色） */
  color?: string
  /** 描边宽度（像素，可选） */
  strokeWidth?: number
}

/** 视频编辑节点扩展属性（写入 节点.props.videoedit） */
export interface VideoEditProps {
  /** 已绘制的区域框列表 */
  regionBoxes?: VideoEditRegionBox[]
  /** 位置标记（标注/标签）列表 */
  pins?: VideoEditPin[]
  /** 画笔路线（手写标注）列表 */
  brushes?: VideoEditBrush[]
  /** 是否处于「区域框绘制/编辑」模式 */
  veDraw?: boolean
  /** 是否处于「标注/标签」模式（点空白放置位置标记） */
  vePin?: boolean
  /** 是否处于「画笔路线」绘制模式（按住拖动绘制折线） */
  veBrush?: boolean
}

/** "添加到对话"的单个条目：一个节点及其关联连线。
 * 由右键菜单触发，把节点本身与相连（入边 + 出边）的连线打包后经回调交给宿主。
 */
export interface ConversationItem {
  /** 画布节点数据 */
  node: CanvasNodeData
  /** 与该节点相连的连线（指向它的入边 + 从它发出的出边） */
  edges: CanvasEdgeData[]
}

/** 视口状态 */
export interface CanvasViewport {
  scale: number
  x: number
  y: number
}

/** 画布完整状态 */
export interface CanvasState {
  nodes: CanvasNodeData[]
  edges: CanvasEdgeData[]
}

/** 主题色集合，从 CSS 变量读取后供画布使用 */
export interface CanvasThemeColors {
  bg: string
  /** 卡片背景（统一灰色，不带蓝色调） */
  cardBg: string
  /** 卡片描边色（普通态） */
  cardStroke: string
  /** 卡片描边色（选中态） */
  cardStrokeActive: string
  textPrimary: string
  textSecondary: string
  /** 媒体类型占位图标颜色（统一灰色，不带蓝色调） */
  placeholderIcon: string
  accent: string
  /** 节点连线颜色（深色主题为白色，浅色主题为深灰） */
  connectionLine: string
  /** 画布网格线颜色（网格线开关打开时使用，随主题变化） */
  gridLine: string
  /** 选中连线流动光带颜色（比 accent 更深的同色调，保证在连线上清晰但不刺眼） */
  flowLine: string
  /** 分组容器背景色（与普通卡片区分，使用 accent 浅色调） */
  groupBg: string
  /** 分组容器描边色（普通态，与普通卡片区分） */
  groupStroke: string
  /** 视频编辑节点：区域框描边色 */
  veBoxStroke: string
  /** 视频编辑节点：位置标记（标注点）主色 */
  vePinFill: string
  /** 视频编辑节点：标注文本色 */
  vePinFillText: string
  /** 视频编辑节点：画笔路线描边色 */
  veBrushStroke: string
  /** 视频编辑节点：画笔模式切换按钮激活底色（含透明度，与 veBrushStroke 同色系） */
  veBrushActive: string
}

/** 历史快照 */
export interface CanvasSnapshot {
  version: number
  label: string
  timestamp: number
  state: CanvasState
  viewport: CanvasViewport
}

/** 变更事件类型 */
export type CanvasChangeType = 'node' | 'edge' | 'viewport' | 'clear' | 'load' | 'history' | 'config'

/** 画布变更事件，外部可据此同步 store 或 UI */
export interface CanvasChangeEvent {
  type: CanvasChangeType
  state: CanvasState
  viewport: CanvasViewport
}

/** 画布序列化文件版本号 */
export const CANVAS_SCHEMA_VERSION = 1
