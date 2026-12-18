<template>
  <el-dialog
    v-model="visible"
    :title="t('settings.title')"
    width="520px"
    append-to-body
    class="hbcanvas-settings-dialog"
    @open="onOpen"
  >
    <!-- 快捷键 -->
    <section class="settings-section">
      <div class="section-header">
        <span class="section-title">{{ t('settings.shortcut') }}</span>
        <el-button size="small" text @click="handleResetShortcuts">
          {{ t('settings.resetShortcuts') }}
        </el-button>
      </div>
      <div class="preset-row">
        <span class="row-label">{{ t('settings.preset') }}</span>
        <el-radio-group v-model="preset" size="small">
          <el-radio-button value="core">{{ t('settings.presetCore') }}</el-radio-button>
          <el-radio-button value="full">{{ t('settings.presetFull') }}</el-radio-button>
          <el-radio-button value="custom">{{ t('settings.presetCustom') }}</el-radio-button>
        </el-radio-group>
      </div>
      <p class="preset-tip">{{ t('settings.presetCoreTip') }}</p>
      <div class="shortcut-list" :key="lang">
        <div v-for="row in shortcutRows" :key="row.id" class="shortcut-row">
          <span class="shortcut-name">{{ row.name }}</span>
          <div class="shortcut-actions">
            <button
              class="shortcut-key"
              :class="{ listening: rebinding === row.id, unbound: !row.bound }"
              @click="startRebind(row.id)"
            >
              {{ rebinding === row.id ? t('settings.pressKey') : row.display }}
            </button>
            <button
              v-if="row.bound"
              class="shortcut-clear"
              :title="t('settings.clearBinding')"
              @click="clearBinding(row.id)"
            >
              ×
            </button>
          </div>
        </div>
      </div>
      <p v-if="conflictTip" class="conflict-tip">{{ conflictTip }}</p>
    </section>

    <!-- 主题 -->
    <section class="settings-section">
      <div class="section-title">{{ t('settings.theme') }}</div>
      <div class="theme-row">
        <span class="row-label">{{ t('settings.themeMode') }}</span>
        <el-radio-group v-model="themeMode" size="small">
          <el-radio-button value="dark">{{ t('settings.dark') }}</el-radio-button>
          <el-radio-button value="light">{{ t('settings.light') }}</el-radio-button>
        </el-radio-group>
      </div>
      <div v-if="props.showAccent" class="theme-row">
        <span class="row-label">{{ t('settings.accent') }}</span>
        <div class="accent-area">
          <div
            v-for="c in accentSwatches"
            :key="c"
            class="accent-dot"
            :class="{ active: accent === c, follow: !accent && c === DEFAULT_ACCENT }"
            :style="{ background: c }"
            @click="accent = c"
          />
          <el-color-picker v-model="customAccent" size="small" :predefine="accentSwatches" />
        </div>
      </div>
    </section>

    <!-- 语言 -->
    <section class="settings-section">
      <div class="section-title">{{ t('settings.language') }}</div>
      <div class="theme-row">
        <span class="row-label">{{ t('settings.langLabel') }}</span>
        <el-radio-group v-model="lang" size="small">
          <el-radio-button value="zh-CN">中文</el-radio-button>
          <el-radio-button value="en">English</el-radio-button>
        </el-radio-group>
      </div>
    </section>

    <!-- 修改即时生效并持久化，这里提供显式「保存」按钮让操作有确认感 -->
    <template #footer>
      <el-button type="primary" @click="handleSave">{{ t('settings.save') }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
/**
 * HbCanvasDlgToolSettings —— 画布设置弹窗
 * 三个板块：
 *  1. 快捷键：列出可配置动作，点击按键框后按新组合键完成改绑（冲突检测），可一键恢复默认
 *  2. 主题：深/浅模式切换 + 主题色色板/自定义取色（实时生效并持久化）
 *  3. 语言：中文 / English 切换（画布 chrome 文案即时刷新）
 * 配置读写走 core/hbcanvas-settings（localStorage 持久化），语言走 core/hbcanvas-i18n。
 */
import { ref, watch, onBeforeUnmount } from 'vue'
import {
  getSettings,
  updateSettings,
  resetShortcuts,
  applyShortcutPreset,
  eventCombo,
  formatCombo,
  DEFAULT_SHORTCUTS,
  type ShortcutActionId,
  type ShortcutPresetId,
  type CanvasThemeMode,
  type CanvasLocale
} from '../core/hbcanvas-settings'
import { t, setLocale, type I18nKey } from '../core/hbcanvas-i18n'

const props = withDefaults(
  defineProps<{
    /** 是否展示「主题色」配置区；默认关闭（默认主题色为绿色），外部传 true 开启后可在面板内切换主题色 */
    showAccent?: boolean
  }>(),
  { showAccent: false }
)
const visible = defineModel<boolean>({ default: false })

/** 跟随主题默认的 accent 值（空串）对应的展示色（深色默认绿） */
const DEFAULT_ACCENT = '#85ce61'
const accentSwatches = ['#85ce61', '#409eff', '#a855f7', '#f5b942', '#22d3ee', '#ec4899']

/* -------------------- 快捷键 -------------------- */

/** 动作名统一走词表（与快捷键速查面板共用同一套文案） */
function actionName(id: ShortcutActionId): string {
  return t(`shortcutAction.${id}` as I18nKey)
}

const shortcuts = ref({ ...getSettings().shortcuts })
/** 当前按键方案（精简 / 完整 / 自定义） */
const preset = ref<ShortcutPresetId>(getSettings().shortcutPreset)
const rebinding = ref<ShortcutActionId | null>(null)
const conflictTip = ref('')

const shortcutRows = ref<{ id: ShortcutActionId; display: string; name: string; bound: boolean }[]>([])
function refreshRows() {
  shortcutRows.value = (Object.keys(DEFAULT_SHORTCUTS) as ShortcutActionId[]).map(id => ({
    id,
    bound: !!shortcuts.value[id],
    display: shortcuts.value[id] ? formatCombo(shortcuts.value[id]) : t('settings.unbound'),
    name: actionName(id)
  }))
}

/** 从设置中心回读并刷新面板（改绑、切方案、恢复默认后统一走这里） */
function syncFromSettings() {
  shortcuts.value = { ...getSettings().shortcuts }
  preset.value = getSettings().shortcutPreset
  refreshRows()
}
refreshRows()

// 切换方案：精简/完整直接覆盖键位；自定义只标记，保留当前绑定
watch(preset, id => {
  if (id === getSettings().shortcutPreset) return
  applyShortcutPreset(id)
  syncFromSettings()
})

function startRebind(id: ShortcutActionId) {
  rebinding.value = id
  conflictTip.value = ''
  window.addEventListener('keydown', onRebindKeydown, { capture: true })
}

function stopRebind() {
  rebinding.value = null
  window.removeEventListener('keydown', onRebindKeydown, { capture: true })
}

function onRebindKeydown(e: KeyboardEvent) {
  if (!rebinding.value) return
  e.preventDefault()
  e.stopPropagation()
  // Esc 取消改绑
  if (e.key === 'Escape') {
    stopRebind()
    return
  }
  // 仅修饰键按下不算完成
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return
  const combo = eventCombo(e)
  // 冲突检测：与其它已绑定动作重复则提示并放弃（空串=未绑定，不参与比较）
  const clash = (Object.keys(shortcuts.value) as ShortcutActionId[]).find(
    k => k !== rebinding.value && shortcuts.value[k] && shortcuts.value[k] === combo
  )
  if (clash) {
    conflictTip.value = t('settings.conflict', { name: actionName(clash) })
    stopRebind()
    return
  }
  updateSettings({ shortcuts: { [rebinding.value]: combo } })
  stopRebind()
  syncFromSettings()
}

/** 清除某个动作的绑定（保留菜单入口，避免键位过多） */
function clearBinding(id: ShortcutActionId) {
  updateSettings({ shortcuts: { [id]: '' } })
  conflictTip.value = ''
  syncFromSettings()
}

function handleResetShortcuts() {
  resetShortcuts()
  syncFromSettings()
}

/* -------------------- 主题 -------------------- */

const themeMode = ref<CanvasThemeMode>(getSettings().theme)
const accent = ref(getSettings().accent || DEFAULT_ACCENT)
const customAccent = ref<string | null>(accent.value)

watch(themeMode, mode => updateSettings({ theme: mode }))
watch(accent, v => {
  customAccent.value = v
  updateSettings({ accent: v.toLowerCase() === DEFAULT_ACCENT.toLowerCase() ? '' : v })
})
watch(customAccent, v => {
  if (v && v.toLowerCase() !== accent.value.toLowerCase()) accent.value = v
})

/* -------------------- 语言 -------------------- */

const lang = ref<CanvasLocale>(getSettings().locale)
watch(lang, l => {
  setLocale(l)
  refreshRows()
})

/* -------------------- 生命周期 -------------------- */

function onOpen() {
  conflictTip.value = ''
  syncFromSettings()
  themeMode.value = getSettings().theme
  accent.value = getSettings().accent || DEFAULT_ACCENT
  lang.value = getSettings().locale
}

watch(visible, v => {
  if (!v) stopRebind()
})

/** 「保存」：所有改动已即时写入设置，这里结束改绑态并关闭弹窗 */
function handleSave() {
  stopRebind()
  visible.value = false
}

onBeforeUnmount(stopRebind)
</script>

<style scoped>
.settings-section {
  margin-bottom: 20px;
}
.settings-section:last-child {
  margin-bottom: 0;
}
.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.section-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--mc-text-primary);
  margin-bottom: 10px;
}
.section-header .section-title {
  margin-bottom: 0;
}
.shortcut-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.preset-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 0 6px;
}
.preset-tip {
  margin: 0 0 8px;
  font-size: 12px;
  color: var(--mc-text-secondary);
}
.shortcut-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.shortcut-clear {
  width: 22px;
  height: 22px;
  border: 1px solid var(--mc-border-color);
  border-radius: 6px;
  background: transparent;
  color: var(--mc-text-secondary);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  transition: all 0.15s ease;
}
.shortcut-clear:hover {
  border-color: var(--mc-danger);
  color: var(--mc-danger);
}
.shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--mc-bg-secondary);
}
.shortcut-name {
  font-size: 13px;
  color: var(--mc-text-primary);
}
.shortcut-key {
  min-width: 110px;
  padding: 4px 10px;
  border: 1px solid var(--mc-border-color);
  border-radius: 6px;
  background: var(--mc-bg-tertiary);
  color: var(--mc-text-secondary);
  font-size: 12px;
  font-family: Consolas, Monaco, monospace;
  cursor: pointer;
  transition: all 0.15s ease;
}
.shortcut-key:hover {
  border-color: var(--mc-accent);
  color: var(--mc-text-primary);
}
.shortcut-key.listening {
  border-color: var(--mc-accent);
  color: var(--mc-accent);
  background: var(--mc-accent-light);
}
/* 未绑定：虚线弱化，提示该动作只从菜单执行 */
.shortcut-key.unbound {
  border-style: dashed;
  color: var(--mc-text-secondary);
  opacity: 0.75;
}
.theme-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 0;
}
.row-label {
  font-size: 13px;
  color: var(--mc-text-primary);
}
.accent-area {
  display: flex;
  align-items: center;
  gap: 8px;
}
.accent-dot {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  cursor: pointer;
  border: 2px solid transparent;
  box-sizing: border-box;
  transition: transform 0.15s ease;
}
.accent-dot:hover {
  transform: scale(1.12);
}
.accent-dot.active {
  border-color: var(--mc-text-primary);
}
.conflict-tip {
  font-size: 12px;
  color: var(--mc-danger);
  margin-top: 6px;
}
</style>
