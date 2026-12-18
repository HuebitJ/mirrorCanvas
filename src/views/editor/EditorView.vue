<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import { useEditorStore } from '@/stores/editor'
import { useAppStore } from '@/stores/app'
import {
  HbCanvasCoreView,
  HbCanvasCoreToolbar,
  HbCanvasCoreZoomControls,
  HbCanvasCoreMinimap,
  HbCanvasPlugDraw,
  HbCanvasPlugVideoClip,
  HbCanvasPlugDirectorConsole,
  HbCanvasPlugTemplatePanel,
  HbCanvasPlugAssetPanel,
  setExtensionEnabled,
  UNIFIED_CARD_SIZE,
  type CanvasManager,
  type CanvasChangeEvent,
  type ConversationItem
} from '@mirror/canvas'

// 演示环境开启「3D 模型」扩展节点（库内默认关闭，宿主按需开启）
setExtensionEnabled('model3d', true)

const { t } = useI18n()
const editorStore = useEditorStore()
const appStore = useAppStore()

/** 获取画布管理器 */
function getManager(): CanvasManager | undefined {
  return canvasComponent.value?.manager
}

const canvasComponent = ref<InstanceType<typeof HbCanvasCoreView> | null>(null)

/** 最近一次"添加到对话"回调输出的节点信息/列表（可接入对话/智能助手） */
const conversationPayload = ref<ConversationItem[]>([])

/** 右键菜单「添加到对话」回调：接收节点相关信息或列表，送往对话侧 */
function handleAddToConversation(items: ConversationItem[]) {
  conversationPayload.value = items
  const names = items.map(i => i.node.name).filter(Boolean)
  ElMessage.info(`已添加到对话：${names.length ? names.join('、') : items.length + ' 个节点'}`)
  console.info('[addToConversation]', items)
}

/** 画布管理器（响应式：HbCanvasCoreView 就绪后自动更新，供内置工具栏/缩放控件使用） */
const canvasManager = computed(() => canvasComponent.value?.manager ?? null)

// -------------------- 画布总览缩略图（预览画布） --------------------
// 绘制与点击定位已迁移为包内 HbCanvasCoreMinimap 组件，此处仅保留显隐开关
const minimapVisible = ref(false)

/** 切换画布总览显示/隐藏（由左下角"画布总览"按钮控制） */
function toggleMinimap() {
  minimapVisible.value = !minimapVisible.value
}

/** 画布变更：同步 store（缩放/场景/分支），工具/弹窗交互已由画布包内置 */
function handleCanvasChange(event: CanvasChangeEvent) {
  const manager = getManager()
  if (!manager) return
  // 视口变化（缩放/平移）只更新 zoom，不重建 scenes，保证平移流畅
  if (event.type === 'viewport') {
    editorStore.setZoom(event.viewport.scale)
    return
  }
  editorStore.scenes = manager.exportScenes()
  editorStore.branches = manager.exportBranches()
}

// -------------------- 大工具面板（宿主 UI：由底部工具栏触发） --------------------
const drawPlugVisible = ref(false)
const clipEditorVisible = ref(false)
const directorConsoleVisible = ref(false)
const templatePanelVisible = ref(false)
const assetPanelVisible = ref(false)

/** 底部工具栏右侧：大型工具面板入口 */
const toolPanels = [
  { name: 'template', title: '模版', icon: 'MagicStick' },
  { name: 'asset', title: '资产', icon: 'Folder' },
  { name: 'draw', title: '画图', icon: 'Brush' },
  { name: 'edit', title: '剪辑', icon: 'Film' },
  { name: 'director', title: '导演台', icon: 'Operation' }
]

/** 打开大型工具面板 */
function openToolPanel(name: string) {
  if (name === 'draw') {
    drawPlugVisible.value = true
    return
  }
  if (name === 'edit') {
    clipEditorVisible.value = true
    return
  }
  if (name === 'director') {
    directorConsoleVisible.value = true
    return
  }
  if (name === 'template') {
    templatePanelVisible.value = true
    return
  }
  if (name === 'asset') {
    assetPanelVisible.value = true
    return
  }
  ElMessage.info(`「${toolPanels.find(p => p.name === name)?.title || name}」面板开发中`)
}

/** 新节点初始位置：按卡片尺寸阶梯错开（每行 4 个，超出换行），避免连续导入时与已有节点大面积重叠 */
function nextNodePos() {
  const count = getManager()?.getState().nodes.length || 0
  const gap = 40
  const col = count % 4
  const row = Math.floor(count / 4)
  return {
    x: 120 + col * (UNIFIED_CARD_SIZE.width + gap),
    y: 160 + row * (UNIFIED_CARD_SIZE.height + gap)
  }
}

/** 画图完成：把画图生成的图像作为新的图片节点放入画布 */
function handleDrawComplete(dataUrl: string) {
  const manager = getManager()
  if (!manager) return
  manager.addNode(manager.createNode('image', { name: '画图结果', mediaUrl: dataUrl, ...nextNodePos() }))
}

/** 视频剪辑完成：将导出结果作为新视频节点放入画布 */
function handleClipEditorComplete(result: { dataUrl: string; cover?: string; width: number; height: number; duration: number }) {
  const manager = getManager()
  if (!manager) return
  // 导出视频为设计尺寸（如 1440×1080），需等比缩放到统一卡片框内，避免节点异常巨大
  const ratio = Math.min(UNIFIED_CARD_SIZE.width / result.width, UNIFIED_CARD_SIZE.height / result.height, 1)
  manager.addNode(
    manager.createNode('video', {
      name: '剪辑结果',
      mediaUrl: result.dataUrl,
      cover: result.cover,
      ...nextNodePos(),
      width: Math.round(result.width * ratio),
      height: Math.round(result.height * ratio)
    })
  )
  clipEditorVisible.value = false
}

/** 导演台截图完成：将截图作为图片节点放入画布 */
function handleDirectorComplete(result: { kind: 'image'; dataUrl: string }) {
  const manager = getManager()
  if (!manager) return
  manager.addNode(manager.createNode('image', { name: '导演台截图', mediaUrl: result.dataUrl, ...nextNodePos() }))
  directorConsoleVisible.value = false
}

/** 模版面板选中 -> 优先解析模版内容（节点与连线）追加到画布；无内容数据时回退为图片节点 */
function handleTemplatePick(tpl: { id: string; title: string; cover: string; content?: unknown }) {
  const manager = getManager()
  if (!manager) return
  if (tpl.content) {
    const r = manager.loadTemplateContent(tpl.content)
    if (r.nodes === 0) {
      manager.addNode(manager.createNode('image', { name: tpl.title, mediaUrl: tpl.cover, ...nextNodePos() }))
    }
    return
  }
  manager.addNode(manager.createNode('image', { name: tpl.title, mediaUrl: tpl.cover, ...nextNodePos() }))
}

/** 资产面板选中 -> 按资产类型创建对应媒体节点（缺省 kind 视为图片，落位后按媒体宽高比自适应高度） */
function handleAssetPick(asset: { id: string; title: string; cover: string; kind?: string; mediaUrl?: string }) {
  const manager = getManager()
  if (!manager) return
  const kind = asset.kind && ['text', 'image', 'audio', 'video'].includes(asset.kind)
    ? (asset.kind as 'text' | 'image' | 'audio' | 'video')
    : 'image'
  manager.addNode(manager.createNode(kind, { name: asset.title, mediaUrl: asset.mediaUrl || asset.cover, ...nextNodePos() }))
}

// -------------------- 顶部工具栏 --------------------

function toggleTheme() {
  appStore.toggleTheme()
}

function toggleLocale() {
  appStore.setLocale(appStore.locale === 'zh-CN' ? 'en-US' : 'zh-CN')
}

function handleUndo() {
  const manager = getManager()
  if (!manager) return
  if (manager.undo()) {
    ElMessage.info('已撤销')
  }
}

function handleRedo() {
  const manager = getManager()
  if (!manager) return
  if (manager.redo()) {
    ElMessage.info('已重做')
  }
}

function handleSave() {
  const manager = getManager()
  if (!manager) return
  const ok = manager.saveLocal('draft')
  ElMessage.success(ok ? '已保存到本地草稿' : '保存失败')
}
</script>

<template>
  <div class="editor-view">
    <!-- 顶部单行工具栏：工程名 + 操作 + 用户信息 -->
    <header class="editor-header">
      <div class="header-left">
        <div class="brand-logo">
          <el-icon size="22" color="var(--mc-accent)"><Connection /></el-icon>
        </div>
        <el-divider direction="vertical" />
        <span class="project-title">未命名工程</span>
        <span class="project-status">草稿</span>
      </div>

      <div class="header-center">
        <el-tooltip content="撤销" placement="bottom">
          <el-button text class="icon-btn" @click="handleUndo"><el-icon><Back /></el-icon></el-button>
        </el-tooltip>
        <el-tooltip content="重做" placement="bottom">
          <el-button text class="icon-btn" @click="handleRedo"><el-icon><Right /></el-icon></el-button>
        </el-tooltip>
        <el-divider direction="vertical" />
        <el-button text class="icon-btn"><el-icon><VideoPlay /></el-icon></el-button>
        <el-button type="primary" size="small" @click="handleSave">
          <el-icon><FolderOpened /></el-icon>
          <span>保存</span>
        </el-button>
      </div>

      <div class="header-right">
        <el-tooltip :content="t('common.theme')" placement="bottom">
          <el-icon class="header-icon" @click="toggleTheme">
            <Sunny v-if="appStore.theme === 'dark'" />
            <Moon v-else />
          </el-icon>
        </el-tooltip>
        <el-tooltip :content="t('common.language')" placement="bottom">
          <el-button class="lang-btn" text @click="toggleLocale">
            {{ appStore.locale === 'zh-CN' ? 'EN' : '中' }}
          </el-button>
        </el-tooltip>
        <el-icon class="header-icon"><Bell /></el-icon>
        <el-avatar :size="30" class="user-avatar">导</el-avatar>
      </div>
    </header>

    <!-- 主体工作区 -->
    <div class="editor-workspace">
      <!-- 画布区 -->
      <main class="canvas-area">
        <HbCanvasCoreView
          ref="canvasComponent"
          show-performance
          :on-add-to-conversation="handleAddToConversation"
          @change="handleCanvasChange"
        />

        <!-- 画布总览缩略图（预览画布，包内置组件）：由左下角"画布总览"按钮控制显隐，点击可定位视口 -->
        <HbCanvasCoreMinimap :visible="minimapVisible" :manager="canvasManager" />

        <!-- 画布底部居中工具栏（包内置组件）：选择 + 添加节点 + 宿主工具插槽 -->
        <HbCanvasCoreToolbar :manager="canvasManager">
          <template #tools>
            <!-- 大型工具面板入口（模版 / 资产 / 画图 / 剪辑 / 导演台） -->
            <el-tooltip
              v-for="panel in toolPanels"
              :key="panel.name"
              :content="panel.title"
              placement="top"
            >
              <div class="tool-btn panel-btn" @click="openToolPanel(panel.name)">
                <el-icon><component :is="panel.icon" /></el-icon>
                <span class="panel-label">{{ panel.title }}</span>
              </div>
            </el-tooltip>
          </template>
        </HbCanvasCoreToolbar>

        <!-- 缩放控制（包内置组件，左下角）+ 宿主追加的画布总览按钮 -->
        <HbCanvasCoreZoomControls :manager="canvasManager">
          <template #extra>
            <el-divider direction="vertical" class="zoom-divider" />
            <el-tooltip content="画布总览" placement="top">
              <div
                class="zoom-btn"
                :class="{ active: minimapVisible }"
                @click="toggleMinimap"
              >
                <el-icon :size="14"><MapLocation /></el-icon>
              </div>
            </el-tooltip>
          </template>
        </HbCanvasCoreZoomControls>
      </main>
    </div>

    <!-- 画图面板（全屏绘制弹窗） -->
    <HbCanvasPlugDraw v-model="drawPlugVisible" @complete="handleDrawComplete" />

    <!-- 视频剪辑器（全屏剪辑弹窗） -->
    <HbCanvasPlugVideoClip v-model="clipEditorVisible" @complete="handleClipEditorComplete" />

    <!-- 3D 导演台（全屏 3D 弹窗） -->
    <HbCanvasPlugDirectorConsole v-model="directorConsoleVisible" @complete="handleDirectorComplete" />

    <!-- 模版面板（全屏模版库） -->
    <HbCanvasPlugTemplatePanel v-model="templatePanelVisible" @pick="handleTemplatePick" />

    <!-- 资产面板（资产库：人物/场景/道具）。v-if 强制每次打开重建，避开 destroy-on-close + append-to-body 在嵌套场景下的复用 bug -->
    <HbCanvasPlugAssetPanel
      v-if="assetPanelVisible"
      v-model="assetPanelVisible"
      @pick="handleAssetPick"
    />
  </div>
</template>

<style scoped lang="scss">
.editor-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  background-color: var(--mc-bg-primary);
  color: var(--mc-text-primary);
}

/* 顶部单行工具栏 */
.editor-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  padding: 0 16px;
  background-color: var(--mc-bg-primary);
  border-bottom: 1px solid var(--mc-border-color);
  flex-shrink: 0;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand-logo {
  display: flex;
  align-items: center;
}

.project-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--mc-text-primary);
}

.project-status {
  font-size: 11px;
  color: var(--mc-text-tertiary);
  padding: 2px 8px;
  border-radius: 999px;
  background-color: var(--mc-bg-tertiary);
}

.header-center {
  display: flex;
  align-items: center;
  gap: 4px;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 14px;
}

.icon-btn {
  padding: 6px;
  color: var(--mc-text-secondary);

  &:hover {
    color: var(--mc-accent);
  }
}

.header-icon {
  font-size: 18px;
  color: var(--mc-text-secondary);
  cursor: pointer;

  &:hover {
    color: var(--mc-accent);
  }
}

.lang-btn {
  font-size: 13px;
  color: var(--mc-text-secondary);
}

.user-avatar {
  background: linear-gradient(135deg, #f59e0b, #ef4444);
  color: #fff;
  font-weight: 600;
  font-size: 12px;
}

/* 工作区 */
.editor-workspace {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

/* 画布区 */
.canvas-area {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background-color: var(--mc-bg-secondary);
}

/* 底部工具栏 / 缩放控件由 @mirror/canvas 内置组件提供（HbCanvasCoreToolbar / HbCanvasCoreZoomControls），
   此处仅保留宿主插槽内容（大工具面板按钮 / 画布总览按钮）的样式 */

/* 大型工具面板入口按钮：图标 + 文字，与普通节点按钮区分（HbCanvasCoreToolbar #tools 插槽内容） */
.tool-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: var(--mc-radius-base);
  color: var(--mc-text-secondary);
  cursor: pointer;
  font-size: 17px;
  transition: all 0.2s ease;

  &:hover {
    color: var(--mc-text-primary);
    background-color: var(--mc-bg-hover);
  }

  &.active {
    color: var(--mc-accent);
    background-color: var(--mc-accent-light);
  }
}

.panel-btn {
  width: auto;
  padding: 0 10px;
  gap: 5px;
  font-size: 13px;
  color: var(--mc-accent);
  background-color: var(--mc-accent-light);

  .panel-label {
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
  }

  &:hover {
    color: var(--mc-accent);
    background-color: var(--mc-accent-light);
  }
}

/* 画布总览按钮（HbCanvasCoreZoomControls #extra 插槽内容） */
.zoom-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 34px;
  min-width: 34px;
  box-sizing: border-box;
  padding: 6px;
  border-radius: var(--mc-radius-base);
  color: var(--mc-text-secondary);
  cursor: pointer;

  &:hover {
    color: var(--mc-accent);
  }

  &.active {
    color: var(--mc-accent);
  }
}

.zoom-divider {
  margin: 0 6px;
  border-color: var(--mc-border-color);
}
</style>
