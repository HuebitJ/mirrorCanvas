<script setup lang="ts">
/**
 * 3D 模型卡片视口（HTML 覆盖层）
 *
 * 由工具宿主在「悬停 3D 模型节点一段时间」后展示，覆盖在节点卡片上：
 *  - 拖拽：旋转模型；滚轮：缩放
 *  - 进入/离开通过事件通知宿主（用于延迟收起）
 *  - 收起前由宿主调用 capture() 截帧写回卡片封面
 *
 * 单实例设计：整个画布只保留一个 WebGL 上下文，切换节点时仅更换模型。
 * 显隐使用透明度 + 轻微缩放的过渡（不销毁 DOM），避免「硬切」造成的抖动感。
 */
import { ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { Model3dViewport } from '../core/hbcanvas-model3d'
const props = defineProps<{
  /** 目标卡片屏幕矩形（视口坐标） */
  rect: { x: number; y: number; width: number; height: number } | null
  /** 模型地址（glb/gltf） */
  url: string
  /** 是否显示（淡入/淡出） */
  visible: boolean
}>()

const emit = defineEmits<{
  /** 指针进入视口（宿主取消收起计时） */
  pointerEnter: [e: PointerEvent]
  /** 指针离开视口（宿主开始收起计时，携带离开坐标） */
  pointerLeave: [e: PointerEvent]
}>()

const hostRef = ref<HTMLDivElement | null>(null)
let viewport: Model3dViewport | null = null

/** 创建视口（首帧可见时） */
function ensureViewport(): void {
  if (viewport || !hostRef.value) return
  viewport = new Model3dViewport({
    container: hostRef.value,
    url: '',
    // 拖拽旋转 / 方向球 / 复位都会回报朝向，方向球指示点随之移动
    onOrientationChange: (azimuth, elevation) => syncKnob(azimuth, elevation)
  })
  viewport.setUrl(props.url)
  const r = props.rect
  if (r) viewport.resize(r.width, r.height)
  const o = viewport.getOrientation()
  syncKnob(o.azimuth, o.elevation)
}

/** 同步容器位置/尺寸 */
function syncRect(): void {
  const r = props.rect
  if (!r) return
  viewport?.resize(r.width, r.height)
}

watch(
  () => props.visible,
  async visible => {
    if (visible) {
      await nextTick()
      ensureViewport()
      syncRect()
      if (viewport) {
        const o = viewport.getOrientation()
        syncKnob(o.azimuth, o.elevation)
      }
      // 淡入过程中持续渲染，避免半透明层里是静止旧帧
      viewport?.start()
    } else {
      // 稍等淡出动画结束再停渲染，保证退场画面完整
      window.setTimeout(() => {
        if (!props.visible) viewport?.stop()
      }, 260)
    }
  },
  { immediate: true }
)

watch(
  () => props.url,
  url => {
    if (!url) return
    if (!viewport) ensureViewport()
    viewport?.setUrl(url)
  }
)

watch(
  () => props.rect,
  () => {
    if (!props.visible) return
    syncRect()
  },
  { deep: true }
)

onMounted(async () => {
  if (props.visible) {
    await nextTick()
    ensureViewport()
    syncRect()
    viewport?.start()
  }
})

onBeforeUnmount(() => {
  viewport?.dispose()
  viewport = null
})

/** 截帧当前画面（dataURL），供宿主写回卡片封面 */
function capture(): string {
  return viewport?.capture() ?? ''
}

/** 重置视角 */
function resetView(): void {
  viewport?.resetView()
}

defineExpose({ capture, resetView })

/* -------------------- 相机朝向虚拟方向球 -------------------- */

/** 仰角上限：与 Model3dViewport 内部一致，避免拖到极点 */
const MAX_ELEVATION = Math.PI / 2 - 0.06

const orbitRef = ref<HTMLDivElement | null>(null)
/** 方向球上的指示点偏移（px，相对圆心） */
const knob = ref({ x: 0, y: 0 })
let orbitDragging = false
/** 指示点半径留出量，保证滑到边缘时圆点仍完整落在球内 */
const ORBIT_KNOB_INSET = 9

/** 方向球的有效半径（拖动映射与指示点定位共用，避免「拖到头」和「点到头」位置不一致） */
function orbitRadius(el: HTMLElement): number {
  return Math.max(1, el.clientWidth / 2 - ORBIT_KNOB_INSET)
}

/** 由朝向反算指示点位置（方位角 → 水平，仰角 → 垂直） */
function syncKnob(azimuth: number, elevation: number): void {
  const el = orbitRef.value
  if (!el) return
  const r = orbitRadius(el)
  knob.value = {
    x: (azimuth / Math.PI) * r,
    y: -(elevation / MAX_ELEVATION) * r
  }
}

/** 把指针位置换算成朝向：绝对映射，指哪打哪，便于直接对准目标 */
function applyOrbitPointer(clientX: number, clientY: number): void {
  const el = orbitRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const r = orbitRadius(el)
  const dx = Math.max(-r, Math.min(r, clientX - (rect.left + rect.width / 2)))
  const dy = Math.max(-r, Math.min(r, clientY - (rect.top + rect.height / 2)))
  viewport?.setOrientation((dx / r) * Math.PI, -(dy / r) * MAX_ELEVATION)
}

function handleOrbitPointerDown(e: PointerEvent): void {
  orbitDragging = true
  ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  e.stopPropagation()
  e.preventDefault()
  applyOrbitPointer(e.clientX, e.clientY)
}

function handleOrbitPointerMove(e: PointerEvent): void {
  if (!orbitDragging) return
  e.stopPropagation()
  applyOrbitPointer(e.clientX, e.clientY)
}

function handleOrbitPointerUp(e: PointerEvent): void {
  if (!orbitDragging) return
  orbitDragging = false
  ;(e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId)
  e.stopPropagation()
}

const handleEnter = (e: PointerEvent) => emit('pointerEnter', e)
const handleLeave = (e: PointerEvent) => emit('pointerLeave', e)
</script>

<template>
  <div
    ref="hostRef"
    class="mc-model3d-viewport"
    :class="{ 'is-active': visible }"
    :style="
      rect
        ? {
            left: `${rect.x}px`,
            top: `${rect.y}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`
          }
        : { left: '-9999px', top: '-9999px', width: '1px', height: '1px' }
    "
    @pointerenter="handleEnter"
    @pointerleave="handleLeave"
    @pointerdown.stop
    @wheel.stop
  >
    <div class="mc-model3d-badge">
      <svg class="mc-model3d-badge-cube" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M12 3 21 7.5v9L12 21 3 16.5v-9L12 3Z"
          fill="none"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linejoin="round"
        />
        <path
          d="M3 7.5 12 12l9-4.5M12 12v9"
          fill="none"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linejoin="round"
        />
      </svg>
      <span class="mc-model3d-badge-label">3D 视角</span>
      <span class="mc-model3d-badge-ring" aria-hidden="true"></span>
    </div>
    <div class="mc-model3d-hint">拖动旋转 · 滚轮缩放 · 移出卡片回到封面</div>
    <div
      ref="orbitRef"
      class="mc-model3d-orbit"
      title="拖动对准视角，双击复位"
      @pointerdown="handleOrbitPointerDown"
      @pointermove="handleOrbitPointerMove"
      @pointerup="handleOrbitPointerUp"
      @pointercancel="handleOrbitPointerUp"
      @dblclick.stop="resetView"
    >
      <span class="mc-model3d-orbit-cross mc-model3d-orbit-cross-x"></span>
      <span class="mc-model3d-orbit-cross mc-model3d-orbit-cross-y"></span>
      <span
        class="mc-model3d-orbit-knob"
        :style="{ transform: `translate(${knob.x}px, ${knob.y}px)` }"
      ></span>
      <span class="mc-model3d-orbit-caption">视角</span>
    </div>
  </div>
</template>

<style scoped>
.mc-model3d-viewport {
  position: fixed;
  z-index: var(--mc-z-storyboard, 100);
  border-radius: 12px;
  overflow: hidden;
  /* 深色底避免半透明过渡时透出卡片文字导致「脏帧」观感 */
  background: radial-gradient(120% 120% at 50% 20%, #23262d 0%, #14161a 60%, #0d0f12 100%);
  box-shadow:
    0 10px 30px rgba(0, 0, 0, 0.5),
    inset 0 0 0 1px rgba(255, 255, 255, 0.06);
  cursor: grab;
  touch-action: none;
  /* 显隐过渡：淡入 + 轻微放大，退场反向，避免硬切抖动 */
  opacity: 0;
  transform: scale(0.985);
  pointer-events: none;
  will-change: opacity, transform;
  transition:
    opacity 0.22s ease,
    transform 0.22s cubic-bezier(0.22, 0.61, 0.36, 1);
}
.mc-model3d-viewport.is-active {
  opacity: 1;
  transform: scale(1);
  pointer-events: auto;
}
.mc-model3d-viewport:active {
  cursor: grabbing;
}
/* 模式角标：进入时图标旋转落位 + 描边光环扩散，退出时整体缩回，
   让「静态封面 ↔ 3D 视图」的切换有明确的动画信号 */
.mc-model3d-badge {
  position: absolute;
  top: 8px;
  left: 8px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px 3px 7px;
  border-radius: 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: rgba(255, 255, 255, 0.92);
  background: rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(6px);
  pointer-events: none;
  user-select: none;
  transform-origin: 0 50%;
  opacity: 0;
  transform: translateY(-3px) scale(0.9);
  transition:
    opacity 0.2s ease,
    transform 0.24s cubic-bezier(0.22, 0.61, 0.36, 1);
}
.mc-model3d-viewport.is-active .mc-model3d-badge {
  opacity: 1;
  transform: translateY(0) scale(1);
  transition-delay: 0.05s;
}
.mc-model3d-badge-cube {
  display: block;
  width: 13px;
  height: 13px;
  opacity: 0.4;
  transform: rotate(-75deg) scale(0.7);
  transition:
    transform 0.34s cubic-bezier(0.34, 1.56, 0.64, 1),
    opacity 0.24s ease;
}
.mc-model3d-viewport.is-active .mc-model3d-badge-cube {
  opacity: 1;
  transform: rotate(0deg) scale(1);
  transition-delay: 0.08s;
}
.mc-model3d-badge-ring {
  position: absolute;
  inset: -1px;
  border-radius: inherit;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.55);
  opacity: 0;
}
.mc-model3d-viewport.is-active .mc-model3d-badge-ring {
  animation: mc-model3d-badge-ring 0.75s ease-out 0.1s both;
}
@keyframes mc-model3d-badge-ring {
  0% {
    opacity: 0.85;
    transform: scale(1);
  }
  100% {
    opacity: 0;
    transform: scale(1.28);
  }
}
/* 操作提示：只在淡入后短暂提示，减少长期遮挡 */
.mc-model3d-hint {
  position: absolute;
  left: 50%;
  bottom: 10px;
  transform: translateX(-50%);
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.8);
  background: rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(6px);
  white-space: nowrap;
  pointer-events: none;
  user-select: none;
  opacity: 0;
  transition: opacity 0.25s ease;
}
.mc-model3d-viewport.is-active .mc-model3d-hint {
  opacity: 1;
  transition-delay: 0.12s;
  animation: mc-model3d-hint-fade 0.4s ease 2.6s forwards;
}
@keyframes mc-model3d-hint-fade {
  to {
    opacity: 0;
  }
}
/* 相机朝向虚拟方向球：拖到哪儿相机就朝哪儿（绝对映射），用于直接对准目标 */
.mc-model3d-orbit {
  position: absolute;
  right: 10px;
  bottom: 10px;
  width: 84px;
  height: 84px;
  border-radius: 50%;
  background: radial-gradient(circle at 50% 45%, rgba(28, 32, 40, 0.72) 0%, rgba(12, 14, 18, 0.6) 70%);
  box-shadow:
    inset 0 0 0 1px rgba(255, 255, 255, 0.16),
    0 4px 14px rgba(0, 0, 0, 0.35);
  backdrop-filter: blur(6px);
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.mc-model3d-orbit:active {
  cursor: grabbing;
}
.mc-model3d-orbit-cross {
  position: absolute;
  background: rgba(255, 255, 255, 0.14);
}
.mc-model3d-orbit-cross-x {
  left: 10%;
  right: 10%;
  top: 50%;
  height: 1px;
}
.mc-model3d-orbit-cross-y {
  top: 10%;
  bottom: 10%;
  left: 50%;
  width: 1px;
}
.mc-model3d-orbit-knob {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 14px;
  height: 14px;
  margin: -7px 0 0 -7px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow:
    0 0 0 3px rgba(255, 255, 255, 0.18),
    0 1px 4px rgba(0, 0, 0, 0.5);
  will-change: transform;
  transition: transform 0.08s linear;
}
.mc-model3d-orbit-caption {
  position: absolute;
  left: 50%;
  bottom: 5px;
  transform: translateX(-50%);
  font-size: 9px;
  letter-spacing: 0.08em;
  color: rgba(255, 255, 255, 0.45);
  pointer-events: none;
}
</style>
