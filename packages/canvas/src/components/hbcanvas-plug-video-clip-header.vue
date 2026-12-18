<script setup lang="ts">
/**
 * 视频剪辑器顶部工具栏（作为 WebCutProvider 的后代渲染，可访问 WebCut 上下文）
 * - 顶栏统一使用 HbCanvasPlugToolHeader：左侧「返回画布 + 标题」，右侧「导出到画布」
 * - 提供「导出到画布」按钮：调用 useWebCutPlayer().exportBlob() 导出 MP4，
 *   转 dataURL 后连同尺寸/时长一并 emit 给上层，回写画布新增视频节点。
 */
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useWebCutPlayer, useWebCutContext, blobToBase64DataURL } from '../plugins/webcut'
import type { ClipEditorResult } from '../core/tools/custom_video_clip_editor_util'
import HbCanvasPlugToolHeader from './hbcanvas-plug-tool-header.vue'

const emit = defineEmits<{
  complete: [result: ClipEditorResult]
  close: []
}>()

const { exportBlob, captureImage } = useWebCutPlayer()
const { width, height, duration, rails } = useWebCutContext()
const isProcessing = ref(false)

async function onExport() {
  if (!rails.value.length) {
    ElMessage.info('时间轴上还没有素材，请先在左侧导入素材')
    return
  }
  isProcessing.value = true
  try {
    const blob = await exportBlob()
    const dataUrl = await blobToBase64DataURL(blob)
    const cover = captureImage() || undefined
    emit('complete', {
      dataUrl,
      cover,
      width: width.value,
      height: height.value,
      // WebCut 时间单位是微秒，换算为秒
      duration: duration.value / 1e6
    })
  } catch (e: any) {
    ElMessage.error(e?.message || '导出失败')
  } finally {
    isProcessing.value = false
  }
}
</script>

<template>
  <HbCanvasPlugToolHeader
    title="视频剪辑"
    confirm-text="导出到画布"
    :confirm-loading="isProcessing"
    @back="emit('close')"
    @confirm="onExport"
  />
</template>
