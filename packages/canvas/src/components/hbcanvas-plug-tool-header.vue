<script setup lang="ts">
/**
 * 全屏工具面板统一顶栏（画板 / 剪辑 / 3D 导演台共用）
 * 布局约定（三套面板保持一致）：
 *  - 左侧固定：「返回画布」按钮 → 分隔线 → 标题（可选 left 插槽放撤销等工具）
 *  - 中间可选 center 插槽放分段控件
 *  - 右侧固定：actions 插槽（次级操作）→ 主操作 / 确认按钮（始终最右）
 */
import { ArrowLeft, Loading } from '@element-plus/icons-vue'

withDefaults(
  defineProps<{
    /** 面板标题 */
    title: string
    /** 返回按钮文案 */
    backText?: string
    /** 主操作（确认）按钮文案 */
    confirmText: string
    /** 主操作按钮禁用 */
    confirmDisabled?: boolean
    /** 主操作按钮加载中（自动禁用并显示 loading） */
    confirmLoading?: boolean
  }>(),
  { backText: '返回画布', confirmDisabled: false, confirmLoading: false }
)

const emit = defineEmits<{ back: []; confirm: [] }>()
</script>

<template>
  <header class="tool-panel-header">
    <div class="tph-left">
      <button class="tph-back" type="button" @click="emit('back')">
        <el-icon><ArrowLeft /></el-icon>
        <span>{{ backText }}</span>
      </button>
      <span class="tph-divider" />
      <span class="tph-title">{{ title }}</span>
      <slot name="left" />
    </div>

    <div class="tph-center">
      <slot name="center" />
    </div>

    <div class="tph-right">
      <slot name="actions" />
      <button
        class="tph-confirm"
        type="button"
        :disabled="confirmDisabled || confirmLoading"
        @click="emit('confirm')"
      >
        <el-icon v-if="confirmLoading" class="tph-spin"><Loading /></el-icon>
        <span>{{ confirmText }}</span>
      </button>
    </div>
  </header>
</template>

<style scoped lang="scss">
.tool-panel-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  height: 48px;
  padding: 0 16px;
  box-sizing: border-box;
  background: var(--mc-bg-primary);
  border-bottom: 1px solid var(--mc-border-color);
}

.tph-left,
.tph-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.tph-center {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
}

.tph-right {
  margin-left: auto;
}

.tph-divider {
  width: 1px;
  height: 18px;
  background: var(--mc-border-color);
}

.tph-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--mc-text-primary);
  white-space: nowrap;
}

/* 返回（幽灵按钮） */
.tph-back {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 8px;
  border: none;
  background: transparent;
  border-radius: var(--mc-radius-base, 6px);
  color: var(--mc-text-secondary);
  font-size: 13px;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;

  &:hover {
    background: var(--mc-bg-hover);
    color: var(--mc-text-primary);
  }
}

/* 主操作 / 确认按钮：三套面板统一放在最右侧 */
.tph-confirm {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 14px;
  border: none;
  border-radius: var(--mc-radius-base, 6px);
  background: var(--mc-accent);
  color: #fff;
  font-size: 13px;
  cursor: pointer;
  transition: opacity 0.15s ease;

  &:hover {
    opacity: 0.9;
  }

  &:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
}

/* 插槽内的次级按钮复用顶栏样式：class="tph-ghost" */
:slotted(.tph-ghost) {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 8px;
  border: none;
  background: transparent;
  border-radius: var(--mc-radius-base, 6px);
  color: var(--mc-text-secondary);
  font-size: 13px;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

:slotted(.tph-ghost:hover) {
  background: var(--mc-bg-hover);
  color: var(--mc-text-primary);
}

:slotted(.tph-ghost:disabled) {
  opacity: 0.45;
  cursor: not-allowed;
  background: transparent;
}

.tph-spin {
  animation: tph-spin 0.9s linear infinite;
}

@keyframes tph-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
