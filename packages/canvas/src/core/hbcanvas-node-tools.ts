/**
 * 节点快捷工具注册中心
 *
 * 每个节点的子功能对应 editor/tools 目录下的一个文件：
 *   {kind}_tools_{function}.ts
 * 例如：image_tools_cut.ts、text_tools_edit.ts
 *
 * 当前阶段只注册菜单项（label / icon / order），run 回调后续逐步实现。
 */
import type { NodeKind } from './hbcanvas-types'
import { isAssetKind } from './hbcanvas-node-definitions'

/* -------------------- 工具接口 -------------------- */

export interface NodeTool {
  /** 全局唯一标识，建议格式：{kind}:{function} */
  id: string
  /** 所属节点类型 */
  kind: NodeKind
  /** 按钮显示文本 */
  label: string
  /** 排序权重，越小越靠前 */
  order?: number
  /** 可选图标（SVG path 字符串，20x20 视框） */
  icon?: string
  /**
   * 工具执行入口，后续逐步实现。
   * 当前阶段先占位，不引入 manager 避免循环依赖。
   */
  run?: (ctx: { nodeId: string }) => void
}

/* -------------------- 导入各节点工具 -------------------- */

// image
// import { imageToolsPanorama } from './tools/image_tools_panorama'
import { imageToolsMultiangle } from './tools/image_tools_multiangle'
// import { imageToolsLighting } from './tools/image_tools_lighting'
import { imageToolsSplit } from './tools/image_tools_split'
import { imageToolsCut } from './tools/image_tools_cut'

// text
import { textToolsEdit } from './tools/text_tools_edit'
import { textToolsSummarize } from './tools/text_tools_summarize'

// audio（快捷工具入口暂全部下线，后续需要时再恢复注册）
// import { audioToolsDenoise } from './tools/audio_tools_denoise'
// import { audioToolsVoiceChange } from './tools/audio_tools_voicechange'
// import { audioToolsToText } from './tools/audio_tools_totext'
// import { audioToolsSubtitle } from './tools/audio_tools_subtitle'

// video
import { videoToolsCut } from './tools/video_tools_cut'
import { videoToolsSuperResolution } from './tools/video_tools_super_resolution'
import { videoToolsRemoveSubtitle } from './tools/video_tools_remove_subtitle'
import { videoToolsSeparateAudio } from './tools/video_tools_separate_audio'
import { videoToolsAddSubtitle } from './tools/video_tools_add_subtitle'

// group
import { groupToolsAlign } from './tools/group_tools_align'
import { groupToolsUngroup } from './tools/group_tools_ungroup'

/* -------------------- 工具总表 -------------------- */

const allTools: NodeTool[] = [
  // image
  // imageToolsPanorama,
  imageToolsMultiangle,
  // imageToolsLighting,
  imageToolsSplit,
  imageToolsCut,

  // text
  textToolsEdit,
  textToolsSummarize,

  // audio（快捷工具入口暂全部下线，后续需要时再恢复注册）
  // audioToolsDenoise,
  // audioToolsVoiceChange,
  // audioToolsToText,
  // audioToolsSubtitle,

  // video
  videoToolsCut,
  videoToolsSuperResolution,
  videoToolsRemoveSubtitle,
  videoToolsSeparateAudio,
  videoToolsAddSubtitle,

  // group
  groupToolsAlign,
  groupToolsUngroup
]

/** 获取指定节点类型的快捷工具列表（已按 order 排序） */
export function getNodeTools(kind: NodeKind): NodeTool[] {
  // 资产节点（角色/场景/道具）：复用图像节点的「多视角 / 宫格切分 / 剪裁」
  // （均作用于当前选中的视图）
  if (isAssetKind(kind)) {
    const assetToolIds = ['image:multiangle', 'image:split', 'image:cut']
    return allTools
      .filter(t => assetToolIds.includes(t.id))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  }
  return allTools
    .filter(t => t.kind === kind)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
}

/* -------------------- 工具执行运行时桥 --------------------
 * 工具模块是纯 TS，不依赖 Vue/manager，避免循环依赖。
 * 需要打开弹窗等 Vue 层能力时，由外部（EditorView / 内置 Host 组件）注册处理器，
 * 工具 run 通过 invokeNodeToolRun 转发。
 *
 * 优先级（链式）：高优先级处理器(库内内置弹窗) > 宿主处理器 > 画布库默认兜底。
 * 高优先级处理器返回 true 表示已处理（如库内音视频分离/添加字幕弹窗），链停止；
 * 返回 false / undefined 则继续下放给宿主处理器；宿主也未处理时走库兜底。
 */
type ToolRunHandler = (toolId: string, nodeId: string) => boolean | void
let toolRunPriorityHandler: ToolRunHandler | null = null
let toolRunHandler: ToolRunHandler | null = null
let toolRunFallback: ToolRunHandler | null = null

/** 注册高优先级工具执行处理器（库内内置弹窗等）；返回 true=已处理停止链 */
export function setNodeToolRunPriorityHandler(handler: ToolRunHandler | null): void {
  toolRunPriorityHandler = handler
}

/** 注册宿主工具执行处理器（返回之前的处理器，便于卸载） */
export function setNodeToolRunHandler(handler: ToolRunHandler | null): ToolRunHandler | null {
  const prev = toolRunHandler
  toolRunHandler = handler
  return prev
}

/** 注册画布库默认工具执行处理器（未被高优先级/宿主处理时兜底） */
export function setNodeToolRunFallbackHandler(handler: ToolRunHandler | null): void {
  toolRunFallback = handler
}

/** 触发工具执行（链式：库内高优先级 → 宿主 → 库兜底） */
export function invokeNodeToolRun(toolId: string, nodeId: string): void {
  // 1. 库内高优先级处理器（内置弹窗优先），返回 true 即已处理
  if (toolRunPriorityHandler && toolRunPriorityHandler(toolId, nodeId) === true) return
  // 2. 宿主处理器
  if (toolRunHandler) {
    toolRunHandler(toolId, nodeId)
    return
  }
  // 3. 库默认兜底
  toolRunFallback?.(toolId, nodeId)
}
