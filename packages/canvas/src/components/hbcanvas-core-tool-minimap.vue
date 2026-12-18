<script setup lang="ts">
/**
 * HbCanvasCoreMinimap —— 画布总览缩略图（预览画布）
 * 展示全部节点与连线的分布，点击可把画布视口居中到对应位置。
 * 自动订阅画布变更实时刷新；由宿主通过 :visible 控制显示/隐藏。
 */
import { ref, watch, onUnmounted } from 'vue'
import type { CanvasManager } from '../core/hbcanvas-manager'
import type { CanvasNodeData } from '../core/hbcanvas-types'

const props = withDefaults(
  defineProps<{
    /** 画布管理器 */
    manager?: CanvasManager | null
    /** 显示/隐藏（隐藏时停止重绘） */
    visible?: boolean
    /** 缩略图宽度（默认与左下角缩放控件一致） */
    width?: number
    /** 缩略图高度 */
    height?: number
  }>(),
  { manager: null, visible: true, width: 209, height: 150 }
)

const PAD = 60

const canvasRef = ref<HTMLCanvasElement | null>(null)
let unsubscribe: (() => void) | null = null

/**
 * 缩略图配色跟随画布主题：
 *  - 背景用画布底色、节点块与连线用次级文字色（深浅主题下均有足够对比度）；
 *  - 当前视口指示框用主题色（accent）描边，便于点击定位后确认视口落点。
 */
function getMinimapColors() {
  const c = props.manager?.getThemeColors()
  return {
    bg: c?.bg || 'rgba(24, 28, 36, 0.85)',
    block: c?.textSecondary || '#9ca3af',
    line: c?.textSecondary || '#9ca3af',
    viewport: c?.accent || '#5b8ff9'
  }
}

/** 计算所有节点包围盒（绘制与点击共用） */
function getNodeBounds(state: { nodes: CanvasNodeData[] }) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const n of state.nodes) {
    minX = Math.min(minX, n.x)
    minY = Math.min(minY, n.y)
    maxX = Math.max(maxX, n.x + n.width)
    maxY = Math.max(maxY, n.y + n.height)
  }
  return { minX, minY, maxX, maxY }
}

/** 世界坐标 -> 缩略图画布坐标的变换参数 */
function getTransform(state: { nodes: CanvasNodeData[] }) {
  const b = getNodeBounds(state)
  const bw = Math.max(b.maxX - b.minX + PAD * 2, 1)
  const bh = Math.max(b.maxY - b.minY + PAD * 2, 1)
  const scale = Math.min(props.width / bw, props.height / bh)
  const ox = (props.width - bw * scale) / 2 - (b.minX - PAD) * scale
  const oy = (props.height - bh * scale) / 2 - (b.minY - PAD) * scale
  return { scale, ox, oy }
}

/** 绘制缩略图：全部节点与连线分布 */
function draw() {
  if (!props.visible) return
  const canvas = canvasRef.value
  const manager = props.manager
  if (!canvas || !manager) return
  const state = manager.getState()
  const DPR = window.devicePixelRatio || 1
  canvas.width = props.width * DPR
  canvas.height = props.height * DPR
  canvas.style.width = props.width + 'px'
  canvas.style.height = props.height + 'px'
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const colors = getMinimapColors()
  ctx.scale(DPR, DPR)
  ctx.clearRect(0, 0, props.width, props.height)
  ctx.fillStyle = colors.bg
  ctx.fillRect(0, 0, props.width, props.height)

  if (state.nodes.length === 0) return
  const { scale, ox, oy } = getTransform(state)
  const tx = (x: number) => ox + x * scale
  const ty = (y: number) => oy + y * scale

  // 连线
  ctx.globalAlpha = 0.5
  ctx.strokeStyle = colors.line
  ctx.lineWidth = 1
  for (const e of state.edges) {
    const a = state.nodes.find(n => n.id === e.fromId)
    const b = state.nodes.find(n => n.id === e.toId)
    if (!a || !b) continue
    ctx.beginPath()
    ctx.moveTo(tx(a.x + a.width / 2), ty(a.y + a.height / 2))
    ctx.lineTo(tx(b.x + b.width / 2), ty(b.y + b.height / 2))
    ctx.stroke()
  }
  ctx.globalAlpha = 1

  // 节点（最小 3px 保证可见）
  ctx.fillStyle = colors.block
  for (const n of state.nodes) {
    ctx.fillRect(tx(n.x), ty(n.y), Math.max(n.width * scale, 3), Math.max(n.height * scale, 3))
  }

  // 当前视口指示框：世界可视区 = (0 - leafer 偏移) / scale 到 (容器尺寸 - 偏移) / scale
  const vp = manager.getViewport()
  const size = manager.getContainerSize()
  if (vp.scale > 0 && size && size.width > 0 && size.height > 0) {
    const vx1 = -vp.x / vp.scale
    const vy1 = -vp.y / vp.scale
    const vx2 = (size.width - vp.x) / vp.scale
    const vy2 = (size.height - vp.y) / vp.scale
    ctx.strokeStyle = colors.viewport
    ctx.lineWidth = 1
    ctx.strokeRect(tx(vx1), ty(vy1), (vx2 - vx1) * scale, (vy2 - vy1) * scale)
  }
}

/** 点击缩略图：将画布视口居中到对应世界坐标 */
function handleClick(e: MouseEvent) {
  const manager = props.manager
  if (!manager) return
  const state = manager.getState()
  if (state.nodes.length === 0) return
  const rect = (e.target as HTMLCanvasElement).getBoundingClientRect()
  const px = e.clientX - rect.left
  const py = e.clientY - rect.top
  const { scale, ox, oy } = getTransform(state)
  manager.centerOn((px - ox) / scale, (py - oy) / scale)
}

// 画布管理器就绪后订阅变更实时刷新
watch(
  () => props.manager,
  mgr => {
    unsubscribe?.()
    unsubscribe = null
    if (mgr) {
      unsubscribe = mgr.onChange(() => draw())
      draw()
    }
  },
  { immediate: true }
)

// 显隐变化时控制绘制
watch(
  () => props.visible,
  () => draw()
)

onUnmounted(() => {
  unsubscribe?.()
  unsubscribe = null
})
</script>

<template>
  <div v-show="visible" class="hbcanvas-minimap" :style="{ width: width + 'px' }">
    <canvas
      ref="canvasRef"
      class="minimap-canvas"
      :style="{ height: height + 'px' }"
      title="点击定位到对应位置"
      @click="handleClick"
    ></canvas>
  </div>
</template>

<style scoped>
.hbcanvas-minimap {
  position: absolute;
  left: 20px;
  bottom: 68px;
  z-index: var(--mc-z-canvas-tool);
  box-sizing: border-box;
  border-radius: var(--mc-radius-large, 12px);
  background-color: var(--mc-bg-primary);
  border: 1px solid var(--mc-border-color);
  box-shadow: 0 2px 8px var(--mc-shadow-color);
  overflow: hidden;
}

.minimap-canvas {
  display: block;
  width: 100%;
  cursor: pointer;
}
</style>
