<script setup lang="ts">
/**
 * 视频节点"去除字幕"弹窗
 * 顶部：视频预览。
 * 中部：去除方式（智能去除）。
 * 底部：点击"确定添加"将去字幕结果作为新视频节点加入画布（由外层 tool-host 落位）。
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
  confirm: [id: string, method: string]
}>()

/** 去除字幕方式选项 */
const REMOVE_METHODS = [
  { value: 'smart', label: '智能去除' }
] as const

const method = ref<string>('smart')
const playerRef = ref<HTMLVideoElement | null>(null)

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
  emit('confirm', props.node.id, method.value)
  close()
}

watch(
  () => props.modelValue,
  val => {
    if (val) {
      method.value = 'smart'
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
    title="去除字幕"
    width="640px"
    append-to-body
    lock-scroll
    @update:model-value="close"
  >
    <div v-if="node && node.mediaUrl" class="rs-panel">
      <!-- 视频预览 -->
      <div class="preview">
        <video ref="playerRef" :src="resolvedSrc" controls preload="metadata"></video>
      </div>

      <!-- 去除方式 -->
      <div class="option-row">
        <span class="option-label">去除方式</span>
        <div class="capsule-group">
          <button
            v-for="m in REMOVE_METHODS"
            :key="m.value"
            class="capsule-btn"
            :class="{ active: method === m.value }"
            @click="method = m.value"
          >
            {{ m.label }}
          </button>
        </div>
      </div>
    </div>

    <div v-else class="empty-state">
      <p>当前节点没有可处理的视频</p>
      <p class="empty-sub">请先上传或生成视频</p>
    </div>

    <template #footer>
      <HbCanvasQuicktoolToolCreditBadge :credits="5" style="margin-right: 12px" />
      <el-button type="primary" :disabled="!node?.mediaUrl" @click="confirm">
        确定添加
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.rs-panel {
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
