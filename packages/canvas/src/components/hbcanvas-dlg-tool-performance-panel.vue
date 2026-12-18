<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'

interface Props {
  /** 画布管理器实例（用于读取节点/连线数） */
  getManager?: () => { getState: () => { nodes: unknown[]; edges: unknown[] } } | undefined
}

const props = defineProps<Props>()

const fps = ref(0)
const frameTime = ref(0)
const memoryUsed = ref(0)
const memoryTotal = ref(0)
const memoryLimit = ref(0)
const memorySupported = ref(false)
const nodeCount = ref(0)
const edgeCount = ref(0)
const expanded = ref(true)

let rafId = 0
let frames = 0
let lastFrameTime = performance.now()
let lastUpdate = performance.now()

function loop() {
  const now = performance.now()
  frames++

  // 帧时间（上一帧到当前帧的间隔）
  frameTime.value = now - lastFrameTime
  lastFrameTime = now

  // 每 500ms 更新一次显示数据
  if (now - lastUpdate >= 500) {
    fps.value = Math.round((frames * 1000) / (now - lastUpdate))
    frames = 0
    lastUpdate = now

    // 内存（仅 Chromium 内核浏览器支持）
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number } }).memory
    if (mem) {
      memorySupported.value = true
      memoryUsed.value = mem.usedJSHeapSize
      memoryTotal.value = mem.totalJSHeapSize
      memoryLimit.value = mem.jsHeapSizeLimit
    }

    // 节点/连线数
    if (props.getManager) {
      const mgr = props.getManager()
      if (mgr) {
        const state = mgr.getState()
        nodeCount.value = state.nodes.length
        edgeCount.value = state.edges.length
      }
    }
  }

  rafId = requestAnimationFrame(loop)
}

onMounted(() => {
  rafId = requestAnimationFrame(loop)
})

onUnmounted(() => {
  cancelAnimationFrame(rafId)
})

const fpsColor = computed(() => {
  if (fps.value >= 50) return '#22c55e'
  if (fps.value >= 30) return '#eab308'
  return '#ef4444'
})

const memMB = computed(() => (memoryUsed.value / 1048576).toFixed(1))
const memTotalMB = computed(() => (memoryTotal.value / 1048576).toFixed(1))
const memLimitMB = computed(() => (memoryLimit.value / 1048576).toFixed(0))
const memPercent = computed(() =>
  memoryTotal.value > 0 ? Math.round((memoryUsed.value / memoryTotal.value) * 100) : 0
)
const memColor = computed(() => {
  if (memPercent.value >= 85) return '#ef4444'
  if (memPercent.value >= 60) return '#eab308'
  return '#22c55e'
})
</script>

<template>
  <div class="perf-panel" :class="{ collapsed: !expanded }">
    <div class="perf-header" @click="expanded = !expanded">
      <span class="perf-dot" :style="{ backgroundColor: fpsColor }"></span>
      <span class="perf-fps" :style="{ color: fpsColor }">{{ fps }}</span>
      <span class="perf-unit">FPS</span>
      <svg class="perf-arrow" :class="{ rotated: expanded }" viewBox="0 0 12 12" width="10" height="10">
        <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </div>
    <div v-if="expanded" class="perf-body">
      <div class="perf-row">
        <span class="perf-key">帧时间</span>
        <span class="perf-val">{{ frameTime.toFixed(1) }} ms</span>
      </div>
      <template v-if="memorySupported">
        <div class="perf-row">
          <span class="perf-key">已用堆</span>
          <span class="perf-val" :style="{ color: memColor }">{{ memMB }} MB</span>
        </div>
        <div class="perf-bar">
          <div class="perf-bar-fill" :style="{ width: memPercent + '%', backgroundColor: memColor }"></div>
        </div>
        <div class="perf-row perf-sub">
          <span class="perf-key">分配 / 上限</span>
          <span class="perf-val">{{ memTotalMB }} / {{ memLimitMB }} MB</span>
        </div>
      </template>
      <div v-else class="perf-row perf-sub">
        <span class="perf-key">内存</span>
        <span class="perf-val muted">浏览器不支持</span>
      </div>
      <div class="perf-divider"></div>
      <div class="perf-row">
        <span class="perf-key">节点</span>
        <span class="perf-val">{{ nodeCount }}</span>
      </div>
      <div class="perf-row">
        <span class="perf-key">连线</span>
        <span class="perf-val">{{ edgeCount }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.perf-panel {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: var(--mc-z-perf-panel);
  min-width: 150px;
  background: rgba(15, 15, 20, 0.82);
  backdrop-filter: blur(8px);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 8px;
  font-family: 'SF Mono', 'Consolas', 'Monaco', monospace;
  font-size: 12px;
  color: #e5e7eb;
  user-select: none;
  pointer-events: auto;
  overflow: hidden;

  &.collapsed {
    min-width: auto;
  }
}

.perf-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  cursor: pointer;
  transition: background 0.15s;

  &:hover {
    background: rgba(255, 255, 255, 0.06);
  }
}

.perf-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.perf-fps {
  font-size: 16px;
  font-weight: 700;
  line-height: 1;
  min-width: 28px;
  text-align: right;
}

.perf-unit {
  font-size: 10px;
  color: #9ca3af;
  letter-spacing: 0.5px;
}

.perf-arrow {
  margin-left: auto;
  color: #9ca3af;
  transition: transform 0.2s;

  &.rotated {
    transform: rotate(180deg);
  }
}

.perf-body {
  padding: 2px 10px 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}

.perf-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 3px 0;

  &.perf-sub {
    .perf-key,
    .perf-val {
      font-size: 10px;
      color: #9ca3af;
    }
  }
}

.perf-key {
  color: #9ca3af;
  font-size: 11px;
}

.perf-val {
  font-weight: 600;
  font-variant-numeric: tabular-nums;

  &.muted {
    color: #6b7280;
    font-weight: 400;
  }
}

.perf-bar {
  height: 3px;
  background: rgba(255, 255, 255, 0.08);
  border-radius: 2px;
  overflow: hidden;
  margin: 2px 0 4px;
}

.perf-bar-fill {
  height: 100%;
  border-radius: 2px;
  transition: width 0.3s, background-color 0.3s;
}

.perf-divider {
  height: 1px;
  background: rgba(255, 255, 255, 0.06);
  margin: 4px 0;
}
</style>
