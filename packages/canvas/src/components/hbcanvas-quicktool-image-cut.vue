<script setup lang="ts">
/**
 * 图像节点"剪裁"弹窗
 * 使用开源组件 cropperjs 在弹窗内进行图像裁剪，支持常见比例预设。
 * 确认后通过 getCroppedCanvas 输出裁剪结果 dataURL 作为新的 mediaUrl。
 */
import { ref, watch, computed, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus'
import HbCanvasQuicktoolToolCreditBadge from './hbcanvas-quicktool-tool-credit-badge.vue'
import Cropper from 'cropperjs'
import 'cropperjs/dist/cropper.css'
import type { CanvasNodeData } from '../core/hbcanvas-types'
import { useResolvedMediaUrl } from '../core/hbcanvas-media-utils'

const props = defineProps<{
  modelValue: boolean
  node: CanvasNodeData | null
}>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  confirm: [id: string, patch: Partial<CanvasNodeData>]
}>()

/** 比例预设：label 显示文本，ratio 数值（0 表示自由比例） */
const aspectPresets: { label: string; ratio: number }[] = [
  { label: '1:1', ratio: 1 },
  { label: '4:3', ratio: 4 / 3 },
  { label: '3:4', ratio: 3 / 4 },
  { label: '16:9', ratio: 16 / 9 },
  { label: '9:16', ratio: 9 / 16 },
  { label: '1:2', ratio: 1 / 2 },
  { label: '2:1', ratio: 2 },
  { label: '自由', ratio: 0 }
]

const imgRef = ref<HTMLImageElement | null>(null)
let cropper: Cropper | null = null
const activeRatio = ref(0)

/** 解析 302 跳转地址（blob objectURL），避免跨域/COS 错误导致图片加载失败 */
const resolvedSrc = useResolvedMediaUrl(computed(() => props.node?.mediaUrl || null), 'image')

function close() {
  emit('update:modelValue', false)
}

/** 初始化 cropper（幂等：已存在则跳过，避免 src 切换重触发重复创建） */
function initCropper() {
  if (cropper) return
  if (!imgRef.value || !props.node?.mediaUrl) return
  cropper = new Cropper(imgRef.value, {
    aspectRatio: activeRatio.value || undefined,
    viewMode: 1,
    autoCropArea: 0.8,
    dragMode: 'move',
    background: true,
    center: true,
    guides: true,
    highlight: false,
    movable: true,
    rotatable: true,
    scalable: true,
    zoomable: true,
    zoomOnWheel: true,
    minContainerWidth: 520,
    minContainerHeight: 320
  })
}

function destroyCropper() {
  if (cropper) {
    cropper.destroy()
    cropper = null
  }
}

/** 图片加载完成后再初始化（异步解析的远端 url 必须等图真正就绪，Cropper 才能正常工作） */
function onImageLoad() {
  initCropper()
}

/** 切换比例预设 */
function applyAspect(ratio: number) {
  activeRatio.value = ratio
  cropper?.setAspectRatio(ratio || 0)
}

/**
 * 重置裁剪（旋转/缩放/镜像/裁剪框全部还原到初始）。
 * cropperjs 的 reset() 对已应用 rotate/scale 的实例还原不完整，
 * 这里改为销毁后重建 cropper，确保状态彻底还原。
 */
function resetCrop() {
  if (cropper) {
    destroyCropper()
    // destroy 后清理原 img 可能残留的内联样式，避免下次初始化异常
    const img = imgRef.value
    if (img) {
      img.style.transform = ''
      img.style.width = ''
      img.style.height = ''
      img.style.left = ''
      img.style.top = ''
    }
    flipHState.value = false
    flipVState.value = false
    activeRatio.value = 0
    // 等一帧确保 DOM 还原完成后再重建
    requestAnimationFrame(() => {
      const el = imgRef.value
      if (el && el.complete && el.naturalWidth > 0) initCropper()
    })
    return
  }
  // 图片仍在就绪窗口期（cropper 为 null），等待 <img> 就绪后初始化
  requestAnimationFrame(() => {
    const img = imgRef.value
    if (img && img.complete && img.naturalWidth > 0) initCropper()
  })
}

const flipHState = ref(false)
const flipVState = ref(false)

/** 逆时针旋转 90° */
function rotateLeft() {
  cropper?.rotate(-90)
}

/** 顺时针旋转 90° */
function rotateRight() {
  cropper?.rotate(90)
}

/** 水平镜像翻转 */
function toggleFlipH() {
  flipHState.value = !flipHState.value
  cropper?.scaleX(flipHState.value ? -1 : 1)
}

/** 垂直镜像翻转 */
function toggleFlipV() {
  flipVState.value = !flipVState.value
  cropper?.scaleY(flipVState.value ? -1 : 1)
}

/** 确认裁剪 */
function handleConfirm() {
  if (!props.node) return
  if (!cropper || !props.node.mediaUrl) {
    ElMessage.warning('当前节点没有可裁剪的图片')
    return
  }
  let canvas: HTMLCanvasElement | null = null
  try {
    canvas = cropper.getCroppedCanvas({
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high'
    })
  } catch {
    // 图片未就绪 / 跨域污染等导致无法输出，按未就绪处理
    canvas = null
  }
  if (!canvas) {
    ElMessage.error('图片尚未加载完成，请稍后重试')
    return
  }
  let dataUrl: string
  try {
    dataUrl = canvas.toDataURL('image/png')
  } catch {
    ElMessage.error('图片加载受限，无法裁剪，请稍后重试')
    return
  }
  // 附带裁剪输出实际像素尺寸，宿主据此计算新节点宽高，避免沿用源卡片固定尺寸导致拉伸变形
  emit('confirm', props.node.id, { mediaUrl: dataUrl, width: canvas.width, height: canvas.height })
  ElMessage.success('裁剪完成')
  close()
}

watch(
  () => props.modelValue,
  val => {
    if (val) {
      // 等待弹窗 DOM 渲染：图片已就绪（缓存/同步源）直接初始化，
      // 否则等待 <img> 的 @load 事件（异步解析的远端 url 就绪后触发）
      requestAnimationFrame(() => {
        const img = imgRef.value
        if (img && img.complete && img.naturalWidth > 0) initCropper()
      })
    } else {
      destroyCropper()
    }
  }
)

onBeforeUnmount(destroyCropper)
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="图像剪裁"
    width="720px"
    append-to-body
    :lock-scroll="false"
    @update:model-value="close"
    @closed="destroyCropper"
  >
    <div v-if="node">
      <div class="crop-stage">
        <div class="crop-viewport">
          <img
            v-if="node.mediaUrl"
            ref="imgRef"
            :src="resolvedSrc"
            class="crop-image"
            alt="待裁剪图片"
            @load="onImageLoad"
          />
          <div v-else class="crop-empty">
            <p>当前节点没有可裁剪的图片</p>
            <p class="crop-empty-sub">请先在节点中上传或生成图片</p>
          </div>
        </div>
      </div>

      <div class="crop-toolbar">
        <div class="ratio-group">
          <span class="ratio-label">比例</span>
          <button
            v-for="p in aspectPresets"
            :key="p.label"
            class="ratio-btn"
            :class="{ active: activeRatio === p.ratio }"
            @click="applyAspect(p.ratio)"
          >
            {{ p.label }}
          </button>
        </div>
        <div class="action-group">
          <el-button size="small" title="重置" @click="resetCrop">重置</el-button>
        </div>
        <div class="flip-group">
          <button class="flip-btn" title="逆时针旋转" @click="rotateLeft">⟲</button>
          <button class="flip-btn" title="顺时针旋转" @click="rotateRight">⟳</button>
          <button class="flip-btn" :class="{ active: flipHState }" title="水平镜像" @click="toggleFlipH">
            水平
          </button>
          <button class="flip-btn" :class="{ active: flipVState }" title="垂直镜像" @click="toggleFlipV">
            垂直
          </button>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button @click="close">取消</el-button>
      <HbCanvasQuicktoolToolCreditBadge :credits="0" style="margin-right: 12px" />
      <el-button type="primary" :disabled="!node?.mediaUrl" @click="handleConfirm">
        确认裁剪
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.crop-stage {
  padding: 4px;
  border-radius: 8px;
  background: var(--mc-bg-secondary);
}

.crop-viewport {
  width: 100%;
  height: 380px;
  overflow: hidden;
  border-radius: 6px;
  background:
    repeating-conic-gradient(#2a2a2a 0% 25%, #1f1f1f 0% 50%) 50% / 16px 16px;
}

.crop-image {
  display: block;
  max-width: 100%;
  max-height: 380px;
}

.crop-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--mc-text-secondary);
  font-size: 14px;
  gap: 6px;

  .crop-empty-sub {
    font-size: 12px;
    opacity: 0.7;
  }
}

.crop-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
}

.ratio-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;

  .ratio-label {
    font-size: 12px;
    color: var(--mc-text-secondary);
    margin-right: 4px;
  }

  .ratio-btn {
    padding: 4px 10px;
    border: 1px solid var(--mc-card-stroke, #3a3a3a);
    border-radius: 4px;
    background: transparent;
    color: var(--mc-text-primary, #e5e7eb);
    font-size: 12px;
    cursor: pointer;
    transition: all 0.15s;

    &:hover {
      border-color: var(--mc-card-stroke-active, #85ce61);
    }

    &.active {
      border-color: var(--mc-card-stroke-active, #85ce61);
      background: rgba(133, 206, 97, 0.15);
      color: var(--mc-card-stroke-active, #85ce61);
    }
  }
}

.action-group {
  flex-shrink: 0;
}

.flip-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;

  .flip-btn {
    width: 36px;
    height: 28px;
    padding: 0;
    border: 1px solid var(--mc-card-stroke, #3a3a3a);
    border-radius: 4px;
    background: transparent;
    color: var(--mc-text-primary, #e5e7eb);
    font-size: 12px;
    cursor: pointer;
    transition: all 0.15s;
    white-space: nowrap;

    &:hover {
      border-color: var(--mc-card-stroke-active, #85ce61);
    }

    &.active {
      border-color: var(--mc-card-stroke-active, #85ce61);
      background: rgba(133, 206, 97, 0.15);
      color: var(--mc-card-stroke-active, #85ce61);
    }
  }
}
</style>