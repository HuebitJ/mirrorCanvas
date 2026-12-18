/**
 * @mirror/canvas —— 画布编辑器服务包入口
 *
 * 供第三方项目以两种方式使用：
 *  1. Vue 组件：<HbCanvasCoreView :initial-data="..." @change="..." @ready="m => ..." />
 *  2. 程序化 API：createCanvas(container, options) 直接操作 CanvasManager
 *
 * 双向调用：
 *  - 外部 → 画布：CanvasManager 公开方法（addNode/updateNode/connectNodes/undo/…）
 *  - 画布 → 外部：事件（onChange / onNodeDoubleTap / onPortDragEmpty / onToolRun…）
 *                  与 CanvasModelAdapter 适配器（画布调外部模型/业务 API）
 */
import './styles/theme.scss'
// Leafer 兼容补丁（副作用）：补齐缺失的 client<->world 坐标换算方法，
// 避免不同 leafer-ui 版本下浮层定位整体偏移。必须在任何画布实例化前执行。
import './core/leafer-compat'
import type { App } from 'vue'

// 核心
import { CanvasManager } from './core/hbcanvas-manager'
export { CanvasManager }
export type { GenMode, InvokeGenOptions, BuiltGenParams, ExternalNodeInput, ToolAddResult, ToolResultAddNode, SkillGenerateContext, SkillGenerateResult, SkillGenerateHandler } from './core/hbcanvas-manager'
export {
  CanvasModelApi,
  HttpModelAdapter,
  createDefaultHttpClient,
  generatedSceneToNode,
  generatedBranchToEdge,
  isTaskRef,
  pollUntilDone
} from './core/hbcanvas-model-api'
export { CanvasModelError, toModelError } from './core/hbcanvas-model-error'
export type {
  HttpClient,
  HttpRequestConfig,
  CanvasModelAdapter,
  ModelApiOptions,
  TextToImageParams,
  TextToImageResult,
  TextToVideoParams,
  TextToVideoResult,
  ImageToImageParams,
  ImageToVideoParams,
  GenerateSceneParams,
  GeneratedScene,
  GenerateBranchesParams,
  GeneratedBranch,
  SaveProjectPayload,
  ProjectRecord,
  ModelTaskKind,
  TaskRef,
  TaskStatus,
  TaskStatusType,
  PollOptions
} from './core/hbcanvas-model-api'

// 节点定义 / 工具
export { getNodeDefinition, UNIFIED_CARD_SIZE, TITLE_OFFSET_Y, CONTROL_BAR_HEIGHT } from './core/hbcanvas-node-definitions'
export { getNodeTools, setNodeToolRunHandler, setNodeToolRunPriorityHandler, invokeNodeToolRun } from './core/hbcanvas-node-tools'
export type { NodeTool } from './core/hbcanvas-node-tools'
export {
  getModelConfigVersion,
  getModelKindConfig,
  parseRatio,
  getAllModelConfigs,
  setModelKindConfig,
  registerModel,
  unregisterModel,
  resetModelConfigs
} from './core/hbcanvas-model-config'

// 连接规则
export { canConnect, getConnectionRules, registerConnectionRule } from './core/hbcanvas-connection-rules'
export type { ConnectContext, ConnectVerdict, ConnectionRule, KindRuleMap } from './core/hbcanvas-connection-rules'

// 扩展节点配置（开始 / Skill 等扩展节点是否启用）
export {
  isExtensionKind,
  isExtensionEnabled,
  getExtensionConfig,
  setExtensionConfig,
  setExtensionEnabled,
  listEnabledExtensions,
  resetExtensionConfigs
} from './core/hbcanvas-extension-config'
export type { ExtensionNodeConfig, ExtensionNodeMap } from './core/hbcanvas-extension-config'

// 序列化
export { CanvasSerializer } from './core/hbcanvas-serializer'
export type { SerializedCanvas } from './core/hbcanvas-serializer'

// 提示词 @ 引用插件
export { PromptMention } from './core/hbcanvas-prompt-mention'
export type {
  MentionCategory,
  MentionItem,
  MentionRef,
  MentionRefNode
} from './core/hbcanvas-prompt-mention'

// 媒体 URL 302 跳转解析
export { resolveMediaUrl, useResolvedMediaUrl, isProbeableMediaUrl } from './core/hbcanvas-media-utils'
export type { ResolveMediaUrlOptions } from './core/hbcanvas-media-utils'

// 类型
export type {
  NodeKind,
  EdgeKind,
  AlignType,
  CanvasNodeData,
  CanvasEdgeData,
  CanvasViewport,
  CanvasState,
  CanvasThemeColors,
  CanvasSnapshot,
  CanvasChangeType,
  CanvasChangeEvent,
  ConversationItem,
  StoryStageKey,
  StoryStageStatus,
  StoryStageData,
  StoryAssetItem,
  StoryShotItem,
  StoryboardProps
} from './core/hbcanvas-types'
export { CANVAS_SCHEMA_VERSION } from './core/hbcanvas-types'

// 业务模型类型
export type { Scene, Branch, Project } from './types/business'

// 核心组件（core）
import HbCanvasCoreView from './components/hbcanvas-core-tool-view.vue'
export { HbCanvasCoreView }
export { default as HbCanvasCoreToolHost } from './components/hbcanvas-core-tool-host.vue'
export { default as HbCanvasCoreToolbar } from './components/hbcanvas-core-tool-toolbar.vue'
export { default as HbCanvasCoreZoomControls } from './components/hbcanvas-core-tool-zoom-controls.vue'
export { default as HbCanvasCoreMinimap } from './components/hbcanvas-core-tool-minimap.vue'

// 插件面板（plug）：模版 / 资产 / 画板 / 剪辑 / 3D 工作台及剪辑器内部组件
export { default as HbCanvasPlugTemplatePanel } from './components/hbcanvas-plug-tool-template-panel.vue'
export { default as HbCanvasPlugAssetPanel } from './components/hbcanvas-plug-tool-asset-panel.vue'
export { default as HbCanvasPlugDraw } from './components/hbcanvas-plug-tool-draw.vue'
export { default as HbCanvasPlugVideoClip } from './components/hbcanvas-plug-video-clip.vue'
export { default as HbCanvasPlugDirectorConsole } from './components/hbcanvas-plug-tool-director-console.vue'
export { default as HbCanvasPlugToolNodeOverview } from './components/hbcanvas-plug-tool-node-overview.vue'
export { default as HbCanvasPlugVideoClipHeader } from './components/hbcanvas-plug-video-clip-header.vue'
export { default as HbCanvasPlugVideoClipSplitBtn } from './components/hbcanvas-plug-video-clip-split-btn.vue'

// 快捷工具（quicktool）：节点工具触发的剪裁/切分/分离/字幕等
export { default as HbCanvasQuicktoolImageCut } from './components/hbcanvas-quicktool-image-cut.vue'
export { default as HbCanvasQuicktoolImageSplit } from './components/hbcanvas-quicktool-image-split.vue'
export { default as HbCanvasQuicktoolVideoCut } from './components/hbcanvas-quicktool-video-cut.vue'
export { default as HbCanvasQuicktoolVideoSuperResolution } from './components/hbcanvas-quicktool-video-super-resolution.vue'
export { default as HbCanvasQuicktoolVideoSeparate } from './components/hbcanvas-quicktool-video-separate.vue'
export { default as HbCanvasQuicktoolVideoRemoveSubtitle } from './components/hbcanvas-quicktool-video-remove-subtitle.vue'
export { default as HbCanvasQuicktoolVideoSubtitle } from './components/hbcanvas-quicktool-video-subtitle.vue'
export { default as HbCanvasQuicktoolToolCreditBadge } from './components/hbcanvas-quicktool-tool-credit-badge.vue'

// 节点属性菜单（attributetool）：节点内容/属性编辑、标题就地重命名
export { default as HbCanvasAttributetoolNodeEdit } from './components/hbcanvas-attributetool-node-edit.vue'
export { default as HbCanvasAttributetoolNodeTitle } from './components/hbcanvas-attributetool-node-title.vue'

// 普通弹窗（dlg）
export { default as HbCanvasDlgContextMenu } from './components/hbcanvas-dlg-tool-context-menu.vue'
export { default as HbCanvasDlgPerformancePanel } from './components/hbcanvas-dlg-tool-performance-panel.vue'
export { default as HbCanvasDlgTextEdit } from './components/hbcanvas-dlg-text-edit.vue'
export { default as HbCanvasDlgToolSettings } from './components/hbcanvas-dlg-tool-settings.vue'
export { default as HbCanvasDlgToolShortcuts } from './components/hbcanvas-dlg-tool-shortcuts.vue'

/* -------------------- 设置中心 / 多语言 -------------------- */
export {
  getSettings,
  updateSettings,
  subscribeSettings,
  resetShortcuts,
  setThemeMode,
  setAccent,
  applyThemeSettings,
  eventCombo,
  formatCombo,
  DEFAULT_SHORTCUTS,
  CORE_SHORTCUTS,
  FULL_SHORTCUTS,
  SHORTCUT_PRESETS,
  applyShortcutPreset,
  isShortcutBound
} from './core/hbcanvas-settings'
export type {
  CanvasSettings,
  ShortcutMap,
  ShortcutActionId,
  ShortcutPresetId,
  CanvasThemeMode,
  CanvasLocale
} from './core/hbcanvas-settings'
export { t, setLocale, locale, useI18n } from './core/hbcanvas-i18n'
export type { I18nKey } from './core/hbcanvas-i18n'

/* -------------------- 程序化创建画布 -------------------- */

export interface CanvasCallbacks {
  nodeDoubleTap?: (id: string) => void
  nodeTitleDoubleTap?: (id: string) => void
  portDragEmpty?: (
    fromNodeId: string,
    fromSide: 'left' | 'right',
    worldX: number,
    worldY: number,
    clientX: number,
    clientY: number,
    /** 脚本节点行端子拖出时为行 id（普通端子为空） */
    fromRowId?: string
  ) => void
  connectRejected?: (reason: string) => void
  /** Skill 节点生成回调（独立接口，触发外部 skill 调用；等价 manager.setSkillGenerateHandler） */
  skillGenerate?: import('./core/hbcanvas-manager').SkillGenerateHandler
  change?: (event: import('./core/hbcanvas-types').CanvasChangeEvent) => void
}

export interface CreateCanvasOptions {
  /** 初始画布数据（节点 + 连线） */
  initialData?: import('./core/hbcanvas-types').CanvasState
  /** 模型 / 业务 API 配置（画布 → 外部 API 的适配器或 HTTP 配置） */
  model?: import('./core/hbcanvas-model-api').ModelApiOptions
  /** 画布事件回调（画布 → 外部） */
  callbacks?: CanvasCallbacks
}

export interface CanvasInstance {
  manager: import('./core/hbcanvas-manager').CanvasManager
  /** 销毁画布（解绑事件、释放资源） */
  destroy: () => void
}

/**
 * 程序化创建画布：挂载到任意容器，返回 manager 实例供外部控制。
 * 用于不使用 Vue 组件的场景，或需要完全由代码驱动的集成方式。
 */
export function createCanvas(container: HTMLElement, options: CreateCanvasOptions = {}): CanvasInstance {
  const manager = new CanvasManager()
  if (options.model) {
    manager.model.configure(options.model)
  }
  manager.setOnNodeDoubleTap(options.callbacks?.nodeDoubleTap ?? null)
  manager.setOnNodeTitleDoubleTap(options.callbacks?.nodeTitleDoubleTap ?? null)
  manager.setOnPortDragEmpty(options.callbacks?.portDragEmpty ?? null)
  manager.setOnConnectRejected(options.callbacks?.connectRejected ?? null)
  manager.setSkillGenerateHandler(options.callbacks?.skillGenerate ?? null)
  const unsubscribe = options.callbacks?.change ? manager.onChange(options.callbacks.change) : null
  manager.init(container)
  if (options.initialData) {
    manager.loadState(options.initialData)
  }
  manager.centerView()
  return {
    manager,
    destroy: () => {
      unsubscribe?.()
      manager.destroy()
    }
  }
}

/* -------------------- Vue 插件 -------------------- */

export interface MirrorCanvasPluginOptions {
  /** 是否注册 HbCanvasCoreView 全局组件（默认 true） */
  component?: boolean
}

/** 画布包 Vue 插件：注册全局组件 + 注入主题样式 */
export function install(app: App, options: MirrorCanvasPluginOptions = {}) {
  if (options.component !== false) {
    app.component('HbCanvasCoreView', HbCanvasCoreView)
  }
}

export default {
  install,
  createCanvas
}
