<script setup lang="ts">
/**
 * "宫格切分"产出面板
 * 交互类似 Word 插入表格：在一个 5×5 网格上滑动/悬停覆盖格子，
 * 高亮区即表示切分数量（行×列），点击某格确认切分。
 * 本组件只负责 UI 展示与收集选择，切分逻辑由外层（EditorView）执行。
 */
import { ref, computed } from 'vue'
import type { CanvasNodeData } from '../core/hbcanvas-types'
import HbCanvasQuicktoolToolCreditBadge from './hbcanvas-quicktool-tool-credit-badge.vue'

const props = defineProps<{
  modelValue: boolean
  node: CanvasNodeData | null
}>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  confirm: [id: string, rows: number, cols: number]
}>()

const MAX = 5

/** 当前悬停覆盖的行列数 */
const hoverRows = ref(3)
const hoverCols = ref(3)

/** 当前选择确认的行列数 */
const pickedRows = ref(3)
const pickedCols = ref(3)

const gridRows = computed(() => Array.from({ length: MAX }, (_, i) => i))
const gridCols = computed(() => Array.from({ length: MAX }, (_, i) => i))

const totalCells = computed(() => pickedRows.value * pickedCols.value)

function close() {
  emit('update:modelValue', false)
}

/** 鼠标悬停到某格：高亮 (rows, cols) 覆盖区域 */
function onCellHover(r: number, c: number) {
  hoverRows.value = r + 1
  hoverCols.value = c + 1
}

/**
 * 点击某格：仅更新"待切分"行列数（不立即切分）。
 * 用户必须点击底部"确认切分"按钮才真正执行切分。
 */
function onCellPick(r: number, c: number) {
  pickedRows.value = r + 1
  pickedCols.value = c + 1
  // 悬停与已选保持一致，确保松开鼠标后高亮不消失
  hoverRows.value = pickedRows.value
  hoverCols.value = pickedCols.value
}

function confirm() {
  if (!props.node) return
  emit('confirm', props.node.id, pickedRows.value, pickedCols.value)
  close()
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="宫格切分"
    width="480px"
    append-to-body
    :lock-scroll="false"
    @update:model-value="close"
  >
    <div v-if="node" class="split-panel">
      <p class="tip">滑动覆盖的格子数量，即为切分数量（最多 5×5）</p>

      <div class="grid" @mouseleave="hoverRows = pickedRows; hoverCols = pickedCols">
        <div
          v-for="r in gridRows"
          :key="r"
          class="grid-row"
        >
          <div
            v-for="c in gridCols"
            :key="c"
            class="grid-cell"
            :class="{ covered: r < hoverRows && c < hoverCols }"
            @mouseenter="onCellHover(r, c)"
            @click="onCellPick(r, c)"
          ></div>
        </div>
      </div>

      <div class="preview">
        <span class="preview-label">已选</span>
        <span class="preview-count">{{ pickedRows }} × {{ pickedCols }}</span>
        <span class="preview-total">共 {{ totalCells }} 块</span>
      </div>
    </div>

    <template #footer>
      <el-button @click="close">取消</el-button>
      <HbCanvasQuicktoolToolCreditBadge :credits="0" style="margin-right: 12px" />
      <el-button type="primary" :disabled="!node?.mediaUrl" @click="confirm">
        确认切分
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.split-panel {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;

  .tip {
    align-self: flex-start;
    margin: 0 0 4px;
    font-size: 12px;
    color: var(--mc-text-secondary);
  }
}

.grid {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  border: 1px solid var(--mc-border-color);
  border-radius: 8px;
  background: var(--mc-bg-secondary);
  cursor: crosshair;
  user-select: none;
}

.grid-row {
  display: flex;
  gap: 4px;
}

.grid-cell {
  width: 44px;
  height: 44px;
  border: 1px solid var(--mc-card-stroke, #3a3a3a);
  border-radius: 4px;
  background: transparent;
  transition: background-color 0.1s;

  &.covered {
    background: var(--mc-card-stroke-active, #85ce61);
    border-color: var(--mc-card-stroke-active, #85ce61);
  }
}

.preview {
  display: flex;
  align-items: center;
  gap: 10px;

  .preview-label {
    font-size: 12px;
    color: var(--mc-text-secondary);
  }

  .preview-count {
    font-size: 18px;
    font-weight: 600;
    color: var(--mc-card-stroke-active, #85ce61);
  }

  .preview-total {
    font-size: 12px;
    color: var(--mc-text-secondary);
  }
}
</style>