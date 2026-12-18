<script setup lang="ts">
/**
 * 视频剪辑器「分割」按钮（置于预览控制条，显眼且符合常见位置）
 * 逻辑与 WebCut 内置 SplitTool 一致：需在时间轴选中片段且播放头位于片段内部。
 */
import { computed } from 'vue'
import { Scissor } from '@element-plus/icons-vue'
import { useWebCutContext, useWebCutManager, useWebCutHistory } from '../plugins/webcut'

const { rails, current, cursorTime } = useWebCutContext()
const { splitSegment } = useWebCutManager()
const { push: pushHistory } = useWebCutHistory()

const currentSelected = computed(() => {
  if (!current.value?.segmentId) return undefined
  const { railId, segmentId } = current.value
  const rail = rails.value.find(r => r.id === railId)
  const segment = rail?.segments.find(s => s.id === segmentId)
  return segment && rail ? { rail, segment } : undefined
})

const canSplit = computed(() => {
  const sel = currentSelected.value
  if (!sel) return false
  const { start, end } = sel.segment
  const time = cursorTime.value
  return time > start && time < end
})

async function handleSplit() {
  const sel = currentSelected.value
  if (!sel) return
  try {
    await splitSegment({ segment: sel.segment, rail: sel.rail })
    await pushHistory()
  } catch (e) {
    console.error(e)
  }
}
</script>

<template>
  <el-tooltip content="在播放头位置分割当前选中片段（需先选中时间轴片段）" placement="top">
    <el-button size="small" :type="canSplit ? 'primary' : 'default'" :disabled="!canSplit" @click="handleSplit">
      <el-icon style="margin-right: 4px"><Scissor /></el-icon>
      分割
    </el-button>
  </el-tooltip>
</template>