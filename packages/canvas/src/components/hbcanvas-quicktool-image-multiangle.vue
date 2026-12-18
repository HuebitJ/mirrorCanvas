<script setup lang="ts">
/**
 * 图像节点"多角度"弹窗（镜头自由视角模式 + 参数控制面板）
 * 左侧 3D 视口：从相机视角观察圆角正方体上的源图，拖拽旋转视角、滚轮拉近拉远；
 * 右侧参数面板：H/V/Z 滑块精确控制镜头，实时提示词预览与一键生成。
 * 点击「生成多角度图片」→ 关闭面板，外层先出占位节点（loading）→ 调用图生图模型 → 回调写回结果。
 */
import { ref, computed, watch, onBeforeUnmount, nextTick } from 'vue'
import { ElMessage } from 'element-plus'
import type { CanvasNodeData } from '../core/hbcanvas-types'
import { useResolvedMediaUrl } from '../core/hbcanvas-media-utils'
import { MultiangleControl, type MultiangleState } from '../core/tools/custom_multiangle_control'
import HbCanvasQuicktoolToolCreditBadge from './hbcanvas-quicktool-tool-credit-badge.vue'

const props = defineProps<{
  modelValue: boolean
  node: CanvasNodeData | null
}>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  /** 点击生成：先关面板，由外层负责"出占位节点 + loading → 生成 → 回调填写" */
  confirm: [id: string, prompt: string]
}>()

const viewportRef = ref<HTMLElement | null>(null)
const control = ref<MultiangleControl | null>(null)
const state = ref<MultiangleState>({ azimuth: 0, elevation: 0, distance: 3 })

/** 解析 302 跳转地址，供 3D 场景展示源图 */
const resolvedSrc = useResolvedMediaUrl(computed(() => props.node?.mediaUrl || null), 'image')

const zhPrompt = computed(() => control.value?.generatePromptZh() ?? '正面 · 平视 · 中景')

watch(
  () => props.modelValue,
  async open => {
    if (!open) {
      disposeControl()
      return
    }
    await nextTick()
    initControl()
  }
)

watch(resolvedSrc, src => {
  if (control.value) control.value.setImage(src || null)
})

function initControl() {
  if (!viewportRef.value) return
  disposeControl()
  control.value = new MultiangleControl({
    container: viewportRef.value,
    imageUrl: resolvedSrc.value || null,
    onStateChange: s => {
      state.value = s
    }
  })
}

function disposeControl() {
  control.value?.dispose()
  control.value = null
}

function close() {
  emit('update:modelValue', false)
}

function resetCamera() {
  control.value?.reset()
}

/** 滑块手动设置镜头参数 */
function setAzimuth(v: number) {
  control.value?.setState({ azimuth: v })
}
function setElevation(v: number) {
  control.value?.setState({ elevation: v })
}
function setDistance(v: number) {
  control.value?.setState({ distance: v })
}

function handleGenerate() {
  if (!props.node || !control.value) return
  if (!props.node.mediaUrl) {
    ElMessage.warning('源节点没有图片，无法生成多角度')
    return
  }
  // 先在关闭前捕获镜头提示词（关闭后 3D 控制器会被销毁），
  // 随后立即关面板并交由外层"出占位节点 + loading → 生成 → 回调填写"
  const id = props.node.id
  const prompt = control.value.getPrompt()
  close()
  emit('confirm', id, prompt)
}

onBeforeUnmount(disposeControl)
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="多角度"
    width="820px"
    append-to-body
    :lock-scroll="false"
    custom-class="multiangle-dlg"
    @update:model-value="close"
  >
    <div v-if="node" class="multiangle">
      <!-- 3D 视口 -->
      <div class="viewport">
        <div ref="viewportRef" class="viewport-canvas"></div>
        <div class="zh-desc">{{ zhPrompt }}</div>
        <div class="footer-hint">拖拽旋转视角 · 滚轮拉近拉远</div>
      </div>

      <!-- 参数控制面板 -->
      <div class="side">
        <div class="section">
          <div class="section-title">镜头参数</div>
          <div class="slider-row">
            <span class="slider-label">H 方位角</span>
            <input
              type="range"
              min="0"
              max="360"
              step="1"
              class="slider"
              :value="state.azimuth"
              @input="setAzimuth(Number(($event.target as HTMLInputElement).value))"
            />
            <span class="slider-value">{{ state.azimuth }}°</span>
          </div>
          <div class="slider-row">
            <span class="slider-label">V 仰角</span>
            <input
              type="range"
              min="-30"
              max="60"
              step="1"
              class="slider"
              :value="state.elevation"
              @input="setElevation(Number(($event.target as HTMLInputElement).value))"
            />
            <span class="slider-value">{{ state.elevation }}°</span>
          </div>
          <div class="slider-row">
            <span class="slider-label">Z 距离</span>
            <input
              type="range"
              min="0"
              max="10"
              step="0.1"
              class="slider"
              :value="state.distance"
              @input="setDistance(Number(($event.target as HTMLInputElement).value))"
            />
            <span class="slider-value">{{ state.distance.toFixed(1) }}</span>
          </div>
          <button class="reset-btn" @click="resetCamera">重置镜头</button>
        </div>

        <div class="section actions">
          <div class="gen-row">
            <HbCanvasQuicktoolToolCreditBadge :credits="17" />
            <button class="gen-btn" @click="handleGenerate">
              生成多角度图片
            </button>
          </div>
          <p class="gen-tip">以源图为参考，按当前镜头角度生成新图像，结果将添加到画布</p>
        </div>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped lang="scss">
:deep(.multiangle-dlg) {
  .el-dialog__header {
    margin-right: 0;
  }
  .el-dialog__body {
    padding: 4px 20px 20px;
  }
}

.multiangle {
  display: flex;
  gap: 14px;
}

/* ---------- 3D 视口 ---------- */
.viewport {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 440px;
  border-radius: 10px;
  overflow: hidden;
  background: #0a0a0f;
  border: 1px solid var(--mc-border-color);
  user-select: none;
}

.viewport-canvas {
  width: 100%;
  height: 100%;
}

.zh-desc {
  position: absolute;
  top: 14px;
  left: 14px;
  padding: 6px 12px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  color: var(--mc-accent, #85ce61);
  background: rgba(10, 10, 15, 0.72);
  backdrop-filter: blur(6px);
  border: 1px solid rgba(133, 206, 97, 0.25);
}

.footer-hint {
  position: absolute;
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 11px;
  color: rgba(255, 255, 255, 0.45);
  background: rgba(0, 0, 0, 0.35);
  padding: 3px 12px;
  border-radius: 999px;
  white-space: nowrap;
}

/* ---------- 参数控制面板 ---------- */
.side {
  width: 280px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.section {
  background: var(--mc-bg-secondary);
  border: 1px solid var(--mc-border-color);
  border-radius: 10px;
  padding: 12px;
}

.section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--mc-text-secondary);
  margin-bottom: 12px;
}

.slider-row {
  display: grid;
  grid-template-columns: 66px 1fr 48px;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;

  &:last-of-type {
    margin-bottom: 0;
  }
}

.slider-label {
  font-size: 12px;
  color: var(--mc-text-secondary);
  white-space: nowrap;
}

.slider {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 4px;
  border-radius: 2px;
  background: var(--mc-bg-primary);
  outline: none;
  cursor: pointer;

  &::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--mc-accent, #85ce61);
    border: 2px solid var(--mc-bg-primary);
    box-shadow: 0 0 4px rgba(0, 0, 0, 0.4);
    cursor: pointer;
  }

  &::-moz-range-thumb {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--mc-accent, #85ce61);
    border: 2px solid var(--mc-bg-primary);
    cursor: pointer;
  }
}

.slider-value {
  font-size: 13px;
  font-family: monospace;
  font-weight: 700;
  color: var(--mc-accent, #85ce61);
  text-align: right;
}

.reset-btn {
  width: 100%;
  margin-top: 14px;
  padding: 7px 0;
  border: 1px solid var(--mc-border-color);
  border-radius: 8px;
  background: transparent;
  color: var(--mc-text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.2s;

  &:hover {
    border-color: var(--mc-accent, #85ce61);
    color: var(--mc-accent, #85ce61);
  }
}

.actions {
  margin-top: auto;
}

.gen-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.gen-btn {
  width: 100%;
  padding: 10px 0;
  border: none;
  border-radius: 8px;
  font-size: 14px;
  font-weight: 600;
  color: #fff;
  background: linear-gradient(135deg, var(--mc-accent, #85ce61), color-mix(in srgb, var(--mc-accent, #85ce61) 70%, #1f9e77));
  cursor: pointer;
  transition: opacity 0.2s, transform 0.1s;

  &:hover:not(:disabled) {
    opacity: 0.88;
  }

  &:active:not(:disabled) {
    transform: translateY(1px);
  }

  &:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
}

.gen-tip {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--mc-text-secondary);
}
</style>
