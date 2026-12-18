<script setup lang="ts">
/**
 * HbCanvasPlugToolNodeOverview —— 画布节点总览面板（浮层）
 * 位于画布左上角、左边贴合视窗。展开时显示完整列表面板，收起时收缩为一个小按钮：
 *  - 面板高度随内容自适应（受 max-height 限制内部滚动），不垂直铺满画布
 *  - 头部集成收起按钮（面板的一部分，非独立浮动按钮）
 *  - 顶部下拉式类型筛选（全部 / 文本 / 图片 / 视频 / 音频）
 *  - 从上到下展示节点列表：左侧类型图标 + 右侧标题
 *  - 点击列表项：画布视口自动定位到该节点（居中 + 选中）
 * 自动订阅画布变更实时刷新；依赖宿主 CSS 变量 --mc-* 渲染配色。
 */
import { ref, computed, onMounted, onUnmounted } from 'vue'
import {
  List,
  Picture,
  EditPen,
  VideoPlay,
  Headset,
  Fold,
  ArrowLeft,
  Check,
  Close,
  Delete,
  Edit
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { CanvasManager } from '../core/hbcanvas-manager'
import type { CanvasNodeData, NodeKind } from '../core/hbcanvas-types'

const props = withDefaults(
  defineProps<{
    /** 画布管理器 */
    manager?: CanvasManager | null
    /** 默认是否展开 */
    defaultExpanded?: boolean
  }>(),
  { manager: null, defaultExpanded: false }
)

/** 是否展开面板 */
const expanded = ref(props.defaultExpanded)
/** 当前筛选类型：'all' 或 NodeKind */
const filterKind = ref<'all' | NodeKind>('all')
/** 画布变更计数：驱动列表重新计算（manager 非响应式，需手动触发） */
const changeTick = ref(0)
/** 正在重命名标题的节点 id（null 表示无） */
const editingId = ref<string | null>(null)
/** 重命名输入框的当前值 */
const editName = ref('')
const listEl = ref<HTMLDivElement | null>(null)

let unsubscribe: (() => void) | null = null

/** 筛选选项（下拉，值为字符串便于 el-select） */
const filterOptions = computed<{ value: string; label: string }[]>(() => [
  { value: 'all', label: `全部（${sortedNodes.value.length}）` },
  { value: 'text', label: '文本' },
  { value: 'image', label: '图片' },
  { value: 'video', label: '视频' },
  { value: 'audio', label: '音频' }
])

/** 节点类型 -> 图标 */
const kindIcon: Record<string, unknown> = {
  text: EditPen,
  image: Picture,
  video: VideoPlay,
  audio: Headset
}

/** 节点类型展示名 */
const kindLabel: Record<string, string> = {
  text: '文本',
  image: '图片',
  video: '视频',
  audio: '音频',
  group: '分组'
}

/** 全部节点（按创建时间排序），分组节点置底 */
const sortedNodes = computed<CanvasNodeData[]>(() => {
  // 依赖 changeTick：manager 非响应式，画布变更时由订阅回调触发重算
  void changeTick.value
  const nodes = props.manager?.getState().nodes || []
  return [...nodes].sort((a, b) => {
    if ((a.kind === 'group') !== (b.kind === 'group')) return a.kind === 'group' ? 1 : -1
    return a.createdAt - b.createdAt
  })
})

/** 筛选后的节点列表 */
const filteredNodes = computed(() =>
  filterKind.value === 'all' ? sortedNodes.value : sortedNodes.value.filter(n => n.kind === filterKind.value)
)

/** 筛选改变：默认选中「全部」 */
function onFilterChange(val: string) {
  filterKind.value = (val === 'all' ? 'all' : val) as 'all' | NodeKind
}

/** node -> 类型 label + 图标 */
function nodeKindInfo(node: CanvasNodeData) {
  return {
    icon: node.kind === 'group' ? Fold : kindIcon[node.kind] ?? EditPen,
    label: kindLabel[node.kind] ?? node.kind
  }
}

/** 缩略图加载失败记录：nodeId -> 当时失败的 URL。URL 变更后自动恢复尝试 */
const failedThumbs = new Map<string, string>()

type ThumbSource = { kind: 'image' | 'video'; url: string }

/**
 * 缩略图来源：
 *  - 图片节点：mediaUrl/cover，用 <img> 渲染
 *  - 视频节点：优先 cover 封面帧（<img>）；无封面时用 mediaUrl 让 <video> 渲染首帧
 * 已确认加载失败的 URL 返回 null，触发占位图标回退。
 */
function thumbSource(node: CanvasNodeData): ThumbSource | null {
  let kind: 'image' | 'video' | null = null
  let url: string | null = null
  if (node.kind === 'image') {
    url = node.mediaUrl || node.cover || null
    kind = url ? 'image' : null
  } else if (node.kind === 'video') {
    if (node.cover) {
      url = node.cover
      kind = 'image'
    } else if (node.mediaUrl) {
      url = node.mediaUrl
      kind = 'video'
    }
  }
  if (!url || !kind) return null
  // 该 URL 曾加载失败 → 回退占位图标，避免破图
  return failedThumbs.get(node.id) === url ? null : { kind, url }
}

/** 缩略图加载失败：记录后刷新列表，令其回退为占位图标 */
function thumbError(node: CanvasNodeData) {
  const s = thumbSource(node)
  if (!s) return
  failedThumbs.set(node.id, s.url)
  changeTick.value++
}

/** 视频元数据就绪：seek 到极小位置，确保渲染出首帧（而非黑屏） */
function onVideoMeta(e: Event) {
  const v = e.target as HTMLVideoElement
  if (v && v.readyState >= 1) v.currentTime = 0.001
}

/** 切换展开状态 */
function toggle() {
  expanded.value = !expanded.value
}

/** 点击列表项：定位到节点（居中 + 选中） */
function goToNode(nodeId: string) {
  const m = props.manager
  if (!m) return
  const node = m.getState().nodes.find(n => n.id === nodeId)
  if (!node) return
  m.centerOn(node.x + node.width / 2, node.y + node.height / 2)
  m.setActiveNodeId(nodeId)
}

/** 进入标题编辑态 */
function startRename(node: CanvasNodeData) {
  editingId.value = node.id
  editName.value = node.name || ''
}
/** 提交重命名 */
function confirmRename(nodeId: string) {
  const m = props.manager
  if (m) {
    const name = editName.value.trim()
    if (name) m.updateNode(nodeId, { name })
    else ElMessage.warning('标题不能为空')
  }
  editingId.value = null
}
/** 取消编辑 */
function cancelRename() {
  editingId.value = null
}

/** 删除节点（二次确认） */
async function removeNode(node: CanvasNodeData) {
  const m = props.manager
  if (!m) return
  const label = node.name || node.kind
  try {
    await ElMessageBox.confirm(`确定删除节点「${label}」吗？`, '删除节点', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning'
    })
    m.removeNode(node.id)
    ElMessage.success('已删除')
  } catch {
    // 用户取消
  }
}

onMounted(() => {
  // 画布变更时触发列表重算（node/edge/load/clear/history 等），视口变化不刷新列表
  unsubscribe = props.manager?.onChange(ev => {
    if (ev.type !== 'viewport') changeTick.value++
  }) ?? null
})

onUnmounted(() => {
  unsubscribe?.()
})
</script>

<template>
  <!-- 收起态：仅一个左侧贴合的小按钮（面板的一部分收缩而成） -->
  <button v-if="!expanded" class="ov-float-btn" :title="'节点列表'" @click="toggle">
    <el-icon :size="16"><List /></el-icon>
  </button>

  <!-- 展开态：完整面板，左边贴合视窗，高度随内容自适应 -->
  <div v-else class="ov-panel">
    <!-- 面板头部（含缩按钮，面板的一部分） -->
    <div class="ov-header">
      <span class="ov-title">节点列表</span>
      <button class="ov-collapse-btn" title="收起" @click="toggle">
        <el-icon :size="14"><ArrowLeft /></el-icon>
      </button>
    </div>

    <!-- 下拉式筛选 -->
    <div class="ov-filter-row">
      <el-select
        v-model="filterKind"
        :size="'small'"
        class="ov-select"
        @change="onFilterChange"
      >
        <el-option
          v-for="opt in filterOptions"
          :key="opt.value"
          :label="opt.label"
          :value="opt.value"
        />
      </el-select>
    </div>

    <!-- 节点列表 -->
    <div ref="listEl" class="ov-list">
      <div v-if="filteredNodes.length === 0" class="ov-empty">暂无节点</div>
      <div
        v-for="node in filteredNodes"
        :key="node.id"
        class="ov-item"
        @click="goToNode(node.id)"
      >
        <!-- 图片节点：展示图片缩略图；视频节点：无封面时用 <video> 渲染首帧；其余类型展示类型图标 -->
        <span v-if="thumbSource(node)?.kind === 'image'" class="ov-item-thumb">
          <img :src="thumbSource(node)!.url" alt="" loading="lazy" @error="thumbError(node)" />
        </span>
        <span v-else-if="thumbSource(node)?.kind === 'video'" class="ov-item-thumb">
          <video
            :src="thumbSource(node)!.url"
            muted
            playsinline
            preload="metadata"
            @error="thumbError(node)"
            @loadedmetadata="onVideoMeta"
          ></video>
        </span>
        <span v-else class="ov-item-icon">
          <el-icon :size="16"><component :is="nodeKindInfo(node).icon" /></el-icon>
        </span>

        <!-- 编辑态：标题输入框 -->
        <template v-if="editingId === node.id">
          <input
            v-model="editName"
            class="ov-rename-input"
            @click.stop
            @keydown.enter="confirmRename(node.id)"
            @keydown.esc="cancelRename"
            @blur="confirmRename(node.id)"
          />
          <button
            class="ov-row-action"
            title="取消"
            :disabled="editingId !== node.id"
            @click.stop="cancelRename"
          >
            <el-icon :size="13"><Close /></el-icon>
          </button>
        </template>

        <!-- 常态：标题 + 操作按钮 -->
        <template v-else>
          <span class="ov-item-title">{{ node.name || nodeKindInfo(node).label }}</span>
          <span class="ov-item-kind">{{ nodeKindInfo(node).label }}</span>
          <span class="ov-item-actions">
            <button
              class="ov-row-action"
              title="修改标题"
              @click.stop="startRename(node)"
            >
              <el-icon :size="13"><Edit /></el-icon>
            </button>
            <button
              class="ov-row-action ov-row-danger"
              title="删除"
              @click.stop="removeNode(node)"
            >
              <el-icon :size="13"><Delete /></el-icon>
            </button>
          </span>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ov-float-btn {
  position: absolute;
  left: 0;
  top: 12px;
  z-index: var(--mc-z-side-panel);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  border-top-right-radius: 8px;
  border-bottom-right-radius: 8px;
  border-left: none;
  cursor: pointer;
  color: var(--mc-text-primary, #f3f4f6);
  background: var(--mc-bg-elevated, #262626);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
  transition: background-color 0.15s;
}
.ov-float-btn:hover {
  background: var(--mc-accent, #22c55e);
}

.ov-panel {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  z-index: var(--mc-z-side-panel);
  width: 240px;
  display: flex;
  flex-direction: column;
  border-radius: 0 10px 10px 0;
  overflow: hidden;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
  background: var(--mc-bg-elevated, #262626);
  border: 1px solid var(--mc-border, rgba(255, 255, 255, 0.08));
  border-left: none;
  /* 高度从顶部贯通到底部，不随内容多少变化 */
  height: 100%;
  color: var(--mc-text-primary, #f3f4f6);
}

.ov-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  flex-shrink: 0;
}
.ov-title {
  font-size: 13px;
  font-weight: 600;
}
.ov-collapse-btn {
  margin-left: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  color: inherit;
  background: transparent;
}
.ov-collapse-btn:hover {
  background: var(--mc-bg-secondary, rgba(255, 255, 255, 0.08));
}

.ov-filter-row {
  padding: 0 12px 8px;
  flex-shrink: 0;
}
.ov-select {
  width: 100%;
}

.ov-list {
  flex: 1;
  overflow-y: auto;
  padding: 0 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 0;
}
.ov-empty {
  padding: 20px 0;
  text-align: center;
  font-size: 12px;
  color: var(--mc-text-secondary, #9ca3af);
}

.ov-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 0.12s;
}
.ov-item:hover {
  background: var(--mc-bg-secondary, rgba(255, 255, 255, 0.08));
}
.ov-item-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 30px;
  flex-shrink: 0;
  border-radius: 6px;
  color: var(--mc-text-secondary, #9ca3af);
  background: var(--mc-bg-secondary, rgba(255, 255, 255, 0.06));
}
.ov-item-thumb {
  width: 40px;
  height: 30px;
  flex-shrink: 0;
  border-radius: 6px;
  overflow: hidden;
  background: var(--mc-bg-secondary, rgba(255, 255, 255, 0.06));
  display: flex;
  align-items: center;
  justify-content: center;
}
.ov-item-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.ov-item-thumb video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.ov-item-title {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ov-item-kind {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--mc-text-secondary, #9ca3af);
}

/* 行内操作按钮（hover 时显示） */
.ov-item-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.ov-row-action {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  color: var(--mc-text-secondary, #9ca3af);
  background: transparent;
  opacity: 0;
  transition: opacity 0.12s, color 0.12s, background-color 0.12s;
}
.ov-item:hover .ov-row-action,
.ov-row-action:focus {
  opacity: 1;
}
.ov-row-action:hover {
  color: var(--mc-text-primary, #f3f4f6);
  background: var(--mc-bg-secondary, rgba(255, 255, 255, 0.1));
}
.ov-row-danger:hover {
  color: #f56c6c;
}
.ov-row-action:disabled {
  opacity: 1;
}

/* 行内重命名输入框 */
.ov-rename-input {
  flex: 1;
  min-width: 0;
  height: 24px;
  padding: 0 6px;
  font-size: 12px;
  border: 1px solid var(--mc-accent, #22c55e);
  border-radius: 4px;
  color: var(--mc-text-primary, #f3f4f6);
  outline: none;
  background: var(--mc-bg-secondary, rgba(255, 255, 255, 0.06));
}

:deep(.ov-select) {
  width: 100%;
}
</style>