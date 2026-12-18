<script setup lang="ts">
/**
 * 视频节点"添加字幕"弹窗 —— 剪辑软件式操作
 *
 * 字幕叠加层使用纯 HTML div 实现（可靠、无初始化时机问题）：
 * - 拖动字幕调整位置（无偏移）
 * - 双击字幕画面内直接编辑文字
 * - 选中时显示操作框
 * - 样式面板：字号、颜色、描边、加粗、字体，实时生效
 * 时间轴为 HTML 轨道条（带文字），可拖动调时间、拖边缘调时长。
 * 确认后由外层 EditorView 烧录到视频。
 */
import { ref, computed, reactive, watch, nextTick, onBeforeUnmount } from 'vue'
import type { CanvasNodeData } from '../core/hbcanvas-types'
import { useResolvedMediaUrl } from '../core/hbcanvas-media-utils'
import HbCanvasQuicktoolToolCreditBadge from './hbcanvas-quicktool-tool-credit-badge.vue'
import {
  DEFAULT_SUBTITLE_STYLE,
  type SubtitleEntry,
  type SubtitleStyle
} from '../core/tools/custom_video_subtitle_util'

interface SubClip extends SubtitleEntry {
  id: number
}

const props = defineProps<{
  modelValue: boolean
  node: CanvasNodeData | null
}>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  confirm: [id: string, subs: SubtitleEntry[], style: SubtitleStyle]
}>()

const playerRef = ref<HTMLVideoElement | null>(null)
const overlayRef = ref<HTMLDivElement | null>(null)
const timelineRef = ref<HTMLDivElement | null>(null)
const scaleRef = ref<HTMLDivElement | null>(null)
const editInputRef = ref<HTMLTextAreaElement | null>(null)

const duration = ref(0)
const currentTime = ref(0)
const isPlaying = ref(false)
const overlayH = ref(0)

/** 预览地址：解析 302 跳转（blob/最新直链），避免跨域/COS 错误导致视频无法加载 */
const resolvedSrc = useResolvedMediaUrl(computed(() => props.node?.mediaUrl || null), 'video')

const subs = ref<SubClip[]>([])
const selectedIdx = ref<number | null>(null)
const style = reactive<SubtitleStyle>({ ...DEFAULT_SUBTITLE_STYLE })
let subSeq = 0

/* ---------- 画面内文字编辑 ---------- */
const editVisible = ref(false)
const editText = ref('')
let editIdx = -1

const activeIndex = computed(() => {
  const t = currentTime.value
  return subs.value.findIndex(s => t >= s.start && t <= s.end)
})

/** 叠加层当前展示的字幕：播放时跟随播放头命中；暂停时优先展示选中的字幕便于编辑 */
const shownIdx = computed(() =>
  isPlaying.value ? activeIndex.value : selectedIdx.value != null ? selectedIdx.value : activeIndex.value
)
const shownText = computed(() => (shownIdx.value >= 0 ? subs.value[shownIdx.value].text : ''))
const isShownSelected = computed(
  () => shownIdx.value >= 0 && shownIdx.value === selectedIdx.value
)

/**
 * 字号以普通网页像素为单位（10/11/12…），内部换算为归一化值供烧录使用：
 * 归一化 = fontSizePx / 预览高度，烧录时按目标视频高度等比放大。
 */
const fontSizePx = ref(12)
let fontSizeInitialized = false

// 预览高度就绪后，用归一化默认值初始化像素字号
watch(overlayH, h => {
  if (h > 0 && !fontSizeInitialized) {
    fontSizePx.value = Math.max(8, Math.round(style.fontSize * h))
    fontSizeInitialized = true
  }
})

// 像素字号变化 -> 同步归一化值（供 burning 使用）
watch(fontSizePx, px => {
  style.fontSize = clamp(px / Math.max(overlayH.value, 1), 0.01, 0.6)
})

/** 画面内字幕的基础样式（作用于叠加层与编辑框） */
const displayFont = computed(() => fontSizePx.value)
const strokePx = computed(() =>
  Math.max(1, Math.round(style.strokeWidth * overlayH.value))
)

const subDisplayStyle = computed(() => {
  const s = strokePx.value
  const c = style.strokeColor
  const shadow = [
    `${s}px 0 0 ${c}`,
    `-${s}px 0 0 ${c}`,
    `0 ${s}px 0 ${c}`,
    `0 -${s}px 0 ${c}`,
    `${s}px ${s}px 0 ${c}`,
    `-${s}px ${s}px 0 ${c}`,
    `${s}px -${s}px 0 ${c}`,
    `-${s}px -${s}px 0 ${c}`
  ].join(', ')
  return {
    left: `${style.x * 100}%`,
    top: `${style.y * 100}%`,
    fontSize: `${displayFont.value}px`,
    color: style.color,
    fontWeight: style.bold ? 700 : 400,
    fontFamily: style.fontFamily,
    textShadow: shadow
  }
})

const editInputStyle = computed(() => {
  const w = Math.max(120, shownText.value.length * displayFont.value * 0.6)
  return {
    left: `${style.x * 100}%`,
    top: `${style.y * 100}%`,
    width: `${w}px`,
    fontSize: `${Math.max(12, displayFont.value * 0.8)}px`,
    color: '#fff',
    fontFamily: style.fontFamily
  }
})

/* ----- 叠加层尺寸（用于字号换算） ----- */
let overlayRO: ResizeObserver | null = null

function setupOverlayObserver() {
  const el = overlayRef.value
  if (!el || overlayRO) return
  overlayH.value = el.clientHeight
  overlayRO = new ResizeObserver(() => {
    overlayH.value = el.clientHeight
  })
  overlayRO.observe(el)
}

function teardownOverlayObserver() {
  overlayRO?.disconnect()
  overlayRO = null
}

/* ----- 字幕拖拽（无偏移） ----- */
let drag: { grabX: number; grabY: number } | null = null

function startSubDrag(e: PointerEvent) {
  const el = overlayRef.value
  if (!el || !shownText.value) return
  e.preventDefault()
  const rect = el.getBoundingClientRect()
  const cx = style.x * rect.width
  const cy = style.y * rect.height
  drag = { grabX: e.clientX - rect.left - cx, grabY: e.clientY - rect.top - cy }
  if (shownIdx.value >= 0) selectedIdx.value = shownIdx.value
  window.addEventListener('pointermove', moveSubDrag)
  window.addEventListener('pointerup', endSubDrag)
}

function moveSubDrag(e: PointerEvent) {
  if (!drag || !overlayRef.value) return
  const rect = overlayRef.value.getBoundingClientRect()
  style.x = clamp((e.clientX - rect.left - drag.grabX) / rect.width, 0, 1)
  style.y = clamp((e.clientY - rect.top - drag.grabY) / rect.height, 0, 1)
}

function endSubDrag() {
  drag = null
  window.removeEventListener('pointermove', moveSubDrag)
  window.removeEventListener('pointerup', endSubDrag)
}

/* ----- 双击编辑 ----- */
function startEditFor(idx: number) {
  if (idx < 0) return
  editIdx = idx
  editText.value = subs.value[idx].text
  selectedIdx.value = idx
  editVisible.value = true
  nextTick(() => {
    editInputRef.value?.focus()
    editInputRef.value?.select()
  })
}

function startEdit() {
  startEditFor(shownIdx.value)
}

function commitEdit() {
  if (editIdx >= 0) subs.value[editIdx].text = editText.value
  editVisible.value = false
  editIdx = -1
}

function cancelEdit() {
  editVisible.value = false
  editIdx = -1
}

/* ----- 轨道块内就地编辑文字 ----- */
const trackEditIdx = ref(-1)
const trackEditText = ref('')

function startTrackEdit(i: number) {
  if (i < 0) return
  cancelEdit()
  trackEditIdx.value = i
  trackEditText.value = subs.value[i].text
  selectedIdx.value = i
  nextTick(() => {
    // 轨道文字输入框在 v-for 内单例渲染（v-else），用 class 查询即可稳定聚焦
    document.querySelector<HTMLInputElement>('.track-edit-input')?.focus()
    document.querySelector<HTMLInputElement>('.track-edit-input')?.select()
  })
}

function commitTrackEdit() {
  if (trackEditIdx.value >= 0) subs.value[trackEditIdx.value].text = trackEditText.value
  trackEditIdx.value = -1
}

function cancelTrackEdit() {
  trackEditIdx.value = -1
}

/* ================= 时间轴（HTML 轨道条，每条字幕一行） ================= */
const ROW_H = 30
const ROW_GAP = 4
const MAX_TIMELINE_H = 102 // 最多显示 3 条轨道，超出后轨道内部滚动
const timelineHeight = computed(() =>
  Math.max(ROW_H, Math.min(MAX_TIMELINE_H, subs.value.length * (ROW_H + ROW_GAP)))
)
const durSec = () => (Number.isFinite(duration.value) && duration.value > 0 ? duration.value : 0)
const pctOfDuration = (t: number) => (durSec() ? (t / durSec()) * 100 : 0)
const pctWidth = (s: SubClip) => pctOfDuration(s.end - s.start)

type DragMode = 'move' | 'resize-left' | 'resize-right' | 'scrub' | null
let dragMode: DragMode = null
let dragIdx = -1
let dragStartClientX = 0
let dragOrigStart = 0
let dragOrigEnd = 0

/** 时间轴横坐标 -> 时间并 seek（拖动红线定位视频进度） */
function scrubToClientX(clientX: number) {
  const el = scaleRef.value
  const dur = durSec()
  if (!el || !el.clientWidth || !dur) return
  const rect = el.getBoundingClientRect()
  const sec = clamp(((clientX - rect.left) / el.clientWidth) * dur, 0, dur)
  seekTo(sec)
}

function onTimelineDown(e: PointerEvent) {
  const el = scaleRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const dur = durSec()
  if (!dur || !el.clientWidth) return
  const x = e.clientX - rect.left
  const rowIdx = Math.floor((e.clientY - rect.top) / (ROW_H + ROW_GAP))
  const sec = clamp((x / el.clientWidth) * dur, 0, dur)
  if (rowIdx >= 0 && rowIdx < subs.value.length) {
    const s = subs.value[rowIdx]
    const sx = (s.start / dur) * el.clientWidth
    const sw = ((s.end - s.start) / dur) * el.clientWidth
    if (sec >= s.start && sec <= s.end) {
      let mode: DragMode = 'move'
      if (x - sx <= 8) mode = 'resize-left'
      else if (sx + sw - x <= 8) mode = 'resize-right'
      selectedIdx.value = rowIdx
      seekTo(s.start)
      dragMode = mode
      dragIdx = rowIdx
      dragStartClientX = e.clientX
      dragOrigStart = s.start
      dragOrigEnd = s.end
      window.addEventListener('pointermove', onTimelineMove)
      window.addEventListener('pointerup', onTimelineUp)
      return
    }
  }
  // 点到片段之外（轨道空白/红线）：拖动红线快速定位视频进度
  selectedIdx.value = null
  dragMode = 'scrub'
  dragIdx = -1
  scrubToClientX(e.clientX)
  window.addEventListener('pointermove', onTimelineMove)
  window.addEventListener('pointerup', onTimelineUp)
}

function onTimelineMove(e: PointerEvent) {
  if (!dragMode || !scaleRef.value) return
  if (dragMode === 'scrub') {
    scrubToClientX(e.clientX)
    return
  }
  if (dragIdx < 0) return
  const el = scaleRef.value
  const dur = durSec()
  if (!dur || !el.clientWidth) return
  const deltaSec = ((e.clientX - dragStartClientX) / el.clientWidth) * dur
  const s = subs.value[dragIdx]
  if (dragMode === 'move') {
    const len = dragOrigEnd - dragOrigStart
    s.start = clamp(dragOrigStart + deltaSec, 0, Math.max(0, dur - len))
    s.end = s.start + len
  } else if (dragMode === 'resize-left') {
    s.start = clamp(dragOrigStart + deltaSec, 0, dragOrigEnd - 0.2)
  } else if (dragMode === 'resize-right') {
    s.end = clamp(dragOrigEnd + deltaSec, dragOrigStart + 0.2, dur)
  }
}

function onTimelineUp() {
  dragMode = null
  dragIdx = -1
  window.removeEventListener('pointermove', onTimelineMove)
  window.removeEventListener('pointerup', onTimelineUp)
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

/* ================= 播放器控制 ================= */
function togglePlay() {
  const v = playerRef.value
  if (!v) return
  if (v.paused) v.play()
  else v.pause()
}

function pause() {
  playerRef.value?.pause()
}

/**
 * 安全写入 currentTime：HTMLMediaElement.currentTime 只接受有限 double，
 * 写入 Infinity/NaN 会抛 TypeError。这里统一做有限性判断与夹取。
 */
function safeSeek(v: HTMLVideoElement, t: number) {
  if (!Number.isFinite(t)) return
  const max = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : t
  try {
    v.currentTime = clamp(t, 0, max)
  } catch {
    /* 忽略非法写入 */
  }
}

function seekProgress(e: MouseEvent) {
  const v = playerRef.value
  if (!v || !(duration.value > 0)) return
  const el = e.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  const pct = clamp((e.clientX - rect.left) / rect.width, 0, 1)
  safeSeek(v, pct * duration.value)
}

function seekTo(t: number) {
  const v = playerRef.value
  if (v) safeSeek(v, t)
}

function onMeta() {
  const v = playerRef.value
  if (!v) return
  const d = v.duration
  if (Number.isFinite(d) && d > 0) {
    duration.value = d
    return
  }
  // 第二次进入（视频已烧录过字幕、地址是 MediaRecorder 产出的 webm）时，
  // webm 头部不含时长信息，duration 会读成 Infinity/NaN，导致总时长不显示、
  // 进度与红线不随播放推进、时间轴无法定位。
  // 兜底：先置 0，再 seek 到极大值强制浏览器解析真实时长，seek 完成后 duration 变有限值。
  duration.value = 0
  const onSeeked = () => {
    v.removeEventListener('seeked', onSeeked)
    if (Number.isFinite(v.duration) && v.duration > 0) duration.value = v.duration
    safeSeek(v, 0)
  }
  v.addEventListener('seeked', onSeeked)
  try {
    v.currentTime = 1e101
  } catch {
    /* 个别浏览器拒绝超大值：保持 0 时长，其余控件按空态处理 */
  }
}

function onTime() {
  const v = playerRef.value
  currentTime.value = v?.currentTime ?? 0
}

function onPlay() {
  isPlaying.value = true
}
function onPause() {
  isPlaying.value = false
}

function fmt(t: number): string {
  if (!Number.isFinite(t)) t = 0
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/* ================= 字幕操作 ================= */
function addSubtitle() {
  const total = durSec()
  const start = total ? clamp(currentTime.value, 0, Math.max(0, total - 0.5)) : currentTime.value
  const end = total ? clamp(start + 2, start + 0.2, total) : start + 2
  const clip: SubClip = { id: ++subSeq, start, end, text: '字幕内容' }
  subs.value.push(clip)
  selectedIdx.value = subs.value.length - 1
  seekTo(start)
}

function removeSelected() {
  if (selectedIdx.value == null) return
  subs.value.splice(selectedIdx.value, 1)
  selectedIdx.value = null
}

const selectedClip = computed(() =>
  selectedIdx.value != null ? subs.value[selectedIdx.value] : null
)

const fontOptions = [
  { label: '默认', value: '"PingFang SC","Microsoft YaHei",sans-serif' },
  { label: '黑体', value: '"SimHei","Microsoft YaHei",sans-serif' },
  { label: '宋体', value: '"SimSun",serif' },
  { label: '微软雅黑', value: '"Microsoft YaHei",sans-serif' },
  { label: '楷体', value: '"KaiTi",serif' }
]

function confirm() {
  if (!props.node || !subs.value.length) return
  emit(
    'confirm',
    props.node.id,
    subs.value.map(s => ({ start: s.start, end: s.end, text: s.text })),
    { ...style }
  )
  close()
}

function close() {
  pause()
  cancelEdit()
  cancelTrackEdit()
  emit('update:modelValue', false)
}

watch(
  () => props.modelValue,
  val => {
    if (val) {
      subs.value = []
      selectedIdx.value = null
      editVisible.value = false
      trackEditIdx.value = -1
      subSeq = 0
      currentTime.value = 0
      isPlaying.value = false
      overlayH.value = 0
      fontSizeInitialized = false
      Object.assign(style, DEFAULT_SUBTITLE_STYLE)
      requestAnimationFrame(() => setupOverlayObserver())
    } else {
      pause()
      teardownOverlayObserver()
    }
  }
)

onBeforeUnmount(() => {
  pause()
  teardownOverlayObserver()
  window.removeEventListener('pointermove', moveSubDrag)
  window.removeEventListener('pointerup', endSubDrag)
  window.removeEventListener('pointermove', onTimelineMove)
  window.removeEventListener('pointerup', onTimelineUp)
})
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="添加字幕"
    width="820px"
    append-to-body
    lock-scroll
    @update:model-value="close"
  >
    <div v-if="node && node.mediaUrl" class="sub-panel">
      <!-- 视频预览 + HTML 字幕叠加层 -->
      <div class="preview">
        <div class="video-wrap">
          <video
            ref="playerRef"
            :src="resolvedSrc"
            preload="metadata"
            @loadedmetadata="onMeta"
            @timeupdate="onTime"
            @play="onPlay"
            @pause="onPause"
          ></video>
          <div ref="overlayRef" class="overlay">
            <div
              v-if="shownText && !editVisible"
              class="sub-overlay"
              :class="{ selected: isShownSelected }"
              :style="subDisplayStyle"
              @pointerdown="startSubDrag"
              @dblclick="startEdit"
            >
              {{ shownText }}
            </div>
            <textarea
              v-if="editVisible"
              ref="editInputRef"
              v-model="editText"
              class="edit-input"
              :style="editInputStyle"
              @pointerdown.stop
              @keydown.enter.prevent="commitEdit"
              @keydown.esc="cancelEdit"
              @blur="commitEdit"
            ></textarea>
          </div>
        </div>
        <div class="player-controls">
          <button class="control-btn" :title="isPlaying ? '暂停' : '播放'" @click="togglePlay">
            <svg v-if="isPlaying" viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
              <rect x="6" y="5" width="4" height="14" rx="1" />
              <rect x="14" y="5" width="4" height="14" rx="1" />
            </svg>
            <svg v-else viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          </button>
          <div class="progress" @click="seekProgress">
            <div
              class="progress-fill"
              :style="{ width: duration ? (currentTime / duration) * 100 + '%' : '0%' }"
            ></div>
            <div
              v-if="duration"
              class="progress-knob"
              :style="{ left: (currentTime / duration) * 100 + '%' }"
            ></div>
          </div>
          <span class="time">{{ fmt(currentTime) }}<span class="time-sep">/</span>{{ fmt(duration) }}</span>
        </div>
        <div class="preview-hint">
          <span>拖动字幕调整位置</span><i></i><span>双击字幕编辑文字</span>
        </div>
      </div>

      <!-- 样式面板 -->
      <div class="style-panel">
        <div class="sp-group">
          <span class="group-title">字型</span>
          <div class="field">
            <span class="unit">字号</span>
            <el-input-number v-model="fontSizePx" size="small" :min="8" :max="100" :step="1" :controls="false" />
          </div>
          <div class="field">
            <span class="unit">字体</span>
            <el-select v-model="style.fontFamily" size="small" class="font-select">
              <el-option v-for="f in fontOptions" :key="f.value" :label="f.label" :value="f.value" />
            </el-select>
          </div>
          <div class="field">
            <span class="unit">加粗</span>
            <el-switch v-model="style.bold" size="small" />
          </div>
        </div>
        <span class="sp-divider"></span>
        <div class="sp-group">
          <span class="group-title">着色</span>
          <div class="field">
            <span class="unit">填充</span>
            <el-color-picker v-model="style.color" size="small" />
          </div>
          <div class="field">
            <span class="unit">描边</span>
            <el-color-picker v-model="style.strokeColor" size="small" />
          </div>
        </div>
      </div>

      <!-- 时间轴轨道（每条字幕一行，可拖动调时间/拖边缘调时长） -->
      <div class="timeline-block">
        <div class="timeline-head">
          <span class="head-label">文本轨道 · {{ subs.length }} 条</span>
          <div class="head-actions">
            <el-button
              v-if="selectedClip"
              size="small"
              type="danger"
              plain
              @click="removeSelected"
            >删除选中</el-button>
            <el-button size="small" type="primary" @click="addSubtitle">＋ 添加字幕</el-button>
          </div>
        </div>
        <div
          v-if="subs.length"
          ref="timelineRef"
          class="timeline"
          :style="{ height: timelineHeight + 'px' }"
          @pointerdown="onTimelineDown"
        >
          <!-- 轨道编号列（在轨道外） -->
          <div class="timeline-gutter">
            <span v-for="(s, i) in subs" :key="s.id" class="gutter-no">{{ i + 1 }}</span>
          </div>
          <!-- 时间刻度区 -->
          <div ref="scaleRef" class="timeline-scale">
            <div
              v-for="(s, i) in subs"
              :key="s.id"
              class="track-row"
              :class="{ active: selectedIdx === i }"
            >
              <div
                class="track-seg"
                :style="{ left: pctOfDuration(s.start) + '%', width: pctWidth(s) + '%' }"
                @dblclick="startTrackEdit(i)"
              >
                <span class="seg-handle seg-handle-l"></span>
                <span v-if="trackEditIdx !== i" class="seg-text">{{ s.text }}</span>
                <input
                  v-else
                  v-model="trackEditText"
                  class="track-edit-input"
                  @pointerdown.stop
                  @keydown.enter.prevent="commitTrackEdit"
                  @keydown.esc="cancelTrackEdit"
                  @blur="commitTrackEdit"
                />
                <span class="seg-handle seg-handle-r"></span>
              </div>
            </div>
            <div class="playhead" :style="{ left: pctOfDuration(currentTime) + '%' }"></div>
          </div>
        </div>
        <div v-else class="timeline-empty">
          <p>还没有字幕，点击右上角「添加字幕」新建一条</p>
          <p class="empty-sub">拖动色块调整时间 · 拖边缘调整时长 · 双击编辑文字</p>
        </div>
      </div>
    </div>

    <div v-else class="empty-state">
      <p>当前节点没有可添加字幕的视频</p>
      <p class="empty-sub">请先上传或生成视频</p>
    </div>

    <template #footer>
      <div class="footer-left">
        <span class="footer-tip" v-if="!subs.length">添加至少一条字幕后方可确认</span>
      </div>
      <HbCanvasQuicktoolToolCreditBadge :credits="0" style="margin: 0 12px" />
      <el-button type="primary" :disabled="!node?.mediaUrl || !subs.length" @click="confirm">
        确认添加
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.sub-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 70vh;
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

.preview {
  border-radius: 8px;
  overflow: hidden;
  background: #000;

  .video-wrap {
    position: relative;
    background: #000;

    video {
      display: block;
      width: 100%;
      max-height: 260px;
      background: #000;
    }

    .overlay {
      position: absolute;
      inset: 0;
      overflow: visible;
      z-index: 2;

      .sub-overlay {
        position: absolute;
        transform: translate(-50%, -50%);
        white-space: nowrap;
        cursor: move;
        user-select: none;
        line-height: 1.2;
        text-align: center;
        padding: 2px 6px;
        border: 1px dashed transparent;

        &.selected {
          border-color: var(--mc-accent, #85ce61);
        }
      }

      .edit-input {
        position: absolute;
        transform: translate(-50%, -50%);
        border: 1px solid var(--mc-accent, #85ce61);
        outline: none;
        background: rgba(0, 0, 0, 0.75);
        color: #fff;
        text-align: center;
        border-radius: 4px;
        padding: 2px 6px;
        resize: none;
        line-height: 1.2;
      }
    }
  }

  .player-controls {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    background: rgba(255, 255, 255, 0.06);

    .control-btn {
      width: 26px;
      height: 26px;
      display: flex;
      align-items: center;
      justify-content: center;
      border: none;
      border-radius: 50%;
      background: var(--mc-card-stroke-active, #85ce61);
      color: #fff;
      cursor: pointer;
      flex-shrink: 0;
      transition: filter 0.15s ease;

      &:hover {
        filter: brightness(1.1);
      }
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

      .progress-knob {
        position: absolute;
        top: 50%;
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: #fff;
        transform: translate(-50%, -50%);
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
        pointer-events: none;
      }
    }

    .time {
      font-size: 12px;
      color: var(--mc-text-primary);
      white-space: nowrap;
      font-variant-numeric: tabular-nums;

      .time-sep {
        margin: 0 4px;
        color: var(--mc-text-secondary);
      }
    }
  }

  .preview-hint {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 5px 12px 7px;
    font-size: 11px;
    color: var(--mc-text-secondary);
    background: rgba(255, 255, 255, 0.03);

    i {
      width: 3px;
      height: 3px;
      border-radius: 50%;
      background: var(--mc-text-secondary);
      opacity: 0.5;
    }
  }
}

.style-panel {
  display: flex;
  align-items: stretch;
  gap: 16px;
  padding: 10px 12px;
  border: 1px solid var(--mc-border-color, #e5e7eb);
  border-radius: 8px;

  .sp-group {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: 1;

    .group-title {
      flex-shrink: 0;
      font-size: 11px;
      font-weight: 500;
      color: var(--mc-text-secondary);
    }

    .field {
      display: flex;
      align-items: center;
      gap: 6px;

      .unit {
        font-size: 11px;
        color: var(--mc-text-secondary);
      }
    }
  }

  .sp-divider {
    flex-shrink: 0;
    width: 1px;
    background: var(--mc-border-color, rgba(128, 128, 128, 0.25));
  }

  :deep(.el-input-number) {
    width: 72px;
  }

  .font-select {
    width: 120px;
  }
}

.timeline-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 76px;
  border: 1px dashed rgba(255, 255, 255, 0.14);
  border-radius: 6px;
  font-size: 13px;
  color: var(--mc-text-secondary);

  .empty-sub {
    font-size: 11px;
    opacity: 0.6;
  }
}

.footer-left {
  display: flex;
  align-items: center;
  flex: 1;
  justify-content: flex-start;

  .footer-tip {
    font-size: 12px;
    color: var(--mc-text-secondary);
  }
}

.timeline-block {
  .timeline-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 6px;
    font-size: 12px;
    color: var(--mc-text-secondary);

    .head-label {
      font-weight: 500;
      color: var(--mc-text-primary);
    }

    .head-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
  }

  .timeline {
    position: relative;
    display: flex;
    border-radius: 6px;
    background: rgba(128, 128, 128, 0.12);
    overflow-y: auto;
    overflow-x: hidden;
    cursor: default;
    user-select: none;
    touch-action: none;

    /* 轨道编号列（在轨道外） */
    .timeline-gutter {
      flex-shrink: 0;
      width: 30px;
      border-right: 1px solid rgba(128, 128, 128, 0.25);

      .gutter-no {
        display: flex;
        align-items: center;
        justify-content: center;
        height: 30px;
        margin-bottom: 4px;
        font-size: 11px;
        color: var(--mc-text-secondary);
        pointer-events: none;
      }
    }

    /* 时间刻度区 */
    .timeline-scale {
      position: relative;
      flex: 1;
      min-width: 0;

      .track-row {
        position: relative;
        height: 30px;
        margin-bottom: 4px;
        border-radius: 4px;
        background: rgba(255, 255, 255, 0.04);

        &.active {
          background: rgba(133, 206, 97, 0.12);
        }

        .track-seg {
          position: absolute;
          top: 3px;
          bottom: 3px;
          min-width: 14px;
          border-radius: 4px;
          background: var(--mc-card-stroke-active, #85ce61);
          opacity: 0.8;
          overflow: hidden;
          display: flex;
          align-items: center;
          padding: 0 8px;
          box-sizing: border-box;

          &.active {
            opacity: 1;
            box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.6);
          }

          .seg-handle {
            position: absolute;
            top: 2px;
            bottom: 2px;
            width: 4px;
            border-radius: 2px;
            background: rgba(255, 255, 255, 0.9);
            pointer-events: none;

            &.seg-handle-l {
              left: 2px;
            }

            &.seg-handle-r {
              right: 2px;
            }
          }

          .seg-text {
            font-size: 12px;
            font-weight: 500;
            color: #fff;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            pointer-events: none;
            text-shadow: 0 1px 2px rgba(0, 0, 0, 0.4);
          }

          .track-edit-input {
            width: 100%;
            border: none;
            outline: none;
            background: transparent;
            color: #fff;
            font-size: 12px;
            font-weight: 500;
            font-family: inherit;
            padding: 0;
            border-bottom: 1px solid #fff;
          }
        }
      }

      .playhead {
        position: absolute;
        top: 0;
        bottom: 0;
        width: 2px;
        margin-left: -1px;
        background: #f56c6c;
        z-index: 3;
        pointer-events: none;
      }
    }
  }
}
</style>