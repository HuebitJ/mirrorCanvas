<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { ElMessage } from 'element-plus'
import { MapLocation } from '@element-plus/icons-vue'
import { CanvasManager } from '../core/hbcanvas-manager'
import { isAssetKind } from '../core/hbcanvas-node-definitions'
import type { CanvasState, CanvasChangeEvent, ConversationItem, NodeKind } from '../core/hbcanvas-types'
import { parseDocumentFile } from '../core/tools/custom_text_doc_parse'
import HbCanvasCoreToolHost from './hbcanvas-core-tool-host.vue'
import HbCanvasCoreToolbar from './hbcanvas-core-tool-toolbar.vue'
import HbCanvasCoreZoomControls from './hbcanvas-core-tool-zoom-controls.vue'
import HbCanvasCoreMinimap from './hbcanvas-core-tool-minimap.vue'
import HbCanvasPlugToolNodeOverview from './hbcanvas-plug-tool-node-overview.vue'
import HbCanvasDlgPerformancePanel from './hbcanvas-dlg-tool-performance-panel.vue'
import HbCanvasDlgToolShortcuts from './hbcanvas-dlg-tool-shortcuts.vue'

/**
 * HbCanvasCoreView —— 画布组件（服务包版）
 * 已去除对宿主 store 的依赖：
 *  - 初始数据通过 props.initialData 传入（CanvasState）
 *  - 变更通过 emit('change') 对外通知，宿主自行持久化
 *  - 主题通过 MutationObserver 监听 html[data-theme] 变化自动刷新（无需传 props）
 *  - 通过 ref 暴露 manager，宿主可程序化控制画布
 *
 * enableTools（默认 true）：画布"开箱即用"开关。
 *  - true：双击节点/标题、节点工具按钮、空白双击/右键/端口拖拽菜单、连线拒绝提示
 *    等交互由内置 HbCanvasCoreToolHost 接管，不再向外部 emit 对应事件；
 *  - false：全部交互事件 emit 给宿主，由宿主自行实现（弹窗等）。
 */

const props = withDefaults(
  defineProps<{
    /** 初始画布数据（节点 + 连线）；不传则为空白画布 */
    initialData?: CanvasState | null
    /** 是否启用内置工具宿主（默认开：双击弹窗、工具按钮弹窗、右键菜单等） */
    enableTools?: boolean
    /** 是否内置底部工作台（添加节点按钮）。浮层定位基于画布容器，需容器 position:relative */
    showToolbar?: boolean
    /** 是否内置左下角缩放控件（默认开，开箱即用） */
    showZoomControls?: boolean
    /** 是否内置左下角画布总览缩略图（位于缩放控件上方，随小地图开关联动） */
    showMinimap?: boolean
    /** 是否内置左上角节点总览面板（按钮 + 左侧可展开列表，支持筛选/定位） */
    showNodeOverview?: boolean
    /** 是否内置性能面板（FPS / 内存 / 节点数）；挂载后可用 manager.setPerformanceVisible() 动态开关 */
    showPerformance?: boolean
    /** 是否内置快捷键速查面板（按 ? 唤出，并在缩放控件内提供常驻入口） */
    showShortcutsHelp?: boolean
    /** 右键菜单「添加到对话」回调：输出节点相关信息或列表（仅 enableTools 内置模式生效） */
    onAddToConversation?: (items: ConversationItem[]) => void
    /** 是否在右键菜单展示「添加到对话」（默认关闭，需同时提供 onAddToConversation） */
    addToConversationInContextMenu?: boolean
    /** 是否在节点快捷菜单 / 多选快捷菜单展示「添加到对话」（默认关闭，需同时提供 onAddToConversation） */
    addToConversationInQuickMenu?: boolean
  }>(),
  { initialData: null, enableTools: true, showToolbar: false, showZoomControls: true, showMinimap: true, showNodeOverview: true, showPerformance: true, showShortcutsHelp: true, addToConversationInContextMenu: false, addToConversationInQuickMenu: false }
)

/** 小地图显示状态（默认关闭，通过左下角缩放控件内的小地图开关切换） */
const minimapVisible = ref(false)

/** 性能面板显示状态：初始跟随 show-performance 能力开关，后续由 manager 方法动态控制 */
const performanceVisible = ref(!!props.showPerformance)

const emit = defineEmits<{
  'node-double-tap': [id: string]
  'node-title-double-tap': [id: string]
  /** 节点内嵌操作按钮点击（上传/更换）：action 为按钮语义 */
  'node-action-tap': [id: string, action: 'upload' | 'change']
  /** 超级故事板环节行点击（进入就地编辑）：stageKey 为环节标识 */
  'node-storyboard-stage-tap': [id: string, stageKey: string]
  /** 超级故事板「详情」按钮点击（打开放大详情面板） */
  'node-storyboard-expand': [id: string]
  /** 超级故事板详情（B 模式）环节 tab 切换 */
  'node-storyboard-tab-tap': [id: string, stageKey: string]
  'background-double-tap': [x: number, y: number]
  /** 连接点拖拽到空白处释放：源节点 id + 源端子侧 + 释放点世界/屏幕坐标 */
  'port-drag-empty': [fromNodeId: string, fromSide: 'left' | 'right', worldX: number, worldY: number, clientX: number, clientY: number, fromRowId?: string]
  /** 连接被约束规则拒绝：reason 为提示文案 */
  'connect-rejected': [reason: string]
  /** 画布任何变更（节点/连线/视口/历史）：宿主据此同步业务数据 */
  change: [event: CanvasChangeEvent]
  /** 画布初始化完成，暴露 manager */
  ready: [manager: CanvasManager]
}>()

const canvasRef = ref<HTMLElement | null>(null)
const toolHostRef = ref<InstanceType<typeof HbCanvasCoreToolHost> | null>(null)
/** 快捷键速查面板（缩放控件内的常驻入口据此唤出） */
const shortcutsRef = ref<InstanceType<typeof HbCanvasDlgToolShortcuts> | null>(null)
const manager = new CanvasManager()

let unsubscribe: (() => void) | null = null
/** 性能面板显隐监听注销 */
let unsubPerformance: (() => void) | null = null
let themeObserver: MutationObserver | null = null
let containerObserver: ResizeObserver | null = null

/**
 * 原生 dblclick 监听器：Leafer 的 double_tap 事件依赖命中路径，
 * 空白处点击路径为空时不会触发 double_tap。因此空白双击改用原生
 * dblclick 检测，手动判断是否命中节点。
 */
const handleNativeDblClick = (e: MouseEvent) => {
  // 预览模式：禁止空白双击创建节点等编辑操作
  if (manager.previewMode) return
  // 双击落在内置浮层（工具栏/小地图/缩放控件/总览面板/性能面板等）上时，
  // 事件冒泡到画布根节点，不视为空白双击，不弹出添加节点菜单
  if (!manager.isCanvasAreaTarget(e.target)) return
  // 脚本节点单元格：命中时用原生双击直接打开单元格编辑器。
  // Leafer 的 double_tap 依赖命中路径与时序，节点在两次点击之间重建时偶发不触发，
  // 原生 dblclick 的时间窗更宽容，作为主链路让「双击编辑」更灵敏。
  if (manager.openScriptCellAtClient(e.clientX, e.clientY)) return
  // 命中节点则交给节点自身的 double_tap 处理（标题就地编辑/内容编辑）
  if (manager.nodeAtClient(e.clientX, e.clientY)) return
  // 节点 double_tap 已触发 centerOnNode 平移视口，随后的原生 dblclick 命中检测
  // 会因视口平移而失效，此时视为节点双击而非空白双击，不弹添加节点菜单
  if (manager.wasRecentNodeDoubleTap()) return
  const world = manager.operations.clientToWorld(e.clientX, e.clientY)
  if (!world) return
  if (props.enableTools) {
    toolHostRef.value?.handleBackgroundDoubleTap(world.x, world.y)
  } else {
    emit('background-double-tap', world.x, world.y)
  }
}

/** 画布容器右键：交给工具宿主弹出节点/空白菜单（仅内置模式，预览模式禁用） */
const handleRootContextMenu = (e: MouseEvent) => {
  if (!props.enableTools || manager.previewMode) return
  toolHostRef.value?.handleContextMenu(e)
}

/** 画布容器 mousemove：供工具宿主记录鼠标位置（双击菜单定位） */
const handleRootMouseMove = (e: MouseEvent) => {
  if (!props.enableTools) return
  toolHostRef.value?.trackMouseMove(e)
}

/** 文件 MIME 类型 → 节点类型（不支持的返回 null） */
function kindFromFile(file: File): NodeKind | null {
  if (file.type.startsWith('image/')) return 'image'
  if (file.type.startsWith('video/')) return 'video'
  if (file.type.startsWith('audio/')) return 'audio'
  if (file.type === 'text/plain' || /\.(txt|md)$/i.test(file.name)) return 'text'
  return null
}

/** 拖入画布：资产卡片（application/mc-asset）或系统文件（Files）均放行 */
const handleDragOver = (e: DragEvent) => {
  const types = e.dataTransfer?.types || []
  const allow = types.includes('application/mc-asset') || types.includes('Files')
  if (allow) {
    e.preventDefault()
    e.dataTransfer!.dropEffect = 'copy'
  }
}

/** 拖拽落位：优先解析资产数据，其次处理系统文件，在释放点创建对应节点 */
const handleDrop = async (e: DragEvent) => {
  const dt = e.dataTransfer
  if (!dt) return
  const raw = dt.getData('application/mc-asset')
  if (raw) {
    e.preventDefault()
    try {
      const asset = JSON.parse(raw) as {
        kind?: NodeKind
        title?: string
        name?: string
        cover?: string
        mediaUrl?: string
      }
      const kind = asset.kind && ['text', 'image', 'audio', 'video'].includes(asset.kind) ? asset.kind : 'image'
      // 素材统一落位到当前视口中心（保持画布平移/缩放时落点不随内容移动）
      const center = manager.operations.getViewportCenter()
      if (!center) return
      const node = manager.createNode(kind, {
        x: center.x,
        y: center.y,
        name: asset.title || asset.name || '素材',
        mediaUrl: asset.mediaUrl || asset.cover
      })
      manager.addNode(node)
      manager.setActiveNodeId(node.id)
    } catch {
      // 非法数据忽略
    }
    return
  }
  // 应用内 <img> 素材拖拽（故事板等）会由文档级 drop-media 链路在释放点建节点，且原生拖拽会
  // 自动把图片塞进 dataTransfer.files + text/plain。若不在此拦截，Files 分支会在视口中心重复建节点
  // → 同一次 drop 产生两个节点。系统文件拖拽 types 仅含 ["Files"]，不含 text/plain，不受影响。
  const imgTypes = Array.from(dt.types || [])
  if (imgTypes.includes('text/plain')) return
  // 系统文件拖入：媒体文件优先走外部上传接口（未接入/失败回退本地 objectURL），
  // 文本/文档类直接解析内容生成文本节点；多文件依次堆叠，全部完成后选中最后一个
  const files = Array.from(dt.files || [])
  if (files.length === 0) return
  e.preventDefault()
  // 系统文件统一落位到当前视口中心（保持画布平移/缩放时落点不随内容移动）
  const center = manager.operations.getViewportCenter()
  if (!center) return
  const skipped: string[] = []
  let lastId = ''
  let slot = 0
  const pending: Promise<void>[] = []
  files.forEach(file => {
    const kind = kindFromFile(file)
    if (!kind) {
      skipped.push(`「${file.name}」`)
      return
    }
    const x = center.x + slot * 40
    const y = center.y + slot * 40
    slot++
    pending.push(
      (async () => {
        try {
          let node: ReturnType<typeof manager.createNode>
          if (kind === 'text') {
            // 文本/文档类：解析内容写入 props.textContent（Markdown 由节点 overlay 渲染）
            const content = await parseDocumentFile(file)
            node = manager.createNode('text', {
              x,
              y,
              name: file.name.replace(/\.[^.]+$/, ''),
              props: { textContent: content }
            })
            manager.addNode(node)
          } else {
            // 媒体类：先占位添加节点，再异步调用外部上传；上传期间节点进入生成（loading）状态
            const objectUrl = URL.createObjectURL(file)
            node = manager.createNode(kind, {
              x,
              y,
              name: file.name.replace(/\.[^.]+$/, ''),
              mediaUrl: undefined
            })
            manager.addNode(node)
            const apply = (url: string) => {
              // 成功：写回 mediaUrl 展示（重建节点会自动清除 loading 遮罩）
              manager.updateNode(node.id, { mediaUrl: url })
            }
            const fail = (msg: string) => {
              // 失败：节点切换为错误遮罩 + 顶部失败提示
              manager.operations.setNodeGeneratingState(node.id, 'error', msg, {
                width: node.width,
                height: node.height
              })
              ElMessage.error(msg)
            }
            if (manager.model.supportsUpload) {
              manager.operations.setNodeGeneratingState(node.id, 'loading', undefined, {
                width: node.width,
                height: node.height
              })
              manager.model
                .uploadFile(file, kind)
                .then(url => {
                  if (url) apply(url)
                  else fail(`「${file.name}」上传失败：未返回素材地址`)
                })
                .catch(err => {
                  const msg = (err as Error)?.message
                  fail(`「${file.name}」上传失败${msg ? `：${msg}` : ''}`)
                })
            } else {
              // 未接入外部上传：直接用本地预览地址（不属于失败）
              apply(objectUrl)
            }
          }
          lastId = node.id
        } catch {
          skipped.push(`「${file.name}」`)
        }
      })()
    )
  })
  await Promise.all(pending)
  if (skipped.length) ElMessage.warning(`已跳过不支持的文件：${skipped.join('、')}`)
  if (lastId) manager.setActiveNodeId(lastId)
}

/** 主题变化（html[data-theme]）：等待 CSS 变量更新后刷新画布配色 */
function refreshThemeOnChange() {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      manager.refreshTheme()
    })
  })
}

onMounted(() => {
  // 性能面板：初始显隐跟随 show-performance，其后可通过 manager.setPerformanceVisible() 动态切换
  manager.setPerformanceVisible(!!props.showPerformance)
  performanceVisible.value = manager.isPerformanceVisible()
  unsubPerformance = manager.onPerformanceVisibleChange(v => {
    performanceVisible.value = v
  })

  if (canvasRef.value) {
    manager.init(canvasRef.value)
    if (props.initialData) {
      manager.loadState(props.initialData)
    }
    // 节点加载完成后，根据内容自动居中并缩放（覆盖 init 时的原点居中，加载效果更好）
    manager.fitToContent()
    // 空白双击使用原生 dblclick，绕过 Leafer 的路径检测
    canvasRef.value.addEventListener('dblclick', handleNativeDblClick)
  }

  // 节点双击 -> 资产节点：打开属性编辑弹窗（信息字段直接显示在卡片上）；其余内置模式：节点相对视口居中
  manager.setOnNodeDoubleTap(id => {
    if (props.enableTools) {
      const node = manager.getState().nodes.find(n => n.id === id)
      if (node && isAssetKind(node.kind)) {
        toolHostRef.value?.openNodeEdit(id)
        return
      }
      manager.centerOnNode(id)
    } else {
      emit('node-double-tap', id)
    }
  })

  // 节点内嵌操作按钮（上传/更换）-> 内置模式由工具宿主打开文件选择；否则通知外部
  manager.setOnNodeActionTap((id, action) => {
    if (props.enableTools) {
      toolHostRef.value?.handleNodeActionTap(id, action)
    } else {
      emit('node-action-tap', id, action)
    }
  })

  // 节点标题双击 -> 内置模式就地重命名；否则通知外部
  manager.setOnNodeTitleDoubleTap(id => {
    if (props.enableTools) {
      toolHostRef.value?.openTitleEditor(id)
    } else {
      emit('node-title-double-tap', id)
    }
  })

  // 超级故事板环节/内容区点击 -> 内置模式选中节点展开内容层；否则通知外部
  manager.setOnNodeStoryboardStageTap((id, stageKey) => {
    if (props.enableTools) {
      toolHostRef.value?.focusStoryboardNode(id)
    } else {
      emit('node-storyboard-stage-tap', id, stageKey)
    }
  })

  // 超级故事板「详情」按钮 -> 内置模式打开放大详情面板；否则通知外部
  manager.setOnNodeStoryboardExpand(id => {
    if (props.enableTools) {
      toolHostRef.value?.openStoryboardDetail(id)
    } else {
      emit('node-storyboard-expand', id)
    }
  })

  // 超级故事板详情（B 模式）环节 tab 切换 -> 内置模式切换 tab；否则通知外部
  manager.setOnNodeStoryboardTabTap((id, stageKey) => {
    if (props.enableTools) {
      toolHostRef.value?.switchStoryboardTab(id, stageKey)
    } else {
      emit('node-storyboard-tab-tap', id, stageKey)
    }
  })

  // 连接点拖拽到空白处释放 -> 内置模式弹出添加菜单并连接；否则通知外部
  // fromRowId：脚本节点行端子拖出时为行 id（需透传至连线创建，锚点跟随行中线）
  manager.setOnPortDragEmpty((fromNodeId, fromSide, worldX, worldY, clientX, clientY, fromRowId) => {
    if (props.enableTools) {
      toolHostRef.value?.handlePortDragEmpty(fromNodeId, fromSide, worldX, worldY, clientX, clientY, fromRowId)
    } else {
      emit('port-drag-empty', fromNodeId, fromSide, worldX, worldY, clientX, clientY, fromRowId)
    }
  })

  // 连接被约束规则拒绝 -> 内置模式内置 toast；否则通知外部
  manager.setOnConnectRejected(reason => {
    if (props.enableTools) {
      toolHostRef.value?.handleConnectRejected(reason)
    } else {
      emit('connect-rejected', reason)
    }
  })

  // 画布变更 -> 对外通知（宿主自行决定同步 store / 后端）
  unsubscribe = manager.onChange(event => {
    emit('change', event)
  })

  // 主题监听：宿主通过切换 html[data-theme] 触发画布重绘
  themeObserver = new MutationObserver(refreshThemeOnChange)
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme']
  })

  window.addEventListener('resize', handleResize)
  // 观察画布容器尺寸变化（如浏览器调试面板开合、宿主布局伸缩），与 window.resize 互补：
  // window.resize 在纯视口缩放时触发，容器内布局变化（侧栏/面板收展）只影响容器元素本身。
  containerObserver = new ResizeObserver(() => handleResize())
  if (canvasRef.value) containerObserver.observe(canvasRef.value)
  emit('ready', manager)
})

onUnmounted(() => {
  unsubscribe?.()
  unsubPerformance?.()
  unsubPerformance = null
  themeObserver?.disconnect()
  themeObserver = null
  containerObserver?.disconnect()
  containerObserver = null
  canvasRef.value?.removeEventListener('dblclick', handleNativeDblClick)
  manager.destroy()
  window.removeEventListener('resize', handleResize)
})

function handleResize() {
  manager.resize()
}

defineExpose({ manager })
</script>

<template>
  <div
    ref="canvasRef"
    class="hbcanvas-view-root"
    @contextmenu="handleRootContextMenu"
    @mousemove="handleRootMouseMove"
    @dragover="handleDragOver"
    @drop="handleDrop"
  >
    <!-- 内置浮层 UI：工作台 / 缩放控件 / 总览缩略图 / 性能面板（由 props 控制，默认全开） -->
    <HbCanvasCoreToolbar v-if="showToolbar" :manager="manager" />
    <HbCanvasCoreZoomControls v-if="showZoomControls" :manager="manager">
      <!-- 小地图开关（默认打开；点击切换左下角缩略图显隐） -->
      <template #extra>
        <div
          class="zoom-extra-btn"
          :class="{ active: minimapVisible }"
          title="小地图开关"
          @click="minimapVisible = !minimapVisible"
        >
          <el-icon :size="14"><MapLocation /></el-icon>
        </div>
        <!-- 快捷键速查常驻入口：与 ? 快捷键等价，便于发现 -->
        <div
          v-if="showShortcutsHelp"
          class="zoom-extra-btn help-btn"
          title="快捷键速查（?）"
          @click="shortcutsRef?.open()"
        >
          ?
        </div>
      </template>
    </HbCanvasCoreZoomControls>
    <HbCanvasCoreMinimap v-if="showMinimap" :manager="manager" :visible="minimapVisible" />
    <HbCanvasPlugToolNodeOverview v-if="showNodeOverview" :manager="manager" />
    <HbCanvasDlgPerformancePanel v-if="showPerformance && performanceVisible" :get-manager="() => manager" />
    <!-- 快捷键速查：按 ? 唤出，也可由缩放控件内的 ? 按钮打开 -->
    <HbCanvasDlgToolShortcuts v-if="showShortcutsHelp" ref="shortcutsRef" :manager="manager" />
    <HbCanvasCoreToolHost
      v-if="enableTools"
      ref="toolHostRef"
      :manager="manager"
      :on-add-to-conversation="props.onAddToConversation"
      :add-to-conversation-in-context-menu="props.addToConversationInContextMenu"
      :add-to-conversation-in-quick-menu="props.addToConversationInQuickMenu"
    />
  </div>
</template>

<style scoped>
.hbcanvas-view-root {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  /* 触屏手势（单指平移/双指缩放）自定义处理，禁用浏览器默认触摸滚动/缩放避免抢占 */
  touch-action: none;
  background-color: var(--mc-bg-secondary);
}

/* 左下角缩放控件内的额外按钮（小地图开关），与缩放按钮视觉一致 */
.zoom-extra-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px;
  margin-left: 4px;
  border-radius: var(--mc-radius-base, 6px);
  color: var(--mc-text-secondary);
  cursor: pointer;

  &:hover,
  &.active {
    color: var(--mc-accent);
  }
}

/* 快捷键速查入口：圆形问号徽标，与图标的视觉重量对齐 */
.zoom-extra-btn.help-btn {
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 50%;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  border: 1px solid var(--mc-border-color);

  &:hover {
    border-color: var(--mc-accent);
  }
}
</style>

<!--
  非 scoped：这些 class 施加在 leafer 动态创建的 view 元素上（CanvasControls.container），
  需要以全局 !important 压过 leafer 因 hover 命中子元素而写入的内联 cursor，
  保证空格/移动工具平移全程保持抓手。
-->
<style>
.mc-canvas-pan {
  cursor: grab !important;
}
.mc-canvas-pan.mc-canvas-panning {
  cursor: grabbing !important;
}
</style>
