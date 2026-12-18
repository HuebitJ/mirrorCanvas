<script setup lang="ts">
/**
 * HbCanvasDlgToolShortcuts —— 快捷键速查面板
 *  - 随手唤出：默认按 ?（可在设置中改绑），再按一次或 Esc 关闭
 *  - 收敛展示：只列「核心快捷键」，低频动作归到「菜单中的操作」，不堆键位
 *  - 实时同步：键位读设置中心，改绑 / 切换方案后立即刷新
 *  - 底部可直接进入设置弹窗自定义按键方案
 *
 * 面板自带全局键盘监听，因此挂在画布视图内即可，无需宿主接线。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Close } from '@element-plus/icons-vue'
import type { CanvasManager } from '../core/hbcanvas-manager'
import {
  getSettings,
  subscribeSettings,
  eventCombo,
  formatCombo,
  type ShortcutActionId
} from '../core/hbcanvas-settings'
import { t, type I18nKey } from '../core/hbcanvas-i18n'
import HbCanvasDlgToolSettings from './hbcanvas-dlg-tool-settings.vue'

const props = defineProps<{
  /** 画布管理器：面板打开期间接管键盘，避免画布快捷键穿透 */
  manager?: CanvasManager | null
}>()

const visible = ref(false)
/** 设置弹窗（自定义按键方案）显隐 */
const settingsVisible = ref(false)
const shortcuts = ref({ ...getSettings().shortcuts })

/** 核心快捷键的动作顺序（收敛后的高频集合；未绑定的仍列出并提示「从菜单执行」） */
const ACTION_ORDER: ShortcutActionId[] = ['undo', 'redo', 'copy', 'save', 'deleteNode']

/** 核心快捷键行：动作名 + 当前键位（拆成多个键盘帽展示） */
const coreRows = computed(() =>
  ACTION_ORDER.map(id => {
    const combo = shortcuts.value[id]
    return {
      id,
      name: t(`shortcutAction.${id}` as I18nKey),
      keys: combo ? combo.split('+').map(k => formatCombo(k)) : []
    }
  })
)

/** 面板自身的唤出键展示 */
const helpDisplay = computed(() =>
  shortcuts.value.shortcutsHelp ? formatCombo(shortcuts.value.shortcutsHelp) : '?'
)

/** 画布固定手势（不可改绑） */
const gestureRows = computed(() => [
  { name: t('shortcuts.gesture.zoom'), keys: t('shortcuts.gesture.zoomKeys') },
  { name: t('shortcuts.gesture.pan'), keys: t('shortcuts.gesture.panKeys') },
  { name: t('shortcuts.gesture.marquee'), keys: t('shortcuts.gesture.marqueeKeys') },
  { name: t('shortcuts.gesture.additive'), keys: t('shortcuts.gesture.additiveKeys') },
  { name: t('shortcuts.gesture.addNode'), keys: t('shortcuts.gesture.addNodeKeys') },
  { name: t('shortcuts.gesture.connect'), keys: t('shortcuts.gesture.connectKeys') },
  { name: t('shortcuts.gesture.cancel'), keys: t('shortcuts.gesture.cancelKeys') }
])

/** 未占键位、改由菜单执行的操作 */
const menuRows = computed(() => [
  { name: t('shortcuts.menu.copyPaste'), source: t('shortcuts.sourceMenu') },
  { name: t('shortcuts.menu.fitView'), source: t('shortcuts.sourceZoom') },
  { name: t('shortcuts.menu.selectAll'), source: t('shortcuts.sourceMenu') },
  { name: t('shortcuts.menu.align'), source: t('shortcuts.sourceMenu') },
  { name: t('shortcuts.menu.rename'), source: t('shortcuts.sourceMenu') },
  { name: t('shortcuts.menu.clear'), source: t('shortcuts.sourceMenu') }
])

function open(): void {
  shortcuts.value = { ...getSettings().shortcuts }
  visible.value = true
}

function close(): void {
  visible.value = false
}

function toggle(): void {
  if (visible.value) close()
  else open()
}

/** 打开设置弹窗（自定义按键方案），先收起速查面板避免叠层 */
function openSettings(): void {
  close()
  settingsVisible.value = true
}

/** 输入控件聚焦时不响应速查快捷键（避免影响正常输入 ? 字符） */
function isInputTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null
  if (!el) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable
}

function onKeyDown(e: KeyboardEvent): void {
  // 设置弹窗内改绑按键时不抢占
  if (settingsVisible.value) return
  if (isInputTarget(e)) return
  if (visible.value && e.key === 'Escape') {
    close()
    return
  }
  if (e.defaultPrevented) return
  if (eventCombo(e) !== getSettings().shortcuts.shortcutsHelp) return
  if (!getSettings().shortcuts.shortcutsHelp) return
  e.preventDefault()
  toggle()
}

let unsubscribe: (() => void) | null = null

// 面板或其设置弹窗可见时接管画布键盘，避免 Delete/Ctrl+Z 穿透到画布
watch([visible, settingsVisible], () => {
  props.manager?.setKeyboardSuppressed(visible.value || settingsVisible.value)
})

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  // 键位/语言变更后同步面板数据（面板打开时改绑也能立即生效）
  unsubscribe = subscribeSettings(s => {
    shortcuts.value = { ...s.shortcuts }
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyDown)
  unsubscribe?.()
  unsubscribe = null
  // 卸载时归还键盘，避免画布永久失焦
  if (visible.value || settingsVisible.value) props.manager?.setKeyboardSuppressed(false)
})

defineExpose({ open, close, toggle })
</script>

<template>
  <Teleport to="body">
    <div v-if="visible" class="hbs-mask" @pointerdown.self="close">
      <div class="hbs-panel" role="dialog" aria-modal="true">
        <header class="hbs-head">
          <div class="hbs-head-text">
            <span class="hbs-title">{{ t('shortcuts.title') }}</span>
            <span class="hbs-hint">{{ t('shortcuts.closeHint', { key: helpDisplay }) }}</span>
          </div>
          <button class="hbs-icon-btn" :title="t('shortcuts.closeHint', { key: helpDisplay })" @click="close">
            <el-icon :size="16"><Close /></el-icon>
          </button>
        </header>

        <div class="hbs-body">
          <section class="hbs-section">
            <div class="hbs-section-head">
              <span class="hbs-section-title">{{ t('shortcuts.sectionCore') }}</span>
              <span class="hbs-badge">{{ helpDisplay }}</span>
            </div>
            <div class="hbs-list">
              <div v-for="row in coreRows" :key="row.id" class="hbs-row" :class="{ unbound: !row.keys.length }">
                <span class="hbs-name">{{ row.name }}</span>
                <span v-if="row.keys.length" class="hbs-keys">
                  <kbd v-for="(k, i) in row.keys" :key="i">{{ k }}</kbd>
                </span>
                <span v-else class="hbs-unbound">{{ t('shortcuts.unboundTip') }}</span>
              </div>
            </div>
          </section>

          <section class="hbs-section">
            <div class="hbs-section-head">
              <span class="hbs-section-title">{{ t('shortcuts.sectionGesture') }}</span>
            </div>
            <div class="hbs-list">
              <div v-for="row in gestureRows" :key="row.name" class="hbs-row">
                <span class="hbs-name">{{ row.name }}</span>
                <span class="hbs-gesture">{{ row.keys }}</span>
              </div>
            </div>
          </section>

          <section class="hbs-section hbs-section-full">
            <div class="hbs-section-head">
              <span class="hbs-section-title">{{ t('shortcuts.sectionMenu') }}</span>
            </div>
            <div class="hbs-menu-grid">
              <div v-for="row in menuRows" :key="row.name" class="hbs-menu-item">
                <span class="hbs-name">{{ row.name }}</span>
                <span class="hbs-source">{{ row.source }}</span>
              </div>
            </div>
          </section>
        </div>

        <footer class="hbs-foot">
          <span class="hbs-foot-tip">{{ t('settings.presetCoreTip') }}</span>
          <button class="hbs-customize" @click="openSettings">{{ t('shortcuts.customize') }}</button>
        </footer>
      </div>
    </div>

    <!-- 自定义按键方案：复用设置弹窗（快捷键 / 主题 / 语言） -->
    <HbCanvasDlgToolSettings v-model="settingsVisible" />
  </Teleport>
</template>

<style scoped>
.hbs-mask {
  position: fixed;
  inset: 0;
  z-index: var(--mc-z-workspace);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background-color: rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(3px);
}

.hbs-panel {
  display: flex;
  flex-direction: column;
  width: min(860px, 100%);
  max-height: min(640px, calc(100vh - 64px));
  border-radius: 16px;
  border: 1px solid var(--mc-border-color);
  background-color: var(--mc-bg-primary);
  color: var(--mc-text-primary);
  box-shadow: 0 24px 64px var(--mc-shadow-color);
  overflow: hidden;
}

.hbs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--mc-border-color);
}

.hbs-head-text {
  display: flex;
  align-items: baseline;
  gap: 12px;
}

.hbs-title {
  font-size: 16px;
  font-weight: 600;
}

.hbs-hint {
  font-size: 12px;
  color: var(--mc-text-secondary);
}

.hbs-icon-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--mc-text-secondary);
  cursor: pointer;

  &:hover {
    color: var(--mc-text-primary);
    background-color: var(--mc-bg-hover);
  }
}

.hbs-body {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px 28px;
  padding: 18px 20px;
  overflow-y: auto;
}

.hbs-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.hbs-section-full {
  grid-column: 1 / -1;
}

.hbs-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--mc-border-color);
}

.hbs-section-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--mc-text-primary);
}

.hbs-badge {
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-family: Consolas, Monaco, monospace;
  color: var(--mc-accent);
  background-color: var(--mc-accent-light);
}

.hbs-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hbs-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 10px;
  border-radius: 8px;
  background-color: var(--mc-bg-secondary);
}

.hbs-name {
  font-size: 13px;
  color: var(--mc-text-primary);
}

.hbs-keys {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.hbs-keys kbd {
  min-width: 24px;
  padding: 2px 7px;
  border: 1px solid var(--mc-border-color);
  border-radius: 5px;
  background-color: var(--mc-bg-tertiary);
  color: var(--mc-text-primary);
  font-size: 11px;
  font-family: Consolas, Monaco, monospace;
  text-align: center;
}

.hbs-gesture {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--mc-text-secondary);
}

.hbs-unbound {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--mc-text-secondary);
  opacity: 0.8;
}

.hbs-row.unbound .hbs-name {
  color: var(--mc-text-secondary);
}

.hbs-menu-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 6px 16px;
}

.hbs-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 10px;
  border-radius: 8px;
  background-color: var(--mc-bg-secondary);
}

.hbs-source {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--mc-text-secondary);
}

.hbs-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 20px;
  border-top: 1px solid var(--mc-border-color);
}

.hbs-foot-tip {
  font-size: 12px;
  color: var(--mc-text-secondary);
}

.hbs-customize {
  flex-shrink: 0;
  padding: 6px 14px;
  border: 1px solid var(--mc-accent);
  border-radius: 6px;
  background-color: var(--mc-accent-light);
  color: var(--mc-accent);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s ease;

  &:hover {
    background-color: var(--mc-accent);
    color: #fff;
  }
}
</style>
