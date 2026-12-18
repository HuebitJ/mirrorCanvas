<script setup lang="ts">
/**
 * 生成历史卡片网格面板（文本/图像/视频/音频基础节点通用）。
 *
 * 由工具宿主在点击节点左上角「卡牌叠层角标」时挂载：
 * - 面板以 position:fixed 定位在节点卡片外侧（优先右侧，空间不足时落到下方/左上钳位）
 * - 以网格平铺展示全部历史版本（每张卡与节点卡片同比例，只读预览），可「应用」或「删除」
 * - 失去焦点（取消选中/切换节点/多选）时由宿主自动收起
 *
 * 纯展示 + 事件上抛，不直接改动画布数据（应用/删除由宿主调用 manager 接口）。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { GenHistoryEntry } from '../core/hbcanvas-types'
import { getAudioPeaks, peekAudioPeaks } from '../core/hbcanvas-audio-wave'
import { ensurePanelScrollbarStyle } from '../core/hbcanvas-panel-ui'

// 历史卡列表滚动区与节点输入面板共用同一套 6px 细滚动条样式
ensurePanelScrollbarStyle()

const props = defineProps<{
  /** 节点卡片屏幕矩形（position:fixed 定位用）；null 时隐藏 */
  rect: { x: number; y: number; width: number; height: number } | null
  /** 节点类型（决定缩略图内容形态） */
  kind: 'text' | 'image' | 'audio' | 'video'
  /** 历史条目（按时间升序） */
  entries: GenHistoryEntry[]
  /** 当前结果对应的条目 id（高亮标记） */
  currentId: string | null
  /** 画布缩放比例（保留字段，面板不随画布缩放，保持可读） */
  zoom?: number
  /** 预览模式：仅展示，不可操作 */
  previewMode: boolean
}>()

const emit = defineEmits<{
  /** 应用某历史版本为当前结果 */
  (e: 'apply', entryId: string): void
  /** 删除某历史版本 */
  (e: 'remove', entryId: string): void
  /** 清空全部历史 */
  (e: 'clear'): void
  /** 关闭面板 */
  (e: 'close'): void
}>()

/** 面板与视口边缘的安全间距（文档要求四边至少 8px） */
const EDGE = 8
/** 单张历史卡基准宽度（与节点卡同宽 480，视觉上"同节点大小"） */
const CARD_MIN_W = 480
/** 卡片间距 */
const CARD_GAP = 12
/** 面板内边距（左右各 12） */
const PANEL_PAD = 24
/** 面板最小可用高度：低于该值时改为向上翻转，避免只剩一条缝 */
const MIN_PANEL_H = 220

/** 面板布局（自动翻转 + 视口夹取 + 高度上限），与节点卡片屏幕矩形联动 */
const placement = computed<{
  side: 'right' | 'left' | 'below' | 'above'
  left: number
  top: number
  bottom?: number
  width: number
  maxHeight: number
}>(() => {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720
  const r = props.rect
  if (!r) {
    const width = Math.max(320, Math.min(1200, vw - EDGE * 2))
    return { side: 'right', left: EDGE, top: EDGE, width, maxHeight: vh - EDGE * 2 }
  }
  const rightRoom = vw - (r.x + r.width) - EDGE
  const leftRoom = r.x - EDGE
  const minW = Math.min(CARD_MIN_W + PANEL_PAD, vw - EDGE * 2)
  // 自动翻转：优先右侧 → 左侧 → 下方/上方（仅当该侧有足够高度时才翻转，否则下方并夹取到视口）
  const belowRoom = vh - (r.y + r.height) - EDGE
  const aboveRoom = r.y - EDGE
  let side: 'right' | 'left' | 'below' | 'above'
  if (rightRoom >= minW) side = 'right'
  else if (leftRoom >= minW) side = 'left'
  else if (belowRoom >= MIN_PANEL_H) side = 'below'
  else if (aboveRoom >= MIN_PANEL_H) side = 'above'
  else side = 'below'
  // 可用宽度决定列数（1~3 列），窄窗口下列宽自动压缩
  const room = side === 'right' ? rightRoom : side === 'left' ? leftRoom : vw - EDGE * 2
  const cols = Math.max(1, Math.min(3, Math.floor((Math.max(room, minW) + CARD_GAP) / (CARD_MIN_W + CARD_GAP))))
  let width = Math.min(cols * CARD_MIN_W + (cols - 1) * CARD_GAP + PANEL_PAD, Math.max(room, minW))
  width = Math.max(Math.min(width, vw - EDGE * 2), Math.min(minW, vw - EDGE * 2))
  // 水平定位后夹取到视口内
  let left: number
  if (side === 'right') left = r.x + r.width + EDGE
  else if (side === 'left') left = r.x - width - EDGE
  else left = r.x + r.width / 2 - width / 2
  left = Math.max(EDGE, Math.min(left, Math.max(EDGE, vw - width - EDGE)))
  // 向上翻转：以底边贴住节点上方，高度上限为节点上方可用高度
  if (side === 'above') {
    return {
      side,
      left,
      top: EDGE,
      bottom: Math.max(EDGE, vh - r.y + 12),
      width,
      maxHeight: Math.max(120, aboveRoom - 12)
    }
  }
  let top = side === 'below' ? r.y + r.height + 12 : r.y
  top = Math.max(EDGE, Math.min(top, Math.max(EDGE, vh - MIN_PANEL_H - EDGE)))
  return { side, left, top, width, maxHeight: Math.max(120, vh - top - EDGE) }
})

/** 面板定位样式 */
const panelStyle = computed(() => {
  const p = placement.value
  const style: Record<string, string> = {
    left: `${p.left}px`,
    width: `${p.width}px`,
    maxHeight: `${p.maxHeight}px`
  }
  if (p.bottom !== undefined) style.bottom = `${p.bottom}px`
  else style.top = `${p.top}px`
  return style
})

/** 面板根节点：打开时聚焦，Esc 才能在面板内被捕获并阻止冒泡到画布快捷键 */
const panelRef = ref<HTMLElement | null>(null)

/** 打开（rect 由 null 变为有效矩形）时把焦点移入面板 */
watch(
  () => !!props.rect,
  open => {
    if (!open) return
    void nextTick(() => panelRef.value?.focus({ preventScroll: true }))
  },
  { immediate: true }
)

/** 面板内键盘：Esc 关闭面板并阻止冒泡（避免同时触发画布清空选中） */
function onPanelKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  e.preventDefault()
  e.stopPropagation()
  emit('close')
}

/** 时间戳 → HH:mm:ss */
function fmtTime(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => n.toString().padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 模式标签 */
function modeLabel(entry: GenHistoryEntry): string {
  if (!entry.mode) return ''
  const map: Record<string, string> = {
    text: '文本',
    audio: '语音',
    'text-to-image': '文生图',
    'image-to-image': '图生图',
    'text-to-video': '文生视频',
    'image-to-video': '图生视频'
  }
  return map[entry.mode] ?? entry.mode
}

/** 文本条目的摘要（列表缩略展示） */
function textSummary(entry: GenHistoryEntry): string {
  const t = (entry.text ?? '').replace(/\s+/g, ' ').trim()
  return t.length > 160 ? `${t.slice(0, 160)}…` : t
}

/** 缩略图加载失败的条目 id：地址不可用（如跨域被沙箱中止 / 签名过期），需明确提示而不是显示破图 */
const brokenIds = ref<Set<string>>(new Set())
function markBroken(id: string): void {
  const next = new Set(brokenIds.value)
  next.add(id)
  brokenIds.value = next
}
function isBroken(id: string): boolean {
  return brokenIds.value.has(id)
}

/* -------------------- 音频条目：紧凑波形播放器 -------------------- */

/** 每个条目解析后的峰值（与画布音频节点共用解码缓存，避免重复解码） */
const audioPeaks = ref<Record<string, number[]>>({})
const audioEls = new Map<string, HTMLAudioElement>()
const playingId = ref<string | null>(null)
const audioTime = ref<Record<string, number>>({})
const audioDur = ref<Record<string, number>>({})

/** 历史卡里的波形柱数量（比画布卡少，保证小尺寸下不糊成一片） */
const AUDIO_WAVE_BARS = 96

/** 把峰值数组按固定柱数降采样（取区间最大值），保证轮廓清晰 */
function samplePeaks(peaks: number[], count = AUDIO_WAVE_BARS): number[] {
  if (peaks.length <= count) return peaks
  const out: number[] = []
  const bucket = peaks.length / count
  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * bucket)
    const end = Math.max(start + 1, Math.floor((i + 1) * bucket))
    let max = 0
    for (let j = start; j < end && j < peaks.length; j++) {
      if (peaks[j] > max) max = peaks[j]
    }
    out.push(max)
  }
  return out
}

/** 音频元素按条目懒创建：只预加载元数据（拿时长/失败标记），不主动下载整段音频 */
function getAudioEl(entry: GenHistoryEntry): HTMLAudioElement | null {
  if (!entry.url || typeof Audio === 'undefined') return null
  const exist = audioEls.get(entry.id)
  if (exist) return exist
  const id = entry.id
  const el = new Audio(entry.url)
  el.preload = 'metadata'
  const syncDuration = () => {
    const d = el.duration
    audioDur.value = { ...audioDur.value, [id]: Number.isFinite(d) ? d : 0 }
  }
  el.addEventListener('loadedmetadata', syncDuration)
  el.addEventListener('durationchange', syncDuration)
  el.addEventListener('timeupdate', () => {
    const d = el.duration
    audioTime.value = { ...audioTime.value, [id]: el.currentTime }
    // 兜底：个别格式/地址在 loadedmetadata 时拿不到时长，播放中再补一次，避免一直显示 0:00
    if (Number.isFinite(d) && d > 0) {
      audioDur.value = { ...audioDur.value, [id]: d }
    }
  })
  el.addEventListener('ended', () => {
    if (playingId.value === id) playingId.value = null
  })
  el.addEventListener('error', () => markBroken(id))
  audioEls.set(entry.id, el)
  return el
}

function pauseAll(): void {
  audioEls.forEach(el => el.pause())
  playingId.value = null
}

/** 试听：同一时刻只允许一条历史在播，避免多条音频叠加 */
function togglePlay(entry: GenHistoryEntry): void {
  const el = getAudioEl(entry)
  if (!el) return
  if (playingId.value === entry.id) {
    el.pause()
    playingId.value = null
    return
  }
  audioEls.forEach((other, id) => {
    if (id !== entry.id) other.pause()
  })
  playingId.value = entry.id
  void el.play().catch(() => {
    playingId.value = null
    markBroken(entry.id)
  })
}

/** 点击/拖动波形定位播放进度（不触发卡片"应用版本"） */
function seekTo(entry: GenHistoryEntry, e: PointerEvent): void {
  const el = getAudioEl(entry)
  if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const ratio = Math.min(1, Math.max(0, (e.clientX - box.left) / Math.max(1, box.width)))
  el.currentTime = ratio * el.duration
  audioTime.value = { ...audioTime.value, [entry.id]: el.currentTime }
}

function progressOf(entry: GenHistoryEntry): number {
  const dur = audioDur.value[entry.id] || 0
  const cur = audioTime.value[entry.id] || 0
  return dur > 0 ? Math.min(1, Math.max(0, cur / dur)) : 0
}

function fmtDuration(sec: number): string {
  const s = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0
  return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`
}

/** SVG 波形路径：每根柱一条子路径；无峰值时退化成一条居中细线 */
function wavePath(entry: GenHistoryEntry): string {
  const raw = audioPeaks.value[entry.id]
  if (!raw || !raw.length) return 'M0 11.3h100v1.4H0z'
  const peaks = samplePeaks(raw)
  const step = 100 / peaks.length
  const barW = Math.max(0.35, step * 0.6)
  let d = ''
  for (let i = 0; i < peaks.length; i++) {
    const h = Math.max(0.8, peaks[i] * 10)
    const x = i * step + (step - barW) / 2
    d += `M${x.toFixed(2)} ${(12 - h).toFixed(2)}h${barW.toFixed(2)}v${(h * 2).toFixed(2)}h${(-barW).toFixed(2)}z`
  }
  return d
}

// 音频条目：优先用已解码缓存，否则异步解析；同时建元素拿时长与坏链标记
watch(
  () => props.entries.map(e => `${e.id}:${e.url ?? ''}`).join('|'),
  () => {
    if (props.kind !== 'audio') return
    // 已被删掉/换掉的条目停止播放，避免残留声音
    if (playingId.value && !props.entries.some(e => e.id === playingId.value)) {
      pauseAll()
    }
    props.entries.forEach(entry => {
      if (!entry.url) return
      getAudioEl(entry)
      if (audioPeaks.value[entry.id]) return
      const cached = peekAudioPeaks(entry.url)
      if (cached && cached.length) {
        audioPeaks.value = { ...audioPeaks.value, [entry.id]: cached }
        return
      }
      void getAudioPeaks(entry.url).then(peaks => {
        if (!peaks || !peaks.length) return
        audioPeaks.value = { ...audioPeaks.value, [entry.id]: peaks }
      })
    })
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  pauseAll()
  audioEls.clear()
})

/**
 * 卡片按压起点：用于「按下 → 抬起」配对判定点击。
 *
 * 为什么不依赖 click：节点每次重建（operations.updateNode = removeNode + renderNode）期间
 * getCardScreenRect 会瞬时返回 null，宿主的面板 rect 随之为空 → 面板 v-if 翻转，
 * 卡片 DOM 被卸载重挂。此时用户正处于"按下未抬起"状态，浏览器不会对**新**元素派发 click
 * （click 只发给按下与抬起目标的最近公共祖先），于是表现为「点了完全没反应、也没有任何提示」。
 * 用 pointerdown + pointerup 配对可彻底规避：即便 DOM 被换新，抬起落在新元素上照样能应用。
 */
const press = ref<{ id: string; x: number; y: number } | null>(null)

/**
 * 按下时对元素设置「指针捕获」。
 *
 * 这是"自适应布局时点击没反应"的第二个成因：面板定位/列数会随节点卡片矩形变化而重算
 * （左右侧切换、单列/多列切换），重算会让整块面板在屏幕上**位移**。若指针已按下，
 * 抬起时指针下方已经换了别的元素 → pointerup 落到别处 → 本次点击彻底丢失。
 * 设置指针捕获后，后续 pointer 事件（含 pointerup）一律投递到捕获元素，
 * 与元素当前是否还在指针下方无关，因此重排/位移都不会再丢点击。
 */
function tryPointerCapture(e: PointerEvent): void {
  const el = e.currentTarget as HTMLElement | null
  if (el && typeof el.setPointerCapture === 'function') {
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      /* 个别元素/环境不支持指针捕获，忽略（有 pointerdown/up 配对兜底） */
    }
  }
}

function onCardPointerDown(entryId: string, e: PointerEvent): void {
  press.value = { id: entryId, x: e.clientX, y: e.clientY }
  console.info('[genHistory] card pointerdown', entryId)
  tryPointerCapture(e)
}

/** 卡片内播放器/按钮自身的按下：同样设置捕获并阻止冒泡，避免与卡片层级重复触发 */
function onActionPointerDown(entryId: string, e: PointerEvent): void {
  press.value = { id: entryId, x: e.clientX, y: e.clientY }
  tryPointerCapture(e)
}

/** 指针被取消（如系统手势接管）时清空配对状态，避免残留导致误判 */
function clearPress(): void {
  press.value = null
}

function onCardPointerUp(entryId: string, e: PointerEvent): void {
  const p = press.value
  press.value = null
  if (!p || p.id !== entryId) return
  // 位移超阈值视为拖动/滚动取卡，不当作点击，避免误切版本
  if (Math.abs(e.clientX - p.x) > 6 || Math.abs(e.clientY - p.y) > 6) return
  console.info('[genHistory] card pointerup → apply', entryId)
  emit('apply', entryId)
}
</script>

<template>
  <!-- Teleport 到 body：避免被宿主的 overflow:hidden / transform 祖先裁剪，
       同时保证 fixed 定位始终以视口为基准（与边界夹取算法一致） -->
  <Teleport to="body">
    <div
      v-if="rect && !previewMode"
      ref="panelRef"
      class="gh-panel"
      tabindex="-1"
      :style="panelStyle"
      @keydown="onPanelKeydown"
    >
    <div class="gh-head">
      <span class="gh-title">生成历史 · {{ entries.length }}</span>
      <span class="gh-spacer" />
      <button class="gh-btn ghost" @click="emit('clear')">清空</button>
      <button class="gh-btn ghost" @click="emit('close')">关闭</button>
    </div>

    <div class="gh-grid mc-thin-scrollbar">
      <div
        v-for="(entry, i) in entries"
        :key="entry.id"
        class="gh-card gh-clickable"
        :class="{ current: entry.id === currentId }"
        :title="entry.url ? `点击切换为该版本\n${entry.url}` : '点击切换为该版本'"
        @pointerdown="onCardPointerDown(entry.id, $event)"
        @pointerup="onCardPointerUp(entry.id, $event)"
        @pointercancel="clearPress"
      >
        <div class="gh-thumb" :class="`k-${kind}`">
          <!-- 图像条目：真实缩略图（点击图片即应用该版本，由卡片 click 冒泡处理） -->
          <img
            v-if="kind === 'image' && entry.url"
            :src="entry.url"
            alt=""
            @error="markBroken(entry.id)"
          />
          <!-- 视频条目：可直接播放（原生控件：播放/暂停/进度/音量/全屏）。
               点击视频画面 = 应用该版本（此前用 @click.stop 只做播放，导致用户点"封面"毫无反应）；
               原生控件（播放键等）在 UA shadow root 内，不会冒泡到视频元素，因此点播放键仍只播放不切换 -->
          <video
            v-else-if="kind === 'video' && entry.url"
            :src="entry.url"
            controls
            preload="metadata"
            playsinline
            @pointerdown.stop="onActionPointerDown(entry.id, $event)"
            @pointerup.stop="emit('apply', entry.id)"
          />
          <!-- 音频条目：紧凑播放器（试听按钮 + 真实波形 + 时长），不再用原生控件撑满整块空白；
               按钮/波形自行 stop，点其余区域仍按卡片逻辑应用该版本 -->
          <div v-else-if="kind === 'audio' && entry.url" class="gh-audio">
            <button
              class="gh-audio-btn"
              :title="playingId === entry.id ? '暂停试听' : '试听'"
              :aria-label="playingId === entry.id ? '暂停试听' : '试听'"
              @pointerdown.stop="onActionPointerDown(entry.id, $event)"
              @pointerup.stop="togglePlay(entry)"
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path v-if="playingId !== entry.id" class="tri" d="M7 4.6l8.4 5.4-8.4 5.4z" />
                <path v-else class="bars" d="M7 5v10M13 5v10" />
              </svg>
            </button>
            <div class="gh-audio-body">
              <div
                class="gh-audio-wave"
                title="点击波形定位播放位置"
                @pointerdown.stop="onActionPointerDown(entry.id, $event)"
                @pointerup.stop="seekTo(entry, $event)"
              >
                <svg viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
                  <path class="gh-wave-base" :d="wavePath(entry)" />
                  <g :clip-path="`url(#gh-audio-clip-${entry.id})`">
                    <path class="gh-wave-played" :d="wavePath(entry)" />
                  </g>
                  <defs>
                    <clipPath :id="`gh-audio-clip-${entry.id}`">
                      <rect x="0" y="0" :width="(progressOf(entry) * 100).toFixed(2)" height="24" />
                    </clipPath>
                  </defs>
                </svg>
              </div>
              <div class="gh-audio-foot">
                <span>{{ fmtDuration(audioTime[entry.id] || 0) }} / {{ fmtDuration(audioDur[entry.id] || 0) }}</span>
                <span class="gh-audio-tip">点波形定位</span>
              </div>
            </div>
          </div>
          <!-- 文本条目：文本摘要 -->
          <p v-else-if="kind === 'text'" class="gh-text">{{ textSummary(entry) }}</p>
          <!-- 无资源的兜底：类型图标 -->
          <span v-else class="gh-ic">{{ kind === 'audio' ? '♪' : '▧' }}</span>
          <!-- 缩略图加载失败：地址不可用（跨域被中止 / 签名过期），明确提示而不是显示破图 -->
          <span v-if="isBroken(entry.id)" class="gh-broken">地址不可用</span>
          <span class="gh-idx">#{{ i + 1 }}</span>
          <span v-if="entry.id === currentId" class="gh-now">当前</span>
        </div>

        <div class="gh-meta">
          <span class="gh-time">{{ fmtTime(entry.createdAt) }}</span>
          <span v-if="modeLabel(entry)" class="gh-mode">{{ modeLabel(entry) }}</span>
        </div>
        <p v-if="entry.prompt" class="gh-prompt" :title="entry.prompt">{{ entry.prompt }}</p>

        <div class="gh-actions">
          <button
            class="gh-icon-btn apply"
            :disabled="entry.id === currentId"
            title="应用为当前"
            aria-label="应用为当前"
            @pointerdown.stop="onActionPointerDown(entry.id, $event)"
            @pointerup.stop="emit('apply', entry.id)"
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M4.5 10.5l3.6 3.6 7.4-7.6" />
            </svg>
          </button>
          <button
            class="gh-icon-btn remove"
            title="删除该版本"
            aria-label="删除该版本"
            @pointerdown.stop="onActionPointerDown(entry.id, $event)"
            @pointerup.stop="emit('remove', entry.id)"
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M5 6.5h10M8.5 6.5V4h3v2.5M6.6 6.5l.8 9.9h5.2l.8-9.9" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
.gh-panel {
  position: fixed;
  /* 须盖住节点输入面板(1000)与节点快捷菜单(1000)，避免展开的版本列表被遮挡 */
  z-index: var(--mc-z-gen-history, 2700);
  background: var(--mc-panel-bg, #242424);
  border: 1px solid var(--mc-card-stroke, #3a3a3a);
  border-radius: 12px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
  padding: 12px;
  color: var(--mc-text-primary, #e5e7eb);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  /* 面板自身获得焦点（Esc 才能被捕获），不显示焦点描边 */
  outline: none;
}
.gh-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  font-size: 13px;
}
.gh-spacer {
  flex: 1;
}
/* 网格平铺：每行按可用宽度自适应列数（1~3 列），每列一张同节点大小的预览卡；
   窄窗口下列宽跟随面板宽度收缩，避免固定 440px 最小列宽把内容挤出面板 */
.gh-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(440px, 100%), 1fr));
  gap: 12px;
  overflow-y: auto;
  padding-right: 4px;
  min-height: 0;
}
.gh-card {
  position: relative;
  border: 1px solid var(--mc-card-stroke, #3a3a3a);
  border-radius: 12px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--mc-card-bg, #262626);
}
.gh-card.current {
  border-color: var(--mc-accent, #5b8ff9);
  box-shadow: 0 0 0 1px var(--mc-accent, #5b8ff9) inset;
}
/* 卡片主体点击 = 应用为当前：指针手势 + hover 描边提示可点（播放器/删除按钮已阻止冒泡） */
.gh-card.gh-clickable {
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.gh-card.gh-clickable:hover {
  border-color: var(--mc-accent, #5b8ff9);
}
.gh-card.gh-clickable.current {
  cursor: default;
}
/* 缩略图区：与节点卡 480×300 同比例（1.6），保持"同节点大小"的观感 */
.gh-thumb {
  position: relative;
  width: 100%;
  aspect-ratio: 1.6;
  border-radius: 8px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.04);
  display: flex;
  align-items: center;
  justify-content: center;
}
.gh-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
/* 视频条目：铺满缩略区，保留原生播放控件 */
.gh-thumb video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
  display: block;
}
/* 音频条目：高度收敛为内容高度（不再按 1.6 比例撑出大片空白），顶部留出序号/当前徽标的位置 */
.gh-thumb.k-audio {
  aspect-ratio: auto;
  height: 96px;
  padding: 20px 14px 8px;
}
/* 紧凑播放器：试听按钮 + 波形 + 时长 */
.gh-audio {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
}
.gh-audio-btn {
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: var(--mc-text-primary, #fff);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.gh-audio-btn:hover {
  background: rgba(255, 255, 255, 0.12);
  border-color: var(--mc-accent, #22c55e);
}
.gh-audio-btn svg {
  width: 14px;
  height: 14px;
  display: block;
}
.gh-audio-btn .tri {
  fill: currentColor;
  stroke: none;
}
.gh-audio-btn .bars {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
}
.gh-audio-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.gh-audio-wave {
  width: 100%;
  height: 36px;
  cursor: pointer;
}
.gh-audio-wave svg {
  width: 100%;
  height: 100%;
  display: block;
}
/* 未播放部分用低对比灰，已播放部分用主色，波形本身就兼作进度条 */
.gh-wave-base {
  fill: rgba(255, 255, 255, 0.22);
}
.gh-wave-played {
  fill: var(--mc-accent, #22c55e);
}
.gh-audio-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  line-height: 1.2;
  color: var(--mc-text-secondary, #a3a3a3);
  font-variant-numeric: tabular-nums;
}
.gh-audio-tip {
  opacity: 0.7;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.gh-ic {
  font-size: 30px;
  color: var(--mc-placeholder-icon, #737373);
}
/* 缩略图地址不可用提示（跨域被中止 / 签名过期）：覆盖在缩略区中央，避免只显示破图无从判断 */
.gh-broken {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.4;
  white-space: nowrap;
  color: #fca5a5;
  background: rgba(0, 0, 0, 0.62);
  border: 1px solid rgba(252, 165, 165, 0.45);
  pointer-events: none;
}
.gh-text {
  margin: 0;
  padding: 10px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--mc-text-secondary, #9ca3af);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 7;
  -webkit-box-orient: vertical;
  align-self: stretch;
}
.gh-idx {
  position: absolute;
  left: 6px;
  top: 6px;
  /* 角标不拦截指针，避免遮挡视频播放控件 */
  pointer-events: none;
  padding: 1px 6px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 10px;
}
.gh-now {
  position: absolute;
  right: 6px;
  top: 6px;
  /* 角标不拦截指针，避免遮挡视频播放控件 */
  pointer-events: none;
  padding: 1px 6px;
  border-radius: 8px;
  background: var(--mc-accent, #5b8ff9);
  color: #fff;
  font-size: 10px;
}
.gh-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--mc-text-secondary, #9ca3af);
  font-size: 11px;
}
.gh-mode {
  padding: 0 6px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
}
.gh-prompt {
  margin: 0;
  /* 右侧留白，避免文字压到右下角浮动的操作按钮 */
  padding-right: 66px;
  font-size: 11px;
  line-height: 1.3;
  color: var(--mc-text-secondary, #9ca3af);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
/* 操作按钮浮动在卡片右下角：默认弱化隐藏，卡片 hover / 键盘聚焦时浮现，不占版面 */
.gh-actions {
  position: absolute;
  right: 8px;
  bottom: 8px;
  display: flex;
  gap: 4px;
  opacity: 0;
  transform: translateY(2px);
  transition: opacity 0.16s ease, transform 0.16s ease;
}
.gh-card:hover .gh-actions,
.gh-card:focus-within .gh-actions {
  opacity: 1;
  transform: none;
}
.gh-icon-btn {
  width: 26px;
  height: 26px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  border: 1px solid var(--mc-card-stroke, #3a3a3a);
  background: rgba(20, 20, 20, 0.72);
  color: var(--mc-text-primary, #e5e7eb);
  cursor: pointer;
}
.gh-icon-btn svg {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.gh-icon-btn:hover {
  background: rgba(45, 45, 45, 0.92);
}
.gh-icon-btn.apply:hover {
  border-color: var(--mc-accent, #5b8ff9);
  color: var(--mc-accent, #5b8ff9);
}
.gh-icon-btn.remove:hover {
  border-color: #f56c6c;
  color: #f56c6c;
}
.gh-icon-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.gh-icon-btn:disabled:hover {
  background: rgba(20, 20, 20, 0.72);
  border-color: var(--mc-card-stroke, #3a3a3a);
  color: var(--mc-text-primary, #e5e7eb);
}
.gh-btn {
  flex: 1;
  height: 26px;
  border-radius: 6px;
  border: 1px solid var(--mc-card-stroke, #3a3a3a);
  background: transparent;
  color: var(--mc-text-primary, #e5e7eb);
  cursor: pointer;
  font-size: 12px;
}
.gh-btn:hover {
  background: rgba(255, 255, 255, 0.06);
}
.gh-btn.ghost {
  flex: none;
  padding: 0 10px;
}
</style>
