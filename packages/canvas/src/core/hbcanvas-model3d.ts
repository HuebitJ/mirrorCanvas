/**
 * 3D 模型节点渲染工具（three.js）
 *
 * 职责：
 *  - 按 URL 加载并缓存 glb/gltf 场景，多个卡片复用同一份解析结果
 *  - 提供单实例 3D 视口控制器：卡片内拖拽旋转（方位角/仰角）+ 滚轮缩放 + 截帧
 *  - 提供一次性离屏封面渲染（上传模型后生成卡片静态封面）
 *
 * 资源策略：
 *  - 全局只建议同时存在 1 个 WebGLRenderer（由 Model3dViewport 生命周期保证）
 *  - 模型缓存按 LRU 控制数量，超过上限时释放最久未用的资源
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js'

/** 已加载模型缓存上限 */
const MAX_CACHED_MODELS = 8

interface CachedModel {
  scene: THREE.Group
  /** 包围盒半径（用于相机自适应） */
  radius: number
  /** 包围盒中心 */
  center: THREE.Vector3
  lastUsed: number
}

const modelCache = new Map<string, CachedModel>()
const loadingTasks = new Map<string, Promise<CachedModel>>()

/** 计算模型包围球（半径 + 中心） */
function measureModel(object: THREE.Object3D): { radius: number; center: THREE.Vector3 } {
  const box = new THREE.Box3().setFromObject(object)
  const sphere = new THREE.Sphere()
  box.getBoundingSphere(sphere)
  const radius = Number.isFinite(sphere.radius) && sphere.radius > 0 ? sphere.radius : 1
  return { radius, center: sphere.center.clone() }
}

/** 释放模型场景资源 */
function disposeObject3D(root: THREE.Object3D): void {
  root.traverse(obj => {
    const mesh = obj as THREE.Mesh
    if (mesh.geometry) mesh.geometry.dispose()
    const material = (mesh as unknown as { material?: THREE.Material | THREE.Material[] }).material
    if (!material) return
    const list = Array.isArray(material) ? material : [material]
    for (const m of list) {
      for (const value of Object.values(m as unknown as Record<string, unknown>)) {
        if (value instanceof THREE.Texture) value.dispose()
      }
      m.dispose()
    }
  })
}

/** 淘汰最久未使用的模型 */
function evictIfNeeded(): void {
  if (modelCache.size <= MAX_CACHED_MODELS) return
  const entries = [...modelCache.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)
  const removeCount = modelCache.size - MAX_CACHED_MODELS
  for (let i = 0; i < removeCount; i++) {
    const [url, item] = entries[i]
    disposeObject3D(item.scene)
    modelCache.delete(url)
  }
}

/** 加载模型（带缓存与并发去重） */
export function loadModel3d(url: string): Promise<CachedModel> {
  const cached = modelCache.get(url)
  if (cached) {
    cached.lastUsed = Date.now()
    return Promise.resolve(cached)
  }
  const pending = loadingTasks.get(url)
  if (pending) return pending
  const task = new Promise<CachedModel>((resolve, reject) => {
    new GLTFLoader().load(
      url,
      gltf => {
        const scene = gltf.scene || gltf.scenes?.[0]
        if (!scene) {
          reject(new Error('模型内容为空'))
          return
        }
        // 统一开启阴影与材质色彩空间修正
        scene.traverse(obj => {
          const mesh = obj as THREE.Mesh
          if (!mesh.isMesh) return
          mesh.castShadow = false
          mesh.receiveShadow = false
          const material = (mesh as unknown as { material?: THREE.Material | THREE.Material[] }).material
          const list = material ? (Array.isArray(material) ? material : [material]) : []
          for (const m of list) {
            const std = m as THREE.MeshStandardMaterial
            if (std.map) std.map.colorSpace = THREE.SRGBColorSpace
          }
        })
        const { radius, center } = measureModel(scene)
        const item: CachedModel = { scene, radius, center, lastUsed: Date.now() }
        modelCache.set(url, item)
        evictIfNeeded()
        resolve(item)
      },
      undefined,
      err => reject(err instanceof Error ? err : new Error('模型加载失败'))
    )
  })
  loadingTasks.set(url, task)
  task.finally(() => loadingTasks.delete(url))
  return task
}

/** 清空模型缓存（宿主切换项目时调用） */
export function clearModel3dCache(): void {
  modelCache.forEach(item => disposeObject3D(item.scene))
  modelCache.clear()
}

/** 构建基础场景（灯光 + 环境） */
function buildScene(): { scene: THREE.Scene; dispose: () => void } {
  const scene = new THREE.Scene()
  const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.6)
  hemi.position.set(0, 1, 0)
  scene.add(hemi)
  const key = new THREE.DirectionalLight(0xffffff, 2.2)
  key.position.set(3, 5, 4)
  scene.add(key)
  const fill = new THREE.DirectionalLight(0xffffff, 1.1)
  fill.position.set(-4, 2, -3)
  scene.add(fill)
  const rim = new THREE.DirectionalLight(0xffffff, 0.8)
  rim.position.set(0, -3, -4)
  scene.add(rim)
  return {
    scene,
    dispose: () => {
      hemi.dispose()
      key.dispose()
      fill.dispose()
      rim.dispose()
    }
  }
}

export interface Model3dViewportOptions {
  /** 承载 canvas 的容器（尺寸变化由 resize 传入） */
  container: HTMLElement
  /** 模型地址 */
  url: string
  /** 画布像素比上限（默认 2） */
  maxPixelRatio?: number
  /** 交互状态变化回调（用于外部做收起判定等） */
  onInteract?: () => void
  /** 相机朝向变化回调（拖拽旋转 / 方向球 / 复位后），用于同步外部方向控件 */
  onOrientationChange?: (azimuth: number, elevation: number) => void
}

/** 仰角上限（弧度），留一点余量避免相机与模型上下极点重合 */
const MAX_ELEVATION = Math.PI / 2 - 0.06
/** 默认视角 */
const DEFAULT_AZIMUTH = Math.PI * 0.25
const DEFAULT_ELEVATION = Math.PI * 0.18

/**
 * 3D 视口控制器（单实例）：
 *  - 拖拽：轨道旋转（方位角 / 仰角）
 *  - 滚轮：拉近 / 拉远
 *  - capture：把当前画面截帧成 dataURL（用于卡片封面）
 */
export class Model3dViewport {
  private readonly container: HTMLElement
  private readonly maxPixelRatio: number
  private readonly onInteract?: () => void
  private readonly onOrientationChange?: (azimuth: number, elevation: number) => void

  private renderer: THREE.WebGLRenderer | null = null
  private baseScene: THREE.Scene | null = null
  private baseDispose: (() => void) | null = null
  private camera: THREE.PerspectiveCamera | null = null
  private modelRoot: THREE.Object3D | null = null
  private modelRadius = 1
  private modelCenter = new THREE.Vector3()

  private width = 0
  private height = 0

  /** 方位角 / 仰角（弧度） */
  private azimuth = DEFAULT_AZIMUTH
  private elevation = DEFAULT_ELEVATION
  /** 相机距离倍数（相对自适应距离） */
  private distanceScale = 1

  private raf = 0
  private running = false
  private dragging = false
  private lastX = 0
  private lastY = 0
  private dragPointerId: number | null = null

  private currentUrl = ''
  private loadToken = 0

  private readonly handlePointerDown = (e: PointerEvent) => this.onPointerDown(e)
  private readonly handlePointerMove = (e: PointerEvent) => this.onPointerMove(e)
  private readonly handlePointerUp = (e: PointerEvent) => this.onPointerUp(e)
  private readonly handleWheel = (e: WheelEvent) => this.onWheel(e)

  constructor(options: Model3dViewportOptions) {
    this.container = options.container
    this.maxPixelRatio = options.maxPixelRatio ?? 2
    this.onInteract = options.onInteract
    this.onOrientationChange = options.onOrientationChange
    this.setup()
  }

  /** 初始化渲染器与事件 */
  private setup(): void {
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      // 允许 toDataURL 截帧（失焦时写回卡片封面）
      preserveDrawingBuffer: true
    })
    renderer.setClearAlpha(0)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.05
    renderer.domElement.style.cssText = 'width:100%;height:100%;display:block;touch-action:none;'
    this.container.appendChild(renderer.domElement)
    this.renderer = renderer

    const built = buildScene()
    this.baseScene = built.scene
    this.baseDispose = built.dispose
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.01, 200)
    this.camera.position.set(0, 0, 5)

    const el = renderer.domElement
    el.addEventListener('pointerdown', this.handlePointerDown)
    el.addEventListener('pointermove', this.handlePointerMove)
    el.addEventListener('pointerup', this.handlePointerUp)
    el.addEventListener('pointercancel', this.handlePointerUp)
    el.addEventListener('pointerleave', this.handlePointerUp)
    el.addEventListener('wheel', this.handleWheel, { passive: false })
  }

  /** 设置/切换模型；同一地址会复用缓存 */
  async setUrl(url: string): Promise<void> {
    if (url === this.currentUrl && this.modelRoot) return
    this.currentUrl = url
    const token = ++this.loadToken
    if (!url) {
      this.clearModel()
      return
    }
    try {
      const item = await loadModel3d(url)
      if (token !== this.loadToken) return
      this.clearModel()
      const clone = cloneSkeleton(item.scene) as THREE.Group
      // 居中模型：让旋转围绕包围盒中心
      clone.position.sub(item.center)
      const wrapper = new THREE.Group()
      wrapper.add(clone)
      this.baseScene?.add(wrapper)
      this.modelRoot = wrapper
      this.modelRadius = item.radius
      this.modelCenter.copy(item.center)
      this.azimuth = DEFAULT_AZIMUTH
      this.elevation = DEFAULT_ELEVATION
      this.distanceScale = 1
      this.emitOrientation()
      this.renderFrame()
      this.start()
    } catch (err) {
      // 加载失败：保持空场景（卡片封面仍在），由调用方决定是否提示
      console.warn('[model3d] 模型加载失败', url, err)
    }
  }

  /** 清空当前模型实例（几何/材质与缓存共享，这里只从场景移除，不释放） */
  private clearModel(): void {
    if (!this.modelRoot) return
    this.baseScene?.remove(this.modelRoot)
    this.modelRoot = null
  }

  /** 设置视口尺寸（CSS 像素） */
  resize(width: number, height: number): void {
    if (!this.renderer || !this.camera) return
    const w = Math.max(1, Math.floor(width))
    const h = Math.max(1, Math.floor(height))
    if (w === this.width && h === this.height) return
    this.width = w
    this.height = h
    const dpr = Math.min(window.devicePixelRatio || 1, this.maxPixelRatio)
    this.renderer.setPixelRatio(dpr)
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderFrame()
  }

  /** 开始渲染循环（仅激活时运行，减少 GPU 占用） */
  start(): void {
    if (this.running) return
    this.running = true
    const loop = () => {
      if (!this.running) return
      this.renderFrame()
      this.raf = requestAnimationFrame(loop)
    }
    this.raf = requestAnimationFrame(loop)
  }

  /** 暂停渲染循环 */
  stop(): void {
    this.running = false
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  /** 截帧：返回 dataURL（jpeg），失败返回空串 */
  capture(type: 'image/jpeg' | 'image/png' = 'image/jpeg', quality = 0.9): string {
    // 模型尚未加载完成时不截帧，避免把空白画面写成卡片封面
    if (!this.renderer || !this.modelRoot) return ''
    try {
      this.renderFrame()
      return this.renderer.domElement.toDataURL(type, quality)
    } catch {
      return ''
    }
  }

  /** 重置视角 */
  resetView(): void {
    this.azimuth = DEFAULT_AZIMUTH
    this.elevation = DEFAULT_ELEVATION
    this.distanceScale = 1
    this.emitOrientation()
    this.renderFrame()
  }

  /** 当前相机朝向（弧度）：方位角已归一化到 [-π, π] */
  getOrientation(): { azimuth: number; elevation: number } {
    return { azimuth: this.azimuth, elevation: this.elevation }
  }

  /**
   * 直接设置相机朝向（弧度）：供方向球等控件做「绝对对准」，
   * 与拖拽旋转共用同一套方位角/仰角，切换控件时视觉连续。
   */
  setOrientation(azimuth: number, elevation: number): void {
    this.azimuth = Number.isFinite(azimuth) ? azimuth : this.azimuth
    this.elevation = Number.isFinite(elevation)
      ? Math.max(-MAX_ELEVATION, Math.min(MAX_ELEVATION, elevation))
      : this.elevation
    this.emitOrientation()
    this.renderFrame()
    this.onInteract?.()
  }

  /** 通知外部朝向变化（方位角归一化到 [-π, π]，供角度指示控件使用） */
  private emitOrientation(): void {
    const az = Math.atan2(Math.sin(this.azimuth), Math.cos(this.azimuth))
    this.onOrientationChange?.(az, this.elevation)
  }

  /** 释放渲染器与模型资源 */
  dispose(): void {
    this.stop()
    const el = this.renderer?.domElement
    if (el) {
      el.removeEventListener('pointerdown', this.handlePointerDown)
      el.removeEventListener('pointermove', this.handlePointerMove)
      el.removeEventListener('pointerup', this.handlePointerUp)
      el.removeEventListener('pointercancel', this.handlePointerUp)
      el.removeEventListener('pointerleave', this.handlePointerUp)
      el.removeEventListener('wheel', this.handleWheel)
      el.remove()
    }
    this.clearModel()
    this.baseDispose?.()
    this.baseScene = null
    this.renderer?.dispose()
    this.renderer = null
  }

  /** 计算当前相机位置 */
  private updateCamera(): void {
    if (!this.camera) return
    const fov = (this.camera.fov * Math.PI) / 180
    // 自适应距离：保证模型完整入镜（半径 / sin(fov/2)）
    const baseDistance = (this.modelRadius / Math.sin(fov / 2)) * 1.15
    const distance = baseDistance * this.distanceScale
    const cosEl = Math.cos(this.elevation)
    this.camera.position.set(
      Math.sin(this.azimuth) * cosEl * distance,
      Math.sin(this.elevation) * distance,
      Math.cos(this.azimuth) * cosEl * distance
    )
    this.camera.lookAt(0, 0, 0)
    this.camera.near = Math.max(0.001, distance - this.modelRadius * 4)
    this.camera.far = distance + this.modelRadius * 6
    this.camera.updateProjectionMatrix()
  }

  private renderFrame(): void {
    if (!this.renderer || !this.baseScene || !this.camera) return
    this.updateCamera()
    this.renderer.render(this.baseScene, this.camera)
  }

  private onPointerDown(e: PointerEvent): void {
    if (this.dragPointerId !== null) return
    this.dragPointerId = e.pointerId
    this.dragging = true
    this.lastX = e.clientX
    this.lastY = e.clientY
    try {
      ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
    } catch {
      /* ignore */
    }
    // 阻断画布平移/框选
    e.stopPropagation()
    e.preventDefault()
    this.onInteract?.()
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.dragging || e.pointerId !== this.dragPointerId) return
    const dx = e.clientX - this.lastX
    const dy = e.clientY - this.lastY
    this.lastX = e.clientX
    this.lastY = e.clientY
    this.azimuth -= dx * 0.01
    this.elevation = Math.max(-MAX_ELEVATION, Math.min(MAX_ELEVATION, this.elevation + dy * 0.01))
    this.emitOrientation()
    this.renderFrame()
    e.stopPropagation()
    this.onInteract?.()
  }

  private onPointerUp(e: PointerEvent): void {
    if (this.dragPointerId !== null && e.pointerId !== this.dragPointerId) return
    this.dragging = false
    this.dragPointerId = null
  }

  private onWheel(e: WheelEvent): void {
    // 视口内滚轮只缩放模型，不触发画布缩放
    e.preventDefault()
    e.stopPropagation()
    const factor = Math.exp(e.deltaY * 0.0012)
    this.distanceScale = Math.max(0.55, Math.min(2.4, this.distanceScale * factor))
    this.renderFrame()
    this.onInteract?.()
  }
}

/**
 * 一次性离屏渲染模型封面（上传模型后生成卡片静态封面）。
 * 内部创建临时 WebGL 上下文，渲染完成后立即释放。
 */
export function renderModelCover(url: string, width: number, height: number): Promise<string> {
  const w = Math.max(64, Math.min(1024, Math.round(width)))
  const h = Math.max(64, Math.min(1024, Math.round(height)))
  return new Promise(resolve => {
    const canvas = document.createElement('canvas')
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(1)
    renderer.setSize(w, h, false)
    renderer.setClearAlpha(0)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    const built = buildScene()
    const camera = new THREE.PerspectiveCamera(38, w / h, 0.01, 200)
    const cleanup = () => {
      built.dispose()
      renderer.dispose()
      // 主动丢弃上下文，避免占用浏览器 WebGL 上下文配额
      renderer.forceContextLoss()
    }
    loadModel3d(url)
      .then(item => {
        const clone = cloneSkeleton(item.scene) as THREE.Group
        clone.position.sub(item.center)
        built.scene.add(clone)
        const fov = (camera.fov * Math.PI) / 180
        const distance = (item.radius / Math.sin(fov / 2)) * 1.15
        const azimuth = Math.PI * 0.25
        const elevation = Math.PI * 0.18
        camera.position.set(
          Math.sin(azimuth) * Math.cos(elevation) * distance,
          Math.sin(elevation) * distance,
          Math.cos(azimuth) * Math.cos(elevation) * distance
        )
        camera.lookAt(0, 0, 0)
        renderer.render(built.scene, camera)
        const dataUrl = canvas.toDataURL('image/jpeg', 0.9)
        // 克隆实例与缓存共享几何/材质，只从场景移除，不释放资源
        built.scene.remove(clone)
        cleanup()
        resolve(dataUrl)
      })
      .catch(() => {
        cleanup()
        resolve('')
      })
  })
}
