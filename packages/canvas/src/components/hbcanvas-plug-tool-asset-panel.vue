<!--
  资产面板
  - 顶部 Tab 切换（图像/视频/音频/人物/场景/道具），搜索框，6 列卡片网格
  - 每张卡片：封面图、标题、AI 标签、使用数、点赞数
  - 切换分类/打开面板时 emit category-change，由宿主绑定回调按分类加载资产数据
  - 卡片点击作为媒体节点落到画布
-->
<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { ElMessage } from 'element-plus'

/** 资产分类：图像 / 视频 / 音频 / 人物 / 场景 / 道具 */
export type AssetCategory = 'image' | 'video' | 'audio' | 'character' | 'scene' | 'prop'

interface Props {
  modelValue: boolean
  /** 外部素材数据（个人素材），传入时覆盖内置占位素材 */
  assets?: AssetItem[]
}
const props = defineProps<Props>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  'pick': [asset: AssetItem]
  /** 分类切换/面板打开时触发，宿主按分类绑定加载回调 */
  'category-change': [category: AssetCategory]
}>()

interface AssetItem {
  id: string
  /** 封面 */
  cover: string
  title: string
  /** 资产分类：图像 / 视频 / 音频 / 人物 / 场景 / 道具 */
  category: AssetCategory
  /** 封面徽章文字 */
  tagIcon: string
  /** 使用数 */
  uses: number
  /** 收藏数 */
  likes: number
  /** 资产类型：image 图片 / video 视频 / audio 音频（默认 image） */
  kind?: 'image' | 'video' | 'audio' | 'text'
  /** 实际媒体地址（缺省时回退 cover；落位后节点按媒体宽高比自适应高度） */
  mediaUrl?: string
}

// 顶部 6 个分类 tab（无「全部」）
const tabs: { name: AssetCategory; label: string }[] = [
  { name: 'image', label: '图像' },
  { name: 'video', label: '视频' },
  { name: 'audio', label: '音频' },
  { name: 'character', label: '人物' },
  { name: 'scene', label: '场景' },
  { name: 'prop', label: '道具' }
]
const activeTab = ref<AssetCategory>('image')

// 面板打开/切换分类时上报当前分类，宿主绑定回调按分类加载
watch(
  () => [props.modelValue, activeTab.value] as const,
  ([visible]) => {
    if (visible) emit('category-change', activeTab.value)
  },
  { immediate: true }
)

const searchKeyword = ref('')

// 用渐变占位 + emoji 当封面
const palette = [
  ['#ff7e5f', '#feb47b'], ['#43cea2', '#185a9d'], ['#ee9ca7', '#ffdde1'],
  ['#6a11cb', '#2575fc'], ['#134e5e', '#71b280'], ['#f7971e', '#ffd200'],
  ['#e53935', '#e35d5b'], ['#1e3c72', '#2a5298'], ['#ff9966', '#ff5e62'],
  ['#00c6ff', '#0072ff']
]
/** 生成指定宽高的渐变占位 SVG dataURL（可被 Image 加载并探测宽高比，无需外网） */
function svgPlaceholder(w: number, h: number, c1: string, c2: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/** 资产列表：仅展示宿主通过 props.assets 注入的内容；未注入时为空 */
const allAssets = computed<AssetItem[]>(() => props.assets || [])

/** 是否 CSS 渐变封面 */
function isGradientCover(cover?: string): boolean {
  return !!cover && /^(linear|radial|conic)-gradient/.test(cover)
}

/**
 * 是否可作为图片加载的封面（图片 dataURL / http(s) / blob / 相对路径 / 图片扩展名）。
 * 视频资产的 cover 可能是视频地址（宿主 mediaUrl || cover 兜底），
 * 直接塞进 background:url() 会让浏览器按图片去整段下载/解码视频，
 * 视频列表一屏多个时极易把标签页内存打爆（表现为整页白屏重载），故必须过滤。
 */
function isImageCover(cover?: string): boolean {
  if (!cover) return false
  if (/^data:image\//i.test(cover)) return true
  // 视频/音频 dataURL 绝不能当封面图片加载
  if (/^data:(video|audio)\//i.test(cover)) return false
  if (/^blob:/i.test(cover)) return true
  if (/\(|\)|\s/.test(cover) && !/^https?:/i.test(cover)) return false
  if (!/^(https?:|[./])/i.test(cover)) return false
  // 明确是音视频资源（含 query/hash）时拒绝
  if (/\.(mp4|mov|webm|m4v|avi|mkv|mp3|wav|m4a|aac|flac|ogg)(\?|#|$)/i.test(cover)) return false
  return true
}

/** 封面样式：CSS 渐变直接用，图片 URL 用 url() 包裹（background 简写不认裸 URL），其余回退占位 */
function coverStyle(cover: string) {
  if (isGradientCover(cover)) return { background: cover }
  if (isImageCover(cover)) return { background: `url("${cover}") center / cover no-repeat` }
  return { background: 'var(--mc-bg-secondary)' }
}

const filtered = computed(() => {
  return allAssets.value.filter(a => {
    if (!a || a.category !== activeTab.value) return false
    // 宿主导入的资产可能缺 title，直接 toLowerCase 会抛 TypeError 打断渲染
    const title = String(a.title ?? '')
    const kw = searchKeyword.value.trim().toLowerCase()
    if (kw && !title.toLowerCase().includes(kw)) return false
    return true
  })
})

function close() {
  emit('update:modelValue', false)
}

function handlePick(asset: AssetItem) {
  emit('pick', asset)
  ElMessage.success(`已添加资产「${asset.title}」`)
  close()
}

/** 拖拽资产到画布：写入自定义 MIME 数据，由画布容器 drop 落位为对应媒体节点 */
function handleDragStart(e: DragEvent, asset: AssetItem) {
  e.dataTransfer?.setData(
    'application/mc-asset',
    JSON.stringify({
      kind: asset.kind || 'image',
      title: asset.title,
      cover: asset.cover,
      mediaUrl: asset.mediaUrl
    })
  )
  e.dataTransfer!.effectAllowed = 'copy'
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
    class="asset-panel-dlg"
    @update:model-value="close"
  >
    <template #header>
      <span class="ap-empty-header"></span>
    </template>
    <div class="asset-panel">
      <!-- 顶部条：标题 + Tab + 搜索 + 关闭 -->
      <header class="ap-header">
        <div class="ap-header-left">
          <span class="ap-title">资产</span>
          <el-tabs v-model="activeTab" class="ap-tabs">
            <el-tab-pane
              v-for="tab in tabs"
              :key="tab.name"
              :name="tab.name"
              :label="tab.label"
            />
          </el-tabs>
        </div>
        <div class="ap-header-right">
          <el-input
            v-model="searchKeyword"
            placeholder="搜索风格名称、作者"
            clearable
            class="ap-search"
          >
            <template #prefix>
              <el-icon><Search /></el-icon>
            </template>
          </el-input>
          <el-button text class="ap-icon-btn"><el-icon><FullScreen /></el-icon></el-button>
          <el-button text class="ap-icon-btn" @click="close">
            <el-icon><Close /></el-icon>
          </el-button>
        </div>
      </header>

      <!-- 主内容区 -->
      <main class="ap-body">
        <div v-if="filtered.length === 0" class="ap-empty">暂无资产</div>
        <div v-else class="ap-grid">
          <div
            v-for="(asset, idx) in filtered"
            :key="asset.id || asset.mediaUrl || asset.cover || idx"
            class="ap-card"
            draggable="true"
            @click="handlePick(asset)"
            @dragstart="handleDragStart($event, asset)"
          >
            <div class="ap-cover" :style="coverStyle(asset.cover)">
              <el-button class="ap-menu" text size="small">
                <el-icon><MoreFilled /></el-icon>
              </el-button>
              <div class="ap-cover-badge">
                <span class="ap-cover-icon">{{ asset.tagIcon }}</span>
              </div>
            </div>
            <div class="ap-card-info">
              <div class="ap-card-title">{{ asset.title }}</div>
              <div class="ap-card-meta">
                <span class="ap-card-stat">
                  <el-icon><Star /></el-icon>
                  <span>{{ asset.uses }}</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  </el-dialog>
</template>

<style scoped lang="scss">
.asset-panel {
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

.ap-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  padding: 0 20px;
  border-bottom: 1px solid var(--mc-border-color);
  background-color: var(--mc-bg-secondary);
}

.ap-header-left {
  display: flex;
  align-items: center;
  gap: 16px;
}

.ap-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--mc-text-primary);
  line-height: 1;
}

.ap-tabs {
  --el-tabs-header-height: 40px;
}
:deep(.ap-tabs .el-tabs__header) {
  /* 消除 el-tabs 默认底部 15px margin，容器高度贴合 Tab 高度，与标题垂直居中对齐 */
  margin: 0;
}
:deep(.ap-tabs .el-tabs__content) {
  display: none;
}
:deep(.ap-tabs .el-tabs__nav-wrap::after) {
  height: 0;
}
:deep(.ap-tabs .el-tabs__item) {
  height: 40px;
  line-height: 40px;
  font-size: 13px;
  padding: 0 12px;
  color: var(--mc-text-secondary);

  &.is-active {
    color: var(--mc-accent);
  }
}

.ap-header-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ap-search {
  width: 240px;
}

.ap-icon-btn {
  font-size: 16px;
  color: var(--mc-text-secondary);

  &:hover {
    color: var(--mc-text-primary);
  }
}

.ap-body {
  flex: 1;
  min-height: 0;
  padding: 20px 32px;
  overflow-y: auto;
  /* 内容区背景底色，防止滚动时透出底层 */
  background-color: var(--mc-bg-primary);
}

.ap-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 16px;
}

.ap-card {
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

.ap-cover {
  position: relative;
  width: 100%;
  aspect-ratio: 1 / 1;
  display: block;
}

.ap-menu {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 2;
  color: rgba(255, 255, 255, 0.85);

  &:hover {
    color: #fff;
  }
}

.ap-cover-badge {
  position: absolute;
  left: 8px;
  bottom: 8px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 11px;
}

.ap-cover-icon {
  font-size: 12px;
  font-weight: 600;
  color: #fff;
}

.ap-card-info {
  padding: 8px 10px 10px;
}

.ap-card-title {
  font-size: 13px;
  color: var(--mc-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ap-card-meta {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  margin-top: 4px;
  font-size: 11px;
  color: var(--mc-text-tertiary);
}

.ap-card-stat {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.ap-empty {
  padding: 60px 0;
  text-align: center;
  font-size: 13px;
  color: var(--mc-text-tertiary);
}
</style>

<style lang="scss">
/* 全局：面板弹窗经 Teleport 渲染到 body，scoped 的 :deep() 无法命中 .el-dialog，
   故用独立类名（el-dialog 的 class prop 会合并到 .el-dialog 元素）限定全局规则 */
.asset-panel-dlg.el-dialog {
  border-radius: var(--mc-radius-large);
  overflow: hidden;
  /* 不透明背景底色，防止遮罩下内容透出 */
  background-color: var(--mc-bg-primary);
  color: var(--mc-text-primary);
  /* 消除默认内边距，面板顶栏直接贴弹窗顶部 */
  padding: 0;
  /* 与模版面板统一的大弹窗尺寸：上下留白 60px，固定高度 */
  margin: 60px auto;
  width: 1120px;
  height: calc(100vh - 120px);
  max-height: calc(100vh - 120px);
  display: flex;
  flex-direction: column;
}
/* 隐藏 el-dialog 自带 header 容器（消除空白占位，顶栏内容对齐） */
.asset-panel-dlg .el-dialog__header {
  display: none;
}
.asset-panel-dlg .el-dialog__headerbtn {
  display: none;
}
.asset-panel-dlg .el-dialog__body {
  padding: 0;
  margin: 0;
  /* 让面板撑满弹窗高度，超出部分由 ap-body 滚动 */
  flex: 1;
  min-height: 0;
  display: flex;
}
</style>
