<script setup lang="ts">
/**
 * HbCanvasCoreToolbar —— 画布底部工作台（浮层）
 * 内置：选择占位 + 添加节点（文字/图片/视频/音频）+ 已启用的扩展节点（开始/Skill）。
 * 插槽 #tools：宿主可在分隔线后追加自定义工具按钮（如打开模版/画图面板等）。
 * 依赖宿主 CSS 变量 --mc-* 渲染配色（浅色/深色自动适配）。
 */
import { computed } from 'vue'
import {
  Pointer,
  EditPen,
  Picture,
  VideoPlay,
  Headset,
  CaretRight,
  MagicStick,
  Film,
  Grid,
  Avatar,
  Place,
  Box,
  Coordinate
} from '@element-plus/icons-vue'
import type { CanvasManager } from '../core/hbcanvas-manager'
import type { NodeKind } from '../core/hbcanvas-types'
import { listEnabledExtensions, getExtensionConfig } from '../core/hbcanvas-extension-config'
import { isAssetKind } from '../core/hbcanvas-node-definitions'
import { t, type I18nKey } from '../core/hbcanvas-i18n'

const props = defineProps<{
  /** 画布管理器；未就绪时按钮置灰 */
  manager?: CanvasManager | null
}>()

const enabled = computed(() => !!props.manager)

/** 扩展节点图标名 → Element Plus 图标组件 */
const EXT_ICONS: Record<string, unknown> = {
  CaretRight,
  MagicStick,
  Film,
  VideoPlay,
  Avatar,
  Place,
  Box,
  Coordinate
}

/** 新节点初始位置：按现有节点数步进偏移，避免重叠 */
function nextNodePos() {
  const count = props.manager?.getState().nodes.length || 0
  return { x: 120 + count * 30, y: 160 + count * 30 }
}

/** 通用节点添加 */
function addNode(kind: NodeKind) {
  if (!props.manager) return
  // 开始节点：一个画布只能有一个，已存在时提示并跳过
  if (kind === 'start' && props.manager.hasStartNode()) {
    console.warn('[canvas] 一个画布只能有一个开始节点，已跳过添加')
    return
  }
  const node = props.manager.createNode(kind, nextNodePos())
  props.manager.addNode(node)
}

const nodeTools = computed(() => {
  const TITLE_KEYS: Record<string, I18nKey> = {
    text: 'toolbar.text',
    image: 'toolbar.image',
    video: 'toolbar.video',
    audio: 'toolbar.audio',
    script: 'toolbar.script'
  }
  const base: { kind: NodeKind; title: string; icon: unknown }[] = [
    { kind: 'text', title: t(TITLE_KEYS.text), icon: EditPen },
    { kind: 'image', title: t(TITLE_KEYS.image), icon: Picture },
    { kind: 'video', title: t(TITLE_KEYS.video), icon: VideoPlay },
    { kind: 'audio', title: t(TITLE_KEYS.audio), icon: Headset },
    { kind: 'script', title: t(TITLE_KEYS.script), icon: Grid }
  ]
  // 追加已启用的扩展节点（开始 / Skill / 故事板 等），图标按扩展配置解析；
  // 资产节点（角色/场景/道具）不在底部工具栏展示，通过空白右键/双击创建菜单添加
  for (const kind of listEnabledExtensions()) {
    if (isAssetKind(kind)) continue
    const cfg = getExtensionConfig(kind)
    base.push({
      kind,
      title: cfg?.name ?? kind,
      icon: EXT_ICONS[cfg?.icon ?? ''] ?? Pointer
    })
  }
  return base
})
</script>

<template>
  <div class="hbcanvas-toolbar">
    <!-- 选择工具（占位，保持与主应用一致） -->
    <div class="tool-btn active"><el-icon :size="17"><Pointer /></el-icon></div>
    <el-divider direction="vertical" class="toolbar-divider" />

    <!-- 添加节点 -->
    <div
      v-for="tool in nodeTools"
      :key="tool.kind"
      class="tool-btn"
      :class="{ disabled: !enabled }"
      :title="tool.title"
      @click="addNode(tool.kind)"
    >
      <el-icon :size="17"><component :is="tool.icon" /></el-icon>
    </div>

    <!-- 宿主自定义工具区 -->
    <template v-if="$slots.tools">
      <el-divider direction="vertical" class="toolbar-divider" />
      <slot name="tools" />
    </template>
  </div>
</template>

<style scoped>
.hbcanvas-toolbar {
  position: absolute;
  bottom: 20px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--mc-z-canvas-tool);
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  border-radius: var(--mc-radius-large, 12px);
  background-color: var(--mc-bg-primary);
  border: 1px solid var(--mc-border-color);
  box-shadow: 0 8px 24px var(--mc-shadow-color);
  box-sizing: border-box;
}

.tool-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: var(--mc-radius-base, 6px);
  color: var(--mc-text-secondary);
  cursor: pointer;
  transition: all 0.2s ease;

  &:hover {
    color: var(--mc-text-primary);
    background-color: var(--mc-bg-hover);
  }

  &.active {
    color: var(--mc-accent);
    background-color: var(--mc-accent-light);
  }

  &.disabled {
    opacity: 0.45;
    cursor: default;

    &:hover {
      color: var(--mc-text-secondary);
      background-color: transparent;
    }
  }
}

.toolbar-divider {
  margin: 0 6px;
  border-color: var(--mc-border-color);
}
</style>
