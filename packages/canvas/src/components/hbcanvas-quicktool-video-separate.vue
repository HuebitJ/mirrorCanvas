<script setup lang="ts">
/**
 * 视频节点"音视频分离"弹窗
 * 顶部：视频预览。
 * 中部：点击"开始分离"，将源视频分离为视频轨道（无声）与音频轨道（纯音频），
 *       以两个结果卡片展示，可各自主播预览 / 下载。
 * 本组件只负责展示与分离，实际创建节点由外层 EditorView 执行。
 */
import { ref, watch, computed, onBeforeUnmount } from 'vue'
import type { CanvasNodeData } from '../core/hbcanvas-types'
import { resolveMediaUrl, useResolvedMediaUrl } from '../core/hbcanvas-media-utils'
import { separateVideoAudio } from '../core/tools/custom_video_separate_util'
import HbCanvasQuicktoolToolCreditBadge from './hbcanvas-quicktool-tool-credit-badge.vue'

const props = defineProps<{
  modelValue: boolean
  node: CanvasNodeData | null
}>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  confirm: [id: string, videoDataUrl: string, audioDataUrl: string | null]
}>()

const playerRef = ref<HTMLVideoElement | null>(null)
const isProcessing = ref(false)
const videoResult = ref('')
const audioResult = ref('')
const errorMsg = ref('')

/** 预览地址：解析 302 跳转（blob/最新直链），避免跨域/COS 错误导致视频无法加载 */
const resolvedSrc = useResolvedMediaUrl(computed(() => props.node?.mediaUrl || null), 'video')

function close() {
  pause()
  emit('update:modelValue', false)
}

function pause() {
  playerRef.value?.pause()
}

/** 开始分离音视频 */
async function runSeparate() {
  const src = props.node?.mediaUrl
  if (!src || isProcessing.value) return
  isProcessing.value = true
  errorMsg.value = ''
  videoResult.value = ''
  audioResult.value = ''
  try {
    // 分离需 captureStream 重编码，必须同源：强制解析为 blob objectURL
    const target = await resolveMediaUrl(src, 'video', { forceBlob: true })
    const res = await separateVideoAudio(target)
    videoResult.value = res.videoDataUrl
    audioResult.value = res.audioDataUrl || ''
  } catch {
    errorMsg.value = '分离失败，请重试'
  } finally {
    isProcessing.value = false
  }
}

function download(url: string, filename: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
}

function confirm() {
  if (!props.node || !videoResult.value) return
  emit('confirm', props.node.id, videoResult.value, audioResult.value || null)
  close()
}

watch(
  () => props.modelValue,
  val => {
    if (val) {
      videoResult.value = ''
      audioResult.value = ''
      errorMsg.value = ''
      isProcessing.value = false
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
    title="音视频分离"
    width="720px"
    append-to-body
    lock-scroll
    @update:model-value="close"
  >
    <div v-if="node && node.mediaUrl" class="sep-panel">
      <!-- 视频预览 -->
      <div class="preview">
        <video ref="playerRef" :src="resolvedSrc" controls preload="metadata"></video>
      </div>

      <div class="actions">
        <el-button type="primary" :loading="isProcessing" @click="runSeparate">
          {{ isProcessing ? '分离中…' : '开始分离' }}
        </el-button>
        <span v-if="errorMsg" class="error">{{ errorMsg }}</span>
      </div>

      <!-- 分离结果 -->
      <div v-if="videoResult" class="results">
        <!-- 视频轨道 -->
        <div class="result-card">
          <div class="result-head">
            <span class="badge video">视频轨道</span>
            <span class="tip">无声视频</span>
          </div>
          <video :src="videoResult" controls class="result-media"></video>
          <div class="result-foot">
            <el-button size="small" @click="download(videoResult, `${node.name || '视频'}-视频轨.webm`)">
              下载
            </el-button>
          </div>
        </div>

        <!-- 音频轨道 -->
        <div class="result-card">
          <div class="result-head">
            <span class="badge audio">音频轨道</span>
            <span class="tip">{{ audioResult ? '纯音频' : '源视频无音轨' }}</span>
          </div>
          <audio v-if="audioResult" :src="audioResult" controls class="result-media"></audio>
          <div v-else class="no-audio">无可分离的音频轨道</div>
          <div class="result-foot">
            <el-button
              size="small"
              :disabled="!audioResult"
              @click="download(audioResult, `${node.name || '视频'}-音频轨.wav`)"
            >
              下载
            </el-button>
          </div>
        </div>
      </div>

      <el-empty v-else-if="!isProcessing" description="点击「开始分离」将视频分离为视频轨与音频轨" :image-size="60" />
    </div>

    <div v-else class="empty-state">
      <p>当前节点没有可分离的视频</p>
      <p class="empty-sub">请先上传或生成视频</p>
    </div>

    <template #footer>
      <HbCanvasQuicktoolToolCreditBadge :credits="0" style="margin-right: 12px" />
      <el-button type="primary" :disabled="!videoResult" @click="confirm">
        添加到画布
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.sep-panel {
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
    max-height: 260px;
    background: #000;
  }
}

.actions {
  display: flex;
  align-items: center;
  gap: 12px;

  .error {
    color: #f56c6c;
    font-size: 13px;
  }
}

.results {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.result-card {
  border: 1px solid var(--mc-border-color, #e5e7eb);
  border-radius: 8px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;

  .result-head {
    display: flex;
    align-items: center;
    gap: 8px;

    .badge {
      font-size: 12px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 4px;
      color: #fff;

      &.video {
        background: #409eff;
      }

      &.audio {
        background: #67c23a;
      }
    }

    .tip {
      font-size: 12px;
      color: var(--mc-text-secondary);
    }
  }

  .result-media {
    width: 100%;
    max-height: 120px;
    border-radius: 4px;
    background: #000;
  }

  .no-audio {
    height: 60px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--mc-text-secondary);
    font-size: 13px;
    background: rgba(128, 128, 128, 0.08);
    border-radius: 4px;
  }

  .result-foot {
    display: flex;
    justify-content: flex-end;
  }
}
</style>