<script setup lang="ts">
/**
 * 画布工具宿主：把节点级工具交互整合为"开箱即用"能力。
 *
 * 职责：
 *  - 双击节点 → 打开内容编辑弹窗（文本节点走富文本弹窗）
 *  - 双击标题 → 就地重命名
 *  - 节点工具按钮（image:cut / image:split / video:cut / video:separate-audio /
 *    video:add-subtitle / text:edit）→ 打开对应工具弹窗
 *  - 工具弹窗 confirm → 通过 CanvasManager 写回画布（更新/新建节点、连线、历史记录）
 *  - 空白双击 / 端口拖拽到空白 / 右键 → 上下文菜单（添加节点、对齐、分组等）
 *  - 连线被拒绝 → 内置 toast 提示
 *
 * 设计：不依赖任何宿主 store；位置落点使用 manager 内部节点数做初始偏移。
 */
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { CanvasManager, ToolResultAddNode } from '../core/hbcanvas-manager'
import type { CanvasNodeData, ConversationItem, NodeKind, StoryStageData, StoryStageKey, GenHistoryEntry } from '../core/hbcanvas-types'
import { MULTI_PORT_NODE_ID } from '../core/hbcanvas-operations'
import {
  UNIFIED_CARD_SIZE,
  STORYBOARD_CARD_SIZE,
  STORYBOARD_DETAIL_SIZE,
  ASSET_KIND_META,
  getAssetVariants,
  getAssetActiveVariant,
  isAssetKind
} from '../core/hbcanvas-node-definitions'
import { setNodeToolRunPriorityHandler } from '../core/hbcanvas-node-tools'
import { CANVAS_Z_INDEX, ensureZIndexVars } from '../core/hbcanvas-z-index'
import { resolveMediaUrl } from '../core/hbcanvas-media-utils'
import type { ModelTaskKind } from '../core/hbcanvas-model-api'
import { getAllModelConfigs } from '../core/hbcanvas-model-config'
import { t } from '../core/hbcanvas-i18n'
import { isExtensionEnabled, isExtensionKind } from '../core/hbcanvas-extension-config'
import { splitImageIntoGrid } from '../core/tools/custom_image_split_util'
import { parseDocumentFile } from '../core/tools/custom_text_doc_parse'
import { cutVideo } from '../core/tools/custom_video_cut_util'
import { burnSubtitles } from '../core/tools/custom_video_subtitle_util'
import type { SubtitleEntry, SubtitleStyle } from '../core/tools/custom_video_subtitle_util'
import HbCanvasAttributetoolNodeEdit from './hbcanvas-attributetool-node-edit.vue'
import HbCanvasAttributetoolNodeTitle from './hbcanvas-attributetool-node-title.vue'
import HbCanvasDlgContextMenu, { type ContextMenuItem } from './hbcanvas-dlg-tool-context-menu.vue'
import HbCanvasDlgToolMultiselectMenu from './hbcanvas-dlg-tool-multiselect-menu.vue'
import HbCanvasQuicktoolImageCut from './hbcanvas-quicktool-image-cut.vue'
import HbCanvasQuicktoolImageSplit from './hbcanvas-quicktool-image-split.vue'
import HbCanvasQuicktoolImageMultiangle from './hbcanvas-quicktool-image-multiangle.vue'
import HbCanvasQuicktoolImageLight from './hbcanvas-quicktool-image-light.vue'
import HbCanvasQuicktoolVideoCut from './hbcanvas-quicktool-video-cut.vue'
import HbCanvasQuicktoolVideoSuperResolution from './hbcanvas-quicktool-video-super-resolution.vue'
import HbCanvasQuicktoolVideoSeparate from './hbcanvas-quicktool-video-separate.vue'
import HbCanvasQuicktoolVideoSubtitle from './hbcanvas-quicktool-video-subtitle.vue'
import HbCanvasQuicktoolVideoRemoveSubtitle from './hbcanvas-quicktool-video-remove-subtitle.vue'
import HbCanvasDlgTextEdit from './hbcanvas-dlg-text-edit.vue'
import HbCanvasDlgToolPortMenu, { type PortMenuInfo } from './hbcanvas-dlg-tool-port-menu.vue'
import HbCanvasStoryboardDetailEditor from './hbcanvas-storyboard-detail-editor.vue'
import HbCanvasDlgToolGenHistory from './hbcanvas-dlg-tool-gen-history.vue'
import HbCanvasModel3dViewer from './hbcanvas-model3d-viewer.vue'
import { renderModelCover } from '../core/hbcanvas-model3d'

const props = defineProps<{
  manager: CanvasManager
  /** 右键菜单「添加到对话」回调：输出节点相关信息或列表 */
  onAddToConversation?: (items: ConversationItem[]) => void
  /** 是否在右键菜单展示「添加到对话」（默认关闭） */
  addToConversationInContextMenu?: boolean
  /** 是否在节点快捷菜单 / 多选快捷菜单展示「添加到对话」（默认关闭） */
  addToConversationInQuickMenu?: boolean
}>()

/** 「添加到对话」入口是否可用：需宿主注册回调；右键菜单与快捷菜单各自再按开关控制 */
const addToConversationAvailable = computed(() => typeof props.onAddToConversation === 'function')
const addToConversationInQuickMenu = computed(
  () => !!props.addToConversationInQuickMenu && addToConversationAvailable.value
)

/** 同步「添加到对话」回调与快捷菜单开关到 manager（PanelUI 快捷菜单由 manager 驱动） */
function syncAddToConversation() {
  props.manager.setOnAddToConversation(props.onAddToConversation ?? null)
  props.manager.setAddToConversationInQuickMenu(addToConversationInQuickMenu.value)
}
watch(
  () => [props.onAddToConversation, props.addToConversationInQuickMenu],
  syncAddToConversation,
  { immediate: true }
)

function getManager(): CanvasManager | undefined {
  return props.manager
}

/** 上传回调：透传 manager.model.uploadFile（未配置外部接口时返回 null，组件回退本地 dataURL/objectURL） */
function uploadFile(file: File, kind: NodeKind): Promise<string | null> {
  return props.manager.model.uploadFile(file, kind)
}

/* -------------------- 节点内嵌上传/更换按钮 -------------------- */

/** 弹出文件选择框并返回所选 File（取消/未选返回 null） */
function pickFile(accept: string): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.style.display = 'none'
    document.body.appendChild(input)
    let done = false
    const finish = (file: File | null) => {
      if (done) return
      done = true
      input.remove()
      resolve(file)
    }
    input.addEventListener('change', () => finish(input.files?.[0] || null))
    input.addEventListener('cancel', () => finish(null))
    // 兼容不支持 cancel 事件的浏览器：文件输入失去焦点时兜底（但保留选择能力）
    input.addEventListener('pointercancel', () => finish(null))
    input.click()
  })
}

function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

/** 截取视频首帧作为封面（与编辑弹窗逻辑一致） */
function extractVideoCover(file: File): Promise<{ url: string; cover: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    video.src = url
    video.muted = true
    video.playsInline = true
    video.addEventListener('loadeddata', () => {
      video.currentTime = Math.min(1, (video.duration || 2) / 2)
    })
    video.addEventListener('seeked', () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = video.videoWidth || 480
        canvas.height = video.videoHeight || 300
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const cover = canvas.toDataURL('image/jpeg', 0.8)
        resolve({ url, cover })
      } catch {
        resolve({ url, cover: '' })
      }
    })
    video.addEventListener('error', () => reject(new Error('视频加载失败')))
  })
}

/** 优先走外部上传接口（返回 URL），未配置时回退本地 dataURL/objectURL（视频封面由调用方另行截取） */
async function resolveUploadUrl(file: File, kind: NodeKind): Promise<string> {
  const url = await uploadFile(file, kind)
  if (url) return url
  if (kind === 'video' || kind === 'audio') return URL.createObjectURL(file)
  return readFileAsDataURL(file)
}

/**
 * 节点内嵌"上传/更换"按钮：按节点类型弹文件选择并写入内容。
 *  - text：选择文本文件读取内容写入 props.textContent
 *  - image/video/audio：选择媒体文件，走 uploadFile 回调（未配置回退本地）写入 mediaUrl
 */
async function handleNodeActionTap(id: string, action: 'upload' | 'change') {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node) return
  const size = {
    width: node.width ?? UNIFIED_CARD_SIZE.width,
    height: node.height ?? UNIFIED_CARD_SIZE.height
  }
  const fail = (msg: string) => {
    manager.operations.setNodeGeneratingState(id, 'error', msg, size)
    ElMessage.error(msg)
  }
  try {
    if (node.kind === 'text') {
      const file = await pickFile('.txt,.md,.markdown,.docx')
      if (!file) return
      // 先进入加载态，解析完成回调写回（重建节点自动清除遮罩）；docx 走文档解析
      manager.operations.setNodeGeneratingState(id, 'loading', undefined, size)
      const text = await parseDocumentFile(file)
      manager.updateNode(id, { props: { ...(node.props || {}), textContent: text } })
      ElMessage.success('文本已加载')
      return
    }
    // 3D 模型：选择 glb/gltf，写入 mediaUrl，并离屏渲染一张卡片封面
    if (node.kind === 'model3d') {
      const file = await pickFile('.glb,.gltf')
      if (!file) return
      // 模型文件体积较大，直接用本地 objectURL 交给 GLTFLoader，避免 base64 膨胀
      const modelUrl = URL.createObjectURL(file)
      manager.updateNode(id, { mediaUrl: modelUrl })
      ElMessage.success('模型已加载，正在生成封面…')
      renderModelCover(modelUrl, size.width, size.height)
        .then(cover => {
          if (cover) manager.updateNode(id, { cover })
        })
        .catch(() => {
          /* 封面生成失败不阻塞模型使用 */
        })
      return
    }
    // 角色/场景/道具：上传的图片作为新增变体追加到面板，首张自动设为封面
    if (isAssetKind(node.kind)) {
      const meta = ASSET_KIND_META[node.kind]
      const file = await pickFile('.jpg,.jpeg,.png,.bmp,.gif,.webp,.svg')
      if (!file) return
      manager.operations.setNodeGeneratingState(id, 'loading', undefined, size)
      const resolved = await resolveUploadUrl(file, 'image')
      const list = getAssetVariants(node)
      const variant = {
        id: `variant_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        name: `${meta.unit} ${list.length + 1}`,
        attr: '',
        url: resolved
      }
      const coverId = (node.props?.coverId as string | undefined) || variant.id
      // 首张自动选中（下游节点默认以选中变体作为参考）
      const activeId = (node.props?.activeId as string | undefined) || variant.id
      manager.updateNode(id, {
        props: { ...(node.props || {}), variants: [...list, variant], coverId, activeId }
      })
      ElMessage.success(`已添加${meta.unit}`)
      return
    }
    const acceptMap: Record<string, string> = {
      image: '.jpg,.jpeg,.png,.bmp,.gif,.webp,.svg',
      video: '.mp4,.mov,.webm',
      audio: '.mp3,.wav,.m4a,.aac,.flac'
    }
    const file = await pickFile(acceptMap[node.kind] || '*/*')
    if (!file) return
    // 先进入加载态，上传完成后回调写回内容
    manager.operations.setNodeGeneratingState(id, 'loading', undefined, size)
    const resolved = await resolveUploadUrl(file, node.kind)
    if (node.kind === 'video') {
      const { cover } = await extractVideoCover(file)
      manager.updateNode(id, { mediaUrl: resolved, cover })
      ElMessage.success(resolved.startsWith('data:') || resolved.startsWith('blob:') ? '视频已加载' : '视频已上传')
    } else {
      manager.updateNode(id, { mediaUrl: resolved })
      ElMessage.success(resolved.startsWith('data:') || resolved.startsWith('blob:') ? '已加载' : '已上传')
    }
  } catch (err) {
    fail(`内容加载失败${(err as Error)?.message ? `：${(err as Error).message}` : ''}`)
  }
}

/* -------------------- 3D 模型节点：悬停展开卡片内视口 -------------------- */

/** 悬停多少毫秒后展开 3D 视口（停留久一点，避免路过卡片时误触发） */
const MODEL3D_HOVER_DELAY = 1500
/** 离开卡片后延迟收起（宽限时间，给指针在卡片/视口间移动留出余量） */
const MODEL3D_HIDE_DELAY = 450

const model3dViewerRef = ref<InstanceType<typeof HbCanvasModel3dViewer> | null>(null)
/** 目标卡片屏幕矩形 */
const model3dRect = ref<{ x: number; y: number; width: number; height: number } | null>(null)
/** 当前展开的模型地址 */
const model3dUrl = ref('')
/** 视口是否可见 */
const model3dVisible = ref(false)
/** 当前展开的节点 id */
const model3dNodeId = ref('')

let model3dHoverTimer: number | null = null
let model3dHideTimer: number | null = null
/** 最近一次指针位置（判断是否仍在卡片范围内，避免 hover 回调抖动造成反复开关） */
let model3dLastPointer = { x: Number.NaN, y: Number.NaN }
/** 指针是否停留在 3D 视口内 */
let model3dPointerInside = false
/** 指针是否处于按下状态（按下=拖拽/框选意图，期间不允许展开视口） */
let model3dPointerDown = false
/** 按下时的指针位置（区分「单击」与「拖拽」，拖拽结束不立即重新计时展开） */
let model3dDownPointer = { x: Number.NaN, y: Number.NaN }

function findNodeById(id: string): CanvasNodeData | undefined {
  return getManager()?.getState().nodes.find(n => n.id === id)
}

function clearModel3dTimers(): void {
  if (model3dHoverTimer !== null) {
    clearTimeout(model3dHoverTimer)
    model3dHoverTimer = null
  }
  if (model3dHideTimer !== null) {
    clearTimeout(model3dHideTimer)
    model3dHideTimer = null
  }
}

/** 指针是否仍在目标卡片范围内（留 12px 余量，覆盖圆角/阴影边缘） */
function isPointerInsideCard(id: string, pad = 12): boolean {
  if (!Number.isFinite(model3dLastPointer.x)) return false
  const rect = getManager()?.operations.getCardScreenRect(id)
  if (!rect) return false
  const p = model3dLastPointer
  return (
    p.x >= rect.x - pad &&
    p.x <= rect.x + rect.width + pad &&
    p.y >= rect.y - pad &&
    p.y <= rect.y + rect.height + pad
  )
}

/** 当前是否应保持视口展开（指针在视口内或卡片范围内） */
function shouldKeepModel3dOpen(): boolean {
  if (!model3dVisible.value || !model3dNodeId.value) return false
  if (model3dPointerInside) return true
  return isPointerInsideCard(model3dNodeId.value)
}

/** 安排收起：到时再校验一次指针位置，仍在卡片内则不收 */
function scheduleModel3dHide(): void {
  if (model3dHideTimer !== null) return
  model3dHideTimer = window.setTimeout(() => {
    model3dHideTimer = null
    if (shouldKeepModel3dOpen()) return
    hideModel3d()
  }, MODEL3D_HIDE_DELAY)
}

/** 悬停节点变化：3D 模型节点停留一段时间后展开视口 */
function handleNodeHoverChange(id: string | null): void {
  if (model3dVisible.value) {
    // 已展开：指针仍在卡片/视口内则撤销收起，否则安排收起
    if (shouldKeepModel3dOpen()) {
      if (model3dHideTimer !== null) {
        clearTimeout(model3dHideTimer)
        model3dHideTimer = null
      }
      return
    }
    scheduleModel3dHide()
    return
  }
  // 未展开：只负责悬停计时打开
  if (model3dHoverTimer !== null) {
    clearTimeout(model3dHoverTimer)
    model3dHoverTimer = null
  }
  if (!id) return
  // 指针处于按下状态（拖动节点 / 框选 / 平移）时不展开：拖拽过程中弹出视口会被误认为「切到 3D 操作」
  if (model3dPointerDown) return
  const node = findNodeById(id)
  if (!node || node.kind !== 'model3d' || !node.mediaUrl) return
  model3dHoverTimer = window.setTimeout(() => {
    model3dHoverTimer = null
    openModel3d(id)
  }, MODEL3D_HOVER_DELAY)
}

/** 展开指定节点的 3D 视口 */
function openModel3d(id: string): void {
  const manager = getManager()
  const node = findNodeById(id)
  if (!manager || !node?.mediaUrl) return
  const rect = manager.operations.getCardScreenRect(id)
  // 卡片过小时不展开（模型细节看不清，且会频繁重建上下文）
  if (!rect || rect.width < 120 || rect.height < 90) return
  // 悬停计时结束时指针已离开卡片（快速划过等），不展开
  if (!isPointerInsideCard(id, 16)) return
  // 计时期间开始了按下拖拽（拖动节点/框选/平移），不展开
  if (model3dPointerDown) return
  if (model3dHideTimer !== null) {
    clearTimeout(model3dHideTimer)
    model3dHideTimer = null
  }
  model3dNodeId.value = id
  model3dUrl.value = node.mediaUrl
  model3dRect.value = rect
  model3dVisible.value = true
}

/** 收起视口：先截帧写回封面（淡出期间卡片已是新视角），再淡出 */
function hideModel3d(): void {
  clearModel3dTimers()
  if (!model3dVisible.value) return
  const id = model3dNodeId.value
  const cover = model3dViewerRef.value?.capture() ?? ''
  model3dPointerInside = false
  // 先写封面，让卡片在淡出过程中就是最新视角，避免淡出结束瞬间「跳一下」
  if (id && cover) {
    const manager = getManager()
    const node = findNodeById(id)
    // 封面写回不进入撤销栈（纯展示态）
    if (manager && node && node.cover !== cover) manager.updateNode(id, { cover }, { record: false })
  }
  model3dVisible.value = false
  // 淡出结束后再清理矩形/节点，避免打断过渡动画
  window.setTimeout(() => {
    if (model3dVisible.value) return
    model3dRect.value = null
    model3dNodeId.value = ''
  }, 280)
}

/** 视口内指针进入：刷新指针位置并取消收起 */
function handleModel3dPointerEnter(e: PointerEvent): void {
  model3dPointerInside = true
  model3dLastPointer = { x: e.clientX, y: e.clientY }
  if (model3dHideTimer !== null) {
    clearTimeout(model3dHideTimer)
    model3dHideTimer = null
  }
}

/** 视口内指针离开：用离开坐标刷新指针位置，再按宽限时间收起 */
function handleModel3dPointerLeave(e: PointerEvent): void {
  model3dPointerInside = false
  model3dLastPointer = { x: e.clientX, y: e.clientY }
  if (!model3dVisible.value) return
  scheduleModel3dHide()
}

/** 事件目标是否落在 3D 视口内（视口内的按下属于模型操作，不是画布拖拽） */
function isInsideModel3dViewport(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('.mc-model3d-viewport')
}

/** 画布上按下：标记按下状态并撤销待展开计时，避免拖动节点过程中弹出 3D 视口 */
function handleModel3dWindowPointerDown(e: PointerEvent): void {
  model3dPointerDown = true
  model3dDownPointer = { x: e.clientX, y: e.clientY }
  if (isInsideModel3dViewport(e.target)) return
  if (model3dHoverTimer !== null) {
    clearTimeout(model3dHoverTimer)
    model3dHoverTimer = null
  }
}

/** 画布上松开：清除按下状态；单击落在 3D 卡片上则重新起计时，保持「停留展开」的一致性 */
function handleModel3dWindowPointerUp(e: PointerEvent): void {
  model3dPointerDown = false
  const dx = e.clientX - model3dDownPointer.x
  const dy = e.clientY - model3dDownPointer.y
  // 拖拽（移动节点/框选/平移）结束不重新计时：刚拖完就弹出视口会再次抢走拖拽操作
  const dragged = Number.isFinite(dx) && dx * dx + dy * dy > 16
  model3dDownPointer = { x: Number.NaN, y: Number.NaN }
  if (isInsideModel3dViewport(e.target)) return
  if (model3dVisible.value) {
    // 按住期间指针已离开卡片：按宽限时间收起
    if (!shouldKeepModel3dOpen()) scheduleModel3dHide()
    return
  }
  if (dragged || model3dHoverTimer !== null) return
  const id = getManager()?.nodeAtClient(e.clientX, e.clientY) ?? null
  if (!id) return
  const node = findNodeById(id)
  if (!node || node.kind !== 'model3d' || !node.mediaUrl) return
  model3dLastPointer = { x: e.clientX, y: e.clientY }
  model3dHoverTimer = window.setTimeout(() => {
    model3dHoverTimer = null
    openModel3d(id)
  }, MODEL3D_HOVER_DELAY)
}

/** 视口变化/节点移动时刷新视口矩形；节点被删除则收起 */
function refreshModel3dRect(): void {
  if (!model3dVisible.value || !model3dNodeId.value) return
  const manager = getManager()
  const node = findNodeById(model3dNodeId.value)
  const rect = manager?.operations.getCardScreenRect(model3dNodeId.value) ?? null
  if (!manager || !node || !rect) {
    hideModel3d()
    return
  }
  model3dRect.value = rect
}


/* -------------------- 弹窗状态 -------------------- */

const nodeEditVisible = ref(false)
const editingNode = ref<CanvasNodeData | null>(null)
/** 超级故事板详情（B 模式）展开时暂存的 A 模式原尺寸，收起时恢复 */
const sbDetailOriginSize = ref<{ width: number; height: number } | null>(null)
/** 超级故事板详情内容区 HTML 覆盖编辑器：目标节点（详情模式）与其内容区屏幕矩形 */
const sbDetailNode = ref<CanvasNodeData | null>(null)
const sbDetailRect = ref<{ x: number; y: number; width: number; height: number } | null>(null)
/** 详情编辑器跟随画布缩放的比例（面板按世界尺寸布局 + scale） */
const sbDetailZoom = ref(1)
/** 拖拽其他节点期间遮罩故事板详情内容层（HTML 覆盖层恒在画布之上，拖拽时收起让被拖节点可见） */
const sbDragMask = ref(false)

/* -------------------- 生成历史平铺面板状态 -------------------- */
/** 展开面板对应节点 id（null 表示未展开） */
const genHistoryNodeId = ref<string | null>(null)
/** 面板定位用：节点卡片屏幕矩形 */
const genHistoryRect = ref<{ x: number; y: number; width: number; height: number } | null>(null)
/** 面板跟随画布缩放的比例 */
const genHistoryZoom = ref(1)
/** 当前节点类型（决定缩略图内容形态） */
const genHistoryKind = ref<'text' | 'image' | 'audio' | 'video'>('image')
/** 当前历史条目列表与"当前结果"对应条目 id */
const genHistoryEntries = ref<GenHistoryEntry[]>([])
const genHistoryCurrentId = ref<string | null>(null)
const cropDialogVisible = ref(false)
const cropNode = ref<CanvasNodeData | null>(null)
/** 资产节点裁剪：记录被裁剪的视图 id（裁剪结果写回该视图，而不是新建节点） */
const cropAssetVariantId = ref<string | null>(null)
const splitDialogVisible = ref(false)
const splitNode = ref<CanvasNodeData | null>(null)
const multiangleDialogVisible = ref(false)
const multiangleNode = ref<CanvasNodeData | null>(null)
const lightDialogVisible = ref(false)
const lightNode = ref<CanvasNodeData | null>(null)
const videoCutDialogVisible = ref(false)
const videoCutNode = ref<CanvasNodeData | null>(null)
const videoSuperresDialogVisible = ref(false)
const videoSuperresNode = ref<CanvasNodeData | null>(null)
const videoRemoveSubtitleDialogVisible = ref(false)
const videoRemoveSubtitleNode = ref<CanvasNodeData | null>(null)
const videoSeparateDialogVisible = ref(false)
const videoSeparateNode = ref<CanvasNodeData | null>(null)
const videoSubtitleDialogVisible = ref(false)
const videoSubtitleNode = ref<CanvasNodeData | null>(null)
const textEditVisible = ref(false)
const textEditNode = ref<CanvasNodeData | null>(null)

/** 是否有任一节点级弹窗（属性/快捷工具）打开——此时端口浮动菜单必须隐藏，避免遮挡 */
const hasNodeDialog = computed(
  () =>
    nodeEditVisible.value ||
    cropDialogVisible.value ||
    splitDialogVisible.value ||
    multiangleDialogVisible.value ||
    lightDialogVisible.value ||
    videoCutDialogVisible.value ||
    videoSuperresDialogVisible.value ||
    videoRemoveSubtitleDialogVisible.value ||
    videoSeparateDialogVisible.value ||
    videoSubtitleDialogVisible.value ||
    textEditVisible.value
)

// 任一节点级弹窗打开时，立即关闭端口浮动菜单（响应式同步，避免在弹窗打开瞬间菜单仍可见）
// 同时清空 latestPortInfo，避免后续 applyPortMenu 因残留状态重新打开菜单
watch(hasNodeDialog, v => {
  if (v) {
    latestPortInfo = null
    portMenuInfo.value = null
  }
})

/** 标题就地编辑状态 */
interface TitleEditorState {
  visible: boolean
  nodeId: string
  name: string
  rect: { x: number; y: number; width: number; height: number }
}
const titleEditor = ref<TitleEditorState>({
  visible: false,
  nodeId: '',
  name: '',
  rect: { x: 0, y: 0, width: 0, height: 0 }
})

/* -------------------- 上下文菜单状态 -------------------- */
const contextMenuVisible = ref(false)
const contextMenuX = ref(0)
const contextMenuY = ref(0)
const contextMenuItems = ref<ContextMenuItem[]>([])
/** 菜单内创建节点时使用的位置（世界坐标） */
const contextMenuWorldPos = ref<{ x: number; y: number } | null>(null)
/** 当前右键命中的节点 id */
const contextMenuNodeId = ref<string | null>(null)
/** 端口拖拽到空白处弹出菜单时为 true，菜单选择/取消后置 false */
const pendingPortDrag = ref(false)
/** 记录鼠标位置，供双击菜单定位使用 */
const lastMouseX = ref(0)
const lastMouseY = ref(0)

/* -------------------- 多选节点快捷菜单状态 -------------------- */
const multiSelMenuVisible = ref(false)
const multiSelMenuX = ref(0)
const multiSelMenuY = ref(0)
const multiSelGroupDisabled = ref(false)
const multiSelAlignDisabled = ref(false)
/** 画布上是否正在按下/拖拽（多选快捷菜单在主动交互期间隐藏，避免遮挡框选/拖动） */
const canvasInteracting = ref(false)
/** 选中集变化订阅（注销函数） */
let unsubscribeMultiSel: (() => void) | null = null
let unsubscribeSbDetail: (() => void) | null = null
let unsubscribeGenHistory: (() => void) | null = null

/* -------------------- 端子弧形快捷菜单状态 -------------------- */
/** 当前鼠标命中的端子锚点信息（非空时显示弧形快捷菜单）；含源节点 id 与端子侧 */
const portMenuInfo = ref<PortMenuInfo | null>(null)
/** 最近一次端子 hover 上报（供"离开端口命中区但仍在菜单区域内时保持菜单"判断） */
let latestPortInfo: PortMenuInfo | null = null
/** 菜单半径 + 按钮半径：鼠标在此包围盒内（偏离端口锚点）仍保持菜单不消失 */
const PORT_MENU_HALF_EXTENT = 120

/** 判断鼠标屏幕坐标是否位于菜单的保持区域（朝端子开口侧的方向） */
function isPointerInMenuZone(info: PortMenuInfo, cx: number, cy: number): boolean {
  const ext = PORT_MENU_HALF_EXTENT
  if (info.side === 'right') {
    return cx >= info.clientX && cx <= info.clientX + ext &&
      cy >= info.clientY - ext && cy <= info.clientY + ext
  }
  return cx >= info.clientX - ext && cx <= info.clientX &&
    cy >= info.clientY - ext && cy <= info.clientY + ext
}

/** 弧形菜单是否应被抑制（预览 / 多选 / 拖线中 / 节点属性面板打开时） */
function isPortMenuSuppressed(): boolean {
  return (
    props.manager.previewMode ||
    props.manager.getActiveNodeIds().length > 1 ||
    props.manager.isPortDragging() ||
    hasNodeDialog.value
  )
}

/** 依据最新端口 hover + 鼠标位置，统一决定菜单显隐 */
function applyPortMenu() {
  if (isPortMenuSuppressed()) {
    portMenuInfo.value = null
    return
  }
  if (latestPortInfo) {
    portMenuInfo.value = { ...latestPortInfo }
    return
  }
  // 端口已离开：若鼠标仍在菜单保持区域内，则保持菜单，否则关闭
  const cur = portMenuInfo.value
  if (cur && isPointerInMenuZone(cur, lastMouseX.value, lastMouseY.value)) {
    return
  }
  portMenuInfo.value = null
}

/** 关闭弧形菜单（同时清空最近 hover，避免再次移动鼠标时被残留状态重新打开） */
function closePortMenu() {
  portMenuInfo.value = null
  latestPortInfo = null
}

/* -------------------- 工具处理器注册 -------------------- */

/** 暂无模型/工具能力、先接入入口占位的快捷工具（点击提示"开发中"，后续逐步实现） */
const TOOL_DEVELOPING: Record<string, string> = {
  'image:panorama': '全景'
}

/** 占位工具点击提示（后续逐个实现真实功能） */
function showToolDeveloping(toolId: string) {
  ElMessage.info(`「${TOOL_DEVELOPING[toolId] || toolId}」功能开发中，敬请期待`)
}

onMounted(() => {
  // 注入浮层层级 CSS 变量（--mc-z-*，见 hbcanvas-z-index.ts），供各浮层组件样式引用
  ensureZIndexVars()
  // 悬停节点变化：3D 模型节点停留一段时间后在卡片内展开 3D 视口
  props.manager.setOnNodeHoverChange(handleNodeHoverChange)
  // 库内高优先级处理器：处理有弹窗/内置能力的工具（返回 true 停止链），
  // 未识别的工具返回 false 下放给宿主处理器（如 demo 的外部任务通道）。
  setNodeToolRunPriorityHandler((toolId, nodeId) => {
    if (toolId === 'image:cut') openCropDialog(nodeId)
    else if (toolId === 'image:split') openSplitDialog(nodeId)
    else if (toolId === 'image:multiangle') openMultiangleDialog(nodeId)
    else if (toolId === 'image:lighting') openLightDialog(nodeId)
    else if (toolId === 'video:cut') openVideoCutDialog(nodeId)
    else if (toolId === 'video:super-resolution') openVideoSuperresDialog(nodeId)
    else if (toolId === 'video:remove-subtitle') openVideoRemoveSubtitleDialog(nodeId)
    else if (toolId === 'video:separate-audio') openVideoSeparateDialog(nodeId)
    else if (toolId === 'video:add-subtitle') openVideoSubtitleDialog(nodeId)
    else if (toolId === 'text:edit') openTextEditDialog(nodeId)
    else if (toolId === 'text:summarize') handleTextSummarize(nodeId)
    else if (TOOL_DEVELOPING[toolId]) {
      showToolDeveloping(toolId)
    } else {
      return false
    }
    return true
  })
  window.addEventListener('mousemove', handleWindowMouseMove)
  // 端子 hover 联动：非空显示弧形快捷菜单；离开命中区时按"菜单保持区域"决定是否保留
  // 任一节点级弹窗（属性/快捷工具）打开时，直接丢弃 hover 事件，菜单不会再次出现
  props.manager.setOnHoveredPortChange(info => {
    if (hasNodeDialog.value) {
      latestPortInfo = null
      portMenuInfo.value = null
      return
    }
    latestPortInfo = info ? { ...info } : null
    applyPortMenu()
  })
  // 鼠标完全离开页面窗口：关闭弧形菜单
  window.addEventListener('pointerleave', closePortMenu)
  // 缩放/平移导致视口变化：收起弧形菜单并重定位多选快捷菜单，避免位置错位
  props.manager.setOnViewportChange(() => {
    closePortMenu()
    refreshMultiSelMenu()
    refreshStoryboardDetailEditor()
    refreshGenHistoryPanel()
    refreshModel3dRect()
  })
  // 跟随选中集变化刷新多选快捷菜单
  unsubscribeMultiSel = props.manager.onChange(() => refreshMultiSelMenu())
  // 详情内容区编辑器：随节点状态/切换/缩放实时刷新定位
  unsubscribeSbDetail = props.manager.onChange(() => refreshStoryboardDetailEditor())
  // 生成历史平铺面板：点击扇面展开，失去焦点（取消选中/切换节点）自动收缩
  props.manager.setOnGenHistoryOpen(handleGenHistoryOpen)
  unsubscribeGenHistory = props.manager.onChange(() => refreshGenHistoryPanel())
  // 节点拖拽中：多选快捷菜单实时跟随节点移动（与节点属性面板/端子菜单同逻辑）
  props.manager.setOnDragUiRefresh(() => {
    handleMultiSelDragFollow()
    refreshStoryboardDetailEditor()
    refreshGenHistoryPanel()
    refreshModel3dRect()
  })
  // 拖拽其他节点时立即收回故事板详情（含尺寸/模式，不等 tap）：拖拽不触发 tap 切换，
  // 详情 HTML 覆盖层恒在画布之上，会盖住被拖节点；收回为缩略卡后是普通节点，层级天然正确
  props.manager.setOnNodeDragStateChange((dragging, id) => {
    if (dragging && sbDetailNode.value && id !== sbDetailNode.value.id) {
      collapseStoryboardDetail(sbDetailNode.value)
      sbDragMask.value = true
    } else {
      sbDragMask.value = false
    }
    // 拖拽非当前展开节点时收起生成历史面板
    if (dragging && genHistoryNodeId.value && id !== genHistoryNodeId.value) {
      closeGenHistoryPanel()
    }
    refreshStoryboardDetailEditor()
  })
  // 画布上按下时隐藏多选快捷菜单（期间在框选/拖拽），松开后恢复
  window.addEventListener('pointerdown', handleCanvasPointerDown)
  window.addEventListener('pointerup', handleCanvasPointerUp)
  // 3D 模型视口：跟踪按下状态，拖拽节点/框选期间不弹出视口（捕获阶段，先于画布处理）
  window.addEventListener('pointerdown', handleModel3dWindowPointerDown, true)
  window.addEventListener('pointerup', handleModel3dWindowPointerUp, true)
  window.addEventListener('pointercancel', handleModel3dWindowPointerUp, true)
  // 视口尺寸变化：重新计算各 HTML 浮层的位置（历史面板会超出可视区时自动翻转/夹取）
  window.addEventListener('resize', handleWindowResize)
  // Esc 关闭历史面板：捕获阶段监听，先于画布快捷键（避免同时清空选中）
  window.addEventListener('keydown', handleGlobalKeydown, true)
  // 点击面板外部关闭历史面板
  window.addEventListener('pointerdown', handleGenHistoryOutsidePointerDown, true)
})

onUnmounted(() => {
  setNodeToolRunPriorityHandler(null)
  window.removeEventListener('mousemove', handleWindowMouseMove)
  window.removeEventListener('pointerleave', closePortMenu)
  props.manager.setOnHoveredPortChange(null)
  props.manager.setOnNodeHoverChange(null)
  clearModel3dTimers()
  props.manager.setOnViewportChange(null)
  props.manager.setOnDragUiRefresh(null)
  props.manager.setOnNodeDragStateChange(null)
  props.manager.setOnGenHistoryOpen(null)
  props.manager.setOnAddToConversation(null)
  props.manager.setAddToConversationInQuickMenu(false)
  unsubscribeMultiSel?.()
  unsubscribeSbDetail?.()
  unsubscribeGenHistory?.()
  window.removeEventListener('pointerdown', handleCanvasPointerDown)
  window.removeEventListener('pointerup', handleCanvasPointerUp)
  window.removeEventListener('pointerdown', handleModel3dWindowPointerDown, true)
  window.removeEventListener('pointerup', handleModel3dWindowPointerUp, true)
  window.removeEventListener('pointercancel', handleModel3dWindowPointerUp, true)
  window.removeEventListener('resize', handleWindowResize)
  window.removeEventListener('keydown', handleGlobalKeydown, true)
  window.removeEventListener('pointerdown', handleGenHistoryOutsidePointerDown, true)
})

function handleCanvasPointerDown(e: PointerEvent) {
  // 仅 leafer view 内容层内的按下视为"画布交互"（框选/节点拖拽）；
  // 浮层（如多选快捷菜单）与 view 是兄弟节点，点击菜单不应触发收起。
  if (!props.manager.isCanvasViewTarget(e.target)) return
  // 按下命中节点：拖动节点时菜单保持显示并实时跟随，不隐藏
  if (props.manager.nodeAtClient(e.clientX, e.clientY)) return
  // 空白处按下（框选/平移等）：隐藏菜单，避免遮挡选择或位置漂移
  canvasInteracting.value = true
  multiSelMenuVisible.value = false
}
function handleCanvasPointerUp() {
  if (!canvasInteracting.value) return
  canvasInteracting.value = false
  refreshMultiSelMenu()
}

/** 节点拖拽中：用 Leafer 实时坐标刷新多选菜单锚点（state 拖拽中不更新） */
function handleMultiSelDragFollow() {
  const manager = getManager()
  if (!manager || !multiSelMenuVisible.value) return
  const anchor = manager.getMultiSelAnchor()
  if (!anchor) return
  multiSelMenuX.value = anchor.x
  multiSelMenuY.value = anchor.y
}

function handleWindowMouseMove(e: MouseEvent) {
  lastMouseX.value = e.clientX
  lastMouseY.value = e.clientY
  // 端口离开后仍可依据最新鼠标位置持续评估菜单是否保持
  applyPortMenu()
}

/* -------------------- 对外交互入口（HbCanvasCoreView 调用） -------------------- */

/** 双击节点：文本节点走富文本弹窗，其余走内容编辑弹窗 */
function openNodeEdit(id: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node) return
  manager.setActiveNodeId(id)
  if (node.kind === 'text') {
    openTextEditDialog(id)
    return
  }
  editingNode.value = node
  nodeEditVisible.value = true
  // 打开节点属性面板时立即关闭端口浮动菜单，避免端子菜单盖在属性菜单之上
  closePortMenu()
}

/** 双击标题：就地重命名 */
function openTitleEditor(id: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node) return
  const rect = manager.operations.getTitleScreenRect(id)
  if (!rect) return
  titleEditor.value = { visible: true, nodeId: id, name: node.name || '', rect }
}

/** 点超级故事板环节行/内容底盘：不再弹出旧的就地编辑弹窗，仅选中节点（内容层随唯一选中挂载展开） */
function focusStoryboardNode(id: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node) return
  // 已归入分组的节点：选中其所属分组
  manager.setActiveNodeId(node.groupId ?? id)
  closePortMenu()
}

/** 点「详情/总览」按钮（或总览环节行）：在 A（摘要）与 B（详情）两种模式间切换（节点即面板，原地放大/缩小） */
function openStoryboardDetail(id: string, stageKey?: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node) return
  manager.setActiveNodeId(id)
  const isDetail = (node.props?.storyboardView ?? 'summary') === 'detail'
  // 详情(B) 点击「总览」→ 切回摘要(A) 并恢复原尺寸
  if (isDetail) {
    collapseStoryboardDetail(node)
  } else {
    // 摘要(A) 点击「详情」→ 暂存原尺寸、放大到详情尺寸并切到详情(B)；可指定落点环节
    sbDetailOriginSize.value = { width: node.width, height: node.height }
    manager.updateNode(id, {
      width: STORYBOARD_DETAIL_SIZE.width,
      height: STORYBOARD_DETAIL_SIZE.height,
      props: { ...(node.props ?? {}), storyboardView: 'detail', activeStage: stageKey ?? node.props?.activeStage ?? 'script' }
    }, { record: true })
  }
  closePortMenu()
}

/** 详情(B) 收回摘要(A)：恢复原尺寸并切回 storyboardView=summary（不改变当前选中集） */
function collapseStoryboardDetail(node: CanvasNodeData): void {
  const manager = getManager()
  if (!manager) return
  const origin = sbDetailOriginSize.value ?? STORYBOARD_CARD_SIZE
  sbDetailOriginSize.value = null
  manager.updateNode(node.id, {
    width: origin.width,
    height: origin.height,
    props: { ...(node.props ?? {}), storyboardView: 'summary' }
  }, { record: true })
}

/** 详情（B 模式）切换环节 tab：更新节点 activeStage 并重建节点 */
function switchStoryboardTab(id: string, stageKey: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node) return
  if ((node.props?.storyboardView ?? 'summary') !== 'detail') return
  manager.updateNode(id, {
    props: { ...(node.props ?? {}), activeStage: stageKey }
  }, { record: true })
}

/**
 * 刷新详情（B 模式）HTML 覆盖层定位：
 * 内容区本地矩形 x=12, y=94(=tab 栏底), 右/下各留 12px。
 * 内容层仅在故事板被「唯一选中」（编辑态）时挂载：缩略卡/未选中时是普通 Leafer 节点，
 * 层级天然正确（可被其他节点遮挡），不渲染任何 HTML 覆盖层。
 */
function refreshStoryboardDetailEditor(): void {
  const manager = getManager()
  if (!manager) {
    sbDetailNode.value = null
    sbDetailRect.value = null
    return
  }
  const zoom = manager.getViewport().scale
  const nodes = manager.getState().nodes
  const activeIds = manager.getActiveNodeIds()
  // 唯一选中该节点且不在拖拽遮罩期，才进入编辑态（多选/未选中/拖拽其他节点都收起内容层）
  const isEditing = (id: string) => activeIds.length === 1 && activeIds[0] === id && !sbDragMask.value
  let detailNode = nodes.find(n => (n.props?.storyboardView ?? 'summary') === 'detail')

  // 详情互斥：详情展开时未唯一选中该节点（点空白取消选中/选中其他节点/多选），自动收回为缩略卡
  if (detailNode) {
    if (!(activeIds.length === 1 && activeIds[0] === detailNode.id)) {
      collapseStoryboardDetail(detailNode)
      detailNode = undefined
    }
  }

  // 详情（B 模式）覆盖层：唯一选中（编辑态）时挂载
  const cardRect = detailNode && isEditing(detailNode.id) ? manager.operations.getCardScreenRect(detailNode.id) : null
  if (detailNode && cardRect) {
    const sw = detailNode.width || STORYBOARD_DETAIL_SIZE.width
    const sh = detailNode.height || STORYBOARD_DETAIL_SIZE.height
    const sx = cardRect.width / sw
    const sy = cardRect.height / sh
    sbDetailNode.value = detailNode
    sbDetailZoom.value = zoom
    sbDetailRect.value = {
      x: cardRect.x + 12 * sx,
      y: cardRect.y + 94 * sy,
      width: cardRect.width - 24 * sx,
      height: cardRect.height - (94 + 12) * sy
    }
  } else {
    sbDetailNode.value = null
    sbDetailRect.value = null
  }

  // 覆盖层打开期间屏蔽端子/剪刀穿透检测（HTML 层之下画布仍会收到 pointermove，防止透过覆盖层误弹端子菜单）
  updateOverlayMask()
}

/* -------------------- 生成历史平铺面板 -------------------- */

/** 任一 HTML 覆盖层（故事板详情 / 生成历史面板）打开时，统一屏蔽覆盖层之下的端子/剪刀穿透检测 */
function updateOverlayMask(): void {
  const manager = getManager()
  if (!manager) return
  manager.setStoryboardOverlayActive(!!sbDetailRect.value || !!genHistoryRect.value)
}

/** 收起生成历史面板（restoreFocus=true 时把焦点交还画布，便于继续键盘操作） */
function closeGenHistoryPanel(restoreFocus = false): void {
  const hadPanel = !!genHistoryRect.value
  genHistoryNodeId.value = null
  genHistoryRect.value = null
  genHistoryEntries.value = []
  genHistoryCurrentId.value = null
  // 恢复被压制的节点输入面板/快捷菜单
  getManager()?.setNodePanelsSuppressed(false)
  updateOverlayMask()
  if (restoreFocus && hadPanel) focusCanvasView()
}

/** 把键盘焦点交还画布容器（关闭浮层后继续 Esc/空格/快捷键操作） */
function focusCanvasView(): void {
  const leafer = getManager()?.operations.getLeafer()
  const view = (leafer as unknown as { view?: HTMLElement } | null)?.view
  if (!view || typeof view.focus !== 'function') return
  try {
    if (!view.hasAttribute('tabindex')) view.setAttribute('tabindex', '-1')
    view.focus({ preventScroll: true })
  } catch {
    /* 个别环境 focus 不可用，忽略 */
  }
}

/** 视口尺寸变化：刷新各浮层定位（历史面板需按新可用空间重新翻转/夹取） */
function handleWindowResize(): void {
  refreshGenHistoryPanel()
  refreshStoryboardDetailEditor()
  refreshMultiSelMenu()
}

/** 全局键盘（捕获阶段）：Esc 优先关闭历史面板，避免画布同时清空选中 */
function handleGlobalKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || !genHistoryRect.value) return
  e.preventDefault()
  e.stopPropagation()
  closeGenHistoryPanel(true)
}

/**
 * 点击历史面板外部关闭面板。
 *  - 点在面板内部：保持打开（面板自身交互）
 *  - 点在当前节点卡片上：保持打开（拖动节点时面板跟随；再点历史角标由 toggle 关闭）
 *  - 其余（空白/其他节点/工具栏）：关闭
 */
function handleGenHistoryOutsidePointerDown(e: PointerEvent): void {
  if (!genHistoryRect.value) return
  const target = e.target as HTMLElement | null
  if (target?.closest?.('.gh-panel')) return
  if (!getManager()?.isCanvasViewTarget(target)) {
    // 画布外的浮层控件（工具栏等）点击也视为离开
    closeGenHistoryPanel()
    return
  }
  const r = genHistoryRect.value
  const insideNode =
    e.clientX >= r.x && e.clientX <= r.x + r.width && e.clientY >= r.y && e.clientY <= r.y + r.height
  if (insideNode) return
  closeGenHistoryPanel()
}

/**
 * 刷新生成历史面板定位与内容。
 * 失去焦点（取消选中 / 选中其他节点 / 多选 / 节点被删 / 预览模式）时自动收起。
 */
function refreshGenHistoryPanel(): void {
  const manager = getManager()
  if (!manager || manager.previewMode || !genHistoryNodeId.value) {
    if (genHistoryRect.value) closeGenHistoryPanel()
    return
  }
  const id = genHistoryNodeId.value
  const node = manager.getState().nodes.find(n => n.id === id)
  const activeIds = manager.getActiveNodeIds()
  // 唯一选中该节点才保持展开，否则自动收缩
  if (!node || !(activeIds.length === 1 && activeIds[0] === id)) {
    closeGenHistoryPanel()
    return
  }
  const entries = manager.getNodeGenHistory(id)
  genHistoryEntries.value = entries
  genHistoryKind.value =
    node.kind === 'text' || node.kind === 'audio' || node.kind === 'video' ? node.kind : 'image'
  genHistoryZoom.value = manager.getViewport().scale
  // 当前结果对应条目：媒体节点比对 mediaUrl，文本节点比对 textContent
  const curUrl = node.mediaUrl
  const curText = (node.props?.textContent as string | undefined) ?? ''
  genHistoryCurrentId.value =
    entries.find(e => (e.url ? e.url === curUrl : e.text !== undefined && e.text === curText))?.id ?? null
  // 节点重建（operations.updateNode = removeNode + renderNode）期间 nodeMap 中瞬时无该节点，
  // getCardScreenRect 此时返回 null。若把 rect 置空，面板 v-if 翻转会被卸载重挂——
  // 而用户可能正处于"按下未抬起"状态，浏览器不会对**新** DOM 派发事件，表现为"点了没反应"。
  // 因此这里保留上一次的 rect，等重建完成后的下一次刷新自然更新定位。
  const nextRect = manager.operations.getCardScreenRect(id)
  if (nextRect) {
    // 节点被平移到视口外：面板已无可跟随的锚点，直接收起（文档要求）
    const offscreen =
      nextRect.x + nextRect.width < 0 ||
      nextRect.x > window.innerWidth ||
      nextRect.y + nextRect.height < 0 ||
      nextRect.y > window.innerHeight
    if (offscreen) {
      closeGenHistoryPanel()
      return
    }
    genHistoryRect.value = nextRect
  }
  updateOverlayMask()
}

/** 点击节点卡片右上角扇面：选中节点并展开平铺面板（再次点击同一节点则收起） */
function handleGenHistoryOpen(id: string): void {
  const manager = getManager()
  if (!manager) return
  // 同一节点重复点击：toggle 关闭（文档要求「再次点击历史记录可关闭」）
  if (genHistoryNodeId.value === id) {
    closeGenHistoryPanel(true)
    return
  }
  manager.setActiveNodes([id])
  genHistoryNodeId.value = id
  // 先按正常流程选中，再压制节点输入面板/快捷菜单，避免与版本列表互相遮挡
  manager.setNodePanelsSuppressed(true)
  refreshGenHistoryPanel()
}

/** 应用某历史版本为当前结果 */
function handleGenHistoryApply(entryId: string): void {
  const manager = getManager()
  // 诊断日志：点击是否真的到达处理函数、面板绑定的节点是谁（排查「点了没反应」）
  console.info('[genHistory] apply 点击', { entryId, nodeId: genHistoryNodeId.value, hasManager: !!manager })
  if (!manager) return
  if (!genHistoryNodeId.value) {
    // 面板可见却没有绑定节点：属于状态错乱，必须明确告知，不能静默 return
    console.error('[genHistory] 面板未绑定节点，忽略本次应用')
    ElMessage.warning('历史面板已失效，请关闭后重新打开')
    return
  }
  let applied = false
  try {
    applied = manager.applyGenHistory(genHistoryNodeId.value, entryId)
  } catch (err) {
    // 切换过程中抛异常（渲染/历史记录等环节）时不能静默吞掉，
    // 否则用户只会看到「点了没反应」
    console.error('[genHistory] applyGenHistory 抛异常', err)
    ElMessage.error('切换失败：' + ((err as Error)?.message ?? String(err)))
    return
  }
  console.info('[genHistory] applied =', applied)
  // 所选版本与当前内容一致（地址+封面/文本相同）时明确告知，
  // 避免「点击应用为当前后节点看似毫无反应」的困惑
  if (!applied) ElMessage.info('所选版本与当前内容相同，无需切换')
  else ElMessage.success('已切换为该版本')
  refreshGenHistoryPanel()
}

/** 删除某历史版本 */
function handleGenHistoryRemove(entryId: string): void {
  const manager = getManager()
  if (!manager || !genHistoryNodeId.value) return
  manager.removeGenHistoryEntry(genHistoryNodeId.value, entryId)
  refreshGenHistoryPanel()
}

/** 清空当前节点全部历史并收起面板 */
function handleGenHistoryClear(): void {
  const manager = getManager()
  if (!manager || !genHistoryNodeId.value) return
  manager.clearGenHistory(genHistoryNodeId.value)
  closeGenHistoryPanel()
}

/** 详情内容区编辑器自动保存：草稿变更写回节点 storyboard.stages（仅内存，不逐次记历史，画布序列化统一持久化） */
function handleStoryboardDetailSave(stageKey: StoryStageKey, stage: StoryStageData): void {
  const manager = getManager()
  if (!manager || !sbDetailNode.value) return
  const node = sbDetailNode.value
  const sb = (node.props?.storyboard as { stages?: Record<StoryStageKey, StoryStageData> } | undefined) ?? {}
  manager.updateNode(node.id, {
    props: {
      ...(node.props ?? {}),
      storyboard: {
        ...sb,
        stages: { ...(sb.stages ?? {}), [stageKey]: stage }
      }
    }
  }, { record: false })
}

/** 故事板详情媒体生成/上传完成：将结果 URL 直接持久化到节点 props（按条目 _k 稳定匹配，面板卸载/切换环节后结果不丢失） */
function persistStoryboardMediaUrl(
  p: {
    nodeId: string
    itemKey: string
    field: 'image' | 'video' | 'audio'
    /** 生成/上传发起时所在的环节（兜底定位用） */
    stageKey?: string
    /** 生成/上传发起时条目在该环节数组中的下标（兜底定位用） */
    itemIndex?: number
  },
  url: string
): void {
  if (!url) return
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === p.nodeId)
  if (!node) return
  const sb = (node.props?.storyboard as { stages?: Record<string, StoryStageData> } | undefined) ?? {}
  const stages = sb.stages ?? {}
  let patched = false
  // 遍历所有环节，按条目 _k 匹配写入：image→assets[].image，video→scenes[].video
  const nextStages: Record<string, StoryStageData> = {}
  for (const key of Object.keys(stages)) {
    const stage = stages[key]
    if (!stage) continue
    const s: StoryStageData = JSON.parse(JSON.stringify(stage))
    if (p.field === 'image') {
      for (const a of s.assets ?? []) {
        if (a._k === p.itemKey) { a.image = url; patched = true }
      }
    } else if (p.field === 'audio') {
      for (const a of s.assets ?? []) {
        if (a._k === p.itemKey) { a.audio = url; patched = true }
      }
    } else {
      for (const sc of s.scenes ?? []) {
        if (sc._k === p.itemKey) { sc.video = url; patched = true }
      }
    }
    nextStages[key] = s
  }
  // 兜底：条目 _k 未匹配（节点上的环节数据缺 _k / 未随草稿落库）时，
  // 按「发起时的环节 + 条目下标」定位写入，避免 URL 被静默丢弃。
  // 仅当该下标的条目本身没有 _k（即匹配失败的原因）时才补写，防止列表被改动后误写他人。
  if (!patched && p.stageKey && typeof p.itemIndex === 'number') {
    const stage = stages[p.stageKey]
    const s: StoryStageData | undefined = stage ? JSON.parse(JSON.stringify(stage)) : undefined
    if (s) {
      if (p.field === 'video') {
        const target = s.scenes?.[p.itemIndex]
        if (target && !target._k) {
          target.video = url
          target._k = p.itemKey
          patched = true
          nextStages[p.stageKey] = s
        }
      } else {
        const target = s.assets?.[p.itemIndex]
        if (target && !target._k) {
          if (p.field === 'image') target.image = url
          else target.audio = url
          target._k = p.itemKey
          patched = true
          nextStages[p.stageKey] = s
        }
      }
    }
    if (patched) console.warn('[hbcanvas-storyboard] 条目 _k 未匹配，已按环节+下标兜底写回', p)
  }
  if (!patched) {
    console.warn('[hbcanvas-storyboard] 生成/上传结果未能写回节点（条目定位失败，URL 已丢弃）', p)
    return
  }
  manager.updateNode(p.nodeId, {
    props: { ...(node.props ?? {}), storyboard: { ...sb, stages: nextStages } }
  }, { record: false })
}

/** 按图像比例（如 "16:9"）解析文生图宽高：短边 512 基准（沿用原默认方图尺寸），长边取偶；解析失败回退 512x512 */
function imageSizeFromRatio(ratio?: string): { width: number; height: number } {
  const m = /(\d+)\s*[:：]\s*(\d+)/.exec(ratio ?? '')
  const w = m ? Number(m[1]) : 0
  const h = m ? Number(m[2]) : 0
  if (!w || !h) return { width: 512, height: 512 }
  return w >= h
    ? { width: Math.round(((512 * w) / h) / 2) * 2, height: 512 }
    : { width: 512, height: Math.round(((512 * h) / w) / 2) * 2 }
}

/** 故事板详情资产「生成生图」：调用文生图模型，完成后持久化写回节点 props 并回调 */
async function handleStoryboardGenerateImage(payload: { nodeId: string; itemKey: string; prompt: string; name: string; modelId?: string; ratio?: string; stageKey?: string; itemIndex?: number }, done: (url: string) => void): Promise<void> {
  const manager = getManager()
  if (!manager) return done('')
  try {
    const res = await manager.model.textToImage({
      prompt: payload.prompt || `生成「${payload.name || '资产'}」的图像`,
      modelId: payload.modelId || undefined,
      ...imageSizeFromRatio(payload.ratio || '1:1')
    })
    const url = res.urls?.[0] ?? ''
    if (url) {
      ElMessage.success('图像已生成')
      persistStoryboardMediaUrl({ nodeId: payload.nodeId, itemKey: payload.itemKey, field: 'image', stageKey: payload.stageKey, itemIndex: payload.itemIndex }, url)
    }
    done(url)
  } catch (err) {
    ElMessage.error(err instanceof Error ? `生图失败：${err.message}` : '生图失败')
    done('')
  }
}

/** 按脚本画幅（如 "9:16"）解析视频生成宽高：短边随分辨率基准（480/720/1080），长边取偶；解析失败回退 720x480 */
function videoSizeFromAspect(aspect?: string, resolution?: string): { width: number; height: number } {
  const m = /(\d+)\s*[:：]\s*(\d+)/.exec(aspect ?? '')
  const w = m ? Number(m[1]) : 0
  const h = m ? Number(m[2]) : 0
  if (!w || !h) return { width: 720, height: 480 }
  const short = { '480P': 480, '720P': 720, '1080P': 1080 }[resolution ?? '480P'] ?? 480
  return w >= h
    ? { width: Math.round(((short * w) / h) / 2) * 2, height: short }
    : { width: short, height: Math.round(((short * h) / w) / 2) * 2 }
}

/** 故事板详情分镜「生成视频」：调用文生视频模型，完成后持久化写回节点 props 并回调 */
async function handleStoryboardGenerateVideo(payload: { nodeId: string; itemKey: string; prompt: string; name: string; modelId?: string; duration?: number; audio?: string[]; image?: string[]; resolution?: string; stageKey?: string; itemIndex?: number }, done: (url: string) => void): Promise<void> {
  const manager = getManager()
  if (!manager) return done('')
  // 宽高比按「脚本」环节视觉风格的画幅（aspect）计算
  const node = manager.getState().nodes.find(n => n.id === payload.nodeId)
  const aspect = (
    (node?.props?.storyboard as { stages?: Partial<Record<StoryStageKey, StoryStageData>> } | undefined)
      ?.stages?.script?.visual?.aspect
  ) as string | undefined
  const size = videoSizeFromAspect(aspect, payload.resolution || '480P')
  try {
    const res = await manager.model.textToVideo({
      prompt: payload.prompt || `生成「${payload.name || '场次'}」的视频`,
      modelId: payload.modelId || undefined,
      duration: payload.duration || 8,
      referenceAudio: payload.audio?.length ? payload.audio : undefined,
      referenceImages: payload.image?.length ? payload.image : undefined,
      ...size
    })
    const url = res.urls?.[0] ?? ''
    if (url) {
      ElMessage.success('视频已生成')
      persistStoryboardMediaUrl({ nodeId: payload.nodeId, itemKey: payload.itemKey, field: 'video', stageKey: payload.stageKey, itemIndex: payload.itemIndex }, url)
    }
    done(url)
  } catch (err) {
    ElMessage.error(err instanceof Error ? `视频生成失败：${err.message}` : '视频生成失败')
    done('')
  }
}

/** 故事板详情媒体上传：优先外部上传，未配置回退本地 dataURL，完成后持久化写回节点 props 并回调 */
async function handleStoryboardUpload(payload: { kind: 'image' | 'video' | 'audio'; file: File; name: string; nodeId: string; itemKey: string; field: 'image' | 'video' | 'audio'; stageKey?: string; itemIndex?: number }, done: (url: string) => void): Promise<void> {
  try {
    const url = await uploadFile(payload.file, payload.kind)
    if (url) {
      ElMessage.success(payload.kind === 'image' ? '图像已上传' : payload.kind === 'audio' ? '音频已上传' : '视频已上传')
      persistStoryboardMediaUrl({ nodeId: payload.nodeId, itemKey: payload.itemKey, field: payload.field, stageKey: payload.stageKey, itemIndex: payload.itemIndex }, url)
      done(url)
    } else {
      // 未配置外部上传接口：回退本地 dataURL
      const dataUrl = await readFileAsDataURL(payload.file)
      if (dataUrl) persistStoryboardMediaUrl({ nodeId: payload.nodeId, itemKey: payload.itemKey, field: payload.field, stageKey: payload.stageKey, itemIndex: payload.itemIndex }, dataUrl)
      done(dataUrl)
    }
  } catch (err) {
    ElMessage.error(err instanceof Error ? `上传失败：${err.message}` : '上传失败')
    done('')
  }
}

/** 故事板详情「从画布选择图像/视频」：导出色画布内对应类型的媒体节点列表 */
function handleStoryboardPickCanvasMedia(
  payload: { kind: 'image' | 'video' | 'audio' },
  done: (list: Array<{ kind: 'image' | 'video' | 'audio'; url: string; name: string; nodeId: string }>) => void
): void {
  const manager = getManager()
  const list = manager
    ? manager
        .getState()
        .nodes.filter(n => n.kind === payload.kind && !!n.mediaUrl)
        .map(n => ({ kind: payload.kind as 'image' | 'video' | 'audio', url: n.mediaUrl as string, name: n.name || '', nodeId: n.id }))
    : []
  done(list)
}

/** 故事板详情「合成」：收集分镜环节各场次视频，按序合并为成片并写回合成环节（未对接时由 model 抛错提示） */
async function handleStoryboardComposite(): Promise<void> {
  const manager = getManager()
  if (!manager || !sbDetailNode.value) return
  const node = sbDetailNode.value
  const sb = (node.props?.storyboard as { stages?: Partial<Record<StoryStageKey, StoryStageData>> } | undefined) ?? {}
  const scenes = sb.stages?.board?.scenes ?? []
  const urls = scenes.map(s => s.video).filter((v): v is string => !!v)
  if (urls.length < 2) {
    ElMessage.warning('合成需要至少 2 个已生成视频的场次，请先生成场次视频')
    return
  }
  ElMessage.info(`视频合成中（共 ${urls.length} 段），请稍候…`)
  try {
    const resultUrl = await manager.model.videoComposite({ urls })
    if (!resultUrl) throw new Error('未返回成片地址')
    // 写回合成环节 video，供合成页大预览展示
    const nextStages: Partial<Record<StoryStageKey, StoryStageData>> = { ...(sb.stages ?? {}) }
    nextStages.composite = { ...(nextStages.composite ?? { scenes: [] }), video: resultUrl }
    manager.updateNode(node.id, {
      props: {
        ...(node.props ?? {}),
        storyboard: { ...sb, stages: nextStages }
      }
    }, { record: false })
    ElMessage.success('合成完成，成片已生成')
  } catch (err) {
    ElMessage.error(err instanceof Error ? `合成失败：${err.message}` : '合成失败')
  }
}

/** 故事板详情模型选择：宿主动态提供可用生成模型（图像/视频各一组） */
function handleStoryboardRequestModels(
  done: (models: { image: Array<{ id: string; name: string }>; video: Array<{ id: string; name: string }> }) => void
): void {
  const all = getAllModelConfigs()
  done({
    image: all.image.models.map(m => ({ id: m.id, name: m.name })),
    video: all.video.models.map(m => ({ id: m.id, name: m.name }))
  })
}

/** 故事板详情模型切换：写回节点 props.storyboard.{imageModelId,videoModelId}（仅该故事板生效） */
function handleStoryboardModelChange(kind: 'image' | 'video', modelId: string): void {
  const manager = getManager()
  if (!manager || !sbDetailNode.value || !modelId) return
  const node = sbDetailNode.value
  const sb = (node.props?.storyboard as object | undefined) ?? {}
  manager.updateNode(node.id, {
    props: {
      ...(node.props ?? {}),
      storyboard: kind === 'image' ? { ...sb, imageModelId: modelId } : { ...sb, videoModelId: modelId }
    }
  }, { record: false })
}

/** 故事板详情视频分辨率切换：写回节点 props.storyboard.videoResolution（仅该故事板生效） */
function handleStoryboardResolutionChange(resolution: string): void {
  const manager = getManager()
  if (!manager || !sbDetailNode.value || !resolution) return
  const node = sbDetailNode.value
  const sb = (node.props?.storyboard as object | undefined) ?? {}
  manager.updateNode(node.id, {
    props: { ...(node.props ?? {}), storyboard: { ...sb, videoResolution: resolution } }
  }, { record: false })
}

/** 故事板详情资产生成图像比例切换：写回节点 props.storyboard.imageRatio（仅该故事板生效） */
function handleStoryboardImageRatioChange(ratio: string): void {
  const manager = getManager()
  if (!manager || !sbDetailNode.value || !ratio) return
  const node = sbDetailNode.value
  const sb = (node.props?.storyboard as object | undefined) ?? {}
  manager.updateNode(node.id, {
    props: { ...(node.props ?? {}), storyboard: { ...sb, imageRatio: ratio } }
  }, { record: false })
}

/** 故事板详情「提示词润色」：调用宿主模型改写提示词并回调回填（资产/分镜通用） */
async function handleStoryboardRefine(payload: { nodeId: string; prompt: string; instruction?: string }, done: (text: string) => void): Promise<void> {
  const manager = getManager()
  if (!manager) return done('')
  try {
    const node = manager.getState().nodes.find(n => n.id === payload.nodeId)
    const sb = (node?.props?.storyboard as { imageModelId?: string } | undefined) ?? {}
    const text = await manager.model.refineText(
      payload.prompt,
      payload.instruction ||
        '你是专业的分镜/视觉提示词专家：请在保留原意的基础上，让提示词更细致、更具画面感，补全景别、运镜、光线、色调、氛围等可执行描述，直接返回润色后的提示词，不要附加任何解释或前缀。',
      { modelId: sb.imageModelId || undefined }
    )
    done(text)
  } catch (err) {
    ElMessage.error(err instanceof Error ? `润色失败：${err.message}` : '润色失败')
    done('')
  }
}

/** 故事板详情媒体拖出到画布：在落点创建副本节点（全新 id，与故事板数据无绑定） */
function handleStoryboardMediaDrop(p: {
  kind: 'image' | 'video'
  url: string
  name: string
  clientX: number
  clientY: number
}): void {
  const manager = getManager()
  if (!manager) return
  const world = manager.operations.clientToWorld(p.clientX, p.clientY)
  if (!world) return
  const node = manager.createNode(p.kind, {
    name: p.name || undefined,
    mediaUrl: p.url,
    x: world.x - UNIFIED_CARD_SIZE.width / 2,
    y: world.y - UNIFIED_CARD_SIZE.height / 2
  })
  manager.addNode(node, { record: true })
  manager.setActiveNodes([node.id])
}

/** 空白双击：弹出添加节点菜单 */
function handleBackgroundDoubleTap(x: number, y: number) {
  contextMenuWorldPos.value = { x, y }
  contextMenuNodeId.value = null
  contextMenuItems.value = buildCreateMenuEntries(kind => handleAddNode(kind, { x, y }))
  showContextMenu(lastMouseX.value, lastMouseY.value)
}

/** 端口拖拽到空白释放：弹出添加节点菜单（创建后自动连线） */
function handlePortDragEmpty(
  fromNodeId: string,
  fromSide: 'left' | 'right',
  worldX: number,
  worldY: number,
  clientX: number,
  clientY: number,
  fromRowId?: string
) {
  const world = { x: worldX, y: worldY }
  contextMenuWorldPos.value = world
  contextMenuNodeId.value = null
  pendingPortDrag.value = true
  // 多选组合端口：创建节点后与多选内全部节点批量连线（多对一）
  const isMulti = fromNodeId === MULTI_PORT_NODE_ID
  const connect = isMulti
    ? (kind: NodeKind) => handleAddNodeAndConnectMulti(kind, world)
    : (kind: NodeKind) => handleAddNodeAndConnect(kind, world, fromNodeId, fromSide, fromRowId)
  contextMenuItems.value = buildCreateMenuEntries(connect)
  showContextMenu(clientX, clientY)
}

/** 连线被约束规则拒绝时提示 */
function handleConnectRejected(reason: string) {
  showConnectToast(reason)
}

/** 画布/节点右键：根据命中情况弹出对应菜单 */
function handleContextMenu(e: MouseEvent) {
  e.preventDefault()
  const manager = getManager()
  if (!manager) return
  const world = manager.operations.clientToWorld(e.clientX, e.clientY)
  if (!world) return
  contextMenuWorldPos.value = world
  let nodeId = manager.operations.findNodeAt(world.x, world.y)
  // 命中的是分组内部节点时，重定向到其所属分组（内部节点不可单独操作）
  if (nodeId) {
    const hitNode = manager.getState().nodes.find(n => n.id === nodeId)
    if (hitNode?.groupId) nodeId = hitNode.groupId
  }
  contextMenuNodeId.value = nodeId
  if (nodeId) {
    if (!manager.isNodeSelected(nodeId)) {
      manager.setActiveNodeId(nodeId)
    }
    showNodeContextMenu(e.clientX, e.clientY, nodeId)
  } else {
    showBlankContextMenu(e.clientX, e.clientY, world)
  }
}

function trackMouseMove(e: MouseEvent) {
  lastMouseX.value = e.clientX
  lastMouseY.value = e.clientY
  // 3D 模型视口：记录指针位置，用于判断是否仍在卡片范围内
  model3dLastPointer = { x: e.clientX, y: e.clientY }
}

/** 菜单背景点击：若有未完成的端口拖拽，取消并清理临时连线 */
function handleMenuBackdrop() {
  if (pendingPortDrag.value) {
    pendingPortDrag.value = false
    getManager()?.cancelPortDrag()
  }
}

/* -------------------- 工具弹窗打开 -------------------- */

function openCropDialog(nodeId: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === nodeId)
  if (!node) return
  if (isAssetKind(node.kind)) {
    // 资产节点：对当前选中的视图做裁剪，裁剪结果写回该视图
    const variant = getAssetActiveVariant(node)
    if (!variant?.url) {
      ElMessage.warning('请先添加或选中一张视图')
      return
    }
    cropAssetVariantId.value = variant.id
    cropNode.value = { ...node, kind: 'image', mediaUrl: variant.url } as CanvasNodeData
  } else {
    cropAssetVariantId.value = null
    cropNode.value = node
  }
  cropDialogVisible.value = true
}

function openSplitDialog(nodeId: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === nodeId)
  if (!node) return
  if (isAssetKind(node.kind)) {
    // 资产节点：对当前选中的视图做切分（弹窗以该视图作为源图）
    const variant = getAssetActiveVariant(node)
    if (!variant?.url) {
      ElMessage.warning('请先添加或选中一张视图')
      return
    }
    splitNode.value = { ...node, kind: 'image', mediaUrl: variant.url } as CanvasNodeData
  } else {
    splitNode.value = node
  }
  splitDialogVisible.value = true
}

/**
 * 文本节点「摘要」：读取节点当前文本 props.textContent，调用宿主 refineText
 * （默认模型 deepseek-v4-flash）进行摘要提取，成功后写回节点 textContent。
 */
async function handleTextSummarize(nodeId: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === nodeId)
  if (!node || node.kind !== 'text') return
  const source = (node.props?.textContent as string | undefined) ?? ''
  if (!source.trim()) {
    ElMessage.warning('文本为空，无法摘要')
    return
  }
  const loading = ElMessage({ message: '摘要生成中…', duration: 0, showClose: true })
  try {
    const abstract = await manager.model.refineText(
      source,
      '请对以下文本进行摘要提取，用简洁通顺的语言概括核心内容，直接输出摘要正文，不要附加任何解释。',
      { modelId: String(node.props?.modelId ?? '') || undefined }
    )
    if (!abstract || !abstract.trim()) throw new Error('摘要生成失败：未返回文本')
    manager.updateNode(nodeId, {
      props: { ...(node.props || {}), textContent: abstract.trim() }
    })
    ElMessage.success('摘要已生成')
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '摘要生成失败')
  } finally {
    loading.close()
  }
}

function openMultiangleDialog(nodeId: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === nodeId)
  if (!node) return
  if (isAssetKind(node.kind)) {
    // 资产节点：以当前选中的视图作为多角度生成的参考图
    const variant = getAssetActiveVariant(node)
    if (!variant?.url) {
      ElMessage.warning('请先添加或选中一张视图')
      return
    }
    multiangleNode.value = { ...node, kind: 'image', mediaUrl: variant.url } as CanvasNodeData
  } else {
    multiangleNode.value = node
  }
  multiangleDialogVisible.value = true
}

function openLightDialog(nodeId: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === nodeId)
  if (!node) return
  lightNode.value = node
  lightDialogVisible.value = true
}

function openVideoCutDialog(nodeId: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === nodeId)
  if (!node) return
  videoCutNode.value = node
  videoCutDialogVisible.value = true
}

function openVideoSuperresDialog(nodeId: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === nodeId)
  if (!node) return
  videoSuperresNode.value = node
  videoSuperresDialogVisible.value = true
}

function openVideoRemoveSubtitleDialog(nodeId: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === nodeId)
  if (!node) return
  videoRemoveSubtitleNode.value = node
  videoRemoveSubtitleDialogVisible.value = true
}

function openVideoSeparateDialog(nodeId: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === nodeId)
  if (!node) return
  videoSeparateNode.value = node
  videoSeparateDialogVisible.value = true
}

function openVideoSubtitleDialog(nodeId: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === nodeId)
  if (!node) return
  videoSubtitleNode.value = node
  videoSubtitleDialogVisible.value = true
}

function openTextEditDialog(nodeId: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === nodeId)
  if (!node) return
  textEditNode.value = node
  textEditVisible.value = true
}

/* -------------------- 工具 confirm 写回画布 -------------------- */

function handleNodeEditConfirm(id: string, patch: Partial<CanvasNodeData>) {
  const manager = getManager()
  if (!manager) return
  manager.updateNode(id, patch)
  editingNode.value = manager.getState().nodes.find(n => n.id === id) || null
}

/** dataURL → File（用于外部上传，避免 base64 直接入库；mime 自动解析，图片/视频/音频通用） */
function dataUrlToFile(dataUrl: string, fileName: string): File {
  // 用最后一个逗号切分：base64 载荷本身不含逗号，而 MIME 里的 codecs 列表可含逗号
  // （如 "video/webm;codecs=vp9,opus"），按第一个逗号切分会把 codecs 误当载荷导致 atob 失败
  const sepIndex = dataUrl.lastIndexOf(',')
  const meta = sepIndex >= 0 ? dataUrl.slice(0, sepIndex) : ''
  const b64 = sepIndex >= 0 ? dataUrl.slice(sepIndex + 1) : dataUrl
  const mime = meta.match(/data:(.*?)(;|$)/)?.[1] || 'image/png'
  const bin = atob(b64 || '')
  const arr = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
  return new File([arr], fileName, { type: mime })
}

async function handleCropConfirm(id: string, patch: Partial<CanvasNodeData>) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node || !patch.mediaUrl) return
  // 资产节点（角色/场景/道具）：裁剪结果替换当前选中的视图，不新建节点
  const assetVariantId = cropAssetVariantId.value
  if (isAssetKind(node.kind) && assetVariantId) {
    const file = dataUrlToFile(patch.mediaUrl, `${node.name || 'asset'}-crop.png`)
    const size = {
      width: node.width ?? UNIFIED_CARD_SIZE.width,
      height: node.height ?? UNIFIED_CARD_SIZE.height
    }
    manager.operations.setNodeGeneratingState(id, 'loading', undefined, size)
    try {
      const resolved = await resolveUploadUrl(file, 'image')
      if (!resolved) {
        ElMessage.error('裁剪结果上传失败')
        manager.operations.setNodeGeneratingState(id, 'none')
        return
      }
      const list = getAssetVariants(node).map(v => (v.id === assetVariantId ? { ...v, url: resolved } : v))
      manager.updateNode(id, { props: { ...(node.props || {}), variants: list } })
      manager.operations.setNodeGeneratingState(id, 'none')
      ElMessage.success('视图已裁剪')
    } catch (err) {
      manager.operations.setNodeGeneratingState(id, 'none')
      ElMessage.error(err instanceof Error ? `裁剪失败：${err.message}` : '裁剪失败')
    } finally {
      cropAssetVariantId.value = null
    }
    return
  }
  // 裁剪结果为本地 dataURL：先出占位节点（生成遮罩）→ 上传外部资产服务 → 回调写回 mediaUrl
  const file = dataUrlToFile(patch.mediaUrl, `${node.name || 'image'}-crop.png`)
  // 按裁剪输出的实际宽高比计算新节点尺寸，避免沿用源卡片尺寸导致图像拉伸变形：
  // 宽度沿用源节点宽，高度按比例换算并钳制到 120~720，超限时以钳制后的高度回推宽度
  let w = node.width
  let h = node.height
  if (patch.width && patch.height) {
    const aspect = patch.width / patch.height
    h = Math.round(w / aspect)
    if (h < 120) {
      h = 120
      w = Math.round(h * aspect)
    } else if (h > 720) {
      h = 720
      w = Math.round(h * aspect)
    }
  }
  await addNodesViaUpload(
    id,
    [
      {
        desc: {
          kind: 'image',
          name: `${node.name || '图片'}-裁剪`,
          x: node.x + node.width + 40,
          y: node.y,
          width: w,
          height: h
        },
        file
      }
    ],
    { label: 'image-crop' }
  )
  cropNode.value = manager.getState().nodes.find(n => n.id === id) || null
}

/**
 * 快捷工具通用流程：先出节点（占位 + 生成 loading 遮罩）→ 上传 → 成功回调写回 mediaUrl
 * 单个节点上传失败时该节点转错误遮罩并顶部提示，不影响其余节点。
 */
async function addNodesViaUpload(
  sourceId: string,
  items: Array<{ desc: ToolResultAddNode; file: File }>,
  options: { label: string; successMsg?: string }
) {
  const manager = getManager()
  if (!manager || !items.length) return
  // 1. 先出节点：mediaUrl 置空占位；placeholder 与上传写回合并为一次历史（record:false，
  //    避免占位态单独入栈导致一次 Ctrl+Z 只回退到"节点在但内容空"的中间态）
  const ids = manager.addToolResult(
    sourceId,
    { addNodes: items.map(it => ({ ...it.desc, mediaUrl: undefined })) },
    { label: options.label, record: false }
  )
  const src = manager.getState().nodes.find(n => n.id === sourceId)
  // 2. 逐节点上传，成功写回展示，失败转错误态
  await Promise.all(
    ids.map(async (newId, i) => {
      const { desc, file } = items[i]
      const size = {
        width: desc.width ?? src?.width ?? UNIFIED_CARD_SIZE.width,
        height: desc.height ?? src?.height ?? UNIFIED_CARD_SIZE.height
      }
      const fail = (msg: string) => {
        manager.operations.setNodeGeneratingState(newId, 'error', msg, size)
        ElMessage.error(msg)
      }
      manager.operations.setNodeGeneratingState(newId, 'loading', undefined, size)
      try {
        const kind = desc.kind === 'video' ? 'video' : desc.kind === 'audio' ? 'audio' : 'image'
        const url = await uploadFile(file, kind)
        if (url) manager.updateNode(newId, { mediaUrl: url }, { record: false })
        else fail(`「${file.name}」上传失败：未返回素材地址`)
      } catch (err) {
        const msg = (err as Error)?.message
        fail(`「${file.name}」上传失败${msg ? `：${msg}` : ''}`)
      }
    })
  )
  // 3. 整批（占位 + 上传写回）合并为一次历史，一次 Ctrl+Z 可整体撤销
  if (ids.length > 0) manager.commitHistory(options.label)
  if (options.successMsg) ElMessage.success(options.successMsg)
}

async function handleSplitConfirm(id: string, rows: number, cols: number) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node) return
  // 资产节点：以当前选中的视图作为切分源图
  const sourceUrl = isAssetKind(node.kind) ? getAssetActiveVariant(node)?.url : node.mediaUrl
  if (!sourceUrl) return
  try {
    // 解析 302 跳转地址（blob objectURL），避免跨域导致切分失败
    const src = await resolveMediaUrl(sourceUrl, 'image')
    const pieces = await splitImageIntoGrid(src, rows, cols, node.width)
    // 先出占位节点（生成遮罩），再逐块上传 → 回调写回 mediaUrl
    // 从源节点右侧开始，子节点之间无间隔，紧密拼合
    const baseX = node.x + node.width + 20
    const baseY = node.y
    await addNodesViaUpload(
      id,
      pieces.map((piece, i) => {
        const r = Math.floor(i / cols)
        const c = i % cols
        return {
          desc: {
            kind: 'image' as const,
            name: `${node.name || '图片'}-切分${r + 1}x${c + 1}`,
            x: baseX + c * piece.width,
            y: baseY + r * piece.height,
            width: piece.width,
            height: piece.height
          },
          file: dataUrlToFile(piece.dataUrl, `${node.name || 'image'}-split-${i + 1}.png`)
        }
      }),
      { label: 'image-grid-split', successMsg: `已切分为 ${rows}×${cols} 共 ${pieces.length} 块` }
    )
  } catch {
    ElMessage.error('切分失败')
  }
}

/** 多角度「生成」：先出占位节点 + loading，再调用图生图模型，回调写回 */
async function handleMultiangleGenerate(id: string, prompt: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node) return
  // 资产节点：以当前选中的视图作为多角度生成的参考图
  const sourceUrl = isAssetKind(node.kind) ? getAssetActiveVariant(node)?.url : node.mediaUrl
  if (!sourceUrl) return
  // 1. 先出占位图像节点 + loading 遮罩（面板已关闭）
  const [childId] = manager.addToolResult(
    id,
    {
      addNodes: [
        {
          kind: 'image',
          name: `${node.name || '图片'}-多角度`,
          width: node.width,
          height: node.height
        }
      ]
    },
    { label: 'image-multiangle' }
  )
  if (!childId) return
  manager.setNodeLoading(childId, true)
  try {
    // 2. 调用多角度模型（宿主按 modelId 路由到 RunningHub 多角度接口）
    const src = await resolveMediaUrl(sourceUrl, 'image')
    const res = await manager.model.imageToImage({
      prompt,
      referenceImages: [src],
      width: node.width,
      height: node.height,
      // 固定指向多角度模型，宿主按此 id 路由到 RunningHub 多角度接口
      modelId: 'qwen-image-edit-2511-multi-angle'
    })
    const urls = res.urls ?? []
    if (!urls.length) {
      manager.setNodeLoading(childId, false, '生成失败：未返回图片')
      return
    }
    // 3. 首张写回占位节点（updateNode 重建节点自动清除 loading），其余向下堆叠
    manager.updateNode(childId, { mediaUrl: urls[0] })
    manager.setNodeLoading(childId, false)
    if (urls.length > 1) {
      const child = manager.getState().nodes.find(n => n.id === childId)
      const baseX = child?.x ?? node.x + node.width + 40
      const baseY = child?.y ?? node.y
      manager.addToolResult(
        id,
        {
          addNodes: urls.slice(1).map((url, i) => ({
            kind: 'image',
            name: `${node.name || '图片'}-多角度${i + 2}`,
            x: baseX,
            y: baseY + (i + 1) * (node.height + 40),
            width: node.width,
            height: node.height,
            mediaUrl: url
          }))
        },
        { label: 'image-multiangle' }
      )
    }
    ElMessage.success(`已生成 ${urls.length} 张多角度图片`)
  } catch (err) {
    manager.setNodeLoading(childId, false, err instanceof Error ? err.message : String(err))
  }
}

/** 打光生成回调：以源图为参考 + 打光提示词，调用图生图模型 */
async function generateLight(prompt: string): Promise<string[]> {
  const manager = getManager()
  const node = lightNode.value
  if (!manager || !node || !node.mediaUrl) return []
  const src = await resolveMediaUrl(node.mediaUrl, 'image')
  const res = await manager.model.imageToImage({
    prompt,
    referenceImages: [src],
    width: node.width,
    height: node.height
  })
  return res.urls ?? []
}

/** 打光生成结果落位：每张生成图作为新图像节点，从源节点右侧向下堆叠 */
function handleLightConfirm(id: string, urls: string[]) {
  const manager = getManager()
  if (!manager || !urls.length) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node) return
  const baseX = node.x + node.width + 40
  const baseY = node.y
  manager.addToolResult(
    id,
    {
      addNodes: urls.map((url, i) => ({
        kind: 'image',
        name: `${node.name || '图片'}-打光${i + 1}`,
        x: baseX,
        y: baseY + i * (node.height + 40),
        width: node.width,
        height: node.height,
        mediaUrl: url
      }))
    },
    { label: 'image-light' }
  )
  ElMessage.success(`已生成 ${urls.length} 张打光图片`)
}

async function handleVideoCutConfirm(id: string, start: number, end: number) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node || !node.mediaUrl) return
  try {
    ElMessage.info('正在裁剪视频，请稍候…')
    // 裁剪需 captureStream 重编码，必须同源：forceBlob 将 302 跳转地址解析为 blob objectURL
    const src = await resolveMediaUrl(node.mediaUrl, 'video', { forceBlob: true })
    // 直接产出 Blob → File，长视频不再经过 dataURL（避免数十 MB base64 字符串卡死/爆内存）
    const blob = await cutVideo(src, start, end)
    const file = new File([blob], `${node.name || 'video'}-cut.webm`, { type: blob.type || 'video/webm' })
    // 先出占位节点（生成遮罩）→ 上传裁剪产物 → 回调写回 mediaUrl
    await addNodesViaUpload(
      id,
      [
        {
          desc: {
            kind: 'video',
            name: `${node.name || '视频'}-裁剪`,
            x: node.x + node.width + 40,
            y: node.y,
            width: node.width,
            height: node.height
          },
          file
        }
      ],
      { label: 'video-cut', successMsg: '裁剪完成' }
    )
  } catch {
    ElMessage.error('视频裁剪失败')
  }
}

/** 超分确定添加：先出占位结果节点 + loading（宿主拦截 addToolResult 调后端并回写 mediaUrl，写回后遮罩自动清除） */
function handleVideoSuperresConfirm(id: string, type: string, resolution: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node || !node.mediaUrl) return
  const label = resolution.toUpperCase()
  const [childId] = manager.addToolResult(
    id,
    {
      addNodes: [
        {
          kind: 'video',
          name: `${node.name || '视频'}-超分${label}`,
          width: node.width,
          height: node.height,
          mediaUrl: node.mediaUrl,
          props: { superResolution: { type, resolution } }
        }
      ]
    },
    { label: 'video-super-resolution' }
  )
  // 占位节点进入 loading：宿主超分完成回写 mediaUrl 时重建节点自动清除；
  // 失败时宿主可调 manager.setNodeLoading(childId, false, '错误原因') 转错误态
  if (childId) manager.setNodeLoading(childId, true)
  ElMessage.success(`已添加超分结果（${label}）`)
}

/**
 * 去除字幕确定：弹窗收集处理方式后直接调后端接口（模型适配器的异步任务通道
 * submitTask → waitTask），拿到结果媒体后落位为新的视频节点。
 * 浏览器端无法本地去除字幕，必须依赖后端能力。
 */
async function handleVideoRemoveSubtitleConfirm(id: string, method: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node || !node.mediaUrl) return
  // 先出占位视频节点并进入「生成中」运行状态，再在后台派发去除字幕任务；
  // 任务结束后把结果视频 url 写回该节点，选节点 + 写回合并为一次历史，一次 Ctrl+Z 可整体撤销。
  const ids = manager.addToolResult(
    id,
    {
      addNodes: [
        {
          kind: 'video',
          name: `${node.name || '视频'}-去字幕`,
          x: node.x + node.width + 40,
          y: node.y,
          width: node.width,
          height: node.height,
          mediaUrl: undefined
        }
      ]
    },
    { label: 'video-remove-subtitle', record: false }
  )
  const newId = ids[0]
  const size = { width: node.width, height: node.height }
  // 显示生成遮罩（loading）
  manager.operations.setNodeGeneratingState(newId, 'loading', undefined, size)
  const toolId: string = 'video:remove-subtitle'
  ElMessage.info('正在提交去除字幕任务…')
  try {
    const task = await manager.model.submitTask(toolId as ModelTaskKind, {
      nodeId: id,
      kind: node.kind,
      name: node.name,
      mediaUrl: node.mediaUrl,
      method
    })
    const result = (await manager.model.waitTask(task.taskId)) as
      | { url?: string; mediaUrl?: string; urls?: string[] }
      | null
      | undefined
    const url = result?.url || result?.mediaUrl || result?.urls?.[0]
    if (!url) throw new Error('后端未返回结果视频')
    manager.updateNode(newId, { mediaUrl: url }, { record: false })
    // 写回后节点重绘会自动移除生成遮罩（节点不进入 generatingNodeIds，见 manager 重绘分支）
    manager.commitHistory('video-remove-subtitle')
    ElMessage.success('去除字幕完成')
  } catch (err) {
    // 失败：占位视频节点转错误遮罩并暴露真实原因
    const msg = (err as Error).message || '未知原因'
    console.error('[去除字幕失败]', err)
    manager.operations.setNodeGeneratingState(newId, 'error', `去除字幕失败：${msg}`, size)
    ElMessage.error(`去除字幕失败：${msg}`)
  }
}

async function handleVideoSeparateConfirm(id: string, videoDataUrl: string, audioDataUrl: string | null) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node || !videoDataUrl) return
  // 先出占位节点（生成遮罩）→ 上传视频轨/音频轨 → 回调写回 mediaUrl（含宿主未接音频上传时的失败态）
  const items: Array<{ desc: ToolResultAddNode; file: File }> = [
    {
      desc: {
        kind: 'video',
        name: `${node.name || '视频'}-视频轨`,
        x: node.x + node.width + 40,
        y: node.y,
        width: node.width,
        height: node.height
      },
      file: dataUrlToFile(videoDataUrl, `${node.name || 'video'}-track.webm`)
    }
  ]
  if (audioDataUrl) {
    items.push({
      desc: {
        kind: 'audio',
        name: `${node.name || '视频'}-音频轨`,
        x: node.x + node.width + 40,
        y: node.y + node.height + 40,
        width: node.width,
        height: node.height
      },
      file: dataUrlToFile(audioDataUrl, `${node.name || 'video'}-audio.wav`)
    })
  }
  await addNodesViaUpload(id, items, {
    label: 'video-separate-audio',
    successMsg: audioDataUrl ? '已分离视频轨与音频轨' : '已分离视频轨（源无音轨）'
  })
}

async function handleVideoSubtitleConfirm(id: string, subs: SubtitleEntry[], style: SubtitleStyle) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === id)
  if (!node || !node.mediaUrl || !subs.length) return
  // 先出占位视频节点并进入「生成中」运行状态，再在后台烧录字幕；
  // 烧录完成回调上传后，把新视频 url 写回该节点（对齐模型生成的异步交互）。
  // 占位节点（mediaUrl 置空，record:false）与后续写回合并为一次历史，一次 Ctrl+Z 可整体撤销。
  const ids = manager.addToolResult(
    id,
    {
      addNodes: [
        {
          kind: 'video',
          name: `${node.name || '视频'}-字幕`,
          x: node.x + node.width + 40,
          y: node.y,
          width: node.width,
          height: node.height,
          mediaUrl: undefined
        }
      ]
    },
    { label: 'video-add-subtitle', record: false }
  )
  const newId = ids[0]
  const size = { width: node.width, height: node.height }
  // 显示生成遮罩（loading）
  manager.operations.setNodeGeneratingState(newId, 'loading', undefined, size)
  try {
    ElMessage.info('正在烧录字幕，请稍候…')
    // 字幕烧录需 captureStream 重编码，必须同源：forceBlob 将 302 跳转地址解析为 blob objectURL
    const src = await resolveMediaUrl(node.mediaUrl, 'video', { forceBlob: true })
    const newMedia = await burnSubtitles(src, subs, style)
    // 烧录产物容器随浏览器而异（Chrome=webm，Safari=mp4）：
    // dataURL 前缀即实际 MIME，扩展名必须与其一致，否则上传服务按扩展名校验会失败
    const ext = newMedia.startsWith('data:video/mp4') ? 'mp4' : 'webm'
    // 烧录完成回调上传（placeHolder 已入历史，这里静默写回不单独入历史）
    const url = await uploadFile(
      dataUrlToFile(newMedia, `${node.name || '视频'}-subtitle.${ext}`),
      'video'
    )
    if (!url) throw new Error('未返回视频地址')
    manager.updateNode(newId, { mediaUrl: url }, { record: false })
    // 写回后节点重绘会自动移除生成遮罩（节点不进入 generatingNodeIds，见 manager 重绘分支）
    manager.commitHistory('video-add-subtitle')
    ElMessage.success(`已添加 ${subs.length} 条字幕`)
  } catch (e) {
    // 失败：占位视频节点转错误遮罩并暴露真实原因
    // （如跨域视频未配置 CORS、MediaRecorder 不支持、烧录编码失败、上传失败等），
    // 避免只提示笼统的「字幕添加失败」而无法定位问题
    const msg = e instanceof Error && e.message ? e.message : String(e ?? '未知错误')
    console.error('[字幕烧录失败]', e)
    manager.operations.setNodeGeneratingState(newId, 'error', `字幕添加失败：${msg}`, size)
    ElMessage.error(`字幕添加失败：${msg}`)
  }
}

function handleTextEditConfirm(id: string, patch: Partial<CanvasNodeData>) {
  const manager = getManager()
  if (!manager) return
  manager.updateNode(id, patch)
  textEditNode.value = manager.getState().nodes.find(n => n.id === id) || null
}

function handleTitleConfirm(value: string) {
  const { nodeId } = titleEditor.value
  if (!nodeId) return
  if (!value) {
    titleEditor.value.visible = false
    return
  }
  getManager()?.updateNode(nodeId, { name: value })
  titleEditor.value.visible = false
}

function handleTitleCancel() {
  titleEditor.value.visible = false
}

/* -------------------- 节点添加 -------------------- */

/** 通用节点添加（初始位置按现有节点数做步进偏移） */
function handleAddNode(kind: NodeKind, pos?: { x: number; y: number }) {
  const manager = getManager()
  if (!manager) return
  const count = manager.getState().nodes.length
  const node = manager.createNode(kind, {
    x: pos?.x ?? 120 + count * 30,
    y: pos?.y ?? 160 + count * 30
  })
  manager.addNode(node)
}

/** 在指定世界坐标创建节点并按源端子侧连线，合并为一次历史记录 */
function handleAddNodeAndConnect(
  kind: NodeKind,
  world: { x: number; y: number },
  fromNodeId: string,
  fromSide: 'left' | 'right',
  fromRowId?: string
) {
  const manager = getManager()
  if (!manager) return
  const node = manager.createNode(kind, { x: world.x, y: world.y })
  manager.addNode(node, { record: false })
  const fromId = fromSide === 'right' ? fromNodeId : node.id
  const toId = fromSide === 'right' ? node.id : fromNodeId
  const verdict = manager.validateConnection(fromId, toId)
  if (!verdict.allowed) {
    manager.removeNode(node.id, { record: false })
    if (verdict.reason) showConnectToast(verdict.reason)
    pendingPortDrag.value = false
    manager.finishPortDrag()
    return
  }
  // 脚本节点行端子：连线记录源行 id（渲染锚点跟随行中线，而非节点中央）
  const fromOpts = fromSide === 'right' && fromRowId ? { fromPort: fromRowId } : {}
  manager.connectNodes(fromId, toId, 'flow', fromOpts)
  manager.commitHistory('add-node-and-connect')
  manager.setActiveNodeId(node.id)
  pendingPortDrag.value = false
  manager.finishPortDrag()
}

/** 多选组合端口空白释放：创建节点后与多选内全部节点批量连线（多对一），合并为一次历史记录 */
function handleAddNodeAndConnectMulti(kind: NodeKind, world: { x: number; y: number }) {
  const manager = getManager()
  if (!manager) return
  const node = manager.createNode(kind, { x: world.x, y: world.y })
  manager.addNode(node, { record: false })
  const created = manager.connectMultiSelectionTo(node.id)
  if (created === 0) {
    // 全部连接被拒：回收刚创建的节点，避免留下孤立节点
    manager.removeNode(node.id, { record: false })
    pendingPortDrag.value = false
    manager.finishPortDrag()
    return
  }
  manager.commitHistory('add-node-and-connect-multi')
  manager.setActiveNodeId(node.id)
  pendingPortDrag.value = false
  manager.finishPortDrag()
}

/** 端子弧形快捷菜单：计算新节点落点（向端子开口侧偏移）并创建 + 按源端子连线 */
function handlePortMenuSelect(kind: NodeKind) {
  const info = portMenuInfo.value
  const manager = getManager()
  if (!info || !manager) return
  // 卡片间距：拉大避免与原卡片过近，防止新节点落点仍处于端口悬停区而再次触发浮动菜单
  const gap = 200
  const w = UNIFIED_CARD_SIZE.width
  const h = UNIFIED_CARD_SIZE.height
  // 锚点即端子中心世界坐标；右端子 → 新节点在右侧对齐中线，左端子 → 新节点在左侧
  const world = info.side === 'right'
    ? { x: info.worldX + gap, y: info.worldY - h / 2 }
    : { x: info.worldX - w - gap, y: info.worldY - h / 2 }
  const node = manager.createNode(kind, world)
  manager.addNode(node, { record: false })
  // 连线方向：right(output)→ 源为 from；left(input)→ 新节点为 from（与端口拖拽一致）
  const fromId = info.side === 'right' ? info.nodeId : node.id
  const toId = info.side === 'right' ? node.id : info.nodeId
  const verdict = manager.validateConnection(fromId, toId)
  if (!verdict.allowed) {
    manager.removeNode(node.id, { record: false })
    if (verdict.reason) showConnectToast(verdict.reason)
    return
  }
  // 脚本节点行端子：连线记录源行 id（渲染锚点跟随行中线）
  const fromOpts = info.side === 'right' && info.rowId ? { fromPort: info.rowId } : {}
  manager.connectNodes(fromId, toId, 'flow', fromOpts)
  manager.commitHistory('add-node-and-connect')
  manager.setActiveNodeId(node.id)
}

/* -------------------- 上下文菜单构建 -------------------- */

/** 按 manager 配置的创建种类构建「添加节点」菜单项（双击 / 右键空白 / 端口拖拽共用） */
function buildCreateMenuEntries(create: (kind: NodeKind) => void): ContextMenuItem[] {
  // 基础类型始终展示；扩展节点（start/skill/storyboard）仅在启用时展示，
  // 关闭后不再出现在「空白右键 / 空白双击 / 端口拖拽到空白」创建菜单中。
  const kinds = (getManager()?.getCreateMenuKinds() ?? []).filter(
    k => !isExtensionKind(k) || isExtensionEnabled(k)
  )
  const entries: (ContextMenuItem | null)[] = kinds.map(kind => {
    switch (kind) {
      case 'text':
        return { label: t('menu.addText'), icon: 'EditPen', action: () => create('text') }
      case 'image':
        return { label: t('menu.addImage'), icon: 'Picture', action: () => create('image') }
      case 'audio':
        return { label: t('menu.addAudio'), icon: 'Headset', action: () => create('audio') }
      case 'video':
        return { label: t('menu.addVideo'), icon: 'VideoPlay', action: () => create('video') }
      case 'script':
        return { label: t('menu.addScript'), icon: 'Notebook', action: () => create('script') }
      case 'start':
        return { label: t('menu.addStart'), icon: 'CaretRight', action: () => create('start') }
      case 'skill':
        return { label: t('menu.addSkill'), icon: 'MagicStick', badge: 'Beta', action: () => create('skill') }
      case 'storyboard':
        return { label: t('menu.addStoryboard'), icon: 'Film', badge: 'Beta', action: () => create('storyboard') }
      case 'videofusion':
        return { label: t('menu.addVideoFusion'), icon: 'VideoCamera', action: () => create('videofusion') }
      case 'character':
        return { label: t('menu.addCharacter'), icon: 'Avatar', action: () => create('character') }
      case 'scene':
        return { label: t('menu.addScene'), icon: 'Place', action: () => create('scene') }
      case 'prop':
        return { label: t('menu.addProp'), icon: 'Box', action: () => create('prop') }
      case 'model3d':
        return { label: t('menu.addModel3d'), icon: 'Coordinate', action: () => create('model3d') }
      default:
        return null
    }
  })
  return entries.filter((x): x is ContextMenuItem => !!x)
}

function showBlankContextMenu(x: number, y: number, world: { x: number; y: number }) {
  const manager = getManager()
  const hasNodes = !!manager && manager.getState().nodes.length > 0
  const selectedCount = manager ? manager.getActiveNodeIds().length : 0
  contextMenuItems.value = [
    ...buildCreateMenuEntries(kind => handleAddNode(kind, world)),
    { divided: true, label: t('menu.selectAll'), icon: 'Select', action: () => selectAllNodes() },
    { label: t('menu.centerView'), icon: 'Aim', action: () => getManager()?.centerView() },
    // 重置视图不再占键位（默认精简方案），统一从这里/缩放控件进入
    { label: t('menu.fitView'), icon: 'RefreshLeft', action: () => getManager()?.fitToContent() },
    {
      divided: true,
      label: t('menu.copy'),
      icon: 'CopyDocument',
      disabled: selectedCount === 0,
      action: () => manager?.copyNodes()
    },
    {
      label: t('menu.paste'),
      icon: 'DocumentCopy',
      disabled: !manager?.canPaste,
      action: () => manager?.pasteNodes()
    },
    {
      label: t('menu.clear'),
      icon: 'Delete',
      disabled: !hasNodes,
      action: () => handleClearCanvas()
    }
  ]
  showContextMenu(x, y)
}

/** 清空画布：二次确认后调用 manager.clear()（可撤销） */
async function handleClearCanvas() {
  const manager = getManager()
  if (!manager) return
  const count = manager.getState().nodes.length
  try {
    await ElMessageBox.confirm(`确定清空画布吗？将删除全部 ${count} 个节点及所有连线。`, '清空画布', {
      confirmButtonText: '清空',
      cancelButtonText: '取消',
      type: 'warning'
    })
    manager.clear()
    ElMessage.success('画布已清空')
  } catch {
    // 用户取消
  }
}

function showNodeContextMenu(x: number, y: number, nodeId: string) {
  const manager = getManager()
  if (!manager) return
  const node = manager.getState().nodes.find(n => n.id === nodeId)
  const isGroup = node?.kind === 'group'
  const selectedCount = manager.getState().nodes.filter(n => manager.isNodeSelected(n.id)).length

  const alignDisabled = selectedCount < 2
  const alignSubMenu: ContextMenuItem = {
    label: t('menu.align'),
    icon: 'Operation',
    disabled: alignDisabled,
    children: [
      { label: t('menu.alignLeft'), icon: 'DArrowLeft', action: () => manager.alignNodes('left') },
      { label: t('menu.alignHCenter'), icon: 'DCaret', action: () => manager.alignNodes('hcenter') },
      { label: t('menu.alignRight'), icon: 'DArrowRight', action: () => manager.alignNodes('right') },
      { label: t('menu.alignTop'), icon: 'TopLeft', action: () => manager.alignNodes('top') },
      { label: t('menu.alignVCenter'), icon: 'Operation', action: () => manager.alignNodes('vcenter') },
      { label: t('menu.alignBottom'), icon: 'BottomLeft', action: () => manager.alignNodes('bottom') }
    ]
  }

  if (isGroup) {
    contextMenuItems.value = [
      { label: t('menu.rename'), icon: 'EditPen', action: () => openTitleEditor(nodeId) },
      { divided: true, label: t('menu.ungroup'), icon: 'Unlock', action: () => manager.ungroupNode(nodeId) },
      { divided: true, label: t('menu.align'), icon: 'Operation', disabled: alignDisabled, children: alignSubMenu.children }
    ]
  } else {
    // 「添加到对话」：宿主注册回调且开关开启时才展示
    const hasAddToConversation =
      !!props.addToConversationInContextMenu && addToConversationAvailable.value
    // 脚本节点内容由分镜表格编辑，不提供「编辑内容」属性菜单
    const isScript = node?.kind === 'script'
    const editContentItem = isScript
      ? []
      : [{ label: t('menu.editContent'), icon: 'Edit', action: () => openNodeEdit(nodeId) }]
    contextMenuItems.value = [
      ...(hasAddToConversation
        ? [{ label: t('menu.addToConversation'), icon: 'ChatLineRound', action: () => handleAddToConversation(nodeId) }]
        : []),
      ...editContentItem,
      { label: t('menu.rename'), icon: 'EditPen', action: () => openTitleEditor(nodeId) },
      // 复制：复制并立即粘贴，产出携带原内容、继承原参考连线的可见副本（便于一键重试）
      { label: t('menu.copy'), icon: 'CopyDocument', action: () => manager.copyAndPasteNodes() },
      {
        label: t('menu.paste'),
        icon: 'DocumentCopy',
        disabled: !manager.canPaste,
        action: () => manager.pasteNodes()
      },
      {
        divided: true,
        label: t('menu.deleteNode'),
        icon: 'Delete',
        action: () => {
          // 多选时右键任意选中节点，删除整个选中集合（与 Delete 键行为一致）
          const selected = manager.getActiveNodeIds()
          if (selected.length > 1 && selected.includes(nodeId)) manager.removeNodes(selected)
          else manager.removeNode(nodeId)
        }
      },
      {
        label: t('menu.addGroup'),
        icon: 'Files',
        disabled: selectedCount < 2,
        action: () => createGroupFromSelection()
      },
      alignSubMenu
    ]
  }
  // 多选时去掉仅适用于单节点的「编辑内容」「重命名」项
  if (selectedCount > 1) {
    contextMenuItems.value = contextMenuItems.value.filter(
      item => item.label !== t('menu.editContent') && item.label !== t('menu.rename')
    )
  }
  showContextMenu(x, y)
}

function showContextMenu(x: number, y: number) {
  contextMenuX.value = x
  contextMenuY.value = y
  contextMenuVisible.value = true
  // 避免与右键菜单重叠，叠开时先收起多选快捷菜单
  multiSelMenuVisible.value = false
}

function selectAllNodes() {
  const manager = getManager()
  if (!manager) return
  manager.setActiveNodes(manager.getState().nodes.map(n => n.id))
}

/**
 * 右键菜单「添加到对话」：把节点相关信息/列表组装后经宿主回调交出（由 manager 统一组装）。
 * - 右键的是选中集合之一 → 输出整个选中集合（列表）
 * - 否则输出当前右键节点（单条）
 * 每条包含节点本身及其关联连线（入边 + 出边）。
 */
function handleAddToConversation(nodeId: string) {
  getManager()?.addToConversation(nodeId)
}

/** 多选快捷菜单「添加到对话」：输出当前整个选中集合 */
function handleMultiSelAddToConversation() {
  getManager()?.addToConversationSelection()
}

/** 将当前选中的节点创建为一个分组容器；选中集含分组容器时先展开，避免组中组 */
function createGroupFromSelection() {
  const manager = getManager()
  if (!manager) return
  const state = manager.getState()
  const selected = state.nodes.filter(n => manager.isNodeSelected(n.id))
  if (selected.length < 2) return
  // 选中集包含分组容器时先"展平"：容器成员提为直接成员并移除旧容器。
  // 否则旧容器会被挂为新分组成员，而其成员改挂新分组后沦为空壳，
  // 取消新分组时这些空壳被释放成空分组框
  const members: typeof selected = []
  const seen = new Set<string>()
  for (const n of selected) {
    if (n.kind === 'group') {
      state.nodes
        .filter(c => c.groupId === n.id)
        .forEach(c => {
          if (!seen.has(c.id)) {
            seen.add(c.id)
            members.push(c)
          }
        })
      // removeNode 对分组只解除成员归属，不级联删除成员
      manager.removeNode(n.id, { record: false })
    } else if (!seen.has(n.id)) {
      seen.add(n.id)
      members.push(n)
    }
  }
  if (members.length < 2) return
  const xs = members.map(n => n.x)
  const ys = members.map(n => n.y)
  const rights = members.map(n => n.x + n.width)
  const bottoms = members.map(n => n.y + n.height)
  const minX = Math.min(...xs) - 20
  const minY = Math.min(...ys) - 40
  const maxX = Math.max(...rights) + 20
  const maxY = Math.max(...bottoms) + 20
  const group = manager.createNode('group', {
    name: '分组',
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
    description: `包含 ${members.length} 个节点`
  })
  manager.addNode(group, { record: false })
  manager.operations.sendNodeToBack(group.id)
  members.forEach(n => manager.setNodeGroupId(n.id, group.id))
  // 合并为一次历史记录：快照需包含 groupId 归属，否则 redo 后内部节点归属丢失
  manager.commitHistory('create-group')
  manager.setActiveNodeId(group.id)
}

/* -------------------- 多选节点快捷菜单 -------------------- */

type AlignMode = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'

/** 刷新多选快捷菜单：>=2 个选中节点且非交互中才显示，锚点取选中范围顶边中心 */
function refreshMultiSelMenu() {
  const manager = getManager()
  if (!manager) return
  const ids = manager.getActiveNodeIds()
  const nodes = ids
    .map(id => manager.getState().nodes.find(n => n.id === id))
    .filter((n): n is NonNullable<typeof n> => !!n)
  const ok = !manager.previewMode && nodes.length >= 2 && !canvasInteracting.value
  if (!ok) {
    multiSelMenuVisible.value = false
    return
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  // 分组内部成员按所属分组整体参与边界计算
  for (const n of nodes) {
    const box = n.groupId
      ? manager.getState().nodes.find(g => g.id === n.groupId)
      : n
    if (!box) continue
    minX = Math.min(minX, box.x)
    minY = Math.min(minY, box.y)
    maxX = Math.max(maxX, box.x + box.width)
    maxY = Math.max(maxY, box.y + box.height)
  }
  if (!Number.isFinite(minX)) {
    multiSelMenuVisible.value = false
    return
  }
  const top = manager.operations.worldToClient((minX + maxX) / 2, minY)
  if (!top || !Number.isFinite(top.x) || !Number.isFinite(top.y)) {
    multiSelMenuVisible.value = false
    return
  }
  multiSelMenuX.value = top.x
  multiSelMenuY.value = top.y
  multiSelGroupDisabled.value = nodes.length < 2
  multiSelAlignDisabled.value = nodes.length < 2
  multiSelMenuVisible.value = true
}

function handleMultiSelAlign(mode: AlignMode) {
  const manager = getManager()
  if (!manager) return
  manager.alignNodes(mode)
}

function handleMultiSelGroup() {
  createGroupFromSelection()
  // 成组后选中集变化，刷新（组创建后单选分组节点，此处由 onChange 兜底隐藏）
}

/* -------------------- 连线拒绝提示 -------------------- */

/** 连接被拒绝时的受控 toast：fixed 定位，不进入文档流 */
let connectToastTimer: number | null = null
function showConnectToast(reason: string) {
  document.querySelector('.mc-connect-toast')?.remove()
  if (connectToastTimer !== null) {
    clearTimeout(connectToastTimer)
    connectToastTimer = null
  }
  const el = document.createElement('div')
  el.className = 'mc-connect-toast'
  el.textContent = reason
  Object.assign(el.style, {
    position: 'fixed',
    top: '72px',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: String(CANVAS_Z_INDEX.CONTEXT_MENU),
    padding: '8px 16px',
    borderRadius: '6px',
    background: 'rgba(214, 81, 59, 0.95)',
    color: '#fff',
    fontSize: '13px',
    lineHeight: '1.4',
    boxShadow: '0 4px 12px rgba(0,0,0,0.2)',
    pointerEvents: 'none',
    maxWidth: '70vw',
    maxHeight: '40vh',
    overflow: 'auto',
    whiteSpace: 'nowrap'
  })
  document.body.appendChild(el)
  connectToastTimer = window.setTimeout(() => {
    el.remove()
    connectToastTimer = null
  }, 2500)
}

/* -------------------- 模板 -------------------- */

defineExpose({
  openNodeEdit,
  openTitleEditor,
  focusStoryboardNode,
  openStoryboardDetail,
  switchStoryboardTab,
  handleBackgroundDoubleTap,
  handlePortDragEmpty,
  handleConnectRejected,
  handleContextMenu,
  trackMouseMove,
  handleMenuBackdrop,
  handleAddNode,
  handleNodeActionTap,
  handlePortMenuSelect
})
</script>

<template>
  <!-- 节点内容/属性编辑（attributetool） -->
  <HbCanvasAttributetoolNodeEdit v-model="nodeEditVisible" :node="editingNode" :upload="uploadFile" @confirm="handleNodeEditConfirm" />

  <!-- 超级故事板详情（B 模式）：画布内渲染标题/收起/tab 外壳，内容区由 HTML 覆盖组件展示与编辑 -->
  <HbCanvasStoryboardDetailEditor
    :rect="sbDetailRect"
    :node="sbDetailNode"
    :zoom="sbDetailZoom"
    :preview-mode="props.manager.previewMode"
    @save="handleStoryboardDetailSave"
    @drop-media="handleStoryboardMediaDrop"
    @generate-image="handleStoryboardGenerateImage"
    @generate-video="handleStoryboardGenerateVideo"
    @request-models="handleStoryboardRequestModels"
    @model-change="handleStoryboardModelChange"
    @resolution-change="handleStoryboardResolutionChange"
    @image-ratio-change="handleStoryboardImageRatioChange"
    @upload="handleStoryboardUpload"
    @pick-canvas-media="handleStoryboardPickCanvasMedia"
    @composite="handleStoryboardComposite"
    @refine="handleStoryboardRefine"
  />

  <!-- 生成历史平铺展开面板（文本/图像/视频/音频基础节点）：点击卡片左上角扇面展开 -->
  <HbCanvasDlgToolGenHistory
    :rect="genHistoryRect"
    :kind="genHistoryKind"
    :entries="genHistoryEntries"
    :current-id="genHistoryCurrentId"
    :zoom="genHistoryZoom"
    :preview-mode="props.manager.previewMode"
    @apply="handleGenHistoryApply"
    @remove="handleGenHistoryRemove"
    @clear="handleGenHistoryClear"
    @close="closeGenHistoryPanel"
  />

  <!-- 图像裁剪快捷工具 -->
  <HbCanvasQuicktoolImageCut v-model="cropDialogVisible" :node="cropNode" @confirm="handleCropConfirm" />

  <!-- 宫格切分快捷工具 -->
  <HbCanvasQuicktoolImageSplit v-model="splitDialogVisible" :node="splitNode" @confirm="handleSplitConfirm" />

  <!-- 多角度快捷工具 -->
  <HbCanvasQuicktoolImageMultiangle
    v-model="multiangleDialogVisible"
    :node="multiangleNode"
    @confirm="handleMultiangleGenerate"
  />

  <!-- 打光快捷工具 -->
  <HbCanvasQuicktoolImageLight
    v-model="lightDialogVisible"
    :node="lightNode"
    :generate="generateLight"
    @confirm="handleLightConfirm"
  />

  <!-- 视频裁剪快捷工具 -->
  <HbCanvasQuicktoolVideoCut v-model="videoCutDialogVisible" :node="videoCutNode" @confirm="handleVideoCutConfirm" />

  <!-- 视频超分快捷工具 -->
  <HbCanvasQuicktoolVideoSuperResolution
    v-model="videoSuperresDialogVisible"
    :node="videoSuperresNode"
    @confirm="handleVideoSuperresConfirm"
  />

  <!-- 去除字幕快捷工具 -->
  <HbCanvasQuicktoolVideoRemoveSubtitle
    v-model="videoRemoveSubtitleDialogVisible"
    :node="videoRemoveSubtitleNode"
    @confirm="handleVideoRemoveSubtitleConfirm"
  />

  <!-- 音视频分离快捷工具 -->
  <HbCanvasQuicktoolVideoSeparate
    v-model="videoSeparateDialogVisible"
    :node="videoSeparateNode"
    @confirm="handleVideoSeparateConfirm"
  />

  <!-- 添加字幕快捷工具 -->
  <HbCanvasQuicktoolVideoSubtitle
    v-model="videoSubtitleDialogVisible"
    :node="videoSubtitleNode"
    @confirm="handleVideoSubtitleConfirm"
  />

  <!-- 文本编辑弹窗 -->
  <HbCanvasDlgTextEdit v-model="textEditVisible" :node="textEditNode" @confirm="handleTextEditConfirm" />

  <!-- 节点标题就地重命名（attributetool） -->
  <HbCanvasAttributetoolNodeTitle
    v-if="titleEditor.visible"
    :model-value="titleEditor.name"
    :rect="titleEditor.rect"
    @confirm="handleTitleConfirm"
    @cancel="handleTitleCancel"
  />

  <!-- 右键/双击上下文菜单 -->
  <HbCanvasDlgContextMenu
    v-model="contextMenuVisible"
    :x="contextMenuX"
    :y="contextMenuY"
    :items="contextMenuItems"
    @backdrop-click="handleMenuBackdrop"
  />

  <!-- 端子弧形快捷菜单：悬停连接端子时显示，点击创建节点并连线 -->
  <HbCanvasDlgToolPortMenu :info="portMenuInfo" @select="handlePortMenuSelect" @close="closePortMenu" />

  <!-- 多选节点快捷菜单：>=2 个节点被选中时，快捷对齐/成组 -->
  <HbCanvasDlgToolMultiselectMenu
    v-if="multiSelMenuVisible"
    :x="multiSelMenuX"
    :y="multiSelMenuY"
    :group-disabled="multiSelGroupDisabled"
    :align-disabled="multiSelAlignDisabled"
    :show-add-to-conversation="addToConversationInQuickMenu"
    @align-select="handleMultiSelAlign"
    @group="handleMultiSelGroup"
    @add-to-conversation="handleMultiSelAddToConversation"
  />
  <!-- 3D 模型卡片视口：悬停 3D 模型节点后覆盖在卡片上，失焦截帧写回封面 -->
  <Teleport to="body">
    <HbCanvasModel3dViewer
      ref="model3dViewerRef"
      :rect="model3dRect"
      :url="model3dUrl"
      :visible="model3dVisible"
      @pointer-enter="handleModel3dPointerEnter"
      @pointer-leave="handleModel3dPointerLeave"
    />
  </Teleport>
</template>
