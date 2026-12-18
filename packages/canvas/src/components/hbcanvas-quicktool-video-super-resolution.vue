<script setup lang="ts">
/**
 * 视频节点"超分"弹窗
 * 顶部：视频预览。
 * 中部：选择视频超分类型（通用/动漫/写实增强），选择目标分辨率（720P / 1080P / 2K / 4K）。
 * 底部：点击"确定添加"将超分结果作为新视频节点加入画布（由外层 tool-host 落位）。
 */
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import type { CanvasNodeData } from '../core/hbcanvas-types'
import { useResolvedMediaUrl } from '../core/hbcanvas-media-utils'
import HbCanvasQuicktoolToolCreditBadge from './hbcanvas-quicktool-tool-credit-badge.vue'

const props = defineProps<{
  modelValue: boolean
  node: CanvasNodeData | null
}>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  confirm: [id: string, type: string, resolution: string]
}>()

/** 视频超分类型选项 */
const SUPER_TYPES = [
  { value: 'general', label: '通用超分' },
  { value: 'anime', label: '动漫超分' },
  { value: 'realistic', label: '写实增强' }
] as const

/** 超分目标分辨率选项 */
const SUPER_RESOLUTIONS = ['1080P', '2K', '4K']

const superType = ref<string>('general')
const resolution = ref<string>('1080P')
const playerRef = ref<HTMLVideoElement | null>(null)

/** 超分单价（积分/秒），与定价页「视频超分」一致 */
const RESOLUTION_PRICE_PER_SEC: Record<string, number> = { '1080P': 10, '2K': 18, '4K': 36 }
/** 源视频时长（秒），由 video 元数据读取 */
const duration = ref(0)

/** 预估积分：单价 × 时长（元数据未就绪时先按 1 秒展示单价） */
const credits = computed(() => {
  const perSec = RESOLUTION_PRICE_PER_SEC[resolution.value] ?? 10
  if (!duration.value) return perSec
  return Math.max(1, Math.round(perSec * duration.value))
})

function onLoadedMetadata(e: Event) {
  const d = (e.target as HTMLVideoElement)?.duration
  duration.value = Number.isFinite(d) && d > 0 ? d : 0
}

/** 预览地址：解析 302 跳转（blob/最新直链），避免跨域/COS 错误导致视频无法加载 */
const resolvedSrc = useResolvedMediaUrl(computed(() => props.node?.mediaUrl || null), 'video')

function close() {
  pause()
  emit('update:modelValue', false)
}

function pause() {
  playerRef.value?.pause()
}

function confirm() {
  if (!props.node || !props.node.mediaUrl) return
  emit('confirm', props.node.id, superType.value, resolution.value)
  close()
}

watch(
  () => props.modelValue,
  val => {
    if (val) {
      superType.value = 'general'
      resolution.value = '1080P'
      duration.value = 0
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
    title="视频超分"
    width="640px"
    append-to-body
    lock-scroll
    @update:model-value="close"
  >
    <div v-if="node && node.mediaUrl" class="sr-panel">
      <!-- 视频预览 -->
      <div class="preview">
        <video
          ref="playerRef"
          :src="resolvedSrc"
          controls
          preload="metadata"
          @loadedmetadata="onLoadedMetadata"
        ></video>
      </div>

      <!-- 超分类型 -->
      <div class="option-row">
        <span class="option-label">超分类型</span>
        <div class="capsule-group">
          <button
            v-for="t in SUPER_TYPES"
            :key="t.value"
            class="capsule-btn"
            :class="{ active: superType === t.value }"
            @click="superType = t.value"
          >
            {{ t.label }}
          </button>
        </div>
      </div>

      <!-- 目标分辨率 -->
      <div class="option-row">
        <span class="option-label">目标分辨率</span>
        <div class="capsule-group">
          <button
            v-for="r in SUPER_RESOLUTIONS"
            :key="r"
            class="capsule-btn"
            :class="{ active: resolution === r }"
            @click="resolution = r"
          >
            {{ r }}
          </button>
        </div>
      </div>
    </div>

    <div v-else class="empty-state">
      <p>当前节点没有可超分的视频</p>
      <p class="empty-sub">请先上传或生成视频</p>
    </div>

    <template #footer>
      <HbCanvasQuicktoolToolCreditBadge :credits="credits" style="margin-right: 12px" />
      <el-button type="primary" :disabled="!node?.mediaUrl" @click="confirm">
        确定添加
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.sr-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: 62vh;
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

  video {
    display: block;
    width: 100%;
    max-height: 240px;
    background: #000;
  }
}

.option-row {
  display: flex;
  align-items: center;
  gap: 14px;

  .option-label {
    flex-shrink: 0;
    width: 72px;
    font-size: 13px;
    color: var(--mc-text-secondary);
  }

  .capsule-group {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;

    .capsule-btn {
      padding: 6px 18px;
      border: 1px solid var(--mc-border-color, #e5e7eb);
      border-radius: 999px;
      background: var(--mc-bg-tertiary, transparent);
      color: var(--mc-text-secondary);
      font-size: 13px;
      cursor: pointer;
      transition: all 0.2s ease;

      &:hover {
        color: var(--mc-text-primary);
        border-color: var(--mc-card-stroke-active, #85ce61);
      }

      &.active {
        color: #fff;
        background: var(--mc-card-stroke-active, #85ce61);
        border-color: var(--mc-card-stroke-active, #85ce61);
        font-weight: 500;
      }
    }
  }
}
</style>
