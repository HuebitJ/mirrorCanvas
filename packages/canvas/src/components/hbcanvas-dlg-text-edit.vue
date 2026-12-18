<script setup lang="ts">
/**
 * 文本节点"编辑"弹窗 —— 富文本编辑器
 * - 支持 纯文本(txt) / Markdown(md) 两种模式
 * - Markdown 模式提供格式工具栏（加粗/斜体/标题/列表/引用/链接/代码块等）
 * - 支持导入文档文件（.txt / .md / .html / .json / .docx / 常见代码文件）自动解析
 * - 带行号、字号调节、字数/行数统计
 */
import { ref, computed, watch, nextTick } from 'vue'
import { ElMessage } from 'element-plus'
import type { CanvasNodeData } from '../core/hbcanvas-types'
import { parseDocumentFile } from '../core/tools/custom_text_doc_parse'

const props = defineProps<{
  modelValue: boolean
  node: CanvasNodeData | null
}>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  confirm: [id: string, patch: Partial<CanvasNodeData>]
}>()

const text = ref('')
const fontSize = ref(14)
const mode = ref<'txt' | 'md'>('md')
const importing = ref(false)

const editorRef = ref<HTMLTextAreaElement | null>(null)
const gutterRef = ref<HTMLDivElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)

const lines = computed(() => text.value.split('\n').length)
const charCount = computed(() => text.value.length)

watch(
  () => props.node,
  n => {
    if (!n) return
    text.value = (n.props?.textContent as string) || ''
  },
  { immediate: true }
)

watch(
  () => props.modelValue,
  val => {
    if (val) {
      nextTick(() => editorRef.value?.focus())
    }
  }
)

function onScroll() {
  const e = editorRef.value
  if (e && gutterRef.value) gutterRef.value.scrollTop = e.scrollTop
}

/* -------------------- 格式工具栏 -------------------- */
function applyWrap(prefix: string, suffix: string, placeholder = '') {
  const el = editorRef.value
  if (!el) return
  const start = el.selectionStart
  const end = el.selectionEnd
  const selected = text.value.slice(start, end) || placeholder
  const replacement = prefix + selected + suffix
  text.value = text.value.slice(0, start) + replacement + text.value.slice(end)
  nextTick(() => {
    el.focus()
    el.setSelectionRange(start + prefix.length, start + prefix.length + selected.length)
  })
}

function applyLinePrefix(prefix: string) {
  const el = editorRef.value
  if (!el) return
  const start = el.selectionStart
  const lineStart = text.value.lastIndexOf('\n', start - 1) + 1
  text.value = text.value.slice(0, lineStart) + prefix + text.value.slice(lineStart)
  nextTick(() => {
    el.focus()
    const pos = lineStart + prefix.length
    el.setSelectionRange(pos, pos)
  })
}

function applyAppend(suffix: string) {
  const el = editorRef.value
  if (!el) return
  const end = el.selectionEnd
  text.value = text.value.slice(0, end) + suffix + text.value.slice(end)
  nextTick(() => {
    el.focus()
    el.setSelectionRange(end + suffix.length, end + suffix.length)
  })
}

const formatTools: { label: string; action: () => void }[] = [
  { label: '加粗', action: () => applyWrap('**', '**', '加粗文字') },
  { label: '斜体', action: () => applyWrap('*', '*', '斜体文字') },
  { label: '行内代码', action: () => applyWrap('`', '`', 'code') },
  { label: 'H1', action: () => applyLinePrefix('# ') },
  { label: 'H2', action: () => applyLinePrefix('## ') },
  { label: 'H3', action: () => applyLinePrefix('### ') },
  { label: '引用', action: () => applyLinePrefix('> ') },
  { label: '无序列表', action: () => applyLinePrefix('- ') },
  { label: '有序列表', action: () => applyLinePrefix('1. ') },
  { label: '链接', action: () => applyWrap('[', '](https://)', '链接文字') },
  { label: '分隔线', action: () => applyAppend('\n\n---\n\n') }
]

/* -------------------- 文档导入 -------------------- */
function triggerImport() {
  fileInputRef.value?.click()
}

async function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  importing.value = true
  try {
    const content = await parseDocumentFile(file)
    text.value = content
    // md 文件自动切到 md 模式，其余格式保持 txt
    if (/\.(md|markdown)$/i.test(file.name)) {
      mode.value = 'md'
    } else {
      mode.value = 'txt'
    }
    ElMessage.success(`已导入 ${file.name}`)
  } catch (err) {
    ElMessage.error((err as Error).message || '文档解析失败')
  } finally {
    importing.value = false
  }
}

function close() {
  emit('update:modelValue', false)
}

function handleConfirm() {
  if (!props.node) return
  emit('confirm', props.node.id, {
    props: { ...props.node.props, textContent: text.value }
  })
  ElMessage.success('已更新文本内容')
  close()
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="`文本编辑器 · ${node?.name || '文本节点'}`"
    width="920px"
    append-to-body
    lock-scroll
    @update:model-value="close"
  >
    <div v-if="node" class="editor-shell">
      <!-- 工具栏 -->
      <div class="toolbar">
        <el-radio-group v-model="mode" size="small">
          <el-radio-button value="txt">纯文本</el-radio-button>
          <el-radio-button value="md">Markdown</el-radio-button>
        </el-radio-group>

        <div class="divider"></div>

        <el-button size="small" :loading="importing" @click="triggerImport">导入文档</el-button>
        <input
          ref="fileInputRef"
          type="file"
          class="file-input"
          accept=".txt,.md,.markdown,.docx,text/plain"
          @change="onFileChange"
        />

        <div class="spacer"></div>

        <span class="tool-label">字号</span>
        <el-input-number v-model="fontSize" size="small" :min="12" :max="32" :step="1" :controls="false" />
        <span class="tool-unit">px</span>
        <span class="stat">{{ charCount }} 字 · {{ lines }} 行</span>
      </div>

      <!-- 格式工具栏（仅 md 模式显示） -->
      <div v-if="mode === 'md'" class="format-bar">
        <button
          v-for="t in formatTools"
          :key="t.label"
          type="button"
          class="fmt-btn"
          @mousedown.prevent
          @click="t.action"
        >{{ t.label }}</button>
      </div>

      <!-- 编辑区：行号 + textarea -->
      <div class="editor-body">
        <div class="editor-main">
          <div ref="gutterRef" class="gutter">
            <div
              v-for="n in lines"
              :key="n"
              class="gutter-line"
              :style="{ fontSize: fontSize + 'px' }"
            >{{ n }}</div>
          </div>
          <textarea
            ref="editorRef"
            v-model="text"
            class="editor"
            :style="{ fontSize: fontSize + 'px' }"
            spellcheck="false"
            @scroll="onScroll"
          ></textarea>
        </div>
      </div>
    </div>

    <div v-else class="empty-state">当前节点不可编辑</div>

    <template #footer>
      <el-button @click="close">取消</el-button>
      <el-button type="primary" @click="handleConfirm">确定</el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.editor-shell {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid var(--mc-border-color, #e5e7eb);
  border-radius: 8px;
  flex-wrap: wrap;

  .divider {
    width: 1px;
    height: 20px;
    background: var(--mc-border-color, #e5e7eb);
  }

  .tool-label,
  .tool-unit {
    font-size: 12px;
    color: var(--mc-text-secondary);
  }

  .spacer {
    flex: 1;
  }

  .stat {
    font-size: 12px;
    color: var(--mc-text-secondary);
    font-variant-numeric: tabular-nums;
  }

  :deep(.el-input-number) {
    width: 64px;
  }

  .file-input {
    display: none;
  }
}

.format-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px 6px;
  border: 1px solid var(--mc-border-color, #e5e7eb);
  border-radius: 8px;

  .fmt-btn {
    border: 1px solid var(--mc-border-color, #e5e7eb);
    background: var(--mc-bg-secondary, #f3f4f6);
    color: var(--mc-text-primary);
    border-radius: 5px;
    padding: 3px 8px;
    font-size: 12px;
    cursor: pointer;
    transition: all 0.15s;

    &:hover {
      border-color: var(--mc-card-stroke-active, #85ce61);
      color: var(--mc-card-stroke-active, #85ce61);
    }
  }
}

.editor-body {
  display: flex;
  height: 440px;
  border: 1px solid var(--mc-border-color, #e5e7eb);
  border-radius: 8px;
  overflow: hidden;
}

.editor-main {
  display: flex;
  min-width: 0;
  flex: 1;

  .gutter {
    width: 44px;
    flex-shrink: 0;
    overflow: hidden;
    background: var(--mc-bg-secondary, #f3f4f6);
    border-right: 1px solid var(--mc-border-color, #e5e7eb);
    text-align: right;
    padding: 12px 8px 12px 0;
    box-sizing: border-box;
    user-select: none;

    .gutter-line {
      line-height: 1.7;
      color: var(--mc-text-secondary);
    }
  }

  .editor {
    flex: 1;
    min-width: 0;
    border: none;
    outline: none;
    resize: none;
    padding: 12px 16px;
    line-height: 1.7;
    font-family: 'Consolas', 'Courier New', monospace;
    color: var(--mc-text-primary);
    background: transparent;
    box-sizing: border-box;
    white-space: pre;
    overflow: auto;
  }
}

/* 滚动条：细条 + 圆角 thumb，隐藏原生箭头按钮，跟随主题（与画布内输入框细条风格一致） */
.editor {
  scrollbar-width: thin;
  scrollbar-color: var(--mc-text-tertiary, #737373) transparent;

  &::-webkit-scrollbar {
    width: 10px;
    height: 10px;
  }

  &::-webkit-scrollbar-track {
    background: transparent;
  }

  &::-webkit-scrollbar-thumb {
    // 透明边框 + content-box 裁切：视觉宽度 4px，两侧留出呼吸感
    border: 3px solid transparent;
    border-radius: 999px;
    background-color: var(--mc-text-tertiary, #737373);
    background-clip: content-box;

    &:hover {
      background-color: var(--mc-text-secondary, #a0a0a0);
    }
  }

  &::-webkit-scrollbar-corner {
    background: transparent;
  }

  // 原生上下/左右箭头按钮：编辑器里多余，隐藏
  &::-webkit-scrollbar-button {
    display: none;
    width: 0;
    height: 0;
  }
}

.empty-state {
  padding: 40px;
  text-align: center;
  color: var(--mc-text-secondary);
}
</style>