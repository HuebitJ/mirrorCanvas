<script setup lang="ts">
/**
 * 视频节点"裁剪"弹窗
 * 顶部：视频播放窗口（播放/暂停 + 进度）。
 * 底部：视频帧时间轴，带一个可左右拖动的选区手柄，用于裁剪首尾区间 [start, end]。
 * 本组件只负责展示与收集选取区间，实际裁剪（重编码）由外层 EditorView 执行。
 */
import { ref, watch, computed, onBeforeUnmount } from 'vue'
import type { CanvasNodeData } from '../core/hbcanvas-types'
import HbCanvasQuicktoolToolCreditBadge from './hbcanvas-quicktool-tool-credit-badge.vue'
import { resolveMediaUrl, useResolvedMediaUrl } from '../core/hbcanvas-media-utils'

const props = defineProps<{
  modelValue: boolean
  node: CanvasNodeData | null
}>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  confirm: [id: string, start: number, end: number]
}>()

const playerRef = ref<HTMLVideoElement | null>(null)
const trackRef = ref<HTMLDivElement | null>(null)

const duration = ref(0)
const currentTime = ref(0)
const isPlaying = ref(false)

const start = ref(0)
const end = ref(0)
const thumbs = ref<string[]>([])

let dragging: 'left' | 'right' | null = null

/** 预览地址：解析 302 跳转（blob/最新直链），避免跨域/COS 错误导致视频无法加载 */
const resolvedSrc = useResolvedMediaUrl(computed(() => props.node?.mediaUrl || null), 'video')

const startPct = computed(() => (duration.value ? (start.value / duration.value) * 100 : 0))
const endPct = computed(() => (duration.value ? (end.value / duration.value) * 100 : 100))
const selectionStyle = computed(() => ({
  left: `${startPct.value}%`,
  width: `${Math.max(0, endPct.value - startPct.value)}%`
}))

function fmt(t: number): string {
  if (!Number.isFinite(t)) t = 0
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function close() {
  pause()
  emit('update:modelValue', false)
}

/* ---------------- 播放器 ---------------- */
function togglePlay() {
  const v = playerRef.value
  if (!v) return
  if (v.paused) {
    // 每次播放都从切分起始点开始（start 可能为非有限数，兜底为 0）
    v.currentTime = Number.isFinite(start.value) ? start.value : 0
    v.play()
  } else {
    v.pause()
  }
}

function pause() {
  playerRef.value?.pause()
}

/** 点击进度条跳转到对应位置 */
function seekProgress(e: MouseEvent) {
  const v = playerRef.value
  const d = duration.value
  // duration 可能是 Infinity（本地录制的 webm 常见），必须用 Number.isFinite 判断
  if (!v || !Number.isFinite(d) || d <= 0) return
  const el = e.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
  v.currentTime = Math.min(d, Math.max(0, pct * d))
}

function onMeta() {
  const v = playerRef.value
  if (!v) return
  // 只接受有限正时长；Infinity/NaN 会导致 currentTime 赋值抛错
  const d = v.duration
  duration.value = Number.isFinite(d) && d > 0 ? d : 0
  end.value = duration.value
}

function onTime() {
  const v = playerRef.value
  currentTime.value = v?.currentTime ?? 0
  // 播放到选区结束即停止（end 需为有限数，否则 currentTime 赋值抛错）
  if (v && Number.isFinite(end.value) && end.value > 0 && v.currentTime >= end.value) {
    v.currentTime = end.value
    v.pause()
  }
}

function onPlay() {
  isPlaying.value = true
}
function onPause() {
  isPlaying.value = false
}

/* ---------------- 时间轴双手柄 ---------------- */
function startDrag(_e: PointerEvent, side: 'left' | 'right') {
  dragging = side
  window.addEventListener('pointermove', onDrag)
  window.addEventListener('pointerup', endDrag)
}

function onDrag(e: PointerEvent) {
  const track = trackRef.value
  if (!track || !dragging) return
  const rect = track.getBoundingClientRect()
  const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
  const t = pct * (Number.isFinite(duration.value) ? duration.value : 0)
  if (dragging === 'left') {
    start.value = Math.min(t, end.value)
  } else {
    end.value = Math.max(t, start.value)
  }
}

function endDrag() {
  dragging = null
  window.removeEventListener('pointermove', onDrag)
  window.removeEventListener('pointerup', endDrag)
}

/* ---------------- 缩略帧预览 ---------------- */
function seekTo(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise(resolve => {
    const onSeeked = () => {
      v.removeEventListener('seeked', onSeeked)
      resolve()
    }
    v.addEventListener('seeked', onSeeked)
    v.currentTime = Number.isFinite(t) ? t : 0
  })
}

async function captureThumbs(count = 12) {
  const src = props.node?.mediaUrl
  if (!src) return
  // 截帧需 drawImage 到 canvas，必须同源：强制解析为 blob objectURL（大视频也转，失败则保持原地址）
  let target = src
  try {
    target = await resolveMediaUrl(src, 'video', { forceBlob: true })
  } catch {
    // 保持原地址
  }
  const v = document.createElement('video')
  v.muted = true
  v.preload = 'auto'
  v.src = target
  v.style.position = 'fixed'
  v.style.left = '-9999px'
  await new Promise<void>((resolve, reject) => {
    v.onloadedmetadata = () => resolve()
    v.onerror = () => reject(new Error('视频加载失败'))
  })
  const dur = Number.isFinite(v.duration) ? v.duration : 0
  const canvas = document.createElement('canvas')
  canvas.width = 160
  canvas.height = 90
  const ctx = canvas.getContext('2d')!
  const list: string[] = []
  // dur 非有限或为 0 时无法定位帧，跳过截帧（否则会 seek 到 Infinity 抛错）
  for (let i = 0; i < count && dur > 0; i++) {
    const t = (dur * (i + 0.5)) / count
    try {
      await seekTo(v, t)
      ctx.drawImage(v, 0, 0, 160, 90)
      list.push(canvas.toDataURL('image/jpeg', 0.6))
    } catch {
      list.push('')
    }
  }
  v.src = ''
  v.remove()
  thumbs.value = list
}

function confirm() {
  if (!props.node) return
  emit('confirm', props.node.id, start.value, end.value)
  close()
}

watch(
  () => props.modelValue,
  val => {
    if (val) {
      start.value = 0
      end.value = 0
      currentTime.value = 0
      isPlaying.value = false
      thumbs.value = []
      requestAnimationFrame(() => captureThumbs())
    } else {
      pause()
    }
  }
)

onBeforeUnmount(pause)
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="视频剪辑"
    width="760px"
    append-to-body
    lock-scroll
    @update:model-value="close"
  >
    <div v-if="node && node.mediaUrl" class="cut-panel">
      <!-- 视频播放窗口 -->
      <div class="player">
        <video
          ref="playerRef"
          :src="resolvedSrc"
          preload="metadata"
          @loadedmetadata="onMeta"
          @timeupdate="onTime"
          @play="onPlay"
          @pause="onPause"
        ></video>
        <div class="player-controls">
          <button class="control-btn" @click="togglePlay">
            {{ isPlaying ? '⏸' : '▶' }}
          </button>
          <div class="progress" @click="seekProgress">
            <div
              class="progress-fill"
              :style="{ width: duration ? (currentTime / duration) * 100 + '%' : '0%' }"
            ></div>
            <div
              class="progress-thumb"
              :style="{ left: duration ? (currentTime / duration) * 100 + '%' : '0%' }"
            ></div>
          </div>
          <span class="time">{{ fmt(currentTime) }} / {{ fmt(duration) }}</span>
        </div>
      </div>

      <!-- 视频帧时间轴：双手柄选区 -->
      <div class="timeline">
        <div ref="trackRef" class="track">
          <div class="thumbs">
            <img
              v-for="(f, i) in thumbs"
              :key="i"
              class="thumb-cell"
              :src="f"
              alt=""
            />
          </div>
          <div class="selection" :style="selectionStyle"></div>
          <div class="handle left" :style="{ left: startPct + '%' }" @pointerdown="startDrag($event, 'left')"></div>
          <div class="handle right" :style="{ left: endPct + '%' }" @pointerdown="startDrag($event, 'right')"></div>
        </div>
        <div class="time-labels">
          <span>{{ fmt(start) }}</span>
          <span>{{ fmt(end) }}</span>
        </div>
      </div>
    </div>

    <div v-else class="empty-state">
      <p>当前节点没有可裁剪的视频</p>
      <p class="empty-sub">请先上传或生成视频</p>
    </div>

    <template #footer>
      <HbCanvasQuicktoolToolCreditBadge :credits="0" style="margin-right: 12px" />
      <el-button type="primary" :disabled="!node?.mediaUrl" @click="confirm">
        确认裁剪
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.cut-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: 60vh;
  overflow-y: auto;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 200px;
  gap: 6px;
  color: var(--mc-text-secondary);
  font-size: 14px;

  .empty-sub {
    font-size: 12px;
    opacity: 0.7;
  }
}

.player {
  border-radius: 8px;
  overflow: hidden;
  background: #000;

  video {
    display: block;
    width: 100%;
    max-height: 260px;
    background: #000;
  }

  .player-controls {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    background: rgba(255, 255, 255, 0.06);

    .control-btn {
      width: 28px;
      height: 28px;
      border: none;
      border-radius: 50%;
      background: var(--mc-card-stroke-active, #85ce61);
      color: #fff;
      font-size: 13px;
      cursor: pointer;
      flex-shrink: 0;
    }

    .progress {
      position: relative;
      flex: 1;
      height: 6px;
      border-radius: 3px;
      background: rgba(255, 255, 255, 0.2);
      cursor: pointer;

      .progress-fill {
        position: absolute;
        left: 0;
        top: 0;
        bottom: 0;
        border-radius: 3px;
        background: var(--mc-card-stroke-active, #85ce61);
      }

      .progress-thumb {
        position: absolute;
        top: 50%;
        left: 0;
        transform: translate(-50%, -50%);
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: #fff;
        border: 2px solid var(--mc-card-stroke-active, #85ce61);
        box-shadow: 0 0 4px rgba(0, 0, 0, 0.5);
        pointer-events: none;
      }
    }

    .time {
      font-size: 12px;
      color: var(--mc-text-secondary);
      white-space: nowrap;
    }
  }
}

.timeline {
  .track {
    position: relative;
    height: 64px;
    border-radius: 6px;
    overflow: hidden;
    background: #000;
    cursor: crosshair;
    user-select: none;

    .thumbs {
      position: absolute;
      inset: 0;
      display: flex;

      .thumb-cell {
        flex: 1;
        min-width: 0;
        height: 100%;
        object-fit: cover;
        opacity: 0.85;
      }
    }

    .selection {
      position: absolute;
      top: 0;
      bottom: 0;
      background: rgba(133, 206, 97, 0.35);
      border-left: 2px solid var(--mc-card-stroke-active, #85ce61);
      border-right: 2px solid var(--mc-card-stroke-active, #85ce61);
      pointer-events: none;
    }

    .handle {
      position: absolute;
      top: 0;
      bottom: 0;
      width: 14px;
      margin-left: -7px;
      background: var(--mc-card-stroke-active, #85ce61);
      border-radius: 4px;
      box-shadow: 0 0 4px rgba(0, 0, 0, 0.4);
      cursor: ew-resize;
      touch-action: none;

      &::before {
        content: '';
        position: absolute;
        left: 50%;
        top: 50%;
        transform: translate(-50%, -50%);
        width: 2px;
        height: 18px;
        border-radius: 1px;
        background: rgba(255, 255, 255, 0.9);
        box-shadow:
          -4px 0 0 rgba(255, 255, 255, 0.9),
          4px 0 0 rgba(255, 255, 255, 0.9);
      }
    }
  }

  .time-labels {
    display: flex;
    justify-content: space-between;
    margin-top: 6px;
    font-size: 12px;
    color: var(--mc-text-secondary);
  }
}
</style>