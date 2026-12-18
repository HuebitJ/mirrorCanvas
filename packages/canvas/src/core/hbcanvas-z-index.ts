/**
 * 画布浮层层级总表（z-index 统一管理）
 *
 * 按使用场景分层，新增浮层时先在此表找位置，禁止在组件里随手写魔法数字。
 * 数值即最终 z-index；TS 代码直接引用常量，CSS 通过 ensureZIndexVars()
 * 注入的 --mc-z-* 变量引用（var(--mc-z-context-menu)）。
 *
 * 分层原则（从低到高）：
 *  1. 节点内容覆盖层（故事板总览/详情、节点内嵌内容 HTML）→ 只需盖住画布内容，
 *     必须低于一切节点菜单类浮层
 *  2. 性能面板
 *  3. 被动触发的就地浮层（端子弧形菜单）→ 必须低于一切用户主动打开的面板
 *  4. 节点面板（快捷条 / 内置 HTML 输入面板 / 属性菜单）及其衍生提示
 *  5. 主动弹出的菜单类（多选菜单 / 媒体音量菜单 / 右键菜单 / 标题编辑）
 *  6. 画布固定 chrome（工具栏/缩放/小地图、节点列表等边栏）→ 高于节点与节点
 *     的全部菜单类浮层，不被子内容盖住
 *  7. 全屏工作台（剪辑/导演台/画板/全屏预览）→ 盖住上面一切
 *  8. 工作台内的 teleport popper（下拉/颜色面板）→ 盖住工作台遮罩
 *
 * 注意：z-index 2/3/5/100 等小值属于浮层「内部」的局部叠放（按钮 hover、
 * 轨道层级等），不与跨浮层竞争，不纳入本表；WebCut 剪辑器内部层级自洽，同样不纳入。
 */
export const CANVAS_Z_INDEX = {
  /** 节点内容覆盖层：故事板总览/详情、节点内嵌内容 HTML（只盖画布内容，低于菜单类） */
  STORYBOARD_OVERLAY: 100,
  /** 面板内部弹层：节点输入面板内的模型/参数弹窗（仅面板容器内生效） */
  IN_PANEL_POPUP: 10,
  /** 性能面板 */
  PERF_PANEL: 500,
  /** 端子弧形快捷菜单（悬停被动触发，低于一切主动打开的面板/弹窗） */
  PORT_MENU: 600,
  /** 节点快捷菜单条（裁剪/切分/分离/去字幕等节点上方快捷按钮） */
  NODE_QUICK_MENU: 1000,
  /** 节点内置 HTML 输入面板（提示词/参考图/模型参数，即属性菜单） */
  NODE_INPUT_PANEL: 1000,
  /** 标记模式顶部提示条 */
  MARK_HINT: 1100,
  /** 输入面板 @-提及下拉 */
  MENTION_POPUP: 2000,
  /** 多选快捷菜单（对齐/成组） */
  MULTI_SELECT_MENU: 2500,
  /** 媒体控件浮层：视频/音频节点的音量菜单（依附节点播放控件） */
  MEDIA_MENU: 2600,
  /** 生成历史面板（节点外侧展开的多版本网格，须盖住节点输入面板/快捷菜单） */
  GEN_HISTORY_PANEL: 2700,
  /** 右键菜单 / 全局 toast（连线拒绝提示）/ 提示词编辑弹窗遮罩 */
  CONTEXT_MENU: 3000,
  /** 节点标题就地编辑 */
  NODE_TITLE_EDIT: 3500,
  /** 画布固定 chrome：顶部工具栏 / 小地图 / 缩放控件（高于节点及其菜单类浮层） */
  CANVAS_TOOL: 3600,
  /** 边栏插件面板：节点列表 / 画板底座等常驻侧栏（高于节点及其菜单类浮层） */
  SIDE_PANEL: 3600,
  /** 全屏工作台遮罩：剪辑 / 导演台 / 画板 / 节点全屏预览 */
  WORKSPACE: 4000,
  /** 工作台内 teleport popper（el-select/颜色选择器等），须盖住工作台遮罩 */
  WORKSPACE_POPPER: 4200
} as const

/** 各层级对应的 CSS 变量名（--mc-z-*） */
const Z_INDEX_VAR: Record<keyof typeof CANVAS_Z_INDEX, string> = {
  CANVAS_TOOL: '--mc-z-canvas-tool',
  IN_PANEL_POPUP: '--mc-z-in-panel-popup',
  SIDE_PANEL: '--mc-z-side-panel',
  PERF_PANEL: '--mc-z-perf-panel',
  PORT_MENU: '--mc-z-port-menu',
  NODE_QUICK_MENU: '--mc-z-node-quick',
  NODE_INPUT_PANEL: '--mc-z-node-panel',
  MARK_HINT: '--mc-z-mark-hint',
  MENTION_POPUP: '--mc-z-mention',
  STORYBOARD_OVERLAY: '--mc-z-storyboard',
  MULTI_SELECT_MENU: '--mc-z-multiselect',
  MEDIA_MENU: '--mc-z-media-menu',
  GEN_HISTORY_PANEL: '--mc-z-gen-history',
  CONTEXT_MENU: '--mc-z-context-menu',
  NODE_TITLE_EDIT: '--mc-z-node-title',
  WORKSPACE: '--mc-z-workspace',
  WORKSPACE_POPPER: '--mc-z-workspace-popper'
}

let injected = false

/** 把层级表注入为根元素 CSS 变量（幂等）；组件样式中用 var(--mc-z-*) 引用 */
export function ensureZIndexVars(): void {
  if (injected || typeof document === 'undefined') return
  injected = true
  for (const [key, value] of Object.entries(CANVAS_Z_INDEX)) {
    document.documentElement.style.setProperty(Z_INDEX_VAR[key as keyof typeof CANVAS_Z_INDEX], String(value))
  }
}
