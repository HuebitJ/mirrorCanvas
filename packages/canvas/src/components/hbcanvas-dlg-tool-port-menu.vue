<script setup lang="ts">
/**
 * 半圆弧形快捷菜单（Maya 风味径向菜单）。
 *
 * 当鼠标悬停命中节点的左右连接端子时，在端子外侧以半圆弧方式展开一组
 * "添加节点"按钮；点击某按钮即创建对应节点并自动与源端子连线。
 * 离开端子/画布时自动隐藏。
 *
 * 定位：以端子锚点（屏幕坐标 x/y）为中心，按 side 决定半圆开口方向
 * （left → 向左展开，right → 向右展开），按钮沿弧线等角分布。
 */
import { computed } from 'vue'
import { EditPen, Picture, Headset, VideoPlay } from '@element-plus/icons-vue'
import type { Component } from 'vue'
import type { NodeKind } from '../core/hbcanvas-types'

export interface PortMenuInfo {
  nodeId: string
  side: 'left' | 'right'
  worldX: number
  worldY: number
  clientX: number
  clientY: number
  /** 脚本节点行端子时为行 id（普通端子为空） */
  rowId?: string
}

const props = withDefaults(
  defineProps<{
    /** 端子锚点信息；null 时隐藏菜单 */
    info: PortMenuInfo | null
    /** 半圆半径（px，按钮中心到端点锚点距离） */
    radius?: number
    /** 是否显示半圆形背景面板（默认隐藏，仅显示按钮弧） */
    showArc?: boolean
  }>(),
  { radius: 72, showArc: false }
)

const emit = defineEmits<{
  /** 点击某类型按钮：host 负责创建节点并连线 */
  select: [kind: NodeKind]
  close: []
}>()

/** 菜单项：图 + 节点类型 与节点新增菜单保持一致 */
const items: { kind: NodeKind; icon: Component; label: string }[] = [
  { kind: 'text', icon: EditPen, label: '文字' },
  { kind: 'image', icon: Picture, label: '图片' },
  { kind: 'audio', icon: Headset, label: '音频' },
  { kind: 'video', icon: VideoPlay, label: '视频' }
]

/** 每个按钮的弧线分布角（屏幕坐标角度：0°=向右，90°=向下，y 轴向下为正） */
function arcAngles(side: 'left' | 'right'): number[] {
  const n = items.length
  // right：半圆向右开口，从上(-75°)到下(75°)；left：半圆向左开口，从下(90°)到上(270°)
  const from = side === 'right' ? -75 : 90
  const to = side === 'right' ? 75 : 270
  const angles: number[] = []
  for (let i = 0; i < n; i++) {
    if (n === 1) {
      angles.push((from + to) / 2)
    } else {
      angles.push(from + ((to - from) * i) / (n - 1))
    }
  }
  return angles
}

/** 当前菜单数据（非空即显示）；模板内用 v-if="menu" 完成类型收窄 */
const menu = computed(() => props.info)

/** 按钮半径（与 .hb-port-menu__btn 尺寸一致）：顶/底按钮 x≈端口，需整体外推按钮半径避免压到节点 */
const BTN_RADIUS = 20

/** 菜单按钮绝对坐标（相对容器中心，容器固定定位在锚点） */
const buttons = computed(() => {
  const side = props.info?.side ?? 'right'
  const angles = arcAngles(side)
  const R = props.radius
  // 按开口方向整体外推按钮半径（left 向左推、right 向右推），让按钮弧贴住节点外侧
  const shift = side === 'left' ? -BTN_RADIUS : BTN_RADIUS
  return items.map((item, idx) => {
    const rad = (angles[idx] * Math.PI) / 180
    const x = R * Math.cos(rad) + shift
    const y = R * Math.sin(rad)
    return { ...item, x, y }
  })
})

function onSelect(kind: NodeKind) {
  emit('select', kind)
  emit('close')
}
</script>

<template>
  <transition name="port-menu-fade">
    <div
      v-if="menu"
      class="hb-port-menu"
      :class="menu.side === 'left' ? 'is-left' : 'is-right'"
      :style="{ left: menu.clientX + 'px', top: menu.clientY + 'px' }"
    >
      <!-- 半圆背景弧（默认隐藏，仅按钮足够） -->
      <div v-if="showArc"
        class="hb-port-menu__arc"
        :class="menu.side === 'left' ? 'is-left' : 'is-right'"
        :style="{
          left: -props.radius + 'px',
          top: -props.radius + 'px',
          width: props.radius * 2 + 'px',
          height: props.radius * 2 + 'px'
        }"
      ></div>
      <button
        v-for="(btn, i) in buttons"
        :key="btn.kind"
        class="hb-port-menu__btn"
        :style="{ transform: `translate(${btn.x}px, ${btn.y}px)` }"
        :title="btn.label"
        @click.stop="onSelect(btn.kind)"
        @pointerdown.stop
      >
        <component :is="btn.icon" class="hb-port-menu__icon" />
        <span class="hb-port-menu__label">{{ btn.label }}</span>
      </button>
    </div>
  </transition>
</template>

<style scoped>
/* 端子弧形菜单属「就地快捷浮层」：层级见 hbcanvas-z-index.ts（--mc-z-port-menu），
   高于画布内嵌控件/性能面板，但低于节点输入面板、右键菜单、标题编辑、工作台等
   用户主动打开的界面，避免悬停触发的被动菜单盖到主动界面之上。 */
.hb-port-menu {
  position: fixed;
  z-index: var(--mc-z-port-menu);
  pointer-events: none;
  /* 容器原点即端子锚点；子元素 clamp 平移 */
  transform: translate(-50%, -50%);
}

.hb-port-menu__arc {
  position: absolute;
  pointer-events: none;
  border-radius: 50%;
  background: var(--mc-card-bg, #2a2a2e);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  opacity: 0.95;
}
/* 左开口：保留左半圆（中心在右边缘）；右开口：保留右半圆（中心在左边缘） */
.hb-port-menu__arc.is-left {
  clip-path: polygon(0 0, 50% 0, 50% 100%, 0 100%);
}
.hb-port-menu__arc.is-right {
  clip-path: polygon(50% 0, 100% 0, 100% 100%, 50% 100%);
}

.hb-port-menu__btn {
  position: absolute;
  left: -20px;
  top: -20px;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 1px solid var(--mc-border-color, #444444);
  background: var(--mc-card-bg, #2a2a2e);
  color: var(--mc-text-primary, #e5e7eb);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  pointer-events: auto;
  transition: background 0.15s, transform 0.15s, scale 0.15s;
  z-index: 2;
}
.hb-port-menu__btn:hover {
  background: var(--mc-accent, #34d399);
  color: #fff;
  border-color: var(--mc-accent, #34d399);
  z-index: 3;
}
.hb-port-menu__icon {
  width: 18px;
  height: 18px;
}
.hb-port-menu__label {
  position: absolute;
  top: 42px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  color: var(--mc-text-tertiary, #9ca3af);
  pointer-events: none;
}

.port-menu-fade-enter-active,
.port-menu-fade-leave-active {
  transition: opacity 0.12s;
}
.port-menu-fade-enter-from,
.port-menu-fade-leave-to {
  opacity: 0;
}
</style>