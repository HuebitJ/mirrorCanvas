<script setup lang="ts">
/**
 * 3D 导演台弹窗
 * - 基于 three.js 的独立 3D 场景编排工具
 * - 支持角色/相机摆放、属性调节、视角切换、截图导出到画布
 */
import { ref, watch, nextTick, computed } from 'vue'
import { ElMessage } from 'element-plus'
import { RefreshLeft, RefreshRight, User, UserFilled } from '@element-plus/icons-vue'
import HbCanvasPlugToolHeader from './hbcanvas-plug-tool-header.vue'
import { DirectorScene } from '../core/tools/director-console/director-scene'
import { GifEncoder } from '../core/tools/director-console/gif-encoder'
import type {
  DirectorActor,
  DirectorAnimProperty,
  DirectorAnimationTrack,
  DirectorCamera,
  DirectorCompleteResult,
  DirectorEnvironment,
  DirectorGeometry,
  DirectorGeometryKind,
  DirectorKeyframe,
  DirectorObject,
  DirectorObjectType,
  DirectorTransformMode
} from '../core/tools/director-console/director-types'

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  complete: [result: DirectorCompleteResult]
}>()

const canvasWrapRef = ref<HTMLDivElement | null>(null)
const scene = new DirectorScene()

const objects = ref<DirectorObject[]>([])
const selectedId = ref<string | null>(null)
const transformMode = ref<DirectorTransformMode>('translate')
const isCameraView = ref(false)
const renamingId = ref<string | null>(null)
const renameValue = ref('')

const environment = ref<DirectorEnvironment>(scene.getEnvironment())

// 选中对象的变换值
const position = ref({ x: 0, y: 0, z: 0 })
const rotation = ref({ x: 0, y: 0, z: 0 })
const scale = ref({ x: 1, y: 1, z: 1 })
const objectColor = ref('#ffffff')
/** 选中模型角色的模型种类（男/女） */
const actorModelKind = ref<'male' | 'female'>('male')
const cameraFov = ref(50)
const cameraNear = ref(0.1)
const cameraFar = ref(100)

// 时间轴 / 动画状态
const isPlaying = ref(false)
const currentTime = ref(0)
const animDuration = ref(120)
const animTracks = ref<DirectorAnimationTrack[]>([])
const tlTracksRef = ref<HTMLDivElement | null>(null)
const tlNamesRef = ref<HTMLDivElement | null>(null)
/** 时间轴显示尺度（像素/秒）：控制缩放。数值越小，同一宽度可显示的秒数越多（可看分钟级） */
const pxPerSec = ref(24)
/** 显示密度上下限，防止缩放过界 */
const MIN_PX_PER_SEC = 2
const MAX_PX_PER_SEC = 300
/** 当前要记录/删除关键帧的动画属性（位置/视角/焦点） */
const activeAnimProperty = ref<DirectorAnimProperty>('position')
/** 相机焦点目标（属性面板） */
const cameraFocus = ref({ x: 0, y: 1, z: 0 })

/** 右侧面板分段切换：属性 / 场景（选中对象变化不影响 tab 选择） */
const rightTab = ref<'props' | 'scene'>('props')
/** 相机焦点「视口调整」模式（同步自 scene.isFocusEditMode） */
const focusEditActive = ref(false)
/** 撤销/重做可用性（同步自 scene.canUndo/canRedo） */
const canUndo = ref(false)
const canRedo = ref(false)

/** 移动轨迹绘制状态（同步自 scene.getPathDrawState） */
const pathState = ref<{ drawing: boolean; objectId: string | null; objectName: string; count: number }>({
  drawing: false,
  objectId: null,
  objectName: '',
  count: 0
})

/** 「画轨迹」工具形态：折线 / 曲线（同步自 scene.getPathShape） */
const pathShape = ref<'polyline' | 'curve'>('polyline')
/** 当前在编辑的轨迹节点（同步自 scene.getPathNodeEditing） */
const pathNodeEditing = ref<{ objectId: string; index: number } | null>(null)

/** 时间轴上选中的关键帧（用于高亮、显示数值、Delete 删除） */
const selectedKf = ref<{ objectId: string; property: DirectorAnimProperty; time: number } | null>(null)
/** 拖动关键帧改时间时的拖动状态 */
interface KfDragState {
  objectId: string
  property: DirectorAnimProperty
  fromTime: number
}
let kfDrag: KfDragState | null = null

/** 各属性的显示名与图标色 */
const ANIM_PROPERTY_META: { prop: DirectorAnimProperty; label: string; color: string }[] = [
  { prop: 'position', label: '位置', color: '#4c8dff' },
  { prop: 'view', label: '视角', color: '#4cd9a8' },
  { prop: 'focus', label: '焦点', color: '#ff9f43' }
]

/** 场景几何体工具栏 */
/** 几何体按钮的线框小图标（16×16 SVG，stroke 走 currentColor 由外层 color 上色） */
const GEO_ICON_ATTRS = `xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"`
const GEOMETRY_TOOLS: { kind: DirectorGeometryKind; label: string; icon: string }[] = [
  {
    kind: 'box',
    label: '立方体',
    icon: `<svg ${GEO_ICON_ATTRS}><path d="M8 1.8 14 4.8v6.4l-6 3-6-3V4.8z"/><path d="M2 4.8l6 3 6-3M8 7.8v6.4"/></svg>`
  },
  {
    kind: 'sphere',
    label: '球体',
    icon: `<svg ${GEO_ICON_ATTRS}><circle cx="8" cy="8" r="6.2"/><ellipse cx="8" cy="8" rx="6.2" ry="2.4"/></svg>`
  },
  {
    kind: 'cylinder',
    label: '圆柱',
    icon: `<svg ${GEO_ICON_ATTRS}><ellipse cx="8" cy="3.8" rx="5" ry="1.8"/><path d="M3 3.8v8.4c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V3.8"/></svg>`
  },
  {
    kind: 'cone',
    label: '圆锥',
    icon: `<svg ${GEO_ICON_ATTRS}><path d="M8 1.6 13 12.4M8 1.6 3 12.4"/><ellipse cx="8" cy="12.4" rx="5" ry="1.9"/></svg>`
  },
  {
    kind: 'torus',
    label: '圆环',
    icon: `<svg ${GEO_ICON_ATTRS}><circle cx="8" cy="8" r="6.2"/><circle cx="8" cy="8" r="2.5"/></svg>`
  },
  {
    kind: 'plane',
    label: '平板',
    icon: `<svg ${GEO_ICON_ATTRS}><path d="M1.8 9.4 5.2 5.8h9l-3.4 3.6z"/><path d="M1.8 9.4v2.2h9V9.4"/><path d="M10.8 9.4l3.4-3.6v2.2l-3.4 3.6"/></svg>`
  }
]

const selectedObject = computed<DirectorObject | null>(() => {
  if (!selectedId.value) return null
  return scene.getObject(selectedId.value) || null
})

/** 同步 UI 状态 */
function syncUI() {
  objects.value = scene.getObjects()
  selectedId.value = scene.getSelectedId()
  isCameraView.value = scene.isCameraView()

  // 时间轴状态（播放中每帧都会走到这里）
  isPlaying.value = scene.isPlaying()
  currentTime.value = scene.getCurrentTime()
  animDuration.value = scene.getAnimationDuration()
  animTracks.value = scene.getAllTracks()
  pathState.value = scene.getPathDrawState()
  pathShape.value = scene.getPathShape()
  pathNodeEditing.value = scene.getPathNodeEditing()

  // 撤销/重做可用性 + 焦点编辑模式
  canUndo.value = scene.canUndo()
  canRedo.value = scene.canRedo()
  focusEditActive.value = scene.isFocusEditMode()

  const obj = selectedObject.value
  if (obj) {
    const t = scene.getTransform(obj.id)
    if (t) {
      position.value = { x: round(t.position.x), y: round(t.position.y), z: round(t.position.z) }
      rotation.value = {
        x: round(radToDeg(t.rotation.x)),
        y: round(radToDeg(t.rotation.y)),
        z: round(radToDeg(t.rotation.z))
      }
      scale.value = { x: round(t.scale.x), y: round(t.scale.y), z: round(t.scale.z) }
    }
    if (obj.type === 'actor') {
      objectColor.value = (obj as DirectorActor).color
      actorModelKind.value = (obj as DirectorActor).modelKind ?? 'male'
    } else if (obj.type === 'geometry') {
      objectColor.value = (obj as DirectorGeometry).color
    } else {
      const cam = obj as DirectorCamera
      cameraFov.value = cam.fov
      cameraNear.value = cam.near
      cameraFar.value = cam.far
      const focus = scene.getCameraFocus(obj.id)
      if (focus) {
        cameraFocus.value = {
          x: round(focus.x),
          y: round(focus.y),
          z: round(focus.z)
        }
      }
    }
  }
  environment.value = scene.getEnvironment()
}

/** 当前选中对象可选动画属性 */
function selectedProperties(): DirectorAnimProperty[] {
  const obj = selectedObject.value
  if (!obj) return ['position']
  if (obj.type === 'camera') return ['position', 'view', 'focus']
  return ['position', 'view']
}

function round(n: number) {
  return Math.round(n * 1000) / 1000
}

function radToDeg(rad: number) {
  return (rad * 180) / Math.PI
}

let unsubscribe: (() => void) | null = null
let sceneAttached = false
let keydownAttached = false

/** 初始化 3D 场景并绑定变更/键盘监听（重复调用安全） */
function attachScene(container: HTMLElement) {
  if (sceneAttached) return
  scene.init(container)
  unsubscribe = scene.onChange(() => syncUI())
  window.addEventListener('keydown', onKeyDown)
  sceneAttached = true
  keydownAttached = true
  syncUI()
  // 首次打开时按完整时长适配显示尺度
  nextTick(() => fitTimeline())
}

/** 关闭弹窗：解绑监听并释放 3D 场景 */
function detachScene() {
  sceneAttached = false
  unsubscribe?.()
  unsubscribe = null
  if (keydownAttached) {
    window.removeEventListener('keydown', onKeyDown)
    keydownAttached = false
  }
  scene.dispose()
}

watch(
  () => props.modelValue,
  async val => {
    if (val) {
      await nextTick()
      if (canvasWrapRef.value) attachScene(canvasWrapRef.value)
    } else {
      detachScene()
    }
  },
  // 弹窗可能在挂载时已是打开状态（如恢复上次视图），需要立即初始化一次
  { immediate: true }
)

// el-dialog 配置了 destroy-on-close，内容容器可能晚于 modelValue 一帧挂载：等容器真正出现后再初始化
watch(
  canvasWrapRef,
  el => {
    if (el && props.modelValue) attachScene(el)
  },
  { flush: 'post' }
)

watch(transformMode, mode => {
  scene.setTransformMode(mode)
})

// 选中对象类型变化时，若当前属性不再适用（如相机才有「焦点」），重置回「位置」
watch(selectedObject, obj => {
  if (obj && !selectedProperties().includes(activeAnimProperty.value)) {
    activeAnimProperty.value = 'position'
  }
})

function close() {
  emit('update:modelValue', false)
}

function handleAddActor(kind?: 'male' | 'female') {
  scene.addActor(undefined, kind)
}

function handleAddCamera() {
  scene.addCamera()
}

function handleAddGeometry(kind: DirectorGeometryKind) {
  scene.addGeometry(kind)
}

function handleDelete() {
  if (!selectedId.value) return
  scene.removeObject(selectedId.value)
}

function handleSelect(id: string) {
  scene.selectObject(id)
}

function startRename(obj: DirectorObject) {
  renamingId.value = obj.id
  renameValue.value = obj.name
}

function confirmRename(id: string) {
  const name = renameValue.value.trim()
  if (name) scene.setObjectName(id, name)
  renamingId.value = null
}

function handleObjectColorChange(color: string | null) {
  const id = selectedId.value
  if (!id || !color) return
  scene.setObjectColor(id, color)
}

function handleActorModelKindChange(kind: 'male' | 'female') {
  const id = selectedId.value
  if (!id) return
  scene.setActorModelKind(id, kind)
}

/** 让选中角色正面朝向当前镜头（相机移动后也可随时校正） */
function handleFaceActorToCamera() {
  const id = selectedId.value
  if (!id) return
  scene.faceActorToCamera(id)
  syncUI()
}

function handleCameraPropChange() {
  const id = selectedId.value
  if (!id) return
  scene.setCameraFov(id, cameraFov.value)
  scene.setCameraNear(id, cameraNear.value)
  scene.setCameraFar(id, cameraFar.value)
}

function updateTransformFromUI() {
  const id = selectedId.value
  if (!id) return
  scene.setTransform(id, {
    position: position.value,
    rotation: rotation.value,
    scale: scale.value
  })
}

function handleEnvironmentChange() {
  scene.setEnvironment(environment.value)
}

/** 视角 Tab 切换：导演视角 / 相机视角 */
function handleViewTab(view: 'director' | 'camera') {
  if (view === 'director') {
    if (isCameraView.value) scene.exitCameraView()
    return
  }
  // 相机视角：优先用当前选中的相机，否则自动选场景中第一个相机
  const selected = selectedId.value ? scene.getObject(selectedId.value) : null
  let cameraId: string | null = selected && selected.type === 'camera' ? selectedId.value : null
  if (!cameraId) {
    const cam = objects.value.find(o => o.type === 'camera')
    if (!cam) {
      ElMessage.info('场景中还没有相机，请先添加')
      return
    }
    cameraId = cam.id
    scene.selectObject(cameraId)
  }
  scene.setCameraView(cameraId)
}

function takeScreenshot() {
  const dataUrl = scene.takeScreenshot()
  if (!dataUrl) {
    ElMessage.error('截图失败')
    return
  }
  emit('complete', { kind: 'image', dataUrl })
  close()
}

/** 正在导出的类型（用于按钮 loading/禁用） */
const exporting = ref<'gif' | 'video' | null>(null)

/** 待确认的导出请求（打开起止时间选择弹窗） */
const exportPending = ref<'gif' | 'video' | null>(null)
/** 导出区间：起始秒 / 结束秒 / 动画总时长 */
const rangeStart = ref(0)
const rangeEnd = ref(0)
const rangeTotal = ref(0)

/** 点击导出 GIF/视频：先弹出区间选择，确认后再导出 */
function openExport(kind: 'gif' | 'video') {
  if (exporting.value) return
  if (scene.isPlaying()) {
    ElMessage.info('请先暂停播放再导出')
    return
  }
  if (kind === 'video' && typeof MediaRecorder === 'undefined') {
    ElMessage.error('当前环境不支持视频录制')
    return
  }
  rangeTotal.value = scene.getAnimationDuration()
  rangeStart.value = 0
  rangeEnd.value = rangeTotal.value
  exportPending.value = kind
}

function cancelExport() {
  exportPending.value = null
}

function confirmExport() {
  const kind = exportPending.value
  exportPending.value = null
  if (kind === 'gif') void runGifExport(rangeStart.value, rangeEnd.value)
  else void runVideoExport(rangeStart.value, rangeEnd.value)
}



/** 挑选一个浏览器支持的录制容器/编码 */
function supportedVideoMime(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4']
  for (const t of candidates) {
    if (MediaRecorder.isTypeSupported(t)) return t
  }
  return ''
}

/** 导出 GIF 动图：在 [start, end] 区间内按帧离线步进渲染 + GIF89a 编码 */
async function runGifExport(start: number, end: number) {
  if (exporting.value) return
  exporting.value = 'gif'
  await nextTick()
  try {
    const canvas = scene.getCanvas()
    if (!canvas) {
      ElMessage.error('未获取到场景画布')
      return
    }
    scene.stop()
    const aspect = canvas.height > 0 ? canvas.width / canvas.height : 1.777
    const width = 420
    const height = Math.max(1, Math.round(width / aspect))
    const fps = 12
    // 区间时长，限制 GIF 时长/体积（最长 24s）
    const duration = Math.min(end - start, 24)
    const frames = Math.max(1, Math.round(duration * fps))
    const off = document.createElement('canvas')
    off.width = width
    off.height = height
    const ctx = off.getContext('2d')!
    const gif = new GifEncoder(width, height)
    for (let i = 0; i < frames; i++) {
      const t = frames === 1 ? start : start + (i / (frames - 1)) * duration
      // scene 侧以导演视角 + 完整动画（含镜头切入）渲染该帧
      scene.renderFrameToCanvas(off, t, width, height, i === 0)
      gif.addFrame(ctx.getImageData(0, 0, width, height).data, Math.round(1000 / fps))
      if (i % 8 === 7) await new Promise(r => requestAnimationFrame(r)) // 让出主线程，保持 UI 响应
    }
    // 复位：把场景恢复回导演视角 / 启用轨道控制，再停到时间 0
    scene.renderFrameToCanvas(off, 0, 1, 1, true)
    scene.stop()
    // 双向绑定：将 GIF 文件回传给外部，由外部接管上传与落位（不做本地下载）
    emit('complete', {
      kind: 'gif',
      file: new File([gif.toUint8Array()], `导演台-${Date.now()}.gif`, { type: 'image/gif' }),
    })
    ElMessage.success('GIF 导出完成')
  } catch (e) {
    console.error(e)
    ElMessage.error('GIF 导出失败')
  } finally {
    exporting.value = null
  }
}

/** 导出视频（webm/mp4）：在 [start, end] 区间内复用时序播放 + captureStream 实时录制 */
async function runVideoExport(start: number, end: number) {
  if (exporting.value) return
  exporting.value = 'video'
  const mime = supportedVideoMime()
  const canvas = scene.getCanvas()
  if (!mime || !canvas) {
    exporting.value = null
    ElMessage.error('浏览器不支持可用视频编码')
    return
  }
  try {
    scene.stop()
    scene.setFrustumLineOpacity(0.1) // 导出视频时对视锥线调淡，避免录制画面线过重
    const stream = canvas.captureStream(30)
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 })
    const chunks: BlobPart[] = []
    rec.ondataavailable = (e: BlobEvent) => {
      if (e.data && e.data.size) chunks.push(e.data)
    }
    const stopped = new Promise<Blob>(res => {
      rec.onstop = () => res(new Blob(chunks, { type: mime }))
    })
    rec.start(300)
    scene.seek(start) // 跳到导出区间起点
    scene.play()
    // 等待播放推进到区间结束点（主动 pause 停止，超过最终末尾 playTick 也会自动 pause）。
    // 以 min(end, duration) 为退出目标：避免结束点超过动画总时长时轮询永不满足、定时器残留且漏发 complete
    const endPoint = Math.min(end, scene.getAnimationDuration())
    await new Promise<void>(resolve => {
      const timer = setInterval(() => {
        if (scene.getCurrentTime() >= endPoint - 0.05 || !scene.isPlaying()) {
          scene.pause()
          clearInterval(timer)
          resolve()
        }
      }, 80)
    })
    setTimeout(() => {
      try {
        rec.stop()
      } catch {
        /* ignore */
      }
    }, 100)
    const blob = await stopped
    stream.getTracks().forEach(t => t.stop())
    const ext = mime.includes('mp4') ? 'mp4' : 'webm'
    // 双向绑定：将视频文件回传给外部，由外部接管上传与落位（不做本地下载）
    emit('complete', {
      kind: 'video',
      file: new File([blob], `导演台-${Date.now()}.${ext}`, { type: mime }),
    })
    ElMessage.success('视频导出完成')
  } catch (e) {
    console.error(e)
    ElMessage.error('视频导出失败')
  } finally {
    exporting.value = null
    scene.stop()
    scene.setFrustumLineOpacity() // 恢复视锥线基准透明度
  }
}

function objectIcon(type: DirectorObjectType) {
  if (type === 'actor') return 'UserFilled'
  if (type === 'geometry') return 'Box'
  return 'VideoCamera'
}

// ==================== 时间轴 / 动画 ====================

/** 播放头横向位置（像素） */
const playheadX = computed(() => currentTime.value * pxPerSec.value)

/** 时间轴内容总宽度（像素）：分钟级时长也能横向滚动浏览 */
const contentWidthPx = computed(() => Math.max(animDuration.value * pxPerSec.value, 1))

/** 选择使相邻「主」刻度间距 ≈80px 的友好步长 */
function niceTickStep(pps: number): number {
  const raw = 80 / pps
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 180, 300, 600]
  for (const s of steps) if (s >= raw - 1e-6) return s
  return steps[steps.length - 1]
}

/** 标尺刻度：主刻度带文字标签，主刻度之间插细分刻度（间距约为 1/5 主步长） */
const rulerTicks = computed<{ t: number; major: boolean }[]>(() => {
  const dur = animDuration.value
  const majorStep = niceTickStep(pxPerSec.value)
  const minorStep = Math.max(niceTickStep(pxPerSec.value * 5), 1)
  const ticks: { t: number; major: boolean }[] = []
  for (let t = 0; t <= dur + 1e-6; t += minorStep) {
    const major = Math.abs(t % majorStep) < 1e-6
    // 避免 minor 与 major 重叠导致重复刻度
    const last = ticks[ticks.length - 1]
    if (last && Math.abs(last.t - t) < 1e-6) {
      if (major) last.major = true
      continue
    }
    ticks.push({ t, major })
  }
  return ticks
})

/** 刻度文本：≥60s 显示 m:ss 格式 */
function tickLabel(t: number): string {
  if (t < 60) return `${Math.round(t)}s`
  const m = Math.floor(t / 60)
  const s = Math.round(t % 60)
  return s === 0 ? `${m}m` : `${m}m${s}s`
}

/** 适配：让完整动画时长恰好铺满可见区 */
function fitTimeline() {
  const el = tlTracksRef.value
  if (!el) return
  const w = el.clientWidth
  if (w <= 0 || animDuration.value <= 0) return
  pxPerSec.value = Math.min(Math.max(w / animDuration.value, MIN_PX_PER_SEC), MAX_PX_PER_SEC)
  el.scrollLeft = 0
}

function zoomIn() {
  pxPerSec.value = Math.min(pxPerSec.value * 1.25, MAX_PX_PER_SEC)
}
function zoomOut() {
  pxPerSec.value = Math.max(pxPerSec.value / 1.25, MIN_PX_PER_SEC)
}

/**
 * 时间轴展示用轨道列表：
 * 真实轨道 + （选中对象还没有轨道时）追加一条虚拟轨道，让用户能先选属性再记录第一个关键帧。
 */
const displayTracks = computed<DirectorAnimationTrack[]>(() => {
  const tracks = animTracks.value
  const sel = selectedObject.value
  if (sel && !tracks.some(t => t.objectId === sel.id)) {
    return [
      ...tracks,
      {
        objectId: sel.id,
        objectName: sel.name,
        start: currentTime.value,
        end: currentTime.value + 3,
        properties: selectedProperties(),
        lanes: []
      }
    ]
  }
  return tracks
})

/** 对象是否已有真实轨道（虚拟轨道不画时长条） */
function hasRealTrack(track: DirectorAnimationTrack): boolean {
  return animTracks.value.some(t => t.objectId === track.objectId)
}

/** 某属性子轨道的关键帧（无则空数组） */
function keyframesOf(track: DirectorAnimationTrack, prop: DirectorAnimProperty): DirectorKeyframe[] {
  return track.lanes.find(l => l.property === prop)?.keyframes ?? []
}

/** 属性当前值文本（实时插值展示，如「2.53, 0.2, 18」） */
function propertyValueText(objectId: string, prop: DirectorAnimProperty): string {
  const v = scene.getPropertyValue(objectId, prop)
  if (!v) return ''
  const f = (n: number) => {
    const s = n.toFixed(2).replace(/\.?0+$/, '')
    return s === '-0' ? '0' : s
  }
  return `${f(v.x)}, ${f(v.y)}, ${f(v.z)}`
}

/** 属性元信息查找 */
function propertyMeta(prop: DirectorAnimProperty) {
  return ANIM_PROPERTY_META.find(m => m.prop === prop)!
}

function togglePlay() {
  if (isPlaying.value) {
    scene.pause()
    return
  }
  if (!animTracks.value.length) {
    ElMessage.info('请先选中对象，摆好姿势后点「记录关键帧」')
    return
  }
  scene.play()
}

function handleStop() {
  scene.stop()
}

function handleSeek(time: number) {
  scene.seek(time)
  currentTime.value = scene.getCurrentTime()
}

function handleAddKeyframe() {
  const id = selectedId.value
  if (!id) return
  if (scene.addKeyframe(id, activeAnimProperty.value, currentTime.value)) {
    ElMessage.success(`已在 ${currentTime.value.toFixed(1)}s 记录「${propertyMeta(activeAnimProperty.value).label}」关键帧`)
  }
}

function handleRemoveKeyframe() {
  const id = selectedId.value
  if (!id) return
  if (!scene.removeKeyframe(id, activeAnimProperty.value, currentTime.value)) {
    ElMessage.info('当前时间点附近没有该属性关键帧')
  }
}

/** 该对象是否为相机（用于是否显示「切入」轨道） */
function isCameraTrack(track: DirectorAnimationTrack): boolean {
  const obj = scene.getObject(track.objectId)
  return !!obj && obj.type === 'camera'
}

/** 某相机当前的切入时间点（升序），用于渲染「切入」轨道上的 marker */
function cameraCutsOf(objectId: string): number[] {
  return scene.cameraCutsOf(objectId)
}

/** 切入 marker 拖动状态 */
interface CutDragState {
  objectId: string
  fromTime: number
}
let cutDrag: CutDragState | null = null

/** 按下切入 marker：只记录拖动起点（不 seek 到该时间，避免误跳播放头） */
function onCutDown(_e: PointerEvent, track: DirectorAnimationTrack, at: number) {
  handleSelect(track.objectId)
  cutDrag = { objectId: track.objectId, fromTime: at }
  window.addEventListener('pointermove', onCutMove)
  window.addEventListener('pointerup', onCutUp)
}

function onCutMove(e: PointerEvent) {
  if (!cutDrag) return
  const toTime = tlTimeFromClientX(e.clientX)
  if (Math.abs(toTime - cutDrag.fromTime) < 0.05) return
  if (scene.moveCameraCut(cutDrag.objectId, cutDrag.fromTime, toTime)) {
    cutDrag.fromTime = toTime
    syncUI()
  }
}

function onCutUp() {
  if (!cutDrag) return
  cutDrag = null
  window.removeEventListener('pointermove', onCutMove)
  window.removeEventListener('pointerup', onCutUp)
}

/** 双击「切入」轨道空白：在该时间给相机开/关切入（已切则移除，否则加入） */
function onCutLaneDblClick(e: MouseEvent, track: DirectorAnimationTrack) {
  const target = e.target as HTMLElement | null
  if (target && target.classList && target.classList.contains('dc-tl-cut')) return
  const time = tlTimeFromClientX(e.clientX)
  const has = scene.cameraCutAt(track.objectId, time)
  if (scene.setCameraCutAt(track.objectId, time, !has)) {
    syncUI()
    ElMessage.success(
      has
        ? `已移除「${track.objectName}」在 ${time.toFixed(2)}s 的切入`
        : `已加入「${track.objectName}」于 ${time.toFixed(2)}s 切入机位`
    )
  }
}

/** 关键帧是否处于选中态（用于菱形点高亮） */
function isSelectedKf(objectId: string, prop: DirectorAnimProperty, kf: DirectorKeyframe): boolean {
  const s = selectedKf.value
  return !!s && s.objectId === objectId && s.property === prop && Math.abs(s.time - kf.time) < 0.01
}

/** 选中的关键帧数值（供展示） */
const selectedKfValue = computed<{ x: number; y: number; z: number } | null>(() => {
  const s = selectedKf.value
  if (!s) return null
  const track = animTracks.value.find(t => t.objectId === s.objectId)
  const kf = track ? keyframesOf(track, s.property).find(k => Math.abs(k.time - s.time) < 0.01) : undefined
  return kf?.value ?? null
})

/** 选中关键帧的展示文本，如「位置 @ 2.00s：1, 0, -2.5」 */
const selectedKfValueText = computed(() => {
  const s = selectedKf.value
  if (!s) return ''
  const v = selectedKfValue.value
  if (!v) return ''
  const f = (n: number) => {
    const t = n.toFixed(2).replace(/\.?0+$/, '')
    return t === '-0' ? '0' : t
  }
  return `${propertyMeta(s.property).label} @ ${s.time.toFixed(2)}s：${f(v.x)}, ${f(v.y)}, ${f(v.z)}`
})

/** 双击属性行空白处：在（该位置的）时间点添加该属性关键帧，值取当前姿态 */
function onLaneDblClick(e: MouseEvent, track: DirectorAnimationTrack, prop: DirectorAnimProperty) {
  const target = e.target as HTMLElement | null
  if (target && target.classList && target.classList.contains('dc-tl-kf')) return
  const time = tlTimeFromClientX(e.clientX)
  handleSelect(track.objectId)
  activeAnimProperty.value = prop
  handleSeek(time)
  if (scene.addKeyframe(track.objectId, prop, time)) {
    selectedKf.value = { objectId: track.objectId, property: prop, time }
    syncUI()
    ElMessage.success(`已双击添加「${propertyMeta(prop).label}」关键帧 @ ${time.toFixed(2)}s`)
  }
}

/** 按下关键帧：选中 + 播放头跳到该帧 + 开始可能的拖动 */
function onKfDown(e: PointerEvent, track: DirectorAnimationTrack, prop: DirectorAnimProperty, kf: DirectorKeyframe) {
  selectedKf.value = { objectId: track.objectId, property: prop, time: kf.time }
  handleSelect(track.objectId)
  activeAnimProperty.value = prop
  handleSeek(kf.time)
  kfDrag = { objectId: track.objectId, property: prop, fromTime: kf.time }
  window.addEventListener('pointermove', onKfMove)
  window.addEventListener('pointerup', onKfUp)
}

function onKfMove(e: PointerEvent) {
  if (!kfDrag) return
  const toTime = tlTimeFromClientX(e.clientX)
  if (Math.abs(toTime - kfDrag.fromTime) < 0.05) return
  if (scene.moveKeyframe(kfDrag.objectId, kfDrag.property, kfDrag.fromTime, toTime)) {
    kfDrag.fromTime = toTime
    selectedKf.value = { objectId: kfDrag.objectId, property: kfDrag.property, time: toTime }
  }
}

function onKfUp() {
  if (!kfDrag) return
  kfDrag = null
  window.removeEventListener('pointermove', onKfMove)
  window.removeEventListener('pointerup', onKfUp)
}

/** Delete / Backspace 删除选中关键帧或选中对象；Ctrl+Z/Ctrl+Shift+Z/Ctrl+Y 撤销重做 */
function onKeyDown(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
  // 撤销/重做快捷键：播放中忽略；阻断冒泡避免画布撤销误触发
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const key = e.key.toLowerCase()
    if (key === 'z' || key === 'y') {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!isPlaying.value) {
        if (key === 'y' || e.shiftKey) scene.redo()
        else scene.undo()
        syncUI()
      }
      return
    }
  }
  // ESC：先结束轨迹绘制，再取消节点编辑
  if (e.key === 'Escape') {
    if (scene.isPathDrawing()) {
      e.preventDefault()
      scene.endPathDraw()
      syncUI()
      return
    }
    if (pathNodeEditing.value) {
      e.preventDefault()
      scene.cancelPathNodeEdit()
      syncUI()
      return
    }
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && selectedKf.value && !kfDrag) {
    e.preventDefault()
    const { objectId, property, time } = selectedKf.value
    if (scene.removeKeyframe(objectId, property, time)) {
      selectedKf.value = null
      syncUI()
    }
    return
  }
  // 没有选中关键帧时：Delete/Backspace 直接删除当前选中的场景对象（角色/相机/几何体）
  if (
    (e.key === 'Delete' || e.key === 'Backspace') &&
    selectedId.value &&
    !scene.isPathDrawing() &&
    !pathNodeEditing.value
  ) {
    e.preventDefault()
    scene.removeObject(selectedId.value)
    syncUI()
  }
}

/** 属性面板：更新相机焦点目标并让镜头对准 */
function handleCameraFocusChange() {
  const id = selectedId.value
  if (!id) return
  scene.setCameraFocus(id, cameraFocus.value)
  syncUI()
}

/** 切换相机焦点「视口调整」模式：gizmo 切到焦点代理，拖拽箭头改写焦点 */
function handleToggleFocusEdit() {
  if (!selectedId.value) return
  scene.setFocusEditMode(!scene.isFocusEditMode())
  syncUI()
}

/** 撤销 / 重做（播放中由 scene 内部拦截） */
function handleUndo() {
  scene.undo()
  syncUI()
}

function handleRedo() {
  scene.redo()
  syncUI()
}

/** 标尺/轨道区按下并拖动 = 拖动播放头 seek */
let tlSeeking = false

function tlTimeFromClientX(clientX: number): number {
  const el = tlTracksRef.value
  if (!el || animDuration.value <= 0) return 0
  const rect = el.getBoundingClientRect()
  const x = clientX - rect.left + el.scrollLeft
  return Math.min(Math.max(x / pxPerSec.value, 0), animDuration.value)
}

function onTimelinePointerDown(e: PointerEvent) {
  if (animDuration.value <= 0) return
  tlSeeking = true
  handleSeek(tlTimeFromClientX(e.clientX))
  window.addEventListener('pointermove', onTimelinePointerMove)
  window.addEventListener('pointerup', onTimelinePointerUp)
}

function onTimelinePointerMove(e: PointerEvent) {
  if (tlSeeking) handleSeek(tlTimeFromClientX(e.clientX))
}

function onTimelinePointerUp() {
  tlSeeking = false
  window.removeEventListener('pointermove', onTimelinePointerMove)
  window.removeEventListener('pointerup', onTimelinePointerUp)
}

// 名称列与轨道列保持垂直滚动同步
let tlSyncing = false
function syncNamesScroll() {
  if (tlSyncing || !tlNamesRef.value || !tlTracksRef.value) return
  tlSyncing = true
  tlNamesRef.value.scrollTop = tlTracksRef.value.scrollTop
  tlSyncing = false
}
function syncTracksScroll() {
  if (tlSyncing || !tlNamesRef.value || !tlTracksRef.value) return
  tlSyncing = true
  tlTracksRef.value.scrollTop = tlNamesRef.value.scrollTop
  tlSyncing = false
}

// ===================== 对象轨道（出现时长条）拖动 =====================

/** 对象轨道配色：按 objectId 散列到固定调色板 */
const OBJECT_COLORS = ['#7aa2ff', '#4cd9a8', '#ff8a5c', '#b388ff', '#ffd166', '#6ec6ff']
function trackColor(track: DirectorAnimationTrack): string {
  let h = 0
  for (let i = 0; i < track.objectId.length; i++) h = (h * 31 + track.objectId.charCodeAt(i)) >>> 0
  return OBJECT_COLORS[h % OBJECT_COLORS.length]
}

/** 为选中对象创建对象轨道（出现时长 3 秒） */
function handleAddTrack() {
  const id = selectedId.value
  if (!id) return
  const start = currentTime.value
  if (scene.addObjectTrack(id, start, start + 3)) {
    ElMessage.success(`已为「${selectedObject.value?.name ?? id}」创建对象轨道（${start.toFixed(1)}s 起）`)
  }
}

// ===================== 移动轨迹绘制 =====================

/** 切换「画轨迹」模式：再次点击则结束 */
function handleTogglePathDraw() {
  if (pathState.value.drawing) {
    scene.endPathDraw()
    syncUI()
    return
  }
  const id = selectedId.value
  if (!id) return
  if (scene.beginPathDraw(id)) {
    ElMessage.info(`轨迹绘制（${pathShape.value === 'curve' ? '曲线' : '折线'}）：点击地面依次放置路径点（间隔 1s，自动写入位置动画），可拖动相机后再点；完成后按「完成」或 ESC`)
    syncUI()
  }
}

/** 撤销最后一个路径点及其关键帧 */
function handleUndoPathPoint() {
  if (scene.undoPathPoint()) syncUI()
}

/** 结束绘制并保留轨迹线 */
function handleEndPathDraw() {
  const obj = pathState.value.objectName
  if (scene.endPathDraw()) {
    syncUI()
    ElMessage.success(`已为「${obj || '对象'}」生成移动轨迹，播放时将沿轨迹移动`)
  }
}

/** 切换轨迹形态（折线 / 曲线） */
function handleSetPathShape(shape: 'polyline' | 'curve') {
  if (pathShape.value === shape) return
  scene.setPathShape(shape)
  pathShape.value = shape
}

/** 取消节点编辑（退出后恢复对象 gizmo） */
function handleCancelPathNodeEdit() {
  if (scene.cancelPathNodeEdit()) syncUI()
}

type ObjDragMode = 'move' | 'start' | 'end'
let objDrag: { mode: ObjDragMode; id: string; startClientX: number; baseStart: number; baseEnd: number } | null = null

function onObjectClipStart(e: PointerEvent, track: DirectorAnimationTrack) {
  objDrag = { mode: 'move', id: track.objectId, startClientX: e.clientX, baseStart: track.start, baseEnd: track.end }
  window.addEventListener('pointermove', onObjectDragMove)
  window.addEventListener('pointerup', onObjectDragEnd)
}

function onObjectEdgeStart(e: PointerEvent, track: DirectorAnimationTrack, edge: 'start' | 'end') {
  objDrag = { mode: edge, id: track.objectId, startClientX: e.clientX, baseStart: track.start, baseEnd: track.end }
  window.addEventListener('pointermove', onObjectDragMove)
  window.addEventListener('pointerup', onObjectDragEnd)
}

function onObjectDragMove(e: PointerEvent) {
  if (!objDrag) return
  const delta = tlTimeFromClientX(e.clientX) - tlTimeFromClientX(objDrag.startClientX)
  if (objDrag.mode === 'move') {
    scene.moveObjectTrack(objDrag.id, objDrag.baseStart + delta)
  } else if (objDrag.mode === 'start') {
    scene.resizeObjectTrack(objDrag.id, objDrag.baseStart + delta, objDrag.baseEnd)
  } else {
    scene.resizeObjectTrack(objDrag.id, objDrag.baseStart, objDrag.baseEnd + delta)
  }
}

function onObjectDragEnd() {
  objDrag = null
  window.removeEventListener('pointermove', onObjectDragMove)
  window.removeEventListener('pointerup', onObjectDragEnd)
}

</script>

<template>
  <el-dialog
    :model-value="modelValue"
    fullscreen
    append-to-body
    destroy-on-close
    :close-on-click-modal="false"
    class="director-console-dlg"
    @update:model-value="close"
  >
    <div class="director-console">
      <!-- 顶栏（与画板、剪辑一致）：返回 / 标题 / 撤销重做 / 视角切换 / 导出 -->
      <HbCanvasPlugToolHeader
        title="3D 导演台"
        confirm-text="导出视频"
        :confirm-disabled="exporting !== null"
        :confirm-loading="exporting === 'video'"
        @back="close"
        @confirm="openExport('video')"
      >
        <template #left>
          <button
            class="dc-tool-btn"
            :disabled="!canUndo"
            :title="isPlaying ? '播放中不可撤销' : '撤销（Ctrl+Z）'"
            @click="handleUndo"
          >
            <el-icon :size="15"><RefreshLeft /></el-icon>
          </button>
          <button
            class="dc-tool-btn"
            :disabled="!canRedo"
            :title="isPlaying ? '播放中不可重做' : '重做（Ctrl+Shift+Z / Ctrl+Y）'"
            @click="handleRedo"
          >
            <el-icon :size="15"><RefreshRight /></el-icon>
          </button>
        </template>

        <!-- 视角切换 Tab -->
        <template #center>
          <div class="dc-view-tabs">
            <button
              class="dc-view-tab"
              :class="{ active: !isCameraView }"
              @click="handleViewTab('director')"
            >
              <el-icon><Monitor /></el-icon>
              <span>导演视角</span>
            </button>
            <button
              class="dc-view-tab"
              :class="{ active: isCameraView }"
              @click="handleViewTab('camera')"
            >
              <el-icon><VideoCamera /></el-icon>
              <span>相机视角</span>
            </button>
          </div>
        </template>

        <template #actions>
          <button class="tph-ghost" type="button" @click="takeScreenshot">
            <el-icon><Camera /></el-icon>
            <span>截图导出</span>
          </button>
          <button
            class="tph-ghost"
            type="button"
            :disabled="exporting !== null"
            @click="openExport('gif')"
          >
            <el-icon v-if="exporting !== 'gif'"><Film /></el-icon>
            <el-icon v-else class="dc-spin"><Loading /></el-icon>
            <span>{{ exporting === 'gif' ? '导出中' : '导出GIF' }}</span>
          </button>
        </template>
      </HbCanvasPlugToolHeader>

      <!-- 第二行：变换 / 对象 / 几何体 工具条（与画布工具栏同风格） -->
      <div class="dc-tools-bar">
          <div class="dc-tools-group">
            <span class="dc-tools-label">变换</span>
            <button
              class="dc-tool-btn"
              :class="{ active: transformMode === 'translate' }"
              title="移动"
              @click="transformMode = 'translate'"
            >
              <el-icon :size="15"><Rank /></el-icon>
            </button>
            <button
              class="dc-tool-btn"
              :class="{ active: transformMode === 'rotate' }"
              title="旋转"
              @click="transformMode = 'rotate'"
            >
              <el-icon :size="15"><RefreshRight /></el-icon>
            </button>
            <button
              class="dc-tool-btn"
              :class="{ active: transformMode === 'scale' }"
              title="缩放"
              @click="transformMode = 'scale'"
            >
              <el-icon :size="15"><ScaleToOriginal /></el-icon>
            </button>
          </div>

          <el-divider direction="vertical" class="dc-tools-divider" />

          <div class="dc-tools-group">
            <span class="dc-tools-label">对象</span>
            <button class="dc-tool-btn dc-tool-btn--text" title="添加男角色" @click="handleAddActor('male')">
              <el-icon><User /></el-icon>
              <span>男角色</span>
            </button>
            <button class="dc-tool-btn dc-tool-btn--text" title="添加女角色" @click="handleAddActor('female')">
              <el-icon><UserFilled /></el-icon>
              <span>女角色</span>
            </button>
            <button class="dc-tool-btn dc-tool-btn--text" title="添加相机" @click="handleAddCamera">
              <el-icon><VideoCamera /></el-icon>
              <span>相机</span>
            </button>
          </div>

          <el-divider direction="vertical" class="dc-tools-divider" />

          <div class="dc-tools-group">
            <span class="dc-tools-label">几何体</span>
            <button
              v-for="tool in GEOMETRY_TOOLS"
              :key="tool.kind"
              class="dc-tool-btn dc-tool-btn--text"
              @click="handleAddGeometry(tool.kind)"
            >
              <i class="dc-geo-ic" v-html="tool.icon"></i>
              <span>{{ tool.label }}</span>
            </button>
          </div>

          <div class="dc-tools-right">
            <span v-if="selectedObject" class="dc-selected-hint">已选中：{{ selectedObject.name }}</span>
            <button
              class="dc-tool-btn dc-tool-btn--text dc-danger-btn"
              :disabled="!selectedId"
              @click="handleDelete"
            >
              <el-icon><Delete /></el-icon>
              <span>删除选中</span>
            </button>
          </div>
        </div>

      <div class="dc-body">
        <!-- 左侧对象列表 -->
        <aside class="dc-panel dc-left">
          <div class="dc-panel-header">场景对象</div>
          <div class="dc-object-list">
            <div
              v-for="obj in objects"
              :key="obj.id"
              class="dc-object-item"
              :class="{ active: selectedId === obj.id }"
              @click="handleSelect(obj.id)"
            >
              <el-icon class="dc-object-icon"><component :is="objectIcon(obj.type)" /></el-icon>
              <div v-if="renamingId === obj.id" class="dc-rename-wrap" @click.stop>
                <el-input
                  v-model="renameValue"
                  size="small"
                  @blur="confirmRename(obj.id)"
                  @keydown.enter="confirmRename(obj.id)"
                />
              </div>
              <span v-else class="dc-object-name" @dblclick.stop="startRename(obj)">
                {{ obj.name }}
              </span>
              <el-icon
                v-if="obj.type === 'camera'"
                class="dc-view-icon"
                title="切换到该机位"
                @click.stop="scene.setCameraView(obj.id)"
              >
                <VideoPlay />
              </el-icon>
            </div>
          </div>
        </aside>

        <!-- 中间 3D 画布 -->
        <main class="dc-canvas-wrap">
          <div ref="canvasWrapRef" class="dc-canvas"></div>

          <!-- 轨迹绘制提示条 -->
          <div v-if="pathState.drawing" class="dc-path-draw-bar">
            <div class="dc-path-draw-info">
              <i class="dc-path-draw-dot"></i>
              正在为「{{ pathState.objectName || '对象' }}」绘制{{ pathShape === 'curve' ? '曲线' : '折线' }}轨迹：点击地面放置路径点（间隔 1s 自动写入位置动画），已放置
              <b>{{ pathState.count }}</b>
              个点
            </div>
            <div class="dc-path-draw-actions">
              <button class="dc-tool-btn" :disabled="pathState.count === 0" title="撤销最后一个路径点" @click="handleUndoPathPoint">
                <el-icon><RefreshLeft /></el-icon>
                <span>撤销</span>
              </button>
              <button
                class="dc-tool-btn"
                :disabled="pathState.count < 2"
                title="完成绘制（至少 2 个点），保留轨迹线"
                @click="handleEndPathDraw"
              >
                <el-icon><Check /></el-icon>
                <span>完成</span>
              </button>
            </div>
          </div>

          <!-- 轨迹节点编辑提示条 -->
          <div v-else-if="pathNodeEditing" class="dc-path-draw-bar dc-node-edit-bar">
            <div class="dc-path-draw-info">
              <i class="dc-path-draw-dot dc-node-dot"></i>
              已选中轨迹节点 <b>#{{ pathNodeEditing.index + 1 }}</b>：拖动坐标轴调整空间位置，会自动更新对应的位置关键帧
            </div>
            <div class="dc-path-draw-actions">
              <button class="dc-tool-btn" title="取消节点编辑" @click="handleCancelPathNodeEdit">
                <el-icon><Close /></el-icon>
                <span>取消</span>
              </button>
            </div>
          </div>
        </main>

        <!-- 右侧属性面板（属性 / 场景 分段切换） -->
        <aside class="dc-panel dc-right">
          <div class="dc-right-tabs">
            <button
              class="dc-right-tab"
              :class="{ active: rightTab === 'props' }"
              @click="rightTab = 'props'"
            >
              属性
            </button>
            <button
              class="dc-right-tab"
              :class="{ active: rightTab === 'scene' }"
              @click="rightTab = 'scene'"
            >
              场景
            </button>
          </div>

          <div v-show="rightTab === 'props'" class="dc-props">
            <div v-if="!selectedObject" class="dc-empty-tip">
              在左侧列表或视口中点击对象，<br />即可在此查看与编辑其属性
            </div>
            <template v-else>
            <div class="dc-prop-section">
              <div class="dc-prop-title">变换</div>
              <div class="dc-prop-row">
                <label>位置 X</label>
                <el-input-number v-model="position.x" :precision="2" size="small" @change="updateTransformFromUI" />
              </div>
              <div class="dc-prop-row">
                <label>位置 Y</label>
                <el-input-number v-model="position.y" :precision="2" size="small" @change="updateTransformFromUI" />
              </div>
              <div class="dc-prop-row">
                <label>位置 Z</label>
                <el-input-number v-model="position.z" :precision="2" size="small" @change="updateTransformFromUI" />
              </div>

              <div class="dc-prop-row">
                <label>旋转 X</label>
                <el-input-number v-model="rotation.x" :precision="1" size="small" @change="updateTransformFromUI" />
              </div>
              <div class="dc-prop-row">
                <label>旋转 Y</label>
                <el-input-number v-model="rotation.y" :precision="1" size="small" @change="updateTransformFromUI" />
              </div>
              <div class="dc-prop-row">
                <label>旋转 Z</label>
                <el-input-number v-model="rotation.z" :precision="1" size="small" @change="updateTransformFromUI" />
              </div>

              <div class="dc-prop-row">
                <label>缩放</label>
                <el-input-number v-model="scale.x" :precision="2" :min="0.01" size="small" @change="() => { scale.y = scale.x; scale.z = scale.x; updateTransformFromUI() }" />
              </div>
            </div>

            <template v-if="selectedObject.type === 'actor' && (selectedObject as DirectorActor).isModel">
              <div class="dc-prop-section">
                <div class="dc-prop-title">模型</div>
                <div class="dc-prop-row">
                  <label>外观</label>
                  <el-select
                    v-model="actorModelKind"
                    size="small"
                    style="width: 130px"
                    popper-class="director-popper"
                    @change="handleActorModelKindChange"
                  >
                    <el-option label="男模型" value="male" />
                    <el-option label="女模型" value="female" />
                  </el-select>
                </div>
                <div class="dc-prop-row">
                  <label>朝向</label>
                  <button class="dc-mini-toggle" title="让该角色正面朝向当前镜头" @click="handleFaceActorToCamera">
                    面向镜头
                  </button>
                </div>
              </div>
            </template>

            <template v-if="(selectedObject.type === 'actor' && !(selectedObject as DirectorActor).isModel) || selectedObject.type === 'geometry'">
              <div class="dc-prop-section">
                <div class="dc-prop-title">{{ selectedObject.type === 'actor' ? '角色' : '几何体' }}</div>
                <div class="dc-prop-row">
                  <label>颜色</label>
                  <el-color-picker v-model="objectColor" show-alpha popper-class="director-popper" @change="handleObjectColorChange" />
                </div>
              </div>
            </template>

            <template v-if="selectedObject.type === 'camera'">
              <div class="dc-prop-section">
                <div class="dc-prop-title">相机</div>
                <div class="dc-prop-row">
                  <label>FOV</label>
                  <el-slider v-model="cameraFov" :min="10" :max="120" show-input :show-input-controls="false" @change="handleCameraPropChange" />
                </div>
                <div class="dc-prop-row">
                  <label>近裁剪</label>
                  <el-input-number v-model="cameraNear" :precision="2" :min="0.01" :max="cameraFar - 0.01" size="small" @change="handleCameraPropChange" />
                </div>
                <div class="dc-prop-row">
                  <label>远裁剪</label>
                  <el-input-number v-model="cameraFar" :precision="2" :min="cameraNear + 0.01" size="small" @change="handleCameraPropChange" />
                </div>
              </div>

              <div class="dc-prop-section">
                <div class="dc-prop-title dc-prop-title--row">
                  <span>焦点目标（镜头对准点）</span>
                  <button
                    class="dc-mini-toggle"
                    :class="{ active: focusEditActive }"
                    title="在视口中拖拽箭头调整焦点"
                    @click="handleToggleFocusEdit"
                  >
                    视口调整
                  </button>
                </div>
                <div class="dc-prop-row">
                  <label>焦点 X</label>
                  <el-input-number v-model="cameraFocus.x" :precision="2" size="small" @change="handleCameraFocusChange" />
                </div>
                <div class="dc-prop-row">
                  <label>焦点 Y</label>
                  <el-input-number v-model="cameraFocus.y" :precision="2" size="small" @change="handleCameraFocusChange" />
                </div>
                <div class="dc-prop-row">
                  <label>焦点 Z</label>
                  <el-input-number v-model="cameraFocus.z" :precision="2" size="small" @change="handleCameraFocusChange" />
                </div>
                <div v-if="focusEditActive" class="dc-focus-hint">拖拽视口中箭头移动焦点，点击相机退出</div>
              </div>
            </template>
            </template>
          </div>

          <div v-show="rightTab === 'scene'" class="dc-props">
            <div class="dc-prop-section">
              <div class="dc-prop-title">场景环境</div>
              <div class="dc-prop-row">
                <label>背景色</label>
                <el-color-picker v-model="environment.backgroundColor" popper-class="director-popper" @change="handleEnvironmentChange" />
              </div>
              <div class="dc-prop-row">
                <label>显示网格</label>
                <el-switch v-model="environment.showGrid" @change="handleEnvironmentChange" />
              </div>
              <div class="dc-prop-row">
                <label>主光强度</label>
                <el-slider v-model="environment.mainLightIntensity" :min="0" :max="3" :step="0.1" @change="handleEnvironmentChange" />
              </div>
              <div class="dc-prop-row">
                <label>主光方位</label>
                <el-slider v-model="environment.mainLightAzimuth" :min="0" :max="360" @change="handleEnvironmentChange" />
              </div>
              <div class="dc-prop-row">
                <label>主光高度</label>
                <el-slider v-model="environment.mainLightPolar" :min="0" :max="90" @change="handleEnvironmentChange" />
              </div>
            </div>
          </div>
        </aside>
      </div>

      <!-- 底部时间轴 -->
      <footer class="dc-timeline">
        <!-- 传输控制条 -->
        <div class="dc-tl-toolbar">
          <div class="dc-tl-group">
            <button
              class="dc-tool-btn"
              :class="{ active: isPlaying }"
              :title="isPlaying ? '暂停' : '播放'"
              @click="togglePlay"
            >
              <el-icon :size="16"><VideoPause v-if="isPlaying" /><VideoPlay v-else /></el-icon>
            </button>
            <button class="dc-tool-btn" title="停止并回到开头" @click="handleStop">
              <el-icon :size="14"><DArrowLeft /></el-icon>
            </button>
            <span class="dc-tl-time">{{ currentTime.toFixed(1) }}s / {{ animDuration.toFixed(1) }}s</span>
            <span
              v-if="selectedKf && selectedKfValue"
              class="dc-tl-kf-readout"
              :style="{ '--chip-color': propertyMeta(selectedKf.property).color }"
              title="选中关键帧的精确数值（按 Delete 删除）"
            >
              {{ selectedKfValueText }}
              <i class="dc-tl-kf-readout-close" @click.stop="selectedKf = null">✕</i>
            </span>
          </div>
          <div class="dc-tl-group">
            <div class="dc-path-shape-switch" :class="{ disabled: pathState.drawing || isPlaying || !selectedId }">
              <button
                class="dc-path-shape-btn"
                :class="{ active: pathShape === 'polyline' }"
                title="折线轨迹：相邻路径点直线相连"
                @click="handleSetPathShape('polyline')"
              >
                <el-icon><TrendCharts /></el-icon>
              </button>
              <button
                class="dc-path-shape-btn"
                :class="{ active: pathShape === 'curve' }"
                title="曲线轨迹：平滑样条相连，运动更流畅"
                @click="handleSetPathShape('curve')"
              >
                <el-icon><Cherry /></el-icon>
              </button>
            </div>
            <button
              class="dc-tool-btn dc-tool-btn--text"
              :class="{ active: pathState.drawing }"
              :disabled="!selectedId || isPlaying"
              :title="'为选中对象绘制移动轨迹：点击地面依次放置路径点，自动生成 position 关键帧，播放时对象沿轨迹移动'"
              @click="handleTogglePathDraw"
            >
              <el-icon><Connection /></el-icon>
              <span>{{ pathState.drawing ? '结束绘制' : '画轨迹' }}</span>
            </button>
            <button
              class="dc-tool-btn dc-tool-btn--text"
              :disabled="!selectedId || isPlaying"
              title="为选中对象创建对象轨道（出现时长从当前时间起 3 秒），可在时间轴拖动/缩放其长度"
              @click="handleAddTrack"
            >
              <el-icon><Plus /></el-icon>
              <span>轨道</span>
            </button>
            <button
              class="dc-tool-btn dc-tool-btn--text"
              :disabled="!selectedId || isPlaying"
              :title="`把选中对象当前「${propertyMeta(activeAnimProperty).label}」记录到当前时间点（在左列点属性行可切换）`"
              @click="handleAddKeyframe"
            >
              <el-icon><Plus /></el-icon>
              <span>记录</span>
            </button>
            <button
              class="dc-tool-btn dc-tool-btn--text"
              :disabled="!selectedId || isPlaying"
              :title="`删除选中对象当前时间点的「${propertyMeta(activeAnimProperty).label}」关键帧`"
              @click="handleRemoveKeyframe"
            >
              <el-icon><Delete /></el-icon>
              <span>删除</span>
            </button>
          </div>
          <div class="dc-tl-group">
            <span class="dc-tl-zoom-px">1:{{ pxPerSec >= 1 ? Math.round(pxPerSec) : pxPerSec.toFixed(1) }}</span>
            <button class="dc-tool-btn" title="缩小显示尺度（查看更长时间范围）" @click="zoomOut">
              <el-icon :size="14"><ZoomOut /></el-icon>
            </button>
            <button class="dc-tool-btn" title="放大显示尺度（更精细。）" @click="zoomIn">
              <el-icon :size="14"><ZoomIn /></el-icon>
            </button>
            <button class="dc-tool-btn" title="适配：让完整时长的动画铺满时间轴" @click="fitTimeline">
              <el-icon :size="14"><FullScreen /></el-icon>
            </button>
          </div>
        </div>

        <!-- 标尺 + 轨道 -->
        <div class="dc-tl-body">
          <div ref="tlNamesRef" class="dc-tl-names" @scroll="syncTracksScroll">
            <div class="dc-tl-name-header">轨道</div>
            <template v-for="track in displayTracks" :key="track.objectId">
              <!-- 对象行 -->
              <div
                class="dc-tl-name dc-tl-name--object"
                :class="{ active: selectedId === track.objectId }"
                :title="track.objectName"
                @click="handleSelect(track.objectId)"
              >
                {{ track.objectName }}
              </div>
              <!-- 属性行：名称 + 关键帧指示 + 当前值（点击切换要记录的属性） -->
              <div
                v-for="prop in track.properties"
                :key="`${track.objectId}-${prop}`"
                class="dc-tl-name dc-tl-name--lane"
                :class="{ active: selectedId === track.objectId && activeAnimProperty === prop }"
                :style="{ '--chip-color': propertyMeta(prop).color }"
                :title="`点击选中「${propertyMeta(prop).label}」作为记录/删除目标`"
                @click.stop="handleSelect(track.objectId); activeAnimProperty = prop"
              >
                <span class="dc-tl-name-label">{{ propertyMeta(prop).label }}</span>
                <i class="dc-tl-name-kf" :class="{ on: keyframesOf(track, prop).length > 0 }"></i>
                <span class="dc-tl-name-val">{{ propertyValueText(track.objectId, prop) }}</span>
              </div>
              <!-- 相机「切入」轨道：双击右轨可在此相机上开/关切入时间点 -->
              <div
                v-if="isCameraTrack(track)"
                class="dc-tl-name dc-tl-name--lane dc-tl-name--cut"
                :title="`「${track.objectName}」在下列时间切入机位：${cameraCutsOf(track.objectId).map(t => t.toFixed(2) + 's').join('、') || '（无）'}\n双击右侧「切入」轨道空白处添加/移除切入`"
              >
                <span class="dc-tl-name-label">切入</span>
                <i class="dc-tl-name-kf dc-kf--cut" :class="{ on: cameraCutsOf(track.objectId).length > 0 }"></i>
                <span class="dc-tl-name-val">{{ cameraCutsOf(track.objectId).map(t => t.toFixed(2) + 's').join(' · ') || '本机位时间轴' }}</span>
              </div>
            </template>
            <div v-if="!displayTracks.length" class="dc-tl-empty">
              选中对象 → 点「轨道」建轨 → 左列选属性 → 拖播放头 → 摆好姿势 →「记录」
            </div>
          </div>

          <div ref="tlTracksRef" class="dc-tl-tracks" @scroll="syncNamesScroll">
            <div class="dc-tl-tracks-content" :style="{ width: contentWidthPx + 'px' }">
            <!-- 时间标尺 -->
            <div class="dc-tl-ruler" @pointerdown="onTimelinePointerDown">
              <div
                v-for="tick in rulerTicks"
                :key="'tick-' + tick.t.toFixed(3)"
                class="dc-tl-tick"
                :class="{ 'dc-tl-tick--minor': !tick.major }"
                :style="{ left: (tick.t * pxPerSec) + 'px' }"
              >
                <span v-if="tick.major" class="dc-tl-tick-label">{{ tickLabel(tick.t) }}</span>
                <span class="dc-tl-tick-line"></span>
              </div>
            </div>

            <!-- 每对象：对象头行（实色出现时长条）+ 属性行（仅菱形关键帧点） -->
            <template v-for="track in displayTracks" :key="track.objectId">
              <div class="dc-tl-row dc-tl-row--object" @pointerdown="onTimelinePointerDown">
                <!-- 对象出现时长条：可整体拖动位移、拖左右句柄调整出现时长 -->
                <div
                  v-if="hasRealTrack(track)"
                  class="dc-tl-object-clip"
                  :style="{ left: (track.start * pxPerSec) + 'px', width: ((track.end - track.start) * pxPerSec) + 'px', '--chip-color': trackColor(track) }"
                  :title="`${track.objectName} 出现时长 ${track.start.toFixed(2)}s → ${track.end.toFixed(2)}s（拖动移动，拖左右句柄改时长）`"
                  @pointerdown.stop.prevent="onObjectClipStart($event, track)"
                >
                  <span class="dc-tl-object-clip-label">{{ track.objectName }}</span>
                  <span class="dc-tl-object-edge dc-tl-object-edge--left" @pointerdown.stop.prevent="onObjectEdgeStart($event, track, 'start')"></span>
                  <span class="dc-tl-object-edge dc-tl-object-edge--right" @pointerdown.stop.prevent="onObjectEdgeStart($event, track, 'end')"></span>
                </div>
              </div>
              <div
                v-for="prop in track.properties"
                :key="`${track.objectId}-${prop}`"
                class="dc-tl-row dc-tl-row--lane"
                :class="{ active: selectedId === track.objectId && activeAnimProperty === prop }"
                :style="{ '--chip-color': propertyMeta(prop).color }"
                @pointerdown="onTimelinePointerDown"
                @dblclick.stop="onLaneDblClick($event, track, prop)"
              >
                <!-- 关键帧菱形点：点击选中 + 按住拖动改时间 -->
                <div
                  v-for="kf in keyframesOf(track, prop)"
                  :key="`${track.objectId}-${prop}-kf-${kf.time}`"
                  class="dc-tl-kf"
                  :class="{ active: isSelectedKf(track.objectId, prop, kf), dragging: isSelectedKf(track.objectId, prop, kf) && !!kfDrag }"
                  :style="{ left: (kf.time * pxPerSec) + 'px' }"
                  :title="`${propertyMeta(prop).label} 关键帧 @ ${kf.time.toFixed(2)}s（点击选中，按住左右拖动改时间，Delete 删除）`"
                  @pointerdown.stop.prevent="onKfDown($event, track, prop, kf)"
                ></div>
              </div>
              <!-- 相机「切入」轨道：三角形 marker 表示此相机切入机位；空白处双击添加/移除；按住 marker 左右拖动改时间 -->
              <div
                v-if="isCameraTrack(track)"
                class="dc-tl-row dc-tl-row--lane dc-tl-row--cut"
                @pointerdown.stop.prevent
                @dblclick.stop.prevent="onCutLaneDblClick($event, track)"
              >
                <div
                  v-for="at in cameraCutsOf(track.objectId)"
                  :key="`${track.objectId}-cut-${at}`"
                  class="dc-tl-cut"
                  :class="{ active: selectedId === track.objectId && !!cutDrag && Math.abs(cutDrag.fromTime - at) < 0.05 }"
                  :style="{ left: (at * pxPerSec) + 'px' }"
                  :title="`「${track.objectName}」${at.toFixed(2)}s 切入机位（按住左右拖动改时间）`"
                  @pointerdown.stop.prevent="onCutDown($event, track, at)"
                ></div>
              </div>
            </template>

            <!-- 播放头（贯穿标尺与轨道；顶部手柄可直接按住拖动） -->
            <div class="dc-tl-playhead" :style="{ left: playheadX + 'px' }">
              <span
                class="dc-tl-playhead-grip"
                title="按住拖动播放头"
                @pointerdown.stop.prevent="onTimelinePointerDown"
              ></span>
            </div>
            </div>
          </div>
        </div>
      </footer>
    </div>

    <!-- 导出前：起止时间选择 -->
    <el-dialog
      v-if="exportPending"
      :model-value="true"
      :title="exportPending === 'gif' ? '导出 GIF' : '导出视频'"
      width="360px"
      append-to-body
      :close-on-click-modal="false"
      class="dc-export-dlg"
      @update:model-value="cancelExport"
    >
      <div class="dc-export-range">
        <div class="dc-export-label">选择导出区间（秒）</div>
        <div class="dc-export-row">
          <span class="dc-export-dot dc-start">起始</span>
          <el-input-number v-model="rangeStart" :min="0" :max="rangeEnd" :precision="1" :step="0.1" size="small" controls-position="right" />
          <span class="dc-export-arrow">→</span>
          <span class="dc-export-dot dc-end">结束</span>
          <el-input-number v-model="rangeEnd" :min="rangeStart" :max="rangeTotal" :precision="1" :step="0.1" size="small" controls-position="right" />
        </div>
        <el-slider v-model="rangeEnd" :min="0" :max="rangeTotal" :step="0.1" />
        <div class="dc-export-meta">
          <span>总时长 {{ rangeTotal.toFixed(1) }}s</span>
          <span>·</span>
          <span>将导出 {{ Math.max(0, rangeEnd - rangeStart).toFixed(1) }}s</span>
        </div>
      </div>
      <template #footer>
        <button class="dc-ghost-btn" @click="cancelExport">取消</button>
        <button class="dc-primary-btn" @click="confirmExport">确定导出</button>
      </template>
    </el-dialog>
  </el-dialog>
</template>

<style scoped lang="scss">
.director-console {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  color: var(--mc-text-primary);
  background: var(--mc-bg-secondary);
}

/* 第二行工具条（顶栏已由 HbCanvasPlugToolHeader 统一） */
.dc-tools-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  flex-wrap: wrap;
  gap: 6px 12px;
  min-height: 46px;
  padding: 8px 16px;
  background: var(--mc-bg-primary);
  border-bottom: 1px solid var(--mc-border-color);
}

/* 幽灵按钮（导出弹窗的取消） */
.dc-ghost-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 8px;
  border: none;
  background: transparent;
  border-radius: var(--mc-radius-base, 6px);
  color: var(--mc-text-secondary);
  font-size: 13px;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;

  &:hover {
    background: var(--mc-bg-hover);
    color: var(--mc-text-primary);
  }
}

/* 视角切换 Tab（分段控件） */
.dc-view-tabs {
  display: flex;
  gap: 2px;
  padding: 2px;
  background: var(--mc-bg-secondary);
  border: 1px solid var(--mc-border-color);
  border-radius: 8px;
}

.dc-view-tab {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 12px;
  border: none;
  background: transparent;
  border-radius: 6px;
  font-size: 12px;
  color: var(--mc-text-secondary);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;

  &:hover {
    color: var(--mc-text-primary);
  }

  &.active {
    background: var(--mc-accent-light);
    color: var(--mc-accent);
    font-weight: 600;
  }
}

/* 主操作按钮（导出弹窗的确定导出） */
.dc-primary-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 14px;
  border: none;
  border-radius: var(--mc-radius-base, 6px);
  background: var(--mc-accent);
  color: #fff;
  font-size: 13px;
  cursor: pointer;
  transition: opacity 0.15s ease;

  &:hover {
    opacity: 0.9;
  }

  &:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
}

/* 导出中 loading 图标旋转 */
.dc-spin {
  animation: dc-spin 0.9s linear infinite;
}

@keyframes dc-spin {
  to {
    transform: rotate(360deg);
  }
}

/* 第二行工具条 */
.dc-tools-group {
  display: flex;
  align-items: center;
  gap: 4px;
}

.dc-tools-label {
  flex-shrink: 0;
  margin-right: 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--mc-text-tertiary);
}

.dc-tools-divider {
  height: 18px;
  margin: 0 8px;
}

/* 通用工具按钮（图标 / 图标+文字） */
.dc-tool-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 28px;
  min-width: 28px;
  padding: 0 6px;
  border: none;
  background: transparent;
  border-radius: var(--mc-radius-base, 6px);
  color: var(--mc-text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;

  span {
    white-space: nowrap;
  }

  &:hover {
    background: var(--mc-bg-hover);
    color: var(--mc-text-primary);
  }

  &.active {
    background: var(--mc-accent-light);
    color: var(--mc-accent);
  }

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;

    &:hover {
      background: transparent;
      color: var(--mc-text-secondary);
    }
  }
}

/* 右侧：选中提示 + 删除 */
.dc-tools-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.dc-selected-hint {
  font-size: 12px;
  color: var(--mc-text-tertiary);
  white-space: nowrap;
}

.dc-danger-btn {
  color: var(--el-color-danger, #f56c6c);

  &:hover:not(:disabled) {
    background: var(--el-color-danger-light-9, rgba(245, 108, 108, 0.1));
    color: var(--el-color-danger, #f56c6c);
  }
}

.dc-geo-ic {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

/* 主体 */
.dc-body {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.dc-panel {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: var(--mc-bg-primary);
}

.dc-left {
  width: 220px;
  border-right: 1px solid var(--mc-border-color);
}

.dc-right {
  width: 300px;
  border-left: 1px solid var(--mc-border-color);
}

.dc-panel-header {
  flex-shrink: 0;
  height: 40px;
  display: flex;
  align-items: center;
  padding: 0 14px;
  font-size: 13px;
  font-weight: 600;
  color: var(--mc-text-secondary);
  border-bottom: 1px solid var(--mc-border-color);
}

/* 右侧面板顶部「属性 / 场景」胶囊分段切换（与轨迹形态切换同风格） */
.dc-right-tabs {
  flex-shrink: 0;
  height: 40px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 12px;
  border-bottom: 1px solid var(--mc-border-color);
}

.dc-right-tab {
  height: 26px;
  padding: 0 16px;
  border: none;
  background: transparent;
  border-radius: 999px;
  font-size: 12px;
  color: var(--mc-text-secondary);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;

  &:hover {
    color: var(--mc-text-primary);
    background: var(--mc-bg-hover);
  }

  &.active {
    background: var(--mc-accent-light);
    color: var(--mc-accent);
    font-weight: 600;
  }
}

/* 属性 tab 的空态提示 */
.dc-empty-tip {
  margin-top: 32px;
  padding: 0 12px;
  font-size: 12px;
  line-height: 1.9;
  text-align: center;
  color: var(--mc-text-tertiary);
}

/* 统一细滚动条：左侧对象列表 / 右侧属性面板 / 时间轴左列与轨道区
   （6px、圆角、透明轨道、thumb 半透明灰，hover 变 accent；Firefox 用 scrollbar-width/color） */
.dc-object-list,
.dc-props,
.dc-tl-names,
.dc-tl-tracks {
  overflow-x: hidden;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.18) transparent;

  &::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }

  &::-webkit-scrollbar-track {
    background: transparent;
  }

  &::-webkit-scrollbar-thumb {
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.18);

    &:hover {
      background: var(--mc-accent, #4cd9a8);
    }
  }

  &::-webkit-scrollbar-corner {
    background: transparent;
  }
}

.dc-object-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
}

.dc-object-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--mc-radius-base);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;

  &:hover {
    background: var(--mc-bg-hover);
    color: var(--mc-text-primary);
  }

  &.active {
    background: var(--mc-accent-light);
    color: var(--mc-accent);
    box-shadow: inset 3px 0 0 var(--mc-accent);
  }
}

.dc-object-icon {
  font-size: 16px;
  flex-shrink: 0;
}

.dc-object-name {
  flex: 1;
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dc-rename-wrap {
  flex: 1;
}

.dc-view-icon {
  font-size: 14px;
  opacity: 0.6;
  &:hover {
    opacity: 1;
    color: var(--mc-accent);
  }
}

/* 中间画布 */
.dc-canvas-wrap {
  flex: 1;
  min-width: 0;
  position: relative;
  background: #000;
}

.dc-canvas {
  position: absolute;
  inset: 0;
}

/* 轨迹绘制提示条（悬浮于 3D 画布顶部） */
.dc-path-draw-bar {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100% - 32px);
  padding: 6px 10px 6px 12px;
  background: rgba(18, 22, 32, 0.92);
  border: 1px solid rgba(76, 217, 168, 0.45);
  border-radius: var(--mc-radius-base, 8px);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
  z-index: 20;
}

.dc-path-draw-info {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--mc-text-secondary, #a7b0c3);
  white-space: nowrap;

  b {
    color: var(--mc-accent, #4cd9a8);
    font-weight: 700;
  }
}

.dc-path-draw-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--mc-accent, #4cd9a8);
  box-shadow: 0 0 0 3px rgba(76, 217, 168, 0.2);
  flex-shrink: 0;
}

.dc-path-draw-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

/* 节点编辑提示条差异化样式 */
.dc-node-edit-bar {
  border-color: rgba(255, 196, 87, 0.55);
}
.dc-node-dot {
  background: #ff9f43;
  box-shadow: 0 0 0 3px rgba(255, 159, 67, 0.22);
}

/* 折线/曲线形态切换器 */
.dc-path-shape-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid var(--mc-border-color, rgba(255, 255, 255, 0.12));
  border-radius: 6px;
  &.disabled {
    opacity: 0.5;
    pointer-events: none;
  }
}
.dc-path-shape-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  color: var(--mc-text-secondary, #a7b0c3);
  background: transparent;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  transition: color 0.15s, background 0.15s;
  &:hover {
    color: var(--mc-text-primary, #e6ebf2);
  }
  &.active {
    color: #0b0f17;
    background: var(--mc-accent, #4cd9a8);
  }
  .el-icon {
    font-size: 15px;
  }
}

/* 属性面板 */
.dc-props {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
}

.dc-prop-section {
  background: var(--mc-bg-secondary);
  border: 1px solid var(--mc-border-color);
  border-radius: var(--mc-radius-base);
  padding: 12px;
  margin-bottom: 12px;
}

.dc-prop-section:last-child {
  margin-bottom: 0;
}

.dc-prop-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--mc-text-secondary);
  margin-bottom: 10px;
}

/* 分区标题行：标题 + 右侧操作（如焦点「视口调整」开关） */
.dc-prop-title--row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

/* 分区标题内的小型胶囊开关 */
.dc-mini-toggle {
  height: 20px;
  padding: 0 8px;
  border: 1px solid var(--mc-border-color);
  background: transparent;
  border-radius: 999px;
  font-size: 11px;
  line-height: 1;
  color: var(--mc-text-secondary);
  cursor: pointer;
  transition: color 0.15s ease, background-color 0.15s ease, border-color 0.15s ease;

  &:hover {
    color: var(--mc-text-primary);
    border-color: var(--mc-text-tertiary);
  }

  &.active {
    background: var(--mc-accent-light);
    border-color: color-mix(in srgb, var(--mc-accent) 55%, transparent);
    color: var(--mc-accent);
    font-weight: 600;
  }
}

/* 焦点编辑模式的提示行 */
.dc-focus-hint {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--mc-border-color);
  font-size: 11px;
  line-height: 1.5;
  color: var(--mc-text-tertiary);
}

.dc-prop-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;

  &:last-child {
    margin-bottom: 0;
  }

  label {
    width: 64px;
    flex-shrink: 0;
    font-size: 12px;
    color: var(--mc-text-secondary);
  }

  .el-input-number,
  .el-slider {
    flex: 1;
    min-width: 0;
  }
}

.dc-selected-hint {
  margin-right: 12px;
  font-size: 12px;
  color: var(--mc-text-tertiary);
  white-space: nowrap;
}

/* ==================== 底部时间轴 ==================== */
.dc-timeline {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  height: 300px;
  background: var(--mc-bg-primary);
  border-top: 1px solid var(--mc-border-color);
}

.dc-tl-toolbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 36px;
  padding: 0 10px;
  border-bottom: 1px solid var(--mc-border-color);
}

.dc-tl-group {
  display: flex;
  align-items: center;
  gap: 4px;
}

/* 镜头切换编排控件 */
/* 相机「切入」轨道在左列的名称指示（主题绿小旗，区别于普通关键帧） */
.dc-tl-name--cut {
  --chip-color: var(--mc-accent);
}

.dc-kf--cut.on {
  background: var(--mc-accent);
}

/* 右轨「切入」行及其三角形 marker */
.dc-tl-row--cut {
  cursor: crosshair;
}

.dc-tl-cut {
  position: absolute;
  top: 2px;
  bottom: 2px;
  width: 0;
  height: 0;
  box-sizing: border-box;
  margin-left: -7px;
  border-left: 7px solid transparent;
  border-right: 7px solid transparent;
  border-bottom: 12px solid var(--mc-accent);
  opacity: 0.85;
  cursor: ew-resize;
  filter: drop-shadow(0 0 4px color-mix(in srgb, var(--mc-accent) 55%, transparent));
  transition: transform 0.12s ease, opacity 0.12s ease;
}

.dc-tl-cut:hover {
  transform: scaleY(1.15);
  opacity: 1;
}

.dc-tl-cut.active {
  transform: scale(1.2);
  opacity: 1;
  border-bottom-color: color-mix(in srgb, var(--mc-accent) 65%, #fff);
}

.dc-tl-time {
  margin-left: 8px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--mc-text-secondary);
}

/* 时间轴缩放比例读数（1:s/秒 的宽度比例） */
.dc-tl-zoom-px {
  margin-right: 4px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--mc-text-tertiary);
  white-space: nowrap;
}

.dc-tl-body {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

/* 左侧轨道名列 */
.dc-tl-names {
  flex-shrink: 0;
  width: 180px;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--mc-border-color);
  overflow-y: auto;
  overflow-x: hidden;
}

.dc-tl-name-header {
  flex-shrink: 0;
  position: sticky;
  top: 0;
  z-index: 1;
  height: 28px;
  display: flex;
  align-items: center;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--mc-text-tertiary);
  background: var(--mc-bg-primary);
  border-bottom: 1px solid var(--mc-border-color);
}

.dc-tl-name {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  font-size: 12px;
  color: var(--mc-text-secondary);
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background-color 0.15s ease, color 0.15s ease;

  &:hover {
    background: var(--mc-bg-hover);
    color: var(--mc-text-primary);
  }
}

/* 对象行：父轨道头，加重、底色区分 */
.dc-tl-name--object {
  height: 26px;
  font-weight: 600;
  color: var(--mc-text-primary);
  background: var(--mc-bg-secondary);
  border-bottom: 1px solid var(--mc-border-color);

  &.active {
    background: var(--mc-accent-light);
    color: var(--mc-accent);
  }
}

/* 属性行：名称 + 关键帧指示菱形 + 当前值（参考剪辑工具样式） */
.dc-tl-name--lane {
  height: 22px;
  padding-left: 20px;
  gap: 6px;
  font-size: 11px;
  color: var(--mc-text-tertiary);
  border-bottom: 1px dashed var(--mc-border-color);

  &.active {
    background: color-mix(in srgb, var(--chip-color) 12%, transparent);
    color: var(--mc-text-primary);

    .dc-tl-name-kf {
      border-color: var(--chip-color);
    }
  }
}

.dc-tl-name-label {
  flex-shrink: 0;
}

/* 属性行的小菱形：有关键帧时点亮为主题色 */
.dc-tl-name-kf {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  transform: rotate(45deg);
  background: transparent;
  border: 1.5px solid var(--mc-text-tertiary);
  opacity: 0.7;

  &.on {
    border-color: var(--chip-color);
    background: color-mix(in srgb, var(--chip-color) 55%, transparent);
    opacity: 1;
  }
}

/* 属性当前实时值（右对齐，等宽数字） */
.dc-tl-name-val {
  margin-left: auto;
  padding-right: 8px;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--mc-text-tertiary);
  opacity: 0.85;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dc-tl-empty {
  padding: 8px 10px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--mc-text-tertiary);
}

/* 右侧标尺 + 轨道区（可横向滚动浏览分钟级时长） */
.dc-tl-tracks {
  flex: 1;
  min-width: 0;
  position: relative;
  overflow-y: auto;
  overflow-x: auto;
  background: var(--mc-bg-secondary);
  touch-action: none;
  user-select: none;
}

/* 时间轴内容层：宽度按 animDuration × 像素/秒 撑开，超出即横向滚动 */
.dc-tl-tracks-content {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 100%;
  min-height: 100%;
}

.dc-tl-tracks::-webkit-scrollbar {
  height: 8px;
  width: 8px;
}
.dc-tl-tracks::-webkit-scrollbar-thumb {
  background: var(--mc-border-color);
  border-radius: 4px;
}
.dc-tl-tracks::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--mc-accent) 40%, var(--mc-border-color));
}
.dc-tl-tracks::-webkit-scrollbar-corner {
  background: transparent;
}

.dc-tl-ruler {
  flex-shrink: 0;
  position: sticky;
  top: 0;
  z-index: 1;
  height: 28px;
  cursor: ew-resize;
  background: var(--mc-bg-primary);
  border-bottom: 1px solid var(--mc-border-color);
}

.dc-tl-tick {
  position: absolute;
  top: 0;
  bottom: 0;
}

.dc-tl-tick-label {
  position: absolute;
  top: 2px;
  left: 4px;
  font-size: 10px;
  line-height: 1;
  color: var(--mc-text-tertiary);
  white-space: nowrap;
}

.dc-tl-tick-line {
  position: absolute;
  top: 16px;
  bottom: 0;
  left: 0;
  width: 1px;
  background: var(--mc-border-color);
}

/* 细分刻度：更短、更淡，只作对齐参考 */
.dc-tl-tick--minor .dc-tl-tick-line {
  top: 22px;
  bottom: 8px;
  opacity: 0.45;
}

/* 最后一格刻度文字右对齐，避免溢出 */
.dc-tl-tick:last-child .dc-tl-tick-label {
  left: auto;
  right: 4px;
}

.dc-tl-row {
  flex-shrink: 0;
  position: relative;
  height: 24px;
  cursor: pointer;
  border-bottom: 1px dashed var(--mc-border-color);

  &:hover {
    background: var(--mc-bg-hover);
  }
}

/* 对象（父轨道）头行：承载实色出现时长条 */
.dc-tl-row--object {
  height: 26px;
  background: var(--mc-bg-primary);
  border-bottom: 1px solid var(--mc-border-color);
}

/* 对象出现时长条（实色 clip，参考「控制轨迹」样式；可拖动移动/缩放） */
.dc-tl-object-clip {
  position: absolute;
  top: 3px;
  bottom: 3px;
  min-width: 3px;
  display: flex;
  align-items: center;
  background: color-mix(in srgb, var(--chip-color, var(--mc-accent)) 72%, #14171e);
  border: 1px solid color-mix(in srgb, var(--chip-color, var(--mc-accent)) 45%, #0b0d12);
  border-radius: 4px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
  cursor: grab;
  overflow: visible;
  transition: filter 0.12s ease, box-shadow 0.12s ease;

  &:hover {
    filter: brightness(1.1);
    box-shadow: 0 1px 5px rgba(0, 0, 0, 0.45), inset 0 0 0 1px color-mix(in srgb, var(--chip-color, var(--mc-accent)) 55%, transparent);

    .dc-tl-object-edge {
      opacity: 1;
    }
  }
}

.dc-tl-object-clip-label {
  padding: 0 10px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  color: rgba(255, 255, 255, 0.92);
  white-space: nowrap;
  letter-spacing: 0.3px;
  pointer-events: none;
}

/* 左右出现时长缩放句柄 */
.dc-tl-object-edge {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 7px;
  background: rgba(255, 255, 255, 0.22);
  opacity: 0;
  transition: opacity 0.12s ease;

  &--left {
    left: 0;
    border-radius: 4px 0 0 4px;
    cursor: ew-resize;
  }

  &--right {
    right: 0;
    border-radius: 0 4px 4px 0;
    cursor: ew-resize;
  }
}

/* 属性行：激活态左侧色条 */
.dc-tl-row--lane {
  height: 22px;

  &.active {
    background: color-mix(in srgb, var(--chip-color) 8%, transparent);
    box-shadow: inset 2px 0 0 var(--chip-color);
  }
}

/* 关键帧菱形点（属性行不放 clip 条，只放关键帧菱形） */
.dc-tl-kf {
  position: absolute;
  top: 50%;
  width: 7px;
  height: 7px;
  margin: -3.5px 0 0 -3.5px;
  background: var(--mc-bg-primary);
  border: 1.5px solid var(--chip-color, var(--mc-accent));
  transform: rotate(45deg);
  cursor: pointer;
  transition: background-color 0.1s ease, transform 0.1s ease;

  &:hover {
    background: var(--chip-color, var(--mc-accent));
    transform: rotate(45deg) scale(1.25);
  }

  /* 选中态：实心填充 + 放大 + 外发光，突出当前关键帧 */
  &.active {
    background: var(--chip-color, var(--mc-accent));
    border-color: #fff;
    transform: rotate(45deg) scale(1.35);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--chip-color, var(--mc-accent)) 45%, transparent),
      0 1px 4px rgba(0, 0, 0, 0.5);

    &:hover {
      transform: rotate(45deg) scale(1.45);
    }
  }

  /* 拖动中：加粗边框，提示正在移动 */
  &.dragging {
    border-width: 2px;
    cursor: grabbing;
  }
}

/* 选中关键帧的数值读数（时间轴头部，随属性色高亮） */
.dc-tl-kf-readout {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 8px;
  padding: 1px 6px;
  font-size: 11px;
  line-height: 1.4;
  color: color-mix(in srgb, var(--chip-color, var(--mc-accent)) 85%, #fff);
  background: color-mix(in srgb, var(--chip-color, var(--mc-accent)) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--chip-color, var(--mc-accent)) 40%, transparent);
  border-radius: 4px;
  white-space: nowrap;
}

.dc-tl-kf-readout-close {
  font-style: normal;
  cursor: pointer;
  padding: 0 2px;
  opacity: 0.7;

  &:hover {
    opacity: 1;
  }
}

/* 播放头（滑块，贯穿标尺 + 轨道；主题绿 + 柔光） */
.dc-tl-playhead {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  margin-left: -1px;
  background: var(--mc-accent);
  box-shadow: 0 0 7px color-mix(in srgb, var(--mc-accent) 65%, transparent);
  pointer-events: none;
  z-index: 2;

  /* 顶部大号三角手柄（约 12×9px） */
  &::before {
    content: '';
    position: absolute;
    top: 0;
    left: -5px;
    border: 6px solid transparent;
    border-top: 9px solid var(--mc-accent);
    filter: drop-shadow(0 1px 3px color-mix(in srgb, var(--mc-accent) 55%, transparent));
  }

  /* 加宽的隐形抓取区：按住即可直接拖动播放头（父级 pointer-events:none 不影响子级生效） */
  .dc-tl-playhead-grip {
    position: absolute;
    top: -2px;
    left: -7px;
    width: 16px;
    height: 22px;
    pointer-events: auto;
    cursor: ew-resize;
  }
}
</style>

<style lang="scss">
/* 弹窗外壳样式必须用全局块：append-to-body 后弹窗节点被 Teleport 到 body，
   scoped 的 :deep() 无法命中（弹窗元素不带组件 data-v 属性）。
   用 flex 布局让 body 自适应，header 是否被宿主样式撑开都不影响整体高度 */
.director-console-dlg.el-dialog {
  padding: 0;
  margin: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  max-width: none !important;
  max-height: none !important;
  min-height: 0 !important;
  top: 0 !important;
  left: 0 !important;
  border-radius: 0 !important;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--mc-bg-secondary);
}
.director-console-dlg .el-dialog__header {
  display: none;
  padding: 0;
  margin: 0;
  height: 0;
  min-height: 0;
  overflow: hidden;
}
.director-console-dlg .el-dialog__body {
  padding: 0;
  flex: 1;
  min-height: 0;
  height: auto;
  overflow: hidden;
  background: var(--mc-bg-secondary);
}
/* 遮罩层禁止滚动，防止内容加载后页面出现滚动条 */
body > .el-overlay:has(.director-console-dlg) {
  overflow: hidden;
}
/* 分层：导演台全屏弹窗遮罩用工作台层级（--mc-z-workspace，见 hbcanvas-z-index.ts），
   避免端子浮动菜单/右键菜单透出到导演台页 */
body > .el-overlay:has(.director-console-dlg) {
  z-index: var(--mc-z-workspace) !important;
}

/* 遮罩为工作台层级后，导演台内 el-color-picker 的颜色面板（teleport popper）默认层级不够，
   统一抬到工作台 popper 层，保证颜色面板可正常弹出 */
.director-popper {
  z-index: var(--mc-z-workspace-popper) !important;
}

/* 导出区间选择弹窗：遮罩与弹窗都要盖在导演台全屏遮罩（--mc-z-workspace）之上 */
body > .el-overlay:has(.dc-export-dlg) {
  z-index: calc(var(--mc-z-workspace) + 10) !important;
}

.dc-export-range {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dc-export-label {
  font-size: 12px;
  color: var(--mc-text-secondary);
}

.dc-export-row {
  display: flex;
  align-items: center;
  gap: 6px;

  .el-input-number {
    flex: 1;
    max-width: 96px;
  }
}

.dc-export-dot {
  flex-shrink: 0;
  font-size: 12px;
  line-height: 1;
  padding: 3px 6px;
  border-radius: 4px;
  color: #fff;

  &.dc-start {
    background: #4c8dff;
  }

  &.dc-end {
    background: #4cd9a8;
  }
}

.dc-export-arrow {
  flex-shrink: 0;
  color: var(--mc-text-tertiary, #999);
}

.dc-export-meta {
  display: flex;
  gap: 8px;
  font-size: 12px;
  color: var(--mc-text-secondary);
}
</style>
