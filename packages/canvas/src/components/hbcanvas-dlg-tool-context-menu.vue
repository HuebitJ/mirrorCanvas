<script setup lang="ts">
import { ref, watch, nextTick } from 'vue'
import type { Component } from 'vue'
import {
  ArrowRight,
  EditPen,
  Picture,
  Headset,
  VideoPlay,
  Files,
  Select,
  Aim,
  Operation,
  DArrowLeft,
  DCaret,
  DArrowRight,
  TopLeft,
  BottomLeft,
  Unlock,
  Delete,
  Edit,
  CopyDocument,
  DocumentCopy,
  ChatLineRound,
  CaretRight,
  MagicStick,
  Film,
  Notebook,
  VideoCamera,
  RefreshLeft,
  User,
  Avatar,
  Place,
  Box
} from '@element-plus/icons-vue'

/**
 * 字符串图标名 → 组件 映射表。
 * 菜单 items 以字符串声明 icon，这里在包内建立映射，不依赖宿主全局注册，
 * 避免第三方项目只注册少量图标时菜单图标大面积空白。
 */
const iconMap: Record<string, Component> = {
  ArrowRight,
  EditPen,
  Picture,
  Headset,
  VideoPlay,
  Files,
  Select,
  Aim,
  Operation,
  DArrowLeft,
  DCaret,
  DArrowRight,
  TopLeft,
  BottomLeft,
  Unlock,
  Delete,
  Edit,
  CopyDocument,
  DocumentCopy,
  ChatLineRound,
  CaretRight,
  MagicStick,
  Film,
  Notebook,
  VideoCamera,
  RefreshLeft,
  User,
  Avatar,
  Place,
  Box
}

export interface ContextMenuItem {
  label: string
  icon?: string
  divided?: boolean
  disabled?: boolean
  /** 徽章文本（如 Beta/New），绘制在 label 右侧 */
  badge?: string
  /** 普通项的点击回调；有 children 时该项作为子菜单标题，不触发 action */
  action?: () => void
  /** 子菜单项（存在时该项作为可展开的子菜单入口） */
  children?: ContextMenuItem[]
}

const props = defineProps<{
  modelValue: boolean
  x: number
  y: number
  items: ContextMenuItem[]
}>()

const emit = defineEmits<{
  'update:modelValue': [boolean]
  'backdrop-click': []
}>()

const menuRef = ref<HTMLElement | null>(null)
/** 当前展开的子菜单索引（hover 时设置） */
const openSubIndex = ref<number | null>(null)

function close() {
  emit('update:modelValue', false)
}

function handleItemClick(item: ContextMenuItem) {
  if (item.disabled) return
  // 有子菜单的项不直接触发 action，仅作为分组标题
  if (item.children && item.children.length > 0) return
  if (!item.action) return
  close()
  nextTick(() => item.action!())
}

function onBackdropClick() {
  emit('backdrop-click')
  close()
}

function onItemEnter(index: number, item: ContextMenuItem) {
  // 禁用项不展开子菜单
  if (item.disabled) {
    openSubIndex.value = null
    return
  }
  if (item.children && item.children.length > 0) {
    openSubIndex.value = index
  } else {
    openSubIndex.value = null
  }
}

function onMenuLeave() {
  openSubIndex.value = null
}

watch(
  () => props.modelValue,
  visible => {
    if (visible) {
      openSubIndex.value = null
      nextTick(() => {
        const el = menuRef.value
        if (!el) return
        const rect = el.getBoundingClientRect()
        const winW = window.innerWidth
        const winH = window.innerHeight
        let left = props.x
        let top = props.y
        if (left + rect.width > winW) left = winW - rect.width - 8
        if (top + rect.height > winH) top = winH - rect.height - 8
        if (left < 8) left = 8
        if (top < 8) top = 8
        el.style.left = `${left}px`
        el.style.top = `${top}px`
      })
    }
  }
)
</script>

<template>
  <Teleport to="body">
    <div v-if="modelValue" class="context-menu-backdrop" @click="onBackdropClick" @contextmenu.prevent>
      <div ref="menuRef" class="context-menu" @click.stop @mouseleave="onMenuLeave">
        <div
          v-for="(item, index) in items"
          :key="index"
          class="context-menu-item"
          :class="{
            divided: item.divided,
            disabled: item.disabled,
            'has-sub': item.children && item.children.length > 0,
            'sub-open': openSubIndex === index
          }"
          @click="handleItemClick(item)"
          @mouseenter="onItemEnter(index, item)"
        >
          <el-icon v-if="item.icon && iconMap[item.icon]" size="14">
            <component :is="iconMap[item.icon]" />
          </el-icon>
          <span class="label">{{ item.label }}</span>
          <span v-if="item.badge" class="badge">{{ item.badge }}</span>
          <el-icon v-if="item.children && item.children.length > 0" class="sub-arrow" size="12">
            <ArrowRight />
          </el-icon>

          <!-- 子菜单 -->
          <div
            v-if="item.children && item.children.length > 0 && openSubIndex === index"
            class="context-submenu"
            @click.stop
          >
            <div
              v-for="(child, ci) in item.children"
              :key="ci"
              class="context-menu-item"
              :class="{ disabled: child.disabled }"
              @click="handleItemClick(child)"
            >
              <el-icon v-if="child.icon && iconMap[child.icon]" size="14">
                <component :is="iconMap[child.icon]" />
              </el-icon>
              <span class="label">{{ child.label }}</span>
              <span v-if="child.badge" class="badge">{{ child.badge }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped lang="scss">
.context-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--mc-z-context-menu);
}

.context-menu {
  position: fixed;
  min-width: 160px;
  padding: 6px 0;
  background-color: var(--mc-bg-primary);
  border: 1px solid var(--mc-border-color);
  border-radius: var(--mc-radius-base, 8px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
  color: var(--mc-text-primary);
  font-size: 13px;
}

.context-menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  cursor: pointer;
  transition: background-color 0.15s ease;
  position: relative;

  &:hover:not(.disabled) {
    background-color: var(--mc-bg-secondary);
  }

  &.disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  &.divided {
    border-top: 1px solid var(--mc-border-color);
    margin-top: 6px;
    padding-top: 8px;
  }

  .label {
    flex: 1;
  }

  .badge {
    flex: none;
    margin-left: 8px;
    padding: 1px 6px;
    font-size: 10px;
    line-height: 1.4;
    border-radius: 999px;
    color: #fff;
    background: linear-gradient(135deg, #ff7a45, #ff4d4f);
  }

  .sub-arrow {
    margin-left: 4px;
    opacity: 0.6;
  }
}

/* 子菜单：右侧展开 */
.context-submenu {
  position: absolute;
  left: 100%;
  top: -6px;
  min-width: 150px;
  padding: 6px 0;
  margin-left: 2px;
  background-color: var(--mc-bg-primary);
  border: 1px solid var(--mc-border-color);
  border-radius: var(--mc-radius-base, 8px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
}
</style>
