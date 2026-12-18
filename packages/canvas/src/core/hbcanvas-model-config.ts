/**
 * 统一模型参数配置 —— 所有节点输入面板的模型选择与参数列表都从这里读取。
 *
 * 结构：
 *  - MODEL_CONFIGS 以节点类型（text/image/video/audio）为键
 *  - 每类节点包含默认模型 id 与模型列表
 *  - 每个模型声明它支持的参数组，参数组支持 chip-grid / switch / voice-list 等多种形式
 *
 * 动态扩展：
 *  - 配置容器为可变副本（初始值 = MODEL_CONFIGS），宿主/第三方可按项目不同
 *    通过 setModelKindConfig / registerModel 等 API 运行期注入、覆盖或移除模型，
 *    下次面板渲染立即生效（PanelUI 每次渲染实时读取）。
 *  - 切换项目前调用 resetModelConfigs() 可恢复出厂默认配置。
 *
 * 新增默认模型/参数只需修改 MODEL_CONFIGS，PanelUI 会自动跟随渲染。
 */

/** 模型的一个可选项 */
export interface ModelParamOption {
  /** 展示文案，如 "1:1"、"4K"、音色名 */
  label: string
  /** 存储值，如 "1:1"、"4k"、音色 id */
  value: string
  /**
   * 比例选项专用：比例描述，用于绘制小矩形图标。
   * 格式 "w:h"，例如 "1:1"、"16:9"。
   */
  ratio?: string
  /** 附加描述，如音色的语言/性别 */
  meta?: string
  /** 试听音频 URL */
  previewUrl?: string
}

/** 参数展示形态（select 为兼容宿主注入的下拉形态，渲染时归一化为 chip-grid） */
export type ParamKind = 'chip-grid' | 'switch' | 'voice-list' | 'select'

/** 模型参数组 */
export interface ModelParamGroup {
  /** 参数唯一键，如 "ratio" / "resolution" / "quality" / "useAudio" */
  key: string
  /** 参数显示名，如 "比例" / "分辨率" / "画质" / "音频" */
  label: string
  /** 参数展示形态：chip-grid（按钮网格）/ switch（开关）/ voice-list（音色列表）/ select（下拉，归一化为 chip-grid） */
  kind: ParamKind
  /** 可选项（chip-grid / voice-list 必填；select 可用 selectOpt 代替） */
  options?: ModelParamOption[]
  /** 下拉可选项（select 形态；与 options 等价，渲染时归一化，兼容宿主注入格式） */
  selectOpt?: ModelParamOption[]
  /** 开关开启文案（switch 专用） */
  onLabel?: string
  /** 开关关闭文案（switch 专用） */
  offLabel?: string
  /** 默认选中值 */
  defaultValue: string
  /**
   * 条件显示（可选）：仅当同一模型下 key 指定的参数取值命中 in 列表时才展示。
   * 不填 = 始终展示（向后兼容，旧宿主配置无需改动）。
   * 例：{ key: 'outputFormat', in: ['gif'] } 表示「输出格式 = GIF」时才显示该参数组。
   */
  visibleWhen?: { key: string; in: string[] }
}

/** 单个模型配置 */
export interface ModelConfig {
  /** 模型唯一 id */
  id: string
  /** 模型显示名 */
  name: string
  /** 模型描述/卖点，展示在模型卡片中 */
  description?: string
  /** 静态兜底文案（如 "60s"），未配置 costTable 时回落展示 */
  cost?: string
  /** 计费单位：次数计费（文本/图像/语音）/ 秒计费（视频） */
  costUnit?: '次' | '秒'
  /** 参数级成本表：按参数取值组合计算预计积分；缺失时回落 cost */
  costTable?: {
    /** 计价所依据的参数键（与 params[].key 对应，按序取值） */
    params: string[]
    /** 默认（未命中 tier 时的兜底）分值；unit='秒' 时为单位每秒分值 */
    default: number
    /** 明细，按 params 取值拼接为键（与 params 顺序一致的 values） */
    tiers?: Array<{
      values: string[]
      /** 分值；unit='秒' 时表示每秒分值 */
      points: number
      /** 显式为「未上架」 */
      off?: boolean
    }>
  }
  /** 角标标签，如 "风格上新" */
  tag?: string
  /** 该模型支持的参数组 */
  params: ModelParamGroup[]
}

/** 某一类节点的模型配置 */
export interface ModelKindConfig {
  /** 默认选中的模型 id */
  defaultModelId: string
  /** 可选模型列表 */
  models: ModelConfig[]
}

/** 节点类型 → 模型配置（含扩展节点 skill/start：Skill 参数只能选 skill，开始节点为流程标记） */
export type ModelConfigMap = Record<
  'text' | 'image' | 'video' | 'audio' | 'skill' | 'start',
  ModelKindConfig
>

/** 通用比例选项 */
const RATIO_OPTIONS: ModelParamOption[] = [
  { label: '1:1', value: '1:1', ratio: '1:1' },
  { label: '1:2', value: '1:2', ratio: '1:2' },
  { label: '2:1', value: '2:1', ratio: '2:1' },
  { label: '9:16', value: '9:16', ratio: '9:16' },
  { label: '16:9', value: '16:9', ratio: '16:9' },
  { label: '3:4', value: '3:4', ratio: '3:4' },
  { label: '4:3', value: '4:3', ratio: '4:3' },
  { label: '3:2', value: '3:2', ratio: '3:2' },
  { label: '2:3', value: '2:3', ratio: '2:3' },
  { label: '5:4', value: '5:4', ratio: '5:4' },
  { label: '4:5', value: '4:5', ratio: '4:5' },
  { label: '21:9', value: '21:9', ratio: '21:9' },
  { label: '9:21', value: '9:21', ratio: '9:21' }
]

/** 比例参数组（图像/视频共用） */
const RATIO_PARAM: ModelParamGroup = {
  key: 'ratio',
  label: '比例',
  kind: 'chip-grid',
  options: RATIO_OPTIONS,
  defaultValue: '1:1'
}

/** 图像画质参数组 */
const IMAGE_QUALITY_PARAM: ModelParamGroup = {
  key: 'quality',
  label: '画质',
  kind: 'chip-grid',
  options: [
    { label: '低画质', value: 'low' },
    { label: '标准画质', value: 'standard' },
    { label: '高画质', value: 'high' }
  ],
  defaultValue: 'standard'
}

/** 图像分辨率参数组（1K/2K/4K） */
const IMAGE_RESOLUTION_PARAM: ModelParamGroup = {
  key: 'resolution',
  label: '分辨率',
  kind: 'chip-grid',
  options: [
    { label: '1K', value: '1k' },
    { label: '2K', value: '2k' },
    { label: '4K', value: '4k' }
  ],
  defaultValue: '1k'
}

/** 视频分辨率参数组（480P/720P/1080P/2K） */
const VIDEO_RESOLUTION_PARAM: ModelParamGroup = {
  key: 'resolution',
  label: '分辨率',
  kind: 'chip-grid',
  options: [
    { label: '480P', value: '480p' },
    { label: '720P', value: '720p' },
    { label: '1080P', value: '1080p' },
    { label: '2K', value: '2k' }
  ],
  defaultValue: '720p'
}

/** 视频音频开关参数组 */
const VIDEO_AUDIO_PARAM: ModelParamGroup = {
  key: 'useAudio',
  label: '音频',
  kind: 'switch',
  onLabel: '开启',
  offLabel: '静音',
  defaultValue: 'on'
}

/** 视频时长参数组（秒） */
const VIDEO_DURATION_PARAM: ModelParamGroup = {
  key: 'duration',
  label: '时长',
  kind: 'chip-grid',
  options: [
    { label: '5 秒', value: '5' },
    { label: '10 秒', value: '10' },
    { label: '15 秒', value: '15' },
    { label: '30 秒', value: '30' },
    { label: '60 秒', value: '60' }
  ],
  defaultValue: '10'
}

/** 音频音色参数组（voice-list：每项带试听按钮） */
const AUDIO_VOICE_PARAM: ModelParamGroup = {
  key: 'voice',
  label: '音色',
  kind: 'voice-list',
  options: [
    {
      label: '青涩青年音色',
      value: 'youthful-male',
      meta: '中文(普通话) · 男',
      previewUrl: 'https://download.samplelib.com/mp3/sample-3s.mp3'
    },
    {
      label: '磁性男声',
      value: 'magnetic-male',
      meta: '中文(普通话) · 男',
      previewUrl: 'https://download.samplelib.com/mp3/sample-6s.mp3'
    },
    {
      label: '知性女声',
      value: 'elegant-female',
      meta: '中文(普通话) · 女',
      previewUrl: 'https://download.samplelib.com/mp3/sample-9s.mp3'
    },
    {
      label: '温柔女声',
      value: 'gentle-female',
      meta: '中文(普通话) · 女',
      previewUrl: 'https://download.samplelib.com/mp3/sample-12s.mp3'
    }
  ],
  defaultValue: 'youthful-male'
}

/** 音频语言参数组（chip-grid：可折叠展开选择朗读语言） */
const AUDIO_LANGUAGE_PARAM: ModelParamGroup = {
  key: 'languageType',
  label: '语言',
  kind: 'chip-grid',
  options: [
    { label: '中文', value: 'zh' },
    { label: '英语', value: 'en' },
    { label: '日语', value: 'ja' },
    { label: '韩语', value: 'ko' },
    { label: '粤语', value: 'yue' },
    { label: '法语', value: 'fr' },
    { label: '德语', value: 'de' },
    { label: '西班牙语', value: 'es' },
    { label: '俄语', value: 'ru' }
  ],
  defaultValue: 'zh'
}

/** 统一模型参数配置 */
export const MODEL_CONFIGS: ModelConfigMap = {
  // 文本模型
  text: {
    defaultModelId: 'qwen',
    models: [
      {
        id: 'qwen',
        name: 'Qwen',
        description: '通义千问，长文本与推理能力均衡',
        cost: '5s',
        params: []
      },
      {
        id: 'kimi-k3',
        name: 'Kimi K3',
        description: '月之暗面，超长上下文处理',
        cost: '6s',
        params: []
      }
    ]
  },

  // 图像模型
  image: {
    defaultModelId: 'nanobanana-pro',
    models: [
      {
        id: 'nanobanana-pro',
        name: 'Nano Banana Pro',
        description: '最新图片模型，长文本能力突出',
        cost: '60s',
        params: [IMAGE_QUALITY_PARAM, IMAGE_RESOLUTION_PARAM, RATIO_PARAM]
      },
      {
        id: 'nanobanana-2',
        name: 'Nano Banana 2',
        description: '兼顾速度与质量的通用图像模型',
        cost: '40s',
        params: [IMAGE_QUALITY_PARAM, IMAGE_RESOLUTION_PARAM, RATIO_PARAM]
      },
      {
        id: 'gpt-image-2',
        name: 'GPT Image 2',
        description: 'OpenAI 图像生成，语义遵循强',
        cost: '50s',
        params: [IMAGE_QUALITY_PARAM, IMAGE_RESOLUTION_PARAM, RATIO_PARAM]
      }
    ]
  },

  // 视频模型
  video: {
    defaultModelId: 'seedance-2.0',
    models: [
      {
        id: 'seedance-2.0',
        name: 'Seedance 2.0',
        description: '字节视频生成，动作流畅自然',
        cost: '120s',
        params: [VIDEO_RESOLUTION_PARAM, RATIO_PARAM, VIDEO_DURATION_PARAM, VIDEO_AUDIO_PARAM]
      },
      {
        id: 'seedance-2.5',
        name: 'Seedance 2.5',
        description: '更高一致性与镜头语言',
        cost: '150s',
        params: [VIDEO_RESOLUTION_PARAM, RATIO_PARAM, VIDEO_DURATION_PARAM, VIDEO_AUDIO_PARAM]
      },
      {
        id: 'hailuo-h3',
        name: 'Hailuo H3',
        description: '海螺视频，物理模拟逼真',
        cost: '90s',
        params: [VIDEO_RESOLUTION_PARAM, RATIO_PARAM, VIDEO_DURATION_PARAM, VIDEO_AUDIO_PARAM]
      }
    ]
  },

  // 音频模型
  audio: {
    defaultModelId: 'lib-audio',
    models: [
      {
        id: 'lib-audio',
        name: 'Lib Audio',
        description: '通用音频理解与生成',
        cost: '10s',
        params: [AUDIO_VOICE_PARAM, AUDIO_LANGUAGE_PARAM]
      }
    ]
  },

  // Skill 节点（扩展节点2）：参数只能选择 Skill，输入输出受文件约束
  skill: {
    defaultModelId: 'skill',
    models: [
      {
        id: 'skill',
        name: 'Skill',
        description: 'Skill 执行，输入输出受文件约束',
        cost: '由 Skill 决定',
        params: []
      }
    ]
  },

  // 开始节点（扩展节点1）：流程起始标记，无实际模型参数
  start: {
    defaultModelId: 'start',
    models: [
      {
        id: 'start',
        name: '开始',
        description: '流程起始节点（一个画布只能有一个）',
        params: []
      }
    ]
  }
}

/* -------------------- 动态配置容器（可按项目运行期覆盖） -------------------- */

/** 深拷贝配置（纯数据，无函数/循环引用） */
function cloneConfig<T>(src: T): T {
  return JSON.parse(JSON.stringify(src)) as T
}

/**
 * 按模型 + 参数快照计算预计积分（纯函数、无副作用，便于单测）。
 * - 模型未配置 costTable 时返回 null（由调用方回落到静态 cost）。
 * - 命中 costTable.tiers 取对应 points；未命中取 default。
 * - tiers[].off=true 时一并透出 off，供「未上架」灰显。
 * @param model   模型配置
 * @param paramValues 当前选中参数快照（键为 params[].key，值为选中 option 的 key/value）
 */
export function computeModelCost(
  model: ModelConfig,
  paramValues: Record<string, string>
): { points: number; off?: boolean } | null {
  const table = model.costTable
  if (!table) return null

  const values = table.params.map(k => paramValues[k])
  let points = table.default
  let off: boolean | undefined
  // 全命中（每个计价参数都有取值）才尝试匹配 tier
  if (values.every(v => v !== undefined && v !== '')) {
    const hit = table.tiers?.find(t =>
      t.values.length === values.length && t.values.every((v, i) => v === values[i])
    )
    if (hit) {
      points = hit.points
      off = hit.off
    }
  }
  return { points, off }
}

/** 将 computeModelCost 结果格式化为展示文本：秒计费 `${points}分/秒`，次数 `${points}积分` */
export function formatModelCost(result: { points: number; off?: boolean } | null, model: ModelConfig): string {
  if (result?.off) return '未上架'
  if (!result) return model.cost || ''
  const { points } = result
  if (model.costUnit === '秒') return `${points}积分/秒`
  return `${points}积分`
}

/**
 * 当前生效的模型配置容器。
 * 初始为 MODEL_CONFIGS 的深拷贝；宿主可运行期通过下方 API 覆盖/扩展，
 * 面板每次渲染实时读取，无需重建画布。
 */
let configMap: ModelConfigMap = cloneConfig(MODEL_CONFIGS)

/**
 * 配置版本号：任何注册/覆盖/重置操作都会 +1。
 * 已挂载的节点面板（PanelUI）据此检测配置变更并自动重建。
 */
let configVersion = 0

/** 获取当前模型配置版本号（用于检测配置变更） */
export function getModelConfigVersion(): number {
  return configVersion
}

/** 根据节点类型获取其模型配置（当前生效版本） */
export function getModelKindConfig(kind: string): ModelKindConfig {
  return configMap[kind as keyof ModelConfigMap] ?? configMap.audio
}

/** 获取当前全部生效的模型配置（深拷贝，避免外部误改内部容器） */
export function getAllModelConfigs(): ModelConfigMap {
  return cloneConfig(configMap)
}

/** 覆盖某一类节点的模型配置（按项目注入自定义模型列表时使用） */
export function setModelKindConfig(kind: string, config: ModelKindConfig): void {
  configMap[kind as keyof ModelConfigMap] = cloneConfig(config)
  configVersion++
}

/**
 * 向某一类节点注册模型。
 * - 同 id 模型已存在时默认替换；
 * - options.prepend = true 时插入到列表最前（可置为新默认）；
 * - options.setDefault = true 时同时把 defaultModelId 更新为该模型。
 */
export function registerModel(
  kind: string,
  model: ModelConfig,
  options: { prepend?: boolean; setDefault?: boolean } = {}
): void {
  const kindKey = kind as keyof ModelConfigMap
  const entry = configMap[kindKey]
  if (!entry) {
    configMap[kindKey] = cloneConfig({ defaultModelId: model.id, models: [model] })
    configVersion++
    return
  }
  const idx = entry.models.findIndex(m => m.id === model.id)
  if (idx >= 0) {
    entry.models[idx] = cloneConfig(model)
  } else if (options.prepend) {
    entry.models.unshift(cloneConfig(model))
  } else {
    entry.models.push(cloneConfig(model))
  }
  if (options.setDefault) entry.defaultModelId = model.id
  configVersion++
}

/** 移除某一类节点下的指定模型（若删除的是默认模型，默认自动落到第一个模型） */
export function unregisterModel(kind: string, modelId: string): boolean {
  const entry = configMap[kind as keyof ModelConfigMap]
  if (!entry) return false
  const idx = entry.models.findIndex(m => m.id === modelId)
  if (idx < 0) return false
  entry.models.splice(idx, 1)
  if (entry.defaultModelId === modelId && entry.models.length > 0) {
    entry.defaultModelId = entry.models[0].id
  }
  configVersion++
  return true
}

/** 恢复出厂默认模型配置（切换项目前调用） */
export function resetModelConfigs(): void {
  configMap = cloneConfig(MODEL_CONFIGS)
  configVersion++
}

/** 将比例字符串 "w:h" 解析为数字宽高比 */
export function parseRatio(ratio?: string): { w: number; h: number } | null {
  if (!ratio) return null
  const [w, h] = ratio.split(':').map(Number)
  if (!w || !h || Number.isNaN(w) || Number.isNaN(h)) return null
  return { w, h }
}

/* -------------------- 积分（credits）估算 -------------------- */

/** 积分计算所需上下文 */
export interface CreditContext {
  /** 节点类型：text / image / video / audio / skill / start */
  kind: string
  /** 选中的模型 id */
  modelId: string
  /** 选中的模型参数（key → 选中值） */
  params: Record<string, string>
}

/** 自定义积分计算器：返回一次生成的积分消耗。传入空值时清除覆盖，恢复内置估算。 */
export type CreditCalculator = (ctx: CreditContext) => number

/** 当前生效的积分计算器（默认为 null → 使用内置估算） */
let creditOverride: CreditCalculator | null = null

/** 分辨率 → 积分倍率（图像 / 视频共用，按分辨率档位） */
const RESOLUTION_CREDIT: Record<string, number> = {
  '1k': 1,
  '2k': 3,
  '4k': 8,
  '480p': 1,
  '720p': 2,
  '1080p': 4,
}

/** 图像画质 → 积分倍率 */
const QUALITY_CREDIT: Record<string, number> = {
  low: 0.5,
  standard: 1,
  high: 1.5
}

/** 视频每秒钟的积分成本（配合分辨率倍率） */
const VIDEO_DURATION_CREDIT_PER_SEC = 0.2

/** 文本 / 音频等一次生成的基础积分 */
const BASE_TEXT_CREDIT = 1

/**
 * 内置积分估算：
 * - 文本 一次性（基础 1 分）
 * - 图像 = 分辨率倍率 × 画质倍率（1k/2k/4k，low/standard/high）
 * - 视频 = 分辨率倍率 × 时长秒数 × 每秒单价（480P/720P/1080P/2K）
 */
function estimateCredit(ctx: CreditContext): number {
  switch (ctx.kind) {
    case 'image': {
      const res = RESOLUTION_CREDIT[ctx.params.resolution] ?? 1
      const qual = QUALITY_CREDIT[ctx.params.quality] ?? 1
      return roundCredit(res * qual)
    }
    case 'video': {
      const res = RESOLUTION_CREDIT[ctx.params.resolution] ?? 2
      const dur = Number(ctx.params.duration) || 10
      return roundCredit(res * dur * VIDEO_DURATION_CREDIT_PER_SEC)
    }
    case 'text':
    case 'audio':
      return BASE_TEXT_CREDIT
    default:
      return BASE_TEXT_CREDIT
  }
}

/** 保留 1 位小数 */
function roundCredit(n: number): number {
  return Math.round(n * 10) / 10
}

/**
 * 计算一次生成的积分消耗。
 * 优先级：宿主覆盖（setCreditCalculator，完全接管）> 模型 costTable 动态计分 > 内置估算。
 * - costUnit='秒' 的视频类：单位每秒分值 × 生成秒数；
 * - costUnit='次' 或未标单位：一次性分值。
 */
export function calculateCredits(ctx: CreditContext): number {
  if (creditOverride) {
    const v = creditOverride(ctx)
    return Number.isFinite(v) ? v : 0
  }
  const model = getModelKindConfig(ctx.kind).models.find(m => m.id === ctx.modelId)
  const computed = model ? computeModelCost(model, ctx.params) : null
  if (computed) {
    if (computed.off) return 0
    const points = computed.points
    if (model!.costUnit === '秒') {
      const dur = Number(ctx.params.duration) || 10
      return roundCredit(points * dur)
    }
    return roundCredit(points)
  }
  return estimateCredit(ctx)
}

/** 设置自定义积分计算器（传入 null 恢复内置估算）。供宿主/第三方按项目定价接入。 */
export function setCreditCalculator(fn: CreditCalculator | null): void {
  creditOverride = fn
}