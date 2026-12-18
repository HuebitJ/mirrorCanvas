<script setup lang="ts">
import { ref, nextTick, onMounted } from 'vue'

export interface TitleRect {
  x: number
  y: number
  width: number
  height: number
}

const props = defineProps<{
  modelValue: string
  rect: TitleRect
}>()

const emit = defineEmits<{
  confirm: [value: string]
  cancel: []
}>()

const inputRef = ref<HTMLInputElement | null>(null)
const innerValue = ref(props.modelValue)
const submitting = ref(false)

onMounted(() => {
  nextTick(() => {
    const el = inputRef.value
    if (!el) return
    el.focus()
    el.select()
  })
})

function onConfirm() {
  const value = innerValue.value.trim()
  if (!value) {
    emit('cancel')
    return
  }
  submitting.value = true
  emit('confirm', value)
}

function onCancel() {
  if (submitting.value) return
  emit('cancel')
}

// 失焦即确认（与 Enter 一致）：点击别处也完成改名；Enter 已提交时跳过，避免重复保存
function onBlur() {
  if (submitting.value) return
  const value = innerValue.value.trim()
  if (!value) {
    emit('cancel')
    return
  }
  submitting.value = true
  emit('confirm', value)
}
</script>

<template>
  <Teleport to="body">
    <input
      ref="inputRef"
      v-model="innerValue"
      class="node-title-editor"
      :style="{
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        lineHeight: `${rect.height}px`
      }"
      type="text"
      @keydown.enter.stop.prevent="onConfirm"
      @keydown.esc.stop.prevent="onCancel"
      @blur="onBlur"
    />
  </Teleport>
</template>

<style scoped lang="scss">
.node-title-editor {
  position: fixed;
  z-index: var(--mc-z-node-title);
  box-sizing: border-box;
  padding: 0 2px;
  margin: 0;
  border: 1px solid var(--mc-accent, #5b8ff9);
  border-radius: 4px;
  background-color: var(--mc-card-bg, #262626);
  color: var(--mc-text-primary, #e5e7eb);
  font-size: 14px;
  font-weight: bold;
  text-align: left;
  outline: none;
  font-family: inherit;
}
</style>
