/**
 * 画布设置中心：快捷键映射 / 主题（深浅 + 主题色）/ 语言
 * - 全部配置持久化到 localStorage（key: mc-canvas-settings-v1）
 * - subscribe 订阅变更（设置面板、controls 等据此响应）
 * - applyThemeSettings 把主题配置落到 html[data-theme] 与 --mc-accent 系列内联变量
 */
export type CanvasLocale = 'zh-CN' | 'en'
export type CanvasThemeMode = 'dark' | 'light'

/** 可配置的快捷键动作（Esc/空格平移等固定键不在此列） */
export type ShortcutActionId =
  | 'undo'
  | 'redo'
  | 'copy'
  | 'save'
  | 'resetView'
  | 'deleteNode'
  | 'shortcutsHelp'

/**
 * 快捷键映射：动作 → 组合键串（如 'ctrl+shift+z'，小写、修饰键在前）。
 * 空串表示「未绑定」：该动作只从菜单/控件入口执行。
 */
export type ShortcutMap = Record<ShortcutActionId, string>

/** 按键方案：core 精简（默认，仅高频核心）/ full 完整 / custom 自定义 */
export type ShortcutPresetId = 'core' | 'full' | 'custom'

export interface CanvasSettings {
  shortcuts: ShortcutMap
  /** 当前按键方案；用户改绑任一动作后自动切到 custom */
  shortcutPreset: ShortcutPresetId
  /** 深浅主题；对应 html[data-theme] */
  theme: CanvasThemeMode
  /** 主题色（accent）；空串表示跟随主题默认 */
  accent: string
  locale: CanvasLocale
  /** 画布网格线是否显示（默认开，可用缩放控件上的网格开关关闭） */
  grid: boolean
  /** 拖拽对齐吸附（磁吸）是否启用（默认开） */
  snap: boolean
}

/**
 * 精简方案（默认）：只保留高频核心动作的键盘绑定，
 * 低频动作（重置视图等）不占键位，改从左下角缩放控件/右键菜单执行。
 */
export const CORE_SHORTCUTS: ShortcutMap = {
  undo: 'ctrl+z',
  redo: 'ctrl+shift+z',
  copy: 'ctrl+c',
  save: 'ctrl+s',
  resetView: '',
  deleteNode: 'delete',
  shortcutsHelp: '?'
}

/** 完整方案：在精简方案基础上补齐重置视图等低频动作的键位 */
export const FULL_SHORTCUTS: ShortcutMap = {
  ...CORE_SHORTCUTS,
  resetView: 'ctrl+0'
}

/** 内置按键方案（custom 由用户改绑产生，无固定键位表） */
export const SHORTCUT_PRESETS: Record<Exclude<ShortcutPresetId, 'custom'>, ShortcutMap> = {
  core: CORE_SHORTCUTS,
  full: FULL_SHORTCUTS
}

/** 默认快捷键（= 精简方案） */
export const DEFAULT_SHORTCUTS: ShortcutMap = { ...CORE_SHORTCUTS }

const STORAGE_KEY = 'mc-canvas-settings-v1'
/** 用户是否显式切换过网格线开关（升级兼容标记，见 load 内注释） */
const GRID_EXPLICIT_KEY = 'mc-canvas-grid-explicit-v1'

const DEFAULT_SETTINGS: CanvasSettings = {
  shortcuts: { ...DEFAULT_SHORTCUTS },
  shortcutPreset: 'core',
  theme: 'dark',
  accent: '',
  locale: 'zh-CN',
  grid: true,
  snap: true
}

let current: CanvasSettings = load()
const listeners = new Set<(s: CanvasSettings) => void>()

function load(): CanvasSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_SETTINGS }
    const parsed = JSON.parse(raw) as Partial<CanvasSettings>
    const merged: CanvasSettings = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      shortcutPreset: parsed.shortcutPreset ?? 'core',
      // 升级兼容：旧数据没有 shortcutsHelp 键位，补默认；resetView 若为空串且旧方案给了
      // 键位则保留（用户旧绑定优先），否则维持精简方案的空值
      shortcuts: { ...DEFAULT_SHORTCUTS, ...(parsed.shortcuts || {}) }
    }
    // 升级兼容：preset 缺失但旧版存在 custom 痕迹（与内置方案不一致）时视为 custom
    if (!parsed.shortcutPreset) {
      const mapsEqual = Object.keys(merged.shortcuts).every(
        k => merged.shortcuts[k as ShortcutActionId] === DEFAULT_SHORTCUTS[k as ShortcutActionId]
      )
      if (!mapsEqual) merged.shortcutPreset = 'custom'
    }
    // 升级兼容：早期版本网格线默认关闭，且任意设置变更（主题/主题色/快捷键等）都会把
    // grid:false 整包持久化。未显式切换过网格开关的历史数据按新默认（显示）处理，
    // 否则升级后仍然看不到网格；切换过开关的用户则尊重其选择。
    try {
      if (localStorage.getItem(GRID_EXPLICIT_KEY) === null) merged.grid = DEFAULT_SETTINGS.grid
    } catch {
      /* 忽略隐私模式等读取失败 */
    }
    return merged
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current))
  } catch {
    /* 忽略隐私模式等写入失败 */
  }
}

/** 读取当前设置（返回快照引用，勿直接修改，走 updateSettings） */
export function getSettings(): CanvasSettings {
  return current
}

/** 合并更新设置并持久化、广播 */
export function updateSettings(
  patch: Partial<Omit<CanvasSettings, 'shortcuts' | 'shortcutPreset'>> & {
    shortcuts?: Partial<ShortcutMap>
    shortcutPreset?: ShortcutPresetId
  }
): void {
  const nextShortcuts = patch.shortcuts
    ? { ...current.shortcuts, ...patch.shortcuts }
    : current.shortcuts
  current = {
    ...current,
    ...patch,
    shortcuts: nextShortcuts,
    // 任一动作被用户改绑（非方案整体切换）时，方案标记自动降级为 custom；
    // 显式传 preset 时尊重显式值（applyShortcutPreset 内部使用）
    shortcutPreset:
      patch.shortcutPreset !== undefined
        ? patch.shortcutPreset
        : patch.shortcuts
          ? 'custom'
          : current.shortcutPreset
  }
  // 网格开关被显式操作过：打上标记，之后加载时不再套用默认值
  if (patch.grid !== undefined) {
    try {
      localStorage.setItem(GRID_EXPLICIT_KEY, '1')
    } catch {
      /* 忽略隐私模式等写入失败 */
    }
  }
  persist()
  applyThemeSettings(current)
  listeners.forEach(fn => fn(current))
}

/** 订阅设置变更；返回取消订阅函数 */
export function subscribeSettings(fn: (s: CanvasSettings) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 恢复默认快捷键（= 精简方案） */
export function resetShortcuts(): void {
  updateSettings({ shortcuts: { ...DEFAULT_SHORTCUTS }, shortcutPreset: 'core' })
}

/** 应用按键方案：core/full 覆盖为方案键位；custom 仅切换标记，保留当前绑定 */
export function applyShortcutPreset(id: ShortcutPresetId): void {
  if (id === 'custom') {
    updateSettings({ shortcutPreset: 'custom' })
    return
  }
  updateSettings({ shortcuts: { ...SHORTCUT_PRESETS[id] }, shortcutPreset: id })
}

/** 动作是否已绑定键位（空串为未绑定，对应操作只从菜单/控件入口执行） */
export function isShortcutBound(id: ShortcutActionId): boolean {
  return !!current.shortcuts[id]
}

/** 切换深/浅主题 */
export function setThemeMode(mode: CanvasThemeMode): void {
  updateSettings({ theme: mode })
}

/** 设置主题色；传空串恢复跟随主题默认（绿色系） */
export function setAccent(color: string): void {
  updateSettings({ accent: color })
}

/* -------------------- 组合键工具 -------------------- */

/**
 * 规范化按键事件为组合键串：修饰键固定顺序 ctrl+shift+alt+<key>，key 小写。
 * 符号键（? ! @ …）本身已由 Shift 产出，此时忽略 shift 修饰，保证按 ? 就是 '?'，
 * 不会因键盘布局被记成 'shift+?'。
 */
export function eventCombo(e: KeyboardEvent): string {
  const parts: string[] = []
  if (e.ctrlKey || e.metaKey) parts.push('ctrl')
  let key = e.key.toLowerCase()
  if (key === ' ') key = 'space'
  const isSymbol = key.length === 1 && !/[a-z0-9]/.test(key)
  if (e.shiftKey && !isSymbol) parts.push('shift')
  if (e.altKey) parts.push('alt')
  parts.push(key)
  return parts.join('+')
}

/** 组合键展示文本：ctrl+shift+z → Ctrl+Shift+Z / delete → Del */
export function formatCombo(combo: string): string {
  return combo
    .split('+')
    .map(p => {
      if (p === 'ctrl') return 'Ctrl'
      if (p === 'shift') return 'Shift'
      if (p === 'alt') return 'Alt'
      if (p === 'delete') return 'Del'
      if (p === 'space') return 'Space'
      if (p === 'arrowup') return '↑'
      if (p === 'arrowdown') return '↓'
      if (p === 'arrowleft') return '←'
      if (p === 'arrowright') return '→'
      return p.charAt(0).toUpperCase() + p.slice(1)
    })
    .join('+')
}

/* -------------------- 主题应用 -------------------- */

/** 把主题配置应用到 html：data-theme 属性 + accent 内联变量（accent 为空串时清除跟随默认） */
export function applyThemeSettings(s: CanvasSettings): void {
  const root = document.documentElement
  if (s.theme === 'light') root.setAttribute('data-theme', 'light')
  else root.removeAttribute('data-theme')
  if (s.accent) {
    root.style.setProperty('--mc-accent', s.accent)
    root.style.setProperty('--mc-card-stroke-active', s.accent)
    // 选中底色 tint：accent 低透明度混色，深浅主题通用
    root.style.setProperty('--mc-accent-light', `color-mix(in srgb, ${s.accent} 18%, transparent)`)
    // 选中节点连线的高亮流动线跟随主题色
    root.style.setProperty('--mc-flow-line', s.accent)
  } else {
    root.style.removeProperty('--mc-accent')
    root.style.removeProperty('--mc-card-stroke-active')
    root.style.removeProperty('--mc-accent-light')
    root.style.removeProperty('--mc-flow-line')
  }
}

/** 模块加载即恢复已持久化的主题（宿主无需手动调用） */
applyThemeSettings(current)
