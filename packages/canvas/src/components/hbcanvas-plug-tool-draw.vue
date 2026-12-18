<script setup lang="ts">
/**
 * 画图面板（Draw Plug）—— 全屏绘制弹窗
 * - 基于 LeaferJS 实现自由绘制画布
 * - 支持画布尺寸设置与常见比例预设（1:1 / 4:3 / 3:4 / 16:9 / 9:16 / 21:9）
 * - 画笔可配置：颜色 / 粗细 / 透明度 / 橡皮擦
 * - 支持撤销 / 清空 / 导出 PNG
 *
 * 绘制原理：
 *  - 用 Leafer App(type:'draw') 承载纸面（白色）与画笔路径，实时显示；
 *  - 笔迹以归一化坐标(0~1)存储为数据源，缩放/改尺寸时据此重建，保证笔迹不错位；
 *  - 导出按配置的画布宽高，用 Canvas 2D 离线重绘笔迹生成 PNG。
 */
import { ref, computed, watch, nextTick } from 'vue'
import { ElMessage } from 'element-plus'
import { Upload, ArrowLeft, ArrowRight, Close, Picture, Plus, Edit, Delete, View, Hide, Top, Bottom } from '@element-plus/icons-vue'
import { App, Group, Image, Path, Rect } from 'leafer-ui'
import HbCanvasPlugToolHeader from './hbcanvas-plug-tool-header.vue'

/**
 * 画板素材项（本地上传与外部注入共用）
 */
interface DrawAsset {
  name: string
  url: string
}
const props = withDefaults(
  defineProps<{
    modelValue: boolean
    /**
     * 外部注入的用户图片素材，传入后作为画板素材列表的初始内容，
     * 与本地「上传」追加的素材合并展示，点击即可放置到纸面。
     */
    assets?: DrawAsset[]
  }>(),
  { assets: () => [] }
)
const emit = defineEmits<{ 'update:modelValue': [boolean]; complete: [dataUrl: string] }>()

/** 常见比例预设（宽 × 高） */
const RATIO_PRESETS = [
  { label: '1:1 方形', w: 1080, h: 1080 },
  { label: '4:3', w: 1440, h: 1080 },
  { label: '3:4', w: 1080, h: 1440 },
  { label: '16:9 横版', w: 1920, h: 1080 },
  { label: '9:16 竖版', w: 1080, h: 1920 },
  { label: '21:9 宽屏', w: 2100, h: 900 }
]

/** 线型：实线 / 虚线 / 点线 */
type StrokeStyle = 'solid' | 'dashed' | 'dotted'
/** 笔型：圆笔 / 方笔 / 毛笔 */
type BrushShape = 'round' | 'square' | 'calligraphy'
/** 笔触（纹理）：光滑 / 颗粒 / 粗粝 / 干笔 */
type BrushHead = 'none' | 'grain' | 'rough' | 'dry'

/** 归一化笔迹数据 */
interface StrokeData {
  color: string
  /** 线宽（相对画布宽度的归一化值 0~1） */
  width: number
  opacity: number
  /** 线型 */
  style: StrokeStyle
  /** 笔型 */
  shape: BrushShape
  /** 笔锋强度 0~1：0=全程等宽，1=起笔/收笔收成尖头 */
  taper: number
  /** 流量 0~1：叠加到透明度的下墨浓度（0=不留墨，1=全墨） */
  flow: number
  /** 平滑度 0~1：越高线条越圆滑（端点不变） */
  smooth: number
  /** 笔触纹理：光滑 / 颗粒 / 粗粝 / 干笔 */
  head: BrushHead
  /** 路径点（归一化 0~1） */
  points: { x: number; y: number }[]
}

const wrapRef = ref<HTMLDivElement | null>(null)
const drawCanvasRef = ref<HTMLDivElement | null>(null)
const brushCursorRef = ref<HTMLDivElement | null>(null)

// ---- 画布尺寸 ----
const canvasW = ref(1920)
const canvasH = ref(1080)
const activeRatio = ref('16:9 横版')
/** 屏幕上的纸面像素尺寸（按 wrap 空间自适应缩放） */
let containerW = 0
let containerH = 0

// ---- 画笔设置 ----
const brushColor = ref('#1f2937')
const brushWidth = ref(8)
const brushOpacity = ref(100)
const brushShape = ref<BrushShape>('round')
const brushStyle = ref<StrokeStyle>('solid')
const brushTaper = ref(0)
const brushFlow = ref(100)
const brushSmooth = ref(30)
const brushHead = ref<BrushHead>('none')
const isEraser = ref(false)
/** 纸面背景色（默认白色） */
const bgColor = ref('#ffffff')

// ---- 运行时状态 ----
let app: App | null = null
/** 图层组集合（id → Leafer Group），每个图层独立成组，实现跨层遮挡 */
let layerGroups = new Map<number, Group>()
/** 四角缩放手柄所在组（始终置于所有图层之上） */
let handleGroup: Group | null = null

// ---- 图层管理 ----
/** 语义化图层：含笔迹与放置图片，支持显隐/重命名/排序 */
interface LayerData {
  id: number
  name: string
  visible: boolean
  strokes: StrokeData[]
  placements: Placement[]
}
/** 图层列表（数组下标 0=最底层，末尾=最顶层） */
const layers = ref<LayerData[]>([])
/** 当前活动图层 id：新笔迹/新图片均进入该层 */
const activeLayerId = ref<number | null>(null)
/** 图层 id 递增序列 */
let layerIdSeq = 1
/** 当前活动图层（找不到则兜底到最后一层；无图层时返回 null） */
function activeLayer(): LayerData | null {
  return layers.value.find(l => l.id === activeLayerId.value) ?? layers.value[layers.value.length - 1] ?? null
}
/** 活动层笔迹数组（沿用 strokes.value 的读写语义） */
function curStrokes(): StrokeData[] | null {
  return activeLayer()?.strokes ?? null
}
/** 活动层图片数组（沿用 placements.value 的读写语义） */
function curPlacements(): Placement[] | null {
  return activeLayer()?.placements ?? null
}
/** 确保至少存在一个图层；无图层时创建默认层并设为活动层 */
function ensureDefaultLayer() {
  if (layers.value.length > 0) return
  const id = layerIdSeq++
  layers.value.push({ id, name: '图层 1', visible: true, strokes: [], placements: [] })
  activeLayerId.value = id
}
/** 跨层查找某张放置图片 */
function findPlacement(id: number): { layer: LayerData; p: Placement } | null {
  for (const l of layers.value) {
    const p = l.placements.find(x => x.id === id)
    if (p) return { layer: l, p }
  }
  return null
}
/** 从最顶层到底层收集所有可见图层的图片，用于命中测试/交互（隐层不参与） */
function visiblePlacementsFromTop(): Placement[] {
  const out: Placement[] = []
  for (let i = layers.value.length - 1; i >= 0; i--) {
    const l = layers.value[i]
    if (!l.visible) continue
    for (let j = l.placements.length - 1; j >= 0; j--) out.push(l.placements[j])
  }
  return out
}
/** 当前绘制中的临时路径 */
let curPath: Path | null = null
let curPoints: { x: number; y: number }[] = []
let drawing = false
let resizeObserver: ResizeObserver | null = null

// ---- 素材（资产） ----
/** 素材文件列表：来自本地上传或外部数据源 */
interface Placement {
  id: number
  url: string
  /** 在纸面上的归一化位置与尺寸（0~1） */
  nx: number
  ny: number
  nw: number
  nh: number
}
const assetPanelVisible = ref(true)
const assetPanelCollapsed = ref(false)
/** 右侧图层面板的显隐 */
const layerPanelVisible = ref(true)
/* 正在改名的图层 id；null 表示未处于改名态 */
const renamingLayerId = ref<number | null>(null)
const assets = ref<DrawAsset[]>([])
const fileInputRef = ref<HTMLInputElement | null>(null)
/** 已加载的图片位图（url -> HTMLImageElement），供导出 PNG 复用 */
const loadedImages = new Map<string, HTMLImageElement>()
let placementIdSeq = 1
/** 放置图片的 Leafer 节点引用（按 id），拖动时仅更新坐标不重建，避免闪烁/重排 */
const placementImageRefs = new Map<number, Image>()
/** 拖动图片时的状态；null 表示未在拖动图片 */
let dragPlacement: {
  id: number
  /** 按下点在图片内的归一化偏移（相对图片左上角） */
  offsetX: number
  offsetY: number
} | null = null
/** 当前选中（四角显示缩放手柄）的放置图片 id；null 表示未选中 */
let selectedPlacementId: number | null = null
/** 缩放下拖拽状态：正在通过某个角手柄调整选中图片尺寸 */
type ResizeCorner = 'tl' | 'tr' | 'bl' | 'br'
let resizeInfo: { id: number; corner: ResizeCorner } | null = null
/** 四个角缩放手柄节点（Leafer 元素，顺序与 ResizeCorner 一致） */
let handleNodes: Rect[] = []
/** 缩放手柄命中/显示半径（像素） */
const HANDLE_SIZE = 12

function pickFiles() {
  fileInputRef.value?.click()
}

/** 本地上传：转为 blobURL（同源，可正常导出），追加进素材列表 */
function onUploadFiles(e: Event) {
  const files = (e.target as HTMLInputElement).files
  if (files) {
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue
      assets.value.push({ name: f.name, url: URL.createObjectURL(f) })
    }
  }
  ;(e.target as HTMLInputElement).value = ''
}

function removeAsset(a: DrawAsset) {
  assets.value = assets.value.filter(x => x !== a)
  // 释放 blobURL 避免内存泄漏
  if (a.url.startsWith('blob:')) URL.revokeObjectURL(a.url)
}

function toggleAssetsPanel() {
  assetPanelCollapsed.value = !assetPanelCollapsed.value
}

// ---- 图层操作 ----
/** 图层面板展示顺序：顶部为最上层（与 PS 一致，倒序显示） */
const displayLayers = computed(() => [...layers.value].reverse())

/** 选中某图层为活动层；若选中图片不在该层则取消选中 */
function setActiveLayer(id: number) {
  if (activeLayerId.value === id) return
  activeLayerId.value = id
  if (selectedPlacementId != null) {
    const found = findPlacement(selectedPlacementId)
    if (found && found.layer.id !== id) setSelectedPlacement(null)
  }
}

/** 切换图层显隐；必要时刷新图层组与选中态 */
function toggleLayerVisibility(l: LayerData) {
  l.visible = !l.visible
  // 活动层被隐藏且有其他可见层时，把活动层切换到一个可见层，保证可继续绘制
  if (!l.visible && l.id === activeLayerId.value) {
    const alt = layers.value.filter(x => x.id !== l.id && x.visible)
    if (alt.length) activeLayerId.value = alt[alt.length - 1].id
  }
  // 选中图片所在层被隐藏则取消选中
  if (!l.visible && selectedPlacementId != null) {
    const found = findPlacement(selectedPlacementId)
    if (found && found.layer.id === l.id) setSelectedPlacement(null)
  }
  rebuildLayers()
}

/** 新建图层：插入到当前活动层之上，并设为活动层 */
function addLayer() {
  const cur = activeLayer()
  ensureDefaultLayer()
  const id = layerIdSeq++
  const l: LayerData = { id, name: `图层 ${id}`, visible: true, strokes: [], placements: [] }
  const curIdx = cur ? layers.value.indexOf(cur) : layers.value.length - 1
  layers.value.splice(curIdx + 1, 0, l)
  activeLayerId.value = id
  rebuildLayers()
}

/** 删除图层（连同其笔迹与图片）；至少保留一层 */
function removeLayer(l: LayerData) {
  const idx = layers.value.indexOf(l)
  layers.value.splice(idx, 1)
  if (selectedPlacementId != null) {
    const found = findPlacement(selectedPlacementId)
    if (found && found.layer.id === l.id) setSelectedPlacement(null)
  }
  if (activeLayerId.value === l.id) {
    const next = layers.value[Math.min(idx, layers.value.length - 1)] ?? layers.value[Math.max(0, idx - 1)]
    activeLayerId.value = next ? next.id : null
  }
  ensureDefaultLayer()
  rebuildLayers()
}

/** 图层排序：dir=-1 下移，dir=1 上移（体现在面板块顺序由数组倒序而来） */
function moveLayer(l: LayerData, dir: number) {
  const idx = layers.value.indexOf(l)
  const next = idx + dir
  if (idx < 0 || next < 0 || next >= layers.value.length) return
  const tmp = layers.value[idx]
  layers.value[idx] = layers.value[next]
  layers.value[next] = tmp
  rebuildLayers()
}

/** 进入改名态 */
function startRename(l: LayerData) {
  renamingLayerId.value = l.id
}

/** 提交改名（Enter / 失焦），清空空名回退为默认名 */
function commitRename(l: LayerData) {
  renamingLayerId.value = null
  const name = l.name.trim()
  l.name = name || `图层 ${l.id}`
}

function loadImageEl(url: string): Promise<HTMLImageElement> {
  const cached = loadedImages.get(url)
  if (cached) return Promise.resolve(cached)
  return new Promise((resolve, reject) => {
    // 用 window.Image 显式取浏览器原生构造器（模块内的 leafer-ui Image 会遮蔽全局）
    const img = new window.Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      loadedImages.set(url, img)
      resolve(img)
    }
    img.onerror = () => reject(new Error(url))
    img.src = url
  })
}

/** 点击素材：加载图片并放置到纸面中央（宽占纸面 50%，按原图比例），置于笔迹之下 */
async function addAssetToBoard(a: DrawAsset) {
  try {
    ensureDefaultLayer()
    const img = await loadImageEl(a.url)
    const nw = 0.5
    const nh = nw * (img.height / img.width)
    const list = curPlacements()
    if (!list) return
    list.push({
      id: placementIdSeq++,
      url: a.url,
      nx: 0.5 - nw / 2,
      ny: 0.5 - nh / 2,
      nw,
      nh
    })
    rebuildLayers()
  } catch {
    ElMessage.error('图片加载失败：' + a.name)
  }
}

/**
 * 整体重建所有图层到 Leafer。
 * - 每个图层一个 Group，挂到 app.tree（数组 0=底 → 末=顶，后加入者在上）；
 * - 组内先加图片底图、再加笔迹，实现「层内图片在下、笔迹在上」；
 * - 隐层 Group 置 visible=false 不参与绘制与命中。
 */
function rebuildLayers() {
  if (!app) return
  for (const g of layerGroups.values()) g.remove?.()
  layerGroups.clear()
  placementImageRefs.clear()
  for (const l of layers.value) {
    const g = new Group()
    g.visible = l.visible
    ;(app.tree as any).add(g)
    for (const p of l.placements) {
      const img = new Image({
        url: p.url,
        x: p.nx * containerW,
        y: p.ny * containerH,
        width: p.nw * containerW,
        height: p.nh * containerH,
        draggable: false,
        cursor: 'move'
      })
      g.add(img)
      placementImageRefs.set(p.id, img)
    }
    for (const s of l.strokes) g.add(buildPath(s))
    layerGroups.set(l.id, g)
  }
  // 重建后保持选中态，重放缩放手柄；选中层被隐藏则取消选中
  if (selectedPlacementId != null) {
    const found = findPlacement(selectedPlacementId)
    placeHandle(found && found.layer.visible ? found.p : null)
  }
  ;(app as any)?.update?.()
}

/** 兼容入口：仅笔迹变更时调用（内部全量重建，逻辑等价） */
function rebuildStrokes() {
  rebuildLayers()
}

/** 兼容入口：仅图片变更时调用（内部全量重建，逻辑等价） */
function rebuildPlacements() {
  rebuildLayers()
}

/** 归一化坐标 (nxx, nxy) 是否命中某张可见图层放置图片；命中返回最上层（最后一个） */
function hitPlacement(nxx: number, nxy: number): Placement | null {
  const list = visiblePlacementsFromTop()
  for (const p of list) {
    if (nxx >= p.nx && nxx <= p.nx + p.nw && nxy >= p.ny && nxy <= p.ny + p.nh) {
      return p
    }
  }
  return null
}

/** 将选中图片的四角缩放手柄移动到对应位置并显示；p 为 null 时隐藏 */
function placeHandle(p: Placement | null) {
  ensureHandle()
  if (!handleNodes.length || !handleGroup) return
  if (!p) {
    handleNodes.forEach(n => (n.visible = false))
    return
  }
  const hs = HANDLE_SIZE
  const cx = (p.nx + p.nw) * containerW
  const cy = (p.ny + p.nh) * containerH
  const left = p.nx * containerW
  const top = p.ny * containerH
  const corners: [ResizeCorner, number, number][] = [
    ['tl', left, top],
    ['tr', cx, top],
    ['bl', left, cy],
    ['br', cx, cy]
  ]
  corners.forEach(([corner, x, y], i) => {
    const node = handleNodes[i]
    ;(node as unknown as { x: number }).x = x - hs / 2
    ;(node as unknown as { y: number }).y = y - hs / 2
    node.visible = true
  })
}

/** 懒创建四角缩放手柄 */
function ensureHandle() {
  if (handleNodes.length || !handleGroup || !app) return
  const corners: ResizeCorner[] = ['tl', 'tr', 'bl', 'br']
  handleGroup.removeAll?.()
  handleNodes = corners.map(() => {
    const node = new Rect({
      width: HANDLE_SIZE,
      height: HANDLE_SIZE,
      fill: '#ffffff',
      stroke: '#85ce61',
      strokeWidth: 2,
      visible: false,
      hittable: false
    })
    handleGroup!.add(node)
    return node
  })
}

/** 选中某张放置图片（显示手柄）；null 表示取消选中隐藏手柄 */
function setSelectedPlacement(id: number | null) {
  selectedPlacementId = id
  if (id == null) {
    placeHandle(null)
    return
  }
  const found = findPlacement(id)
  placeHandle(found && found.layer.visible ? found.p : null)
}

/** 当前生效的画笔颜色（橡皮擦为纸面背景色） */
function effectiveColor(): string {
  return isEraser.value ? bgColor.value : brushColor.value
}

/** 纸面基础适配尺寸（按 wrap 自适应），与缩放因子分离，支持滚轮缩放 */
let fitW = 0
let fitH = 0
/** 滚轮缩放倍数，默认 1 */
let zoom = 1
const ZOOM_MIN = 0.2
const ZOOM_MAX = 8

/** 计算纸面在 wrap 内的基础适配像素尺寸 */
function computeFit() {
  const wrap = wrapRef.value
  if (!wrap) return
  const maxW = wrap.clientWidth - 40
  const maxH = wrap.clientHeight - 40
  const scale = Math.min(maxW / canvasW.value, maxH / canvasH.value)
  fitW = Math.max(1, Math.floor(canvasW.value * scale))
  fitH = Math.max(1, Math.floor(canvasH.value * scale))
}

/** 按基础尺寸 × 缩放倍数设置纸面实际显示尺寸 */
function applyDisplay() {
  containerW = Math.max(1, Math.round(fitW * zoom))
  containerH = Math.max(1, Math.round(fitH * zoom))
  if (drawCanvasRef.value) {
    drawCanvasRef.value.style.width = `${containerW}px`
    drawCanvasRef.value.style.height = `${containerH}px`
  }
}

/** 在 wrap 内按比例自适应计算纸面像素尺寸 */
function fitCanvas() {
  computeFit()
  applyDisplay()
}

/** 画布滚轮缩放（以缩放倍数调整纸面显示尺寸，笔迹按归一化坐标自动等比缩放） */
function onWheel(e: WheelEvent) {
  e.preventDefault()
  const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
  if (e.ctrlKey) zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom * 1.2))
  else zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom * factor))
  applyDisplay()
  rebuildStrokes()
}

/* -------------------- 笔迹渲染（支持线型 / 笔型 / 笔锋） -------------------- */
/** 渲染结果：fill 笔锋多边形 或 stroke 等宽线条 */
interface RenderOut {
  /** true 用填充多边形（含笔锋），false 用等宽描边（实/虚/点线） */
  fill: boolean
  /** SVG path（fill 时为闭合多边形，否则为平滑中线） */
  path: string
  /** 基础线宽（目标坐标系像素，stroke 模式用） */
  width: number
  cap: string
  join: string
  dash?: number[]
}

/**
 * 方笔 → 方头（Leafer/Canvas 均为 'square'），圆/毛笔 → 圆头。
 * 注意：Leafer 的 strokeCap 只接受 'none'|'round'|'square'（无 'butt'），
 * 故统一用 'square' 表达平头，避免被忽略。
 */
function capFor(shape: BrushShape): string {
  return shape === 'square' ? 'square' : 'round'
}

/**
 * 线型映射为 dash 数组（按基础线宽等比缩放）
 */
function dashFor(style: StrokeStyle, baseW: number): number[] | undefined {
  if (style === 'dashed') return [Math.max(10, baseW * 2.5), Math.max(7, baseW * 1.6)]
  if (style === 'dotted') return [Math.max(2, baseW * 0.7), Math.max(9, baseW * 3)]
  return undefined
}

/** 计算每个离散点的宽度（两端笔锋收窄 + 毛笔中段鼓起） */
function taperWidths(pxs: { x: number; y: number }[], baseW: number, tipFrac: number, shape: BrushShape): number[] {
  const n = pxs.length
  const cum = new Array(n).fill(0)
  for (let i = 1; i < n; i++) {
    cum[i] = cum[i - 1] + Math.hypot(pxs[i].x - pxs[i - 1].x, pxs[i].y - pxs[i - 1].y)
  }
  const total = cum[n - 1] || 1
  // 笔锋收窄区域长度：随笔宽放大，但不超过笔画四成
  const taperLen = Math.min(total * 0.4, Math.max(baseW * 4, 10))
  // 平滑过渡曲线（smoothstep）：接近端点才逐渐收窄，过渡圆润，避免中途突然变细
  const smooth = (t: number) => {
    const c = Math.min(1, Math.max(0, t))
    return c * c * (3 - 2 * c)
  }
  // 距端点的归一化进度 → 0 表示在端点，1 表示已越过收窄区恢复全宽
  const tipGate = (dist: number) => smooth(dist / taperLen)
  // 最小宽度比例：保留一点残宽，避免收成刺眼的针尖
  const minFrac = Math.max(0.05, 1 - tipFrac) // 笔锋强度 → 端点收窄比例
  return pxs.map((_, i) => {
    // 取两端更靠近者决定收窄进度，保证两端都有笔锋
    const gate = Math.min(tipGate(cum[i]), tipGate(total - cum[i]))
    let w = (minFrac + (1 - minFrac) * gate) * baseW
    // 毛笔：中段鼓起，呈现毛笔运笔的粗细变化
    if (shape === 'calligraphy') {
      const mid = total ? cum[i] / total : 0.5
      w *= 1 + 0.5 * Math.sin(Math.PI * mid)
    }
    return w
  })
}

/** 平滑处理：先按距离抽稀控制点数，再 Chaikin 切角圆滑（保持端点不移动，利于留笔锋） */
function applySmoothing(pxs: { x: number; y: number }[], smooth: number, baseW: number): { x: number; y: number }[] {
  if (smooth <= 0.01 || pxs.length < 3) return pxs
  // 抽稀：相邻点间距小于阈值的合并，避免高平滑下 Chaikin 指数膨胀点数
  const step = Math.max(baseW * 0.4, 1.5)
  const kept: { x: number; y: number }[] = [pxs[0]]
  for (let i = 1; i < pxs.length; i++) {
    const last = kept[kept.length - 1]
    if (Math.hypot(pxs[i].x - last.x, pxs[i].y - last.y) >= step) kept.push(pxs[i])
  }
  if (kept.length < 3) return pxs
  // Chaikin 圆滑迭代次数随平滑度提升（0~5）
  let pts = kept
  const iters = Math.round(smooth * 5)
  for (let k = 0; k < iters; k++) {
    const out: { x: number; y: number }[] = []
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]
      const b = pts[i + 1]
      out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 })
      out.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 })
    }
    out.push(pts[pts.length - 1])
    pts = out
  }
  return pts
}

/** 确定性噪声（0~1）：同一 seed 恒稳定，保证重新渲染/导出边缘纹理一致 */
function noise01(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453
  return x - Math.floor(x)
}

/** 笔触纹理的边缘收窄比例（0=不处理，越大边缘越碎） */
function headShrink(head: BrushHead, seed: number): number {
  const n = noise01(seed)
  if (head === 'grain') return 0.04 + 0.1 * n // 颗粒：细密
  if (head === 'rough') return 0.05 + 0.22 * n // 粗粝：中度
  if (head === 'dry') return 0.08 + 0.6 * n * n // 干笔：偶发深缺口，扫开边缘
  return 0
}

/** 对半边宽度施加笔触收窄：越靠边缘越接近 0，形成毛糙/破碎边缘 */
function jitterHalf(half: number, head: BrushHead, seed: number): number {
  if (head === 'none') return half
  return half * Math.max(0.12, 1 - headShrink(head, seed))
}

/** 由变宽笔迹生成闭合多边形环（可实现两端笔锋 + 笔触边缘纹理），顶层逆序闭合 */
function taperRing(
  pxs: { x: number; y: number }[],
  baseW: number,
  tipFrac: number,
  shape: BrushShape,
  head: BrushHead = 'none'
): { x: number; y: number }[] {
  const n = pxs.length
  const widths = taperWidths(pxs, baseW, tipFrac, shape)
  const top: { x: number; y: number }[] = []
  const bottom: { x: number; y: number }[] = []
  for (let i = 0; i < n; i++) {
    let dx: number, dy: number
    if (i === 0) {
      dx = pxs[1].x - pxs[0].x
      dy = pxs[1].y - pxs[0].y
    } else if (i === n - 1) {
      dx = pxs[i].x - pxs[i - 1].x
      dy = pxs[i].y - pxs[i - 1].y
    } else {
      dx = pxs[i + 1].x - pxs[i - 1].x
      dy = pxs[i + 1].y - pxs[i - 1].y
    }
    const len = Math.hypot(dx, dy) || 1
    const nx = -dy / len
    const ny = dx / len
    const half = widths[i] / 2
    // 上下边缘分别用不同 seed，纹理不镜像、更自然
    top.push({ x: pxs[i].x + nx * jitterHalf(half, head, i * 3.17), y: pxs[i].y + ny * jitterHalf(half, head, i * 3.17) })
    bottom.push({ x: pxs[i].x - nx * jitterHalf(half, head, i * 3.17 + 0.618), y: pxs[i].y - ny * jitterHalf(half, head, i * 3.17 + 0.618) })
  }
  return [...top, ...bottom.reverse()]
}

function ringToPath(ring: { x: number; y: number }[]): string {
  return 'M ' + ring.map(p => `${p.x} ${p.y}`).join(' L ') + ' Z'
}

/**
 * 按线型把中心线切成若干可见片段（实线=整段；虚线/点线=多段亮段），
 * 每段给出 [start, end] 点索引区间。仅在虚线/点线时参与分段，实线原样返回。
 */
function carveSpans(
  pxs: { x: number; y: number }[],
  style: StrokeStyle,
  baseW: number
): { start: number; end: number }[] {
  const n = pxs.length
  if (n < 3 || style === 'solid') return [{ start: 0, end: n - 1 }]
  // 累计沿程距离
  const cum = new Array(n).fill(0)
  for (let i = 1; i < n; i++) {
    cum[i] = cum[i - 1] + Math.hypot(pxs[i].x - pxs[i - 1].x, pxs[i].y - pxs[i - 1].y)
  }
  if (!cum[n - 1]) return [{ start: 0, end: n - 1 }]
  const [onLen, offLen] = dashFor(style, baseW)!
  const cycle = onLen + offLen
  // 从首点起先亮后暗、交替重复，判断每点落在亮段还是暗段
  const on = new Array<boolean>(n)
  for (let i = 0; i < n; i++) on[i] = (cum[i] % cycle) <= onLen
  const spans: { start: number; end: number }[] = []
  let i = 0
  while (i < n) {
    if (!on[i]) {
      i++
      continue
    }
    let j = i
    while (j + 1 < n && on[j + 1]) j++
    if (j - i >= 1) spans.push({ start: i, end: j }) // 至少两点才渲染一段
    i = j + 1
  }
  return spans.length ? spans : [{ start: 0, end: n - 1 }]
}

/**
 * 生成填充多边形 SVG path：按线型分段，每段独立收细成环，多段会拼接成
 * 多个闭合子路径（实线=一段；虚线=多段；点线=短块均匀，避免收缩成针尖）。
 */
function buildFillPath(
  pxs: { x: number; y: number }[],
  s: StrokeData,
  baseW: number
): string {
  const spans = carveSpans(pxs, s.style, baseW)
  let d = ''
  for (const sp of spans) {
    const sub = pxs.slice(sp.start, sp.end + 1)
    if (sub.length < 2) continue
    // 虚线保留笔锋收细更有笔意；点线用均匀短块呈现“点”感，避免每点收成尖刺
    const tip = s.style === 'dotted' ? 0 : s.taper
    d += ringToPath(taperRing(sub, baseW, tip, s.shape, s.head))
  }
  return d || ringToPath(taperRing(pxs, baseW, s.taper, s.shape, s.head))
}

/** 计算单条笔迹的渲染几何（W/H 为目标坐标系宽高：容器显示用 containerW/H，导出用 canvasW/H） */
function renderStroke(s: StrokeData, W: number, H: number): RenderOut | null {
  if (!s.points || s.points.length < 2) return null
  const baseW = s.width * W
  // 需要填充多边形（才能承载）的情况：
  //  - 笔触纹理（颗粒/粗粝/干笔）必须用环承载
  //  - 毛笔（中段鼓起）必须用环承载
  //  - 圆笔带笔锋（圆头收细）用环实现
  // 方笔优先走等宽描边 + 方头/方角，让“方笔 vs 圆笔”有肉眼可辨的区别；
  // 仅当带纹理时回退到环（纹理效果优先，外观已明显不同于光滑方线）。
  const needFill =
    s.head !== 'none' || s.shape === 'calligraphy' || (s.shape !== 'square' && s.taper > 0.02)
  // 按平滑度圆滑线条（对两种模式都生效，端点保持不变）
  const pxs = applySmoothing(
    s.points.map(p => ({ x: p.x * W, y: p.y * H })),
    s.smooth,
    baseW
  )
  if (needFill) {
    return {
      fill: true,
      path: buildFillPath(pxs, s, baseW),
      width: baseW,
      cap: 'round',
      join: 'round'
    }
  }
  return {
    fill: false,
    path: smoothSegmentPath(pxs, W, H),
    width: baseW,
    cap: capFor(s.shape),
    join: s.shape === 'square' ? 'miter' : 'round',
    dash: dashFor(s.style, baseW)
  }
}

/** 由已转坐标系（屏幕/导出）点序列生成平滑二次贝塞尔 SVG path 字符串 */
function smoothSegmentPath(pxs: { x: number; y: number }[], W: number, H: number): string {
  let d = `M ${pxs[0].x} ${pxs[0].y}`
  for (let i = 1; i < pxs.length; i++) {
    const prev = pxs[i - 1]
    const cur = pxs[i]
    const mx = (prev.x + cur.x) / 2
    const my = (prev.y + cur.y) / 2
    d += ` Q ${prev.x} ${prev.y} ${mx} ${my}`
  }
  return d
}

/** 由归一化笔迹生成 Leafer Path（屏幕坐标，支持线型/笔型/笔锋） */
function buildPath(s: StrokeData): Path {
  const g = renderStroke(s, containerW, containerH)!
  // 有效透明度 = 不透明度 × 流量
  const opts: any = { path: g.path, opacity: s.opacity * s.flow }
  if (g.fill) {
    opts.fill = s.color
  } else {
    opts.stroke = s.color
    opts.strokeWidth = g.width
    // 注意 Leafer 属性名是 strokeCap / strokeJoin / dashPattern（非 strokeLineCap 等）
    opts.strokeCap = g.cap
    opts.strokeJoin = g.join
    if (g.dash) opts.dashPattern = g.dash
  }
  return new Path(opts)
}

/* -------------------- 实时绘制 -------------------- */
/** 当前笔刷参数快照（按下时固定，绘制过程不随设置变化） */
let curParams: StrokeData | null = null

/** 创建实时临时路径节点（至少 2 点才可渲染，笔锋多边形需要方向） */
function buildLivePath() {
  if (!curParams || curPoints.length < 2) return
  const g = renderStroke({ ...curParams, points: [...curPoints] }, containerW, containerH)
  if (!g) return
  const opts: any = { path: g.path, opacity: curParams.opacity * curParams.flow }
  if (g.fill) {
    opts.fill = curParams.color
  } else {
    opts.stroke = curParams.color
    opts.strokeWidth = g.width
    opts.strokeCap = g.cap
    opts.strokeJoin = g.join
    if (g.dash) opts.dashPattern = g.dash
  }
  curPath = new Path(opts)
  // 实时路径与已提交笔迹都放入当前活动图层组，统一管理、便于整体清理
  const layer = activeLayer()
  const lg = layer ? layerGroups.get(layer.id) : null
  if (lg) lg.add(curPath)
}

/** 按下：记录当前笔刷参数作为本次笔迹快照 */
function beginPath(points: { x: number; y: number }[]) {
  const isErase = isEraser.value
  curParams = {
    color: effectiveColor(),
    width: brushWidth.value / containerW,
    opacity: brushOpacity.value / 100,
    style: isErase ? 'solid' : brushStyle.value,
    shape: isErase ? 'round' : brushShape.value,
    taper: isErase ? 0 : brushTaper.value / 100,
    flow: isErase ? 1 : brushFlow.value / 100,
    smooth: isErase ? 0 : brushSmooth.value / 100,
    head: isErase ? 'none' : brushHead.value,
    points: []
  }
  curPoints = points
}

/**
 * 追加绘制点（二次贝塞尔平滑）。
 * 每次移动都整体重建 path 字符串，避免增量追加导致的渲染重叠/遮罩问题。
 */
function extendPath(p: { x: number; y: number }) {
  curPoints.push(p)
  if (!curParams) return
  if (!curPath && curPoints.length >= 2) buildLivePath()
  if (!curPath) return
  const g = renderStroke({ ...curParams, points: [...curPoints] }, containerW, containerH)
  if (g) (curPath as unknown as { path: string }).path = g.path
}

/** 结束绘制：提交到数据源 */
function endPath() {
  if (!curPath || curPoints.length < 2) {
    // 不足两个点的点按点处理（不作为笔迹提交）
    curPath?.remove()
    curParams = null
    curPath = null
    curPoints = []
    return
  }
  const list = curStrokes()
  if (!list) return
  list.push({
    ...(curParams as StrokeData),
    points: [...curPoints]
  })
  // 移除实时绘制的临时路径，统一由图层整体重建渲染，
  // 避免同一笔迹在 Leafer 树中存两份导致重叠/遮罩
  curPath.remove()
  curParams = null
  curPath = null
  curPoints = []
  rebuildStrokes()
}

// ---- 指针绘制 ----
function toNorm(e: PointerEvent): { x: number; y: number } {
  const rect = drawCanvasRef.value!.getBoundingClientRect()
  return {
    x: (e.clientX - rect.left) / rect.width,
    y: (e.clientY - rect.top) / rect.height
  }
}

/** 判定指针命中的四角手柄；命中返回角名，未命中返回 null */
function hitResizeCorner(n: { x: number; y: number }, p: Placement): ResizeCorner | null {
  const left = p.nx * containerW
  const top = p.ny * containerH
  const cx = (p.nx + p.nw) * containerW
  const cy = (p.ny + p.nh) * containerH
  const hx = n.x * containerW
  const hy = n.y * containerH
  const near = (a: number, b: number) => Math.abs(a - b) <= HANDLE_SIZE
  if (near(hx, left) && near(hy, top)) return 'tl'
  if (near(hx, cx) && near(hy, top)) return 'tr'
  if (near(hx, left) && near(hy, cy)) return 'bl'
  if (near(hx, cx) && near(hy, cy)) return 'br'
  return null
}

function onPointerDown(e: PointerEvent) {
  if (!app) return
  ensureDefaultLayer()
  const n = toNorm(e)
  // 活动层被隐藏时禁止绘制，避免画完看不到（与主流绘图软件一致）
  if (activeLayer() && !activeLayer()!.visible) {
    ElMessage.warning('当前图层已隐藏，请先在图层面板中显示')
    return
  }
  // 优先判定四角缩放手柄（手柄外露半格在图片矩形之外，必须先于图片命中检测）
  const list = visiblePlacementsFromTop()
  for (const p of list) {
    const corner = hitResizeCorner(n, p)
    if (corner) {
      resizeInfo = { id: p.id, corner }
      setSelectedPlacement(p.id)
      drawCanvasRef.value?.setPointerCapture(e.pointerId)
      return
    }
  }
  // 命中放置图片：拖动图片；不进入绘制
  const hit = hitPlacement(n.x, n.y)
  if (hit) {
    dragPlacement = {
      id: hit.id,
      offsetX: n.x - hit.nx,
      offsetY: n.y - hit.ny
    }
    setSelectedPlacement(hit.id)
    drawCanvasRef.value?.setPointerCapture(e.pointerId)
    return
  }
  // 空白处按下：取消选中并开始绘制
  setSelectedPlacement(null)
  drawing = true
  drawCanvasRef.value?.setPointerCapture(e.pointerId)
  beginPath([n])
}

/** 更新 PS 风格画笔光标：圆环半径 = 当前笔刷粗细，跟随鼠标 */
function updateBrushCursor(e: PointerEvent) {
  const c = brushCursorRef.value
  const wrap = wrapRef.value
  if (!c || !wrap) return
  const rect = wrap.getBoundingClientRect()
  const d = brushWidth.value
  c.style.width = `${d}px`
  c.style.height = `${d}px`
  c.style.left = `${e.clientX - rect.left}px`
  c.style.top = `${e.clientY - rect.top}px`
  c.style.display = 'block'
  c.classList.toggle('eraser', isEraser.value)
}

function hideBrushCursor() {
  if (brushCursorRef.value) brushCursorRef.value.style.display = 'none'
}

function onPointerEnter(e: PointerEvent) {
  updateBrushCursor(e)
}

function onPointerLeave() {
  hideBrushCursor()
}

function onPointerMove(e: PointerEvent) {
  updateBrushCursor(e)
  // 未按下时悬停四角手柄：切换为对应缩放光标，提示手柄可抓取
  if (!resizeInfo && !dragPlacement && !drawing) {
    const n = toNorm(e)
    let hoverCorner: ResizeCorner | null = null
    for (const p of visiblePlacementsFromTop()) {
      hoverCorner = hitResizeCorner(n, p)
      if (hoverCorner) break
    }
    if (drawCanvasRef.value) {
      drawCanvasRef.value.style.cursor =
        hoverCorner === 'tl' || hoverCorner === 'br' ? 'nwse-resize'
        : hoverCorner === 'tr' || hoverCorner === 'bl' ? 'nesw-resize'
        : ''
    }
  }
  // 缩放图片：按四个角拖拽，保持对角锚点不动调整宽高（归一化最小尺寸 24px）
  if (resizeInfo) {
    const n = toNorm(e)
    const p = findPlacement(resizeInfo!.id)?.p
    if (p) {
      const minW = 24 / containerW
      const minH = 24 / containerH
      const right = p.nx + p.nw
      const bottom = p.ny + p.nh
      // 根据拖拽哪个角，先计算以指针为边界的新矩形，再夹取最小尺寸
      let { nx, ny, nw, nh } = p
      const corner = resizeInfo.corner
      if (corner === 'tl') {
        nw = Math.max(minW, right - n.x)
        nh = Math.max(minH, bottom - n.y)
        nx = right - nw
        ny = bottom - nh
      } else if (corner === 'tr') {
        nw = Math.max(minW, n.x - p.nx)
        nh = Math.max(minH, bottom - n.y)
        ny = bottom - nh
      } else if (corner === 'bl') {
        nw = Math.max(minW, right - n.x)
        nh = Math.max(minH, n.y - p.ny)
        nx = right - nw
      } else {
        // br
        nw = Math.max(minW, n.x - p.nx)
        nh = Math.max(minH, n.y - p.ny)
      }
      p.nx = nx
      p.ny = ny
      p.nw = nw
      p.nh = nh
      const img = placementImageRefs.get(p.id)
      if (img) {
        img.x = nx * containerW
        img.y = ny * containerH
        img.width = nw * containerW
        img.height = nh * containerH
      }
      placeHandle(p)
    }
    return
  }
  // 拖动图片：实时更新归一化位置并同步 Leafer 节点坐标
  if (dragPlacement) {
    const n = toNorm(e)
    const p = findPlacement(dragPlacement!.id)?.p
    if (p) {
      // 图片左上角 = 指针位置 - 按下时的相对偏移（跟随鼠标平移）
      p.nx = n.x - dragPlacement.offsetX
      p.ny = n.y - dragPlacement.offsetY
      const img = placementImageRefs.get(p.id)
      if (img) {
        img.x = p.nx * containerW
        img.y = p.ny * containerH
      }
      // 手柄跟随图片移动
      placeHandle(p)
    }
    return
  }
  if (!drawing) return
  extendPath(toNorm(e))
}

function onPointerUp() {
  resizeInfo = null
  dragPlacement = null
  if (!drawing) return
  drawing = false
  endPath()
}

// ---- 操作 ----
function applySize() {
  if (canvasW.value < 1) canvasW.value = 1
  if (canvasH.value < 1) canvasH.value = 1
  // 改尺寸后重置缩放倍数，回到自适应适配
  zoom = 1
  fitCanvas()
  // 尺寸变化后纸面像素尺寸已更新，重建笔迹以保持位置
  requestAnimationFrame(() => rebuildStrokes())
}

function selectRatio(label: string) {
  const p = RATIO_PRESETS.find(x => x.label === label)
  if (!p) return
  activeRatio.value = label
  canvasW.value = p.w
  canvasH.value = p.h
  applySize()
}

function undo() {
  // 从最顶层开始找到最后一个有笔迹的图层，弹出其最后一条笔迹
  for (let i = layers.value.length - 1; i >= 0; i--) {
    const l = layers.value[i]
    if (l.strokes.length) {
      l.strokes.pop()
      break
    }
  }
  rebuildLayers()
}

function clearAll() {
  for (const l of layers.value) {
    l.strokes.length = 0
    l.placements.length = 0
  }
  setSelectedPlacement(null)
  rebuildLayers()
}

/** 按配置宽高离屏重绘各图层，返回 PNG dataURL（与画布渲染共用几何算法，
 *  自底向上逐层：层内图片在下、笔迹在上，隐层跳过，保证所见即所得） */
function renderImage(): string {
  const canvas = document.createElement('canvas')
  canvas.width = canvasW.value
  canvas.height = canvasH.value
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = bgColor.value
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  for (const l of layers.value) {
    if (!l.visible) continue
    // 层内图片底图
    for (const p of l.placements) {
      const img = loadedImages.get(p.url)
      if (!img) continue
      try {
        ctx.drawImage(img, p.nx * canvas.width, p.ny * canvas.height, p.nw * canvas.width, p.nh * canvas.height)
      } catch {
        // 跨域资源可能导致画布污染，忽略该图避免导出失败
      }
    }
    // 层内笔迹
    for (const s of l.strokes) {
      const g = renderStroke(s, canvas.width, canvas.height)
      if (!g) continue
      // 与画布渲染共用同一份几何（SVG path），保证所见即所得
      let path: Path2D
      try {
        path = new Path2D(g.path)
      } catch {
        continue
      }
      ctx.globalAlpha = s.opacity * s.flow
      if (g.fill) {
        ctx.fillStyle = s.color
        ctx.fill(path)
      } else {
        ctx.strokeStyle = s.color
        ctx.lineWidth = g.width
        ctx.lineCap = g.cap as CanvasLineCap
        ctx.lineJoin = g.join as CanvasLineJoin
        ctx.setLineDash(g.dash || [])
        ctx.stroke(path)
        ctx.setLineDash([])
      }
    }
  }
  ctx.globalAlpha = 1
  return canvas.toDataURL('image/png')
}

/** 全画布是否存在内容（含隐层），用于「撤销/清空/完成」的可用态判断 */
const hasContent = computed(() => layers.value.some(l => l.strokes.length > 0 || l.placements.length > 0))

function complete() {
  if (!hasContent.value) {
    ElMessage.info('画布为空，请先绘制内容')
    return
  }
  emit('complete', renderImage())
  emit('update:modelValue', false)
}

function close() {
  emit('update:modelValue', false)
}

// ---- 生命周期 ----
/**
 * 弹窗内容为懒渲染，onMounted 时容器尚不存在。改为在弹窗打开后初始化 Leafer，
 * 关闭时销毁；笔迹保存在 strokes 数据源中，重新打开会重建显示。
 */
let inited = false

function initApp() {
  if (inited || !drawCanvasRef.value) return
  inited = true
  fitCanvas()
  // 纸面背景由 .draw-canvas 的 CSS 背景承载（跟随 bgColor），
  // 故 Leafer 树保持透明，避免白色填充盖住背景色的设置
  app = new App({ view: drawCanvasRef.value, tree: {}, type: 'draw' })
  ;(app.tree as unknown as { fill: string }).fill = 'none'
  // 各图层组经 rebuildLayers 挂到 app.tree；缩放手柄组始终置于最上
  handleGroup = new Group()
  ;(app.tree as any).add(handleGroup)
  ensureDefaultLayer()
  rebuildLayers()
  const el = drawCanvasRef.value
  el.addEventListener('pointerdown', onPointerDown)
  el.addEventListener('pointerenter', onPointerEnter)
  el.addEventListener('pointerleave', onPointerLeave)
  el.addEventListener('pointermove', onPointerMove)
  el.addEventListener('pointerup', onPointerUp)
  el.addEventListener('pointercancel', onPointerUp)
  // 容器尺寸变化（弹窗缩放）时重新适配纸面
  resizeObserver = new ResizeObserver(() => {
    const prevW = containerW
    fitCanvas()
    if (prevW !== containerW) {
      rebuildStrokes()
      rebuildPlacements()
    }
  })
  if (wrapRef.value) resizeObserver.observe(wrapRef.value)
  // 画布滚轮缩放
  wrapRef.value?.addEventListener('wheel', onWheel, { passive: false })
  rebuildStrokes()
}

function destroyApp() {
  if (!inited) return
  inited = false
  resizeObserver?.disconnect()
  resizeObserver = null
  wrapRef.value?.removeEventListener('wheel', onWheel)
  const el = drawCanvasRef.value
  if (el) {
    el.removeEventListener('pointerdown', onPointerDown)
    el.removeEventListener('pointerenter', onPointerEnter)
    el.removeEventListener('pointerleave', onPointerLeave)
    el.removeEventListener('pointermove', onPointerMove)
    el.removeEventListener('pointerup', onPointerUp)
    el.removeEventListener('pointercancel', onPointerUp)
  }
  hideBrushCursor()
  app?.destroy()
  app = null
  layerGroups.forEach(g => g.remove?.())
  layerGroups.clear()
  handleGroup = null
  handleNodes = []
  dragPlacement = null
  resizeInfo = null
  selectedPlacementId = null
}

watch(
  () => props.modelValue,
  async val => {
    if (val) {
      // 每次打开：外部注入置底，本地新增在上；同一 url 去重，避免重复点击重复注入
      const injected = (props.assets || []).filter(a => !assets.value.some(x => x.url === a.url))
      assets.value = [...injected, ...assets.value]
      await nextTick()
      initApp()
    } else {
      destroyApp()
    }
  }
)
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :show-close="false"
    fullscreen
    append-to-body
    :close-on-click-modal="false"
    class="draw-plug-dlg"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="draw-plug">
      <!-- 顶栏：返回 / 标题 / 撤销清空 / 完成（与剪辑、3D 导演台保持一致） -->
      <HbCanvasPlugToolHeader title="画板" confirm-text="完成" @back="close" @confirm="complete">
        <template #left>
          <button class="tph-ghost" type="button" :disabled="!hasContent" @click="undo">撤销</button>
          <button class="tph-ghost" type="button" :disabled="!hasContent" @click="clearAll">清空</button>
        </template>
      </HbCanvasPlugToolHeader>

      <!-- 工具条 -->
      <div class="draw-toolbar">
        <!-- 画布尺寸 -->
        <div class="tool-group">
          <span class="group-label">画布</span>
          <el-select v-model="activeRatio" size="small" class="ratio-select" popper-class="draw-plug-popper" @change="selectRatio">
            <el-option v-for="p in RATIO_PRESETS" :key="p.label" :label="p.label" :value="p.label" />
          </el-select>
          <div class="size-inputs">
            <el-input-number v-model="canvasW" :min="1" :max="8192" size="small" controls-position="right" />
            <span class="size-x">×</span>
            <el-input-number v-model="canvasH" :min="1" :max="8192" size="small" controls-position="right" />
          </div>
          <el-button size="small" @click="applySize">应用</el-button>
        </div>

        <div class="tool-divider" />

        <!-- 笔刷工具：颜色 / 笔型 / 线型 / 橡皮 -->
        <div class="tool-group">
          <span class="group-label">笔刷</span>
          <input v-model="brushColor" type="color" class="color-picker" :disabled="isEraser" />
          <el-select v-model="brushShape" size="small" class="shape-select" popper-class="draw-plug-popper" :disabled="isEraser">
            <el-option label="圆笔" value="round" />
            <el-option label="方笔" value="square" />
            <el-option label="毛笔" value="calligraphy" />
          </el-select>
          <el-select v-model="brushStyle" size="small" class="style-select" popper-class="draw-plug-popper" :disabled="isEraser">
            <el-option label="实线" value="solid" />
            <el-option label="虚线" value="dashed" />
            <el-option label="点线" value="dotted" />
          </el-select>
          <el-select v-model="brushHead" size="small" class="head-select" popper-class="draw-plug-popper" :disabled="isEraser">
            <el-option label="光滑" value="none" />
            <el-option label="颗粒" value="grain" />
            <el-option label="粗粝" value="rough" />
            <el-option label="干笔" value="dry" />
          </el-select>
          <el-switch v-model="isEraser" active-text="橡皮" inactive-text="画笔" />
        </div>

        <div class="tool-divider" />

        <!-- 笔刷参数：粗细 / 透明 / 流量 / 平滑 / 笔锋 -->
        <div class="tool-group params">
          <div class="brush-slider">
            <span class="slider-label">粗细</span>
            <el-slider v-model="brushWidth" :min="1" :max="60" size="small" class="slider" />
            <span class="slider-val">{{ brushWidth }}</span>
          </div>
          <div class="brush-slider">
            <span class="slider-label">透明</span>
            <el-slider v-model="brushOpacity" :min="0" :max="100" size="small" class="slider" />
            <span class="slider-val">{{ brushOpacity }}%</span>
          </div>
          <div class="brush-slider">
            <span class="slider-label">流量</span>
            <el-slider v-model="brushFlow" :min="0" :max="100" size="small" class="slider" :disabled="isEraser" />
            <span class="slider-val">{{ brushFlow }}%</span>
          </div>
          <div class="brush-slider">
            <span class="slider-label">平滑</span>
            <el-slider v-model="brushSmooth" :min="0" :max="100" size="small" class="slider" :disabled="isEraser" />
            <span class="slider-val">{{ brushSmooth }}%</span>
          </div>
          <div class="brush-slider">
            <span class="slider-label">笔锋</span>
            <el-slider v-model="brushTaper" :min="0" :max="100" size="small" class="slider" :disabled="isEraser" />
            <span class="slider-val">{{ brushTaper }}%</span>
          </div>
        </div>

        <div class="tool-divider" />

        <!-- 背景色 -->
        <div class="tool-group">
          <span class="group-label">背景</span>
          <input v-model="bgColor" type="color" class="color-picker" />
        </div>

        <div class="tool-divider" />

        <!-- 图层管理开关 -->
        <div class="tool-group">
          <el-button
            size="small"
            :class="{ 'active-btn': layerPanelVisible }"
            @click="layerPanelVisible = !layerPanelVisible"
          >
            图层
          </el-button>
        </div>

      </div>

      <!-- 主体：素材面板（左侧，可折叠） + 绘制区 -->
      <div class="draw-body">
        <!-- 素材（资产）面板：左侧可折叠，本地上传图片，点击加入画布 -->
        <aside v-show="assetPanelVisible" class="assets-panel" :class="{ collapsed: assetPanelCollapsed }">
          <!-- 展开态：完整素材列表面板 -->
          <template v-if="!assetPanelCollapsed">
            <div class="assets-head">
              <span class="assets-title">素材</span>
              <div class="assets-head-actions">
                <el-button size="small" type="primary" @click="pickFiles">
                  <el-icon style="margin-right: 2px"><Upload /></el-icon>上传
                </el-button>
                <el-button size="small" text class="assets-collapse-btn" :title="'收起'" @click="toggleAssetsPanel">
                  <el-icon><ArrowLeft /></el-icon>
                </el-button>
              </div>
              <input ref="fileInputRef" type="file" accept="image/*" multiple class="hidden-file" @change="onUploadFiles" />
            </div>
            <div class="assets-list">
              <div
                v-for="a in assets"
                :key="a.url"
                class="asset-item"
                :title="'点击加入画布：' + a.name"
                @click="addAssetToBoard(a)"
              >
                <div class="asset-thumb">
                  <img :src="a.url" loading="lazy" />
                </div>
                <div class="asset-meta">
                  <span class="asset-name">{{ a.name }}</span>
                </div>
                <span class="asset-remove" :title="'移除'" @click.stop="removeAsset(a)">
                  <el-icon><Close /></el-icon>
                </span>
              </div>
              <div v-if="assets.length === 0" class="assets-empty">
                <el-icon class="assets-empty-icon"><Picture /></el-icon>
                <div class="assets-empty-text">暂无素材</div>
                <div class="assets-empty-hint">点击「上传」添加图片</div>
              </div>
            </div>
          </template>
          <!-- 折叠态：仅显示「展开」图标 -->
          <template v-else>
            <div class="assets-rail">
              <el-button size="small" text class="assets-rail-btn" title="展开素材" @click="toggleAssetsPanel">
                <el-icon><ArrowRight /></el-icon>
              </el-button>
            </div>
          </template>
        </aside>

        <!-- 绘制区域 -->
        <div ref="wrapRef" class="draw-wrap">
          <!-- PS 风格画笔光标：跟随鼠标，圆环大小 = 当前笔刷粗细 -->
          <div ref="brushCursorRef" class="brush-cursor"></div>
          <div ref="drawCanvasRef" class="draw-canvas" :style="{ backgroundColor: bgColor }"></div>
        </div>

        <!-- 图层面板（右侧）：显隐 / 重命名 / 排序 / 增删 / 活动层 -->
        <aside v-show="layerPanelVisible" class="layers-panel">
          <div class="layers-head">
            <span class="layers-title">图层</span>
            <div class="layers-head-actions">
              <el-button size="small" text class="layers-add-btn" title="新建图层" @click="addLayer">
                <el-icon><Plus /></el-icon>
              </el-button>
            </div>
          </div>
          <div class="layers-list">
            <div
              v-for="l in displayLayers"
              :key="l.id"
              class="layer-item"
              :class="{ active: l.id === activeLayerId, hidden: !l.visible }"
              @click="setActiveLayer(l.id)"
            >
              <span
                class="layer-eye"
                :title="l.visible ? '隐藏图层' : '显示图层'"
                @click.stop="toggleLayerVisibility(l)"
              >
                <el-icon><View v-if="l.visible" /><Hide v-else /></el-icon>
              </span>

              <!-- 名称：改名中输入框，其余文本（双击改名） -->
              <span v-if="renamingLayerId === l.id" class="layer-name-edit" @click.stop>
                <el-input
                  v-model="l.name"
                  size="small"
                  autofocus
                  :maxlength="24"
                  @keydown.enter="commitRename(l)"
                  @blur="commitRename(l)"
                />
              </span>
              <span v-else class="layer-name" :title="l.name" @dblclick.stop="startRename(l)">{{ l.name }}</span>

              <!-- 层内内容摘要提示 -->
              <span class="layer-badge" v-if="l.placements.length">{{ l.placements.length }}图</span>
              <span class="layer-badge" v-if="l.strokes.length">{{ l.strokes.length }}笔</span>

              <div class="layer-ops" @click.stop>
                <el-button size="small" text class="layer-op" title="重命名" @click="startRename(l)">
                  <el-icon><Edit /></el-icon>
                </el-button>
                <el-button size="small" text class="layer-op" title="上移" :disabled="l.id === displayLayers[0].id" @click="moveLayer(l, 1)">
                  <el-icon><Top /></el-icon>
                </el-button>
                <el-button size="small" text class="layer-op" title="下移" :disabled="l.id === displayLayers[displayLayers.length - 1].id" @click="moveLayer(l, -1)">
                  <el-icon><Bottom /></el-icon>
                </el-button>
                <el-button size="small" text class="layer-op danger" title="删除图层" :disabled="layers.length <= 0" @click="removeLayer(l)">
                  <el-icon><Delete /></el-icon>
                </el-button>
              </div>
            </div>
            <div v-if="layers.length === 0" class="layers-empty">暂无图层</div>
          </div>
        </aside>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped lang="scss">
/* 全屏弹窗主体：撑满视口，让绘制区最大化 */
.draw-plug-dlg {
  display: flex;
  flex-direction: column;
  margin: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  border-radius: 0;

  :deep(.el-dialog__header) {
    padding: 0;
    margin: 0;
    height: 0;
    overflow: hidden;
  }

  :deep(.el-dialog__body) {
    flex: 1;
    height: 100vh;
    padding: 0;
    overflow: hidden;
  }
}

.draw-plug {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

.draw-toolbar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--mc-border-color);
  background-color: var(--mc-bg-primary);
  flex-wrap: wrap;
}

.tool-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.group-label {
  font-size: 12px;
  color: var(--mc-text-secondary);
  white-space: nowrap;
}

.tool-divider {
  width: 1px;
  height: 24px;
  background-color: var(--mc-border-color);
}

.ratio-select {
  width: 110px;
}

.shape-select {
  width: 72px;
}

.style-select {
  width: 72px;
}

.head-select {
  width: 72px;
}

.size-inputs {
  display: flex;
  align-items: center;
  gap: 4px;

  :deep(.el-input-number) {
    width: 88px;
  }
}

.size-x {
  color: var(--mc-text-secondary);
}

.color-picker {
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid var(--mc-border-color);
  border-radius: 6px;
  background: transparent;
  cursor: pointer;

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}

.brush-slider {
  display: flex;
  align-items: center;
  gap: 6px;

  .slider {
    width: 90px;
  }

  .slider-label {
    font-size: 12px;
    color: var(--mc-text-secondary);
    white-space: nowrap;
  }

  .slider-val {
    font-size: 12px;
    color: var(--mc-text-secondary);
    min-width: 28px;
  }
}

.draw-wrap {
  position: relative;
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 20px;
  background-color: var(--mc-bg-secondary);
}

/* 绘制区 + 素材面板的横向容器 */
.draw-body {
  flex: 1;
  display: flex;
  min-height: 0;
}

/* 素材面板：左侧，可折叠成竖排图标 */
.assets-panel {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background-color: var(--mc-bg-secondary);
  border-right: 1px solid var(--mc-border-color);
  width: 240px;
  transition: width 0.18s ease;
}
.assets-panel.collapsed {
  width: 40px;
}

/* 头部 */
.assets-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--mc-border-color);
  min-height: 44px;
}
.assets-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--mc-text-primary);
  letter-spacing: 0.5px;
}
.assets-head-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}
.assets-collapse-btn {
  color: var(--mc-text-secondary);
}

/* 列表（单列）：用 flex 纵向布局，子项高度始终由内容决定；
   不用 grid——素材多时 grid 行会被容器高度均分压缩，卡片被压扁 */
.assets-list {
  flex: 1;
  min-height: 0; /* 显式声明基准，避免依赖 flex:1 隐式行为，确保可滚动 */
  overflow-y: auto;
  padding: 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* 单个素材卡：圆角 + 阴影 + 悬浮高亮 */
.asset-item {
  position: relative;
  display: flex;
  flex-direction: column;
  flex-shrink: 0; /* 列表项禁止收缩，超出交给 .assets-list 的 overflow-y:auto 滚动 */
  border-radius: 8px;
  overflow: hidden;
  cursor: pointer;
  background-color: var(--mc-bg-primary);
  border: 1px solid transparent;
  transition: border-color 0.15s ease, transform 0.15s ease, box-shadow 0.15s ease;
}
.asset-item:hover {
  border-color: var(--mc-accent);
  transform: translateY(-1px);
  box-shadow: 0 4px 12px var(--mc-shadow-color);
}
.asset-item:active {
  transform: translateY(0);
}

/* 缩略图容器：统一高度封面式裁切，视觉整齐；放置到纸面时仍用原图
   flex-shrink:0 防止容器空间不足时被压缩 */
.asset-thumb {
  flex-shrink: 0;
  width: 100%;
  height: 120px;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--mc-bg-secondary);
}
.asset-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

/* 名称区 */
.asset-meta {
  padding: 4px 6px 5px;
  background-color: var(--mc-bg-primary);
}
.asset-name {
  display: block;
  font-size: 11px;
  line-height: 1.3;
  color: var(--mc-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 移除按钮：悬浮时显现 */
.asset-remove {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 18px;
  height: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  border-radius: 50%;
  cursor: pointer;
  font-size: 10px;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.asset-item:hover .asset-remove {
  opacity: 1;
}
.asset-remove .el-icon {
  font-size: 10px;
}

/* 空态 */
.assets-empty {
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 36px 0 24px;
  color: var(--mc-text-tertiary);
  font-size: 12px;
}
.assets-empty-icon {
  font-size: 36px;
  margin-bottom: 8px;
  opacity: 0.4;
}
.assets-empty-text {
  font-size: 13px;
  margin-bottom: 2px;
}
.assets-empty-hint {
  font-size: 11px;
  opacity: 0.7;
}

/* 折叠态：仅显示「展开」图标 */
.assets-rail {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 44px;
  border-bottom: 1px solid var(--mc-border-color);
}
.assets-rail-btn {
  width: 32px;
  height: 32px;
  padding: 0;
  color: var(--mc-text-secondary);
}
.assets-rail-btn:hover {
  color: var(--mc-accent);
}

.hidden-file {
  display: none;
}

.active-btn {
  color: var(--mc-accent);
  border-color: var(--mc-accent);
}

.draw-canvas {
  border-radius: 4px;
  box-shadow: 0 8px 32px var(--mc-shadow-color);
  touch-action: none;
  /* 系统光标交给自定义画笔光标接管，呈现 PS 风格 */
  cursor: none;
  /* 作为 flex 子项时禁止收缩，避免缩放后宽度被容器压回、破坏等比缩放 */
  flex-shrink: 0;
}

/* PS 风格画笔光标：随笔刷粗细缩放的圆环 + 中心点 */
.brush-cursor {
  position: absolute;
  z-index: 5;
  left: 0;
  top: 0;
  width: 8px;
  height: 8px;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  border: 1px solid rgba(0, 0, 0, 0.8);
  background: rgba(255, 255, 255, 0.15);
  box-shadow: 0 0 1px rgba(0, 0, 0, 0.6), inset 0 0 0 1px rgba(255, 255, 255, 0.5);
  pointer-events: none;
  display: none;
}

.brush-cursor::after {
  /* 圆心校准点 */
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  width: 1px;
  height: 1px;
  background: rgba(255, 255, 255, 0.9);
  transform: translate(-50%, -50%);
}

.brush-cursor.eraser {
  background: rgba(255, 255, 255, 0.4);
  border-color: rgba(0, 0, 0, 0.9);
}

/* 图层面板：右侧固定宽度，独立滚动列表 */
.layers-panel {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  width: 220px;
  background-color: var(--mc-bg-secondary);
  border-left: 1px solid var(--mc-border-color);
}

.layers-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--mc-border-color);
  min-height: 44px;
}
.layers-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--mc-text-primary);
  letter-spacing: 0.5px;
}
.layers-head-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.layers-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.layer-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background-color: var(--mc-bg-primary);
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
  flex-shrink: 0;
}
.layer-item:hover {
  border-color: var(--mc-accent);
}
.layer-item.active {
  border-color: var(--mc-accent);
  background-color: var(--mc-accent-soft, rgba(133, 206, 97, 0.12));
}
.layer-item.hidden {
  opacity: 0.55;
}

.layer-eye {
  display: flex;
  align-items: center;
  color: var(--mc-text-secondary);
  cursor: pointer;
  font-size: 14px;
  flex-shrink: 0;
}
.layer-eye:hover {
  color: var(--mc-accent);
}

.layer-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--mc-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: default;
}
.layer-name-edit {
  flex: 1;
  min-width: 0;
}
.layer-name-edit :deep(.el-input__wrapper) {
  padding: 1px 6px;
}

.layer-badge {
  font-size: 10px;
  line-height: 1.4;
  padding: 1px 5px;
  border-radius: 8px;
  background-color: var(--mc-bg-secondary);
  color: var(--mc-text-tertiary);
  flex-shrink: 0;
}

.layer-ops {
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.15s ease;
  flex-shrink: 0;
}
.layer-item:hover .layer-ops {
  opacity: 1;
}
.layer-op {
  padding: 2px;
  width: 22px;
  height: 22px;
}
.layer-op.danger {
  color: var(--mc-danger, #f56c6c);
}

.layers-empty {
  padding: 24px 0;
  text-align: center;
  font-size: 12px;
  color: var(--mc-text-tertiary);
}
</style>

<!-- 弹窗经 Teleport 挂载到 body，scoped 样式无法命中 el-dialog 内部，故用全局样式撑满视口 -->
<style lang="scss">
.draw-plug-dlg.el-dialog {
  padding: 0;
  margin: 0;
  width: 100vw;
  height: 100vh;
  border-radius: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.draw-plug-dlg .el-dialog__header {
  padding: 0;
  margin: 0;
  height: 0;
  min-height: 0;
  overflow: hidden;
}

.draw-plug-dlg .el-dialog__body {
  flex: 1;
  min-height: 0;
  height: auto;
  padding: 0;
  overflow: hidden;
}

/* 分层：弹窗遮罩用工作台层级（--mc-z-workspace，见 hbcanvas-z-index.ts），
   绘制过程中端子菜单/右键菜单等不再透出/干扰 */
body > .el-overlay:has(.draw-plug-dlg) {
  z-index: var(--mc-z-workspace) !important;
}

/* 遮罩抬到工作台层级后，el-select 默认 popper z-index（约 2000+）会被盖住导致
   下拉选项看不到，这里把画板内下拉的 popper 抬到工作台 popper 层 */
.draw-plug-popper {
  z-index: var(--mc-z-workspace-popper) !important;
}
</style>