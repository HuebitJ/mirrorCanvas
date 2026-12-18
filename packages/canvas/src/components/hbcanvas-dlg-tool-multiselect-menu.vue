<script setup lang="ts">
import { ref } from 'vue'
import type { Component } from 'vue'
import {
  Operation,
  Files,
  ArrowRight,
  DArrowLeft,
  DCaret,
  DArrowRight,
  TopLeft,
  BottomLeft,
  ChatLineRound
} from '@element-plus/icons-vue'

/**
 * 多选节点快捷菜单：多选了 >=2 个节点时，在选择框顶部弹出，
 * 提供「对齐」（下拉子菜单）与「成组」两个快捷操作，功能与右键菜单一致。
 * 定位：props.x/y 为选择框顶部中心（客户端坐标），工具栏居中于此锚点，
 * 「对齐」下拉在工具栏下方展开。
 */

interface AlignOption {
  label: string
  icon: Component
  mode: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'
  disabled?: boolean
}

const alignOptions: AlignOption[] = [
  { label: '左对齐', icon: DArrowLeft, mode: 'left' },
  { label: '水平居中', icon: DCaret, mode: 'hcenter' },
  { label: '右对齐', icon: DArrowRight, mode: 'right' },
  { label: '顶部对齐', icon: TopLeft, mode: 'top' },
  { label: '垂直居中', icon: Operation, mode: 'vcenter' },
  { label: '底部对齐', icon: BottomLeft, mode: 'bottom' }
]

const props = withDefaults(
  defineProps<{
    x: number
    y: number
    /** 是否禁用成组（如仅剩 1 个可成组节点） */
    groupDisabled?: boolean
    /** 是否禁用对齐 */
    alignDisabled?: boolean
    /** 是否展示「添加到对话」（默认关闭，由宿主按配置开启） */
    showAddToConversation?: boolean
  }>(),
  { groupDisabled: false, alignDisabled: false, showAddToConversation: false }
)

const emit = defineEmits<{
  'align-select': [mode: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom']
  group: []
  'add-to-conversation': []
}>()

/** 对齐下拉是否展开 */
const alignOpen = ref(false)

function toggleAlign() {
  if (props.alignDisabled) return
  alignOpen.value = !alignOpen.value
}

function pickAlign(opt: AlignOption) {
  alignOpen.value = false
  emit('align-select', opt.mode)
}

function group() {
  if (props.groupDisabled) return
  emit('group')
}
</script>

<template>
  <div
    class="hb-multiselect-menu"
    :style="{ left: x + 'px', top: y + 'px' }"
    @mouseleave="alignOpen = false"
    @pointerdown.stop
    @pointerup.stop
    @click.stop
    @contextmenu.stop
  >
    <!-- 对齐按钮 -->
    <button
      class="mc-ms-action"
      :class="{ disabled: alignDisabled, active: alignOpen && !alignDisabled }"
      @click="toggleAlign"
    >
      <el-icon size="14"><Operation /></el-icon>
      <span>对齐</span>
      <el-icon size="10" class="arrow"><ArrowRight /></el-icon>
    </button>

    <!-- 分隔 -->
    <span class="mc-ms-sep"></span>

    <!-- 添加到对话（默认关闭，由宿主按配置开启） -->
    <template v-if="showAddToConversation">
      <button class="mc-ms-action" @click="emit('add-to-conversation')">
        <el-icon size="14"><ChatLineRound /></el-icon>
        <span>添加到对话</span>
      </button>
      <span class="mc-ms-sep"></span>
    </template>

    <!-- 成组按钮 -->
    <button class="mc-ms-action" :class="{ disabled: groupDisabled }" @click="group">
      <el-icon size="14"><Files /></el-icon>
      <span>成组</span>
    </button>

    <!-- 对齐下拉 -->
    <Transition name="mc-ms-drop">
      <div v-if="alignOpen && !alignDisabled" class="mc-ms-dropdown">
        <button
          v-for="opt in alignOptions"
          :key="opt.mode"
          class="mc-ms-drop-item"
          @click="pickAlign(opt)"
        >
          <el-icon size="14"><component :is="opt.icon" /></el-icon>
          <span class="label">{{ opt.label }}</span>
        </button>
      </div>
    </Transition>
  </div>
</template>

<style scoped lang="scss">
.hb-multiselect-menu {
  position: fixed;
  transform: translate(-50%, -100%);
  margin-top: -26px; /* 在选择框顶部上方明显抬升，避开选区描边 */
  z-index: var(--mc-z-multiselect);
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  background: var(--mc-card-bg, #2a2a2e);
  border: 1px solid var(--mc-border, #444444);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  color: var(--mc-text, #e5e7eb);
  font-size: 13px;
}

.mc-ms-action {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  /* 与节点快捷菜单（端子弧形菜单）按钮高度一致 */
  height: 40px;
  padding: 0 12px;
  border: none;
  background: transparent;
  border-radius: 6px;
  color: var(--mc-text, #e5e7eb);
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s;

  &:hover:not(.disabled) {
    background: var(--mc-accent, #34d399);
    color: #fff;
  }

  &.disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .arrow {
    transition: transform 0.15s ease;
    opacity: 0.7;
  }
}

.mc-ms-action.active .arrow {
  transform: rotate(90deg);
}

.mc-ms-sep {
  width: 1px;
  height: 20px;
  margin: 0 4px;
  background-color: var(--mc-border, #444444);
}

.mc-ms-dropdown {
  position: absolute;
  top: 100%;
  left: 50%;
  transform: translateX(-50%);
  min-width: 130px;
  /* 顶部 8px 内边距作为悬停桥：元素从工具栏底部无缝衔接，
     鼠标从按钮移向下拉项全程不离开根容器，不触发 mouseleave 收起 */
  padding: 8px 0 6px;
  background: var(--mc-card-bg, #2a2a2e);
  border: 1px solid var(--mc-border, #444444);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
}

.mc-ms-drop-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 14px;
  border: none;
  background: transparent;
  color: var(--mc-text, #e5e7eb);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s;

  &:hover {
    background: var(--mc-accent, #34d399);
    color: #fff;
  }

  .label {
    flex: 1;
  }
}

.mc-ms-drop-enter-active,
.mc-ms-drop-leave-active {
  transition: opacity 0.12s ease;
}
.mc-ms-drop-enter-from,
.mc-ms-drop-leave-to {
  opacity: 0;
}
</style>