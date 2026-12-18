<!--
  模版面板
  - 仿照「图1」风格：3 列卡片网格，封面图 + 「预设」标签 + 标题
  - 顶部标题栏含「X」关闭
  - 卡片点击作为图片节点落到画布
-->
<script setup lang="ts">
import { computed } from 'vue'
import { ElMessage } from 'element-plus'

interface Props {
  modelValue: boolean
  /** 外部模版数据（社区模版），传入时覆盖内置预设 */
  templates?: TemplateItem[]
}
const props = defineProps<Props>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  /** 选中某个模版并落到画布 */
  'pick': [template: TemplateItem]
}>()

interface TemplateItem {
  id: string
  /** 封面图（dataUrl / 在线图） */
  cover: string
  /** 卡片标题 */
  title: string
  /** 标签文案，默认「预设」 */
  tag?: string
  /** 社区模版标识：存在时上层拉取画布内容加载 */
  flowId?: string
  /** 画布内容（{ nodes, edges }，与画布 serialize 的 state 结构一致），存在时上层解析为节点与连线添加到画布 */
  content?: unknown
}

/** 模版列表：仅展示宿主通过 props.templates 注入的内容；未注入时为空 */
const templates = computed<TemplateItem[]>(() => props.templates || [])

const activeCount = computed(() => templates.value.length)

/** 封面样式：CSS 渐变直接用，图片 URL 用 url() 包裹（background 简写不认裸 URL） */
function coverStyle(cover: string) {
  return /^(linear|radial|conic)-gradient/.test(cover)
    ? { background: cover }
    : { background: `url("${cover}") center / cover no-repeat` }
}

function close() {
  emit('update:modelValue', false)
}

function handlePick(tpl: TemplateItem) {
  emit('pick', tpl)
  ElMessage.success(`已应用模版「${tpl.title}」`)
  close()
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    width="1120px"
    append-to-body
    :show-close="false"
    :modal="true"
    destroy-on-close
    :close-on-click-modal="false"
    class="template-panel-dlg"
    @update:model-value="close"
  >
    <template #header>
      <span class="tp-empty-header"></span>
    </template>
    <div class="template-panel">
      <header class="tp-header">
        <div class="tp-header-left">
          <span class="tp-title">模版</span>
          <span class="tp-count">共 {{ activeCount }} 套</span>
        </div>
        <div class="tp-header-right">
          <el-button text class="tp-close-btn" @click="close">
            <el-icon><Close /></el-icon>
          </el-button>
        </div>
      </header>

      <main class="tp-body">
        <div v-if="templates.length === 0" class="tp-empty">暂无模版</div>
        <div v-else class="tp-grid">
          <div
            v-for="tpl in templates"
            :key="tpl.id"
            class="tp-card"
            @click="handlePick(tpl)"
          >
            <div class="tp-cover" :style="coverStyle(tpl.cover)">
              <span class="tp-tag">{{ tpl.tag || '预设' }}</span>
            </div>
            <div class="tp-card-title">{{ tpl.title }}</div>
          </div>
        </div>
      </main>
    </div>
  </el-dialog>
</template>

<style scoped lang="scss">
.template-panel {
  display: flex;
  flex-direction: column;
  width: 100%;
  /* 撑满弹窗高度，超出部分由内容区滚动 */
  flex: 1;
  min-height: 0;
  background-color: var(--mc-bg-primary);
  color: var(--mc-text-primary);
  border-radius: var(--mc-radius-large);
  overflow: hidden;
}

.tp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  padding: 0 20px;
  border-bottom: 1px solid var(--mc-border-color);
  background-color: var(--mc-bg-secondary);
}

.tp-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--mc-text-primary);
  margin-right: 8px;
  line-height: 1;
}

.tp-header-left {
  display: flex;
  align-items: center;
}

.tp-count {
  font-size: 12px;
  color: var(--mc-text-tertiary);
}

.tp-close-btn {
  font-size: 18px;
  color: var(--mc-text-secondary);

  &:hover {
    color: var(--mc-text-primary);
  }
}

.tp-body {
  flex: 1;
  min-height: 0;
  padding: 24px 32px;
  overflow-y: auto;
  /* 内容区背景底色，防止滚动时透出底层 */
  background-color: var(--mc-bg-primary);
}

.tp-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 20px;
}

.tp-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--mc-text-tertiary);
  font-size: 14px;
}

.tp-card {
  cursor: pointer;
  border-radius: var(--mc-radius-large);
  background-color: var(--mc-bg-secondary);
  overflow: hidden;
  transition: transform 0.15s ease, box-shadow 0.15s ease;

  &:hover {
    transform: translateY(-2px);
    box-shadow: 0 6px 16px var(--mc-shadow-color);
  }
}

.tp-cover {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  display: block;
}

.tp-tag {
  position: absolute;
  left: 8px;
  top: 8px;
  padding: 2px 8px;
  font-size: 11px;
  color: #fff;
  background-color: rgba(0, 0, 0, 0.55);
  border-radius: 3px;
}

.tp-card-title {
  padding: 10px 12px 12px;
  font-size: 13px;
  color: var(--mc-text-primary);
  text-align: center;
}
</style>

<style lang="scss">
/* 全局：面板弹窗经 Teleport 渲染到 body，scoped 的 :deep() 无法命中 .el-dialog，
   故用独立类名（el-dialog 的 class prop 会合并到 .el-dialog 元素）限定全局规则 */
.template-panel-dlg.el-dialog {
  border-radius: var(--mc-radius-large);
  overflow: hidden;
  /* 不透明背景底色，防止遮罩下内容透出 */
  background-color: var(--mc-bg-primary);
  color: var(--mc-text-primary);
  /* 消除默认内边距，面板顶栏直接贴弹窗顶部 */
  padding: 0;
  /* 与资产面板统一的大弹窗尺寸：上下留白 60px，固定高度 */
  margin: 60px auto;
  width: 1120px;
  height: calc(100vh - 120px);
  max-height: calc(100vh - 120px);
  display: flex;
  flex-direction: column;
}
/* 隐藏 el-dialog 自带 header 容器（消除空白占位，顶栏内容对齐） */
.template-panel-dlg .el-dialog__header {
  display: none;
}
.template-panel-dlg .el-dialog__headerbtn {
  display: none;
}
.template-panel-dlg .el-dialog__body {
  padding: 0;
  margin: 0;
  /* 让面板撑满弹窗高度，超出部分由 tp-body 滚动 */
  flex: 1;
  min-height: 0;
  display: flex;
}
</style>
