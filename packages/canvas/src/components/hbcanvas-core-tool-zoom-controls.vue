<script setup lang="ts">
/**
 * HbCanvasCoreZoomControls —— 画布缩放控件（浮层，左下角）
 * 显示当前缩放百分比，支持放大 / 缩小 / 重置视图（100% 并居中）。
 * 内置移动工具（手型）按钮：开启后左键拖动画布任意位置即可平移画布。
 * 自动订阅画布 viewport 变更实时刷新百分比。
 * 插槽 #extra：宿主可追加额外按钮（如画布总览/缩略图开关）。
 */
import { ref, watch, onUnmounted } from 'vue'
import { Minus, Plus, RefreshLeft, ArrowLeft, ArrowRight, Grid, Aim } from '@element-plus/icons-vue'
import type { CanvasManager } from '../core/hbcanvas-manager'
import { getSettings, subscribeSettings } from '../core/hbcanvas-settings'

const props = defineProps<{
  /** 画布管理器；未就绪时控件禁用 */
  manager?: CanvasManager | null
}>()

const zoomPercent = ref(100)
/** 移动工具（手型）是否启用 */
const panToolActive = ref(false)
/** 缩放栏是否展开（收起后仅剩一个展开按钮） */
const expanded = ref(true)
/** 网格线显示 / 磁吸开关的显示态（与设置中心双向同步，多实例保持一致） */
const gridActive = ref(getSettings().grid)
const snapActive = ref(getSettings().snap)
let unsubscribe: (() => void) | null = null
let unsubscribeSettings: (() => void) | null = null

function syncZoom() {
  if (props.manager) zoomPercent.value = Math.round(props.manager.getZoom() * 100)
}

/** 切换移动工具：开启后左键拖动画布任意位置平移，关闭恢复节点拖拽 */
function togglePanTool() {
  panToolActive.value = !panToolActive.value
  props.manager?.setPanTool(panToolActive.value)
}

watch(
  () => props.manager,
  mgr => {
    unsubscribe?.()
    unsubscribe = null
    if (mgr) {
      unsubscribe = mgr.onChange(e => {
        if (e.type === 'viewport') syncZoom()
      })
      syncZoom()
    }
  },
  { immediate: true }
)

function zoomIn() {
  const m = props.manager
  if (!m) return
  m.zoomTo(Math.min(4, m.getZoom() + 0.1))
}

function zoomOut() {
  const m = props.manager
  if (!m) return
  m.zoomTo(Math.max(0.1, m.getZoom() - 0.1))
}

/** 重置：缩放回 100% 并把视口居中到节点/原点 */
function resetView() {
  props.manager?.centerView()
}

/** 切换网格线显示（走 manager 写入设置中心，持久化并由订阅回调刷新按钮态） */
function toggleGrid() {
  props.manager?.setGridVisible(!gridActive.value)
}

/** 切换磁吸（拖拽对齐吸附） */
function toggleSnap() {
  props.manager?.setSnapEnabled(!snapActive.value)
}

// 订阅设置中心：任一实例切换后，其余实例的按钮态同步刷新
unsubscribeSettings = subscribeSettings(s => {
  gridActive.value = s.grid
  snapActive.value = s.snap
})

onUnmounted(() => {
  unsubscribe?.()
  unsubscribe = null
  unsubscribeSettings?.()
  unsubscribeSettings = null
  // 组件卸载时若移动工具仍开启，主动复位，避免节点残留不可拖拽状态
  if (panToolActive.value) {
    panToolActive.value = false
    props.manager?.setPanTool(false)
  }
})
</script>

<template>
  <div class="hbcanvas-zoom-controls" :class="{ collapsed: !expanded }">
    <template v-if="expanded">
      <div
        class="zoom-btn"
        :class="{ disabled: !manager, active: panToolActive }"
        title="移动画布（手型工具）"
        @click="togglePanTool"
      >
        <svg class="pan-tool-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M23 5.5V20c0 2.2-1.8 4-4 4h-7.3c-1.08 0-2.1-.43-2.85-1.19L1 14.83c0 0-1.33-1.32-1-1.83.33-.5 1-1 1-1l4.36-2.16 3.64 1.82V4.5C9 3.67 9.67 3 10.5 3S12 3.67 12 4.5V11h1V2.5C13 1.67 13.67 1 14.5 1S16 1.67 16 2.5V11h1V4.5C17 3.67 17.67 3 18.5 3S20 3.67 20 4.5V11h1V5.5C21 4.67 21.67 4 22.5 4S23 4.67 23 5.5z"
          />
        </svg>
      </div>
      <div class="zoom-btn" :class="{ disabled: !manager }" title="缩小" @click="zoomOut">
        <el-icon :size="14"><Minus /></el-icon>
      </div>
      <span class="zoom-value" :class="{ disabled: !manager }" title="点击重置视图" @click="resetView">
        {{ zoomPercent }}%
      </span>
      <div class="zoom-btn" :class="{ disabled: !manager }" title="放大" @click="zoomIn">
        <el-icon :size="14"><Plus /></el-icon>
      </div>
      <el-divider direction="vertical" class="zoom-divider" />
      <div class="zoom-btn" :class="{ disabled: !manager }" title="重置视图（100% 居中）" @click="resetView">
        <el-icon :size="14"><RefreshLeft /></el-icon>
      </div>
      <el-divider direction="vertical" class="zoom-divider" />
      <div
        class="zoom-btn"
        :class="{ disabled: !manager, active: gridActive }"
        title="显示/隐藏网格线"
        @click="toggleGrid"
      >
        <el-icon :size="14"><Grid /></el-icon>
      </div>
      <div
        class="zoom-btn"
        :class="{ disabled: !manager, active: snapActive }"
        title="对齐吸附（磁吸）"
        @click="toggleSnap"
      >
        <el-icon :size="14"><Aim /></el-icon>
      </div>
      <slot name="extra" />
    </template>
    <div
      class="zoom-btn collapse-btn"
      :title="expanded ? '收起缩放栏' : '展开缩放栏'"
      @click="expanded = !expanded"
    >
      <el-icon :size="14">
        <ArrowLeft v-if="expanded" />
        <ArrowRight v-else />
      </el-icon>
    </div>
  </div>
</template>

<style scoped>
.hbcanvas-zoom-controls {
  position: absolute;
  bottom: 20px;
  left: 20px;
  z-index: var(--mc-z-canvas-tool);
  display: flex;
  align-items: center;
  gap: 4px;
  /* 高度与底部中间导航栏（HbCanvasCoreToolbar：6px 内边距 + 34px 按钮）保持一致 */
  padding: 6px 8px;
  box-sizing: border-box;
  border-radius: var(--mc-radius-large, 12px);
  background-color: var(--mc-bg-primary);
  border: 1px solid var(--mc-border-color);
  box-shadow: 0 2px 8px var(--mc-shadow-color);
}

.zoom-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  /* 与工具栏按钮同高（34px），保证两侧导航条高度一致 */
  height: 34px;
  min-width: 34px;
  box-sizing: border-box;
  padding: 6px;
  border-radius: var(--mc-radius-base, 6px);
  color: var(--mc-text-secondary);
  cursor: pointer;

  &:hover {
    color: var(--mc-accent);
  }

  &.active {
    color: var(--mc-accent);
  }

  &.disabled {
    opacity: 0.45;
    cursor: default;

    &:hover {
      color: var(--mc-text-secondary);
    }
  }
}

/* 手型移动工具图标（内联 SVG，跟随按钮文字颜色） */
.pan-tool-icon {
  width: 14px;
  height: 14px;
  fill: currentColor;
  display: block;
}

.zoom-divider {
  margin: 0 6px;
  border-color: var(--mc-border-color);
}

.zoom-value {
  font-size: 12px;
  color: var(--mc-text-secondary);
  cursor: pointer;
  min-width: 42px;
  text-align: center;
}

/* 收起态：仅剩展开按钮（34px 圆角方块） */
.hbcanvas-zoom-controls.collapsed {
  padding: 6px;
}

.collapse-btn {
  color: var(--mc-text-secondary);

  &:hover {
    color: var(--mc-accent);
  }
}
</style>
