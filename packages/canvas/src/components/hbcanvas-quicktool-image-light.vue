<script setup lang="ts">
/**
 * 图像节点"打光"弹窗（3D 光照方向控制器）
 * 左侧 3D 视口：半透明参考球体 + 球心参考物体（被方向光实时照射），拖拽光点调整光源方位；
 * 右侧面板：光源列表（主光/轮廓光/补光 切换+开关）、强度滑块、8 方向预设、重置。
 * 点击「生成打光图片」→ 调用外层注入的 generate(prompt)（图生图模型）→ 结果落位为新的图像节点。
 */
import { ref, computed, watch, onBeforeUnmount, nextTick } from 'vue'
import { ElMessage } from 'element-plus'
import HbCanvasQuicktoolToolCreditBadge from './hbcanvas-quicktool-tool-credit-badge.vue'
import type { CanvasNodeData } from '../core/hbcanvas-types'
import {
  LightSphereControl,
  type LightSourceState
} from '../core/tools/custom_light_sphere_controller'

const props = defineProps<{
  modelValue: boolean
  node: CanvasNodeData | null
  /** 生成回调：以打光提示词生成重光照图片，返回图片 URL 列表 */
  generate: (prompt: string) => Promise<string[]>
}>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  confirm: [id: string, urls: string[]]
}>()

const viewportRef = ref<HTMLElement | null>(null)
const control = ref<LightSphereControl | null>(null)
const generating = ref(false)
/** 状态版本：控制模块回调时 +1，驱动 UI 描述与光源列表刷新 */
const stateTick = ref(0)

const uiLights = ref<Array<LightSourceState & { active: boolean }>>([])
const presets = ref<Array<{ name: string; theta: number; phi: number }>>([])

const zhDesc = computed(() => {
  void stateTick.value
  return control.value?.describeZh() ?? '正前方 · 水平'
})

const activeLight = computed(() => uiLights.value.find(l => l.active) || null)

function syncFromControl() {
  stateTick.value++
  const c = control.value
  if (!c) return
  const activeId = c.getActiveLightId()
  uiLights.value = c.getLights().map(l => ({ ...l, active: l.id === activeId }))
  presets.value = c.getPresets()
}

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

function initControl() {
  if (!viewportRef.value) return
  disposeControl()
  control.value = new LightSphereControl({
    container: viewportRef.value,
    onLightChange: () => syncFromControl(),
    onLightChangeEnd: () => syncFromControl(),
    onLightSelect: () => syncFromControl(),
    onLightToggle: () => syncFromControl()
  })
  syncFromControl()
}

function disposeControl() {
  control.value?.dispose()
  control.value = null
}

function close() {
  emit('update:modelValue', false)
}

function clickLight(id: string) {
  control.value?.selectLight(id)
}

function toggleLight(id: string, enabled: boolean) {
  control.value?.setLightEnabled(id, enabled)
}

function setIntensity(v: number) {
  control.value?.setLightIntensity(activeLight.value?.id || '', v)
}

function applyPreset(p: { theta: number; phi: number }) {
  control.value?.setPreset(p)
}

function resetLight() {
  control.value?.resetLight()
}

function resetView() {
  control.value?.resetView()
}

async function handleGenerate() {
  if (!props.node || !control.value || generating.value) return
  if (!props.node.mediaUrl) {
    ElMessage.warning('源节点没有图片，无法打光')
    return
  }
  generating.value = true
  try {
    const urls = await props.generate(control.value.generatePrompt())
    if (urls && urls.length) {
      emit('confirm', props.node.id, urls)
      close()
    } else {
      ElMessage.warning('未生成图片，请调整光源后重试')
    }
  } catch (err) {
    ElMessage.error(`生成失败：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    generating.value = false
  }
}

onBeforeUnmount(disposeControl)
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="打光"
    width="860px"
    append-to-body
    :lock-scroll="false"
    custom-class="light-dlg"
    @update:model-value="close"
  >
    <div v-if="node" class="light">
      <!-- 3D 视口 -->
      <div class="viewport">
        <div ref="viewportRef" class="viewport-canvas"></div>
        <div class="hud">
          <span class="hud-desc">{{ zhDesc }}</span>
          <span class="hud-num">{{ activeLight?.name }}</span>
        </div>
        <div class="footer-hint">左键拖光点调光 · 拖球体整体旋转 · 滚轮缩放 · 点击光点选中 · 双击复位</div>
      </div>

      <!-- 控制面板 -->
      <div class="side">
        <!-- 光源列表 -->
        <div class="section">
          <div class="section-title">光源</div>
          <div
            v-for="light in uiLights"
            :key="light.id"
            class="light-row"
            :class="{ active: light.active }"
            @click="clickLight(light.id)"
          >
            <span class="light-dot" :style="{ background: light.color }"></span>
            <span class="light-name">{{ light.name }}</span>
            <span class="light-state">{{ light.enabled ? '开启' : '关闭' }}</span>
            <el-switch
              size="small"
              :model-value="light.enabled"
              @click.stop
              @change="(v: boolean | string | number) => toggleLight(light.id, Boolean(v))"
            />
          </div>
        </div>

        <!-- 强度 -->
        <div class="section">
          <div class="section-title">强度</div>
          <div class="slider-row">
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              class="slider"
              :value="activeLight?.intensity ?? 0"
              :disabled="!activeLight?.enabled"
              @input="setIntensity(Number(($event.target as HTMLInputElement).value))"
            />
            <span class="slider-value">{{ activeLight?.intensity ?? 0 }}%</span>
          </div>
        </div>

        <!-- 方向预设 -->
        <div class="section">
          <div class="section-title">方向预设</div>
          <div class="preset-grid">
            <button
              v-for="p in presets"
              :key="p.name"
              class="preset-btn"
              @click="applyPreset(p)"
            >
              {{ p.name }}
            </button>
          </div>
          <button class="reset-btn" @click="resetLight">重置光源</button>
          <button class="reset-btn ghost" @click="resetView">重置视角</button>
        </div>

        <!-- 生成 -->
        <div class="section actions">
          <div class="gen-row">
            <HbCanvasQuicktoolToolCreditBadge :credits="44" />
            <button class="gen-btn" :disabled="generating" @click="handleGenerate">
              {{ generating ? '生成中…' : '生成打光图片' }}
            </button>
          </div>
          <p class="gen-tip">以源图为参考，按当前光源方位重打光，结果将添加到画布</p>
        </div>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped lang="scss">
:deep(.light-dlg) {
  .el-dialog__header {
    margin-right: 0;
  }
  .el-dialog__body {
    padding: 4px 20px 20px;
  }
}

.light {
  display: flex;
  gap: 14px;
}

/* ---------- 3D 视口 ---------- */
.viewport {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 460px;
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

.hud {
  position: absolute;
  top: 14px;
  left: 14px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(10, 10, 15, 0.72);
  backdrop-filter: blur(6px);
  border: 1px solid rgba(133, 206, 97, 0.25);
}

.hud-desc {
  font-size: 12px;
  font-weight: 600;
  color: var(--mc-accent, #85ce61);
}

.hud-num {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.55);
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

/* ---------- 控制面板 ---------- */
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
  font-size: 12px;
  color: var(--mc-text-secondary);
  margin-bottom: 12px;
}

.light-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.15s;

  & + .light-row {
    margin-top: 6px;
  }

  &:hover {
    background: var(--mc-bg-primary);
  }

  &.active {
    background: var(--mc-bg-primary);
    outline: 1px solid var(--mc-accent, #85ce61);
  }
}

.light-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  flex-shrink: 0;
  box-shadow: 0 0 6px currentColor;
}

.light-name {
  flex: 1;
  font-size: 13px;
  color: var(--mc-text-primary);
}

.light-state {
  font-size: 11px;
  color: var(--mc-text-secondary);
}

.slider-row {
  display: grid;
  grid-template-columns: 1fr 48px;
  align-items: center;
  gap: 10px;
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

  &:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }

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

.preset-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  margin-bottom: 10px;
}

.preset-btn {
  padding: 6px 0;
  border: 1px solid var(--mc-border-color);
  border-radius: 6px;
  background: transparent;
  color: var(--mc-text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;

  &:hover {
    border-color: var(--mc-accent, #85ce61);
    color: var(--mc-accent, #85ce61);
  }
}

.reset-btn {
  width: 100%;
  margin-top: 10px;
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

  &.ghost {
    margin-top: 6px;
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
