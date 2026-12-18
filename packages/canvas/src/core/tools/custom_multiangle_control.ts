/**
 * 多角度（镜头自由视角）3D 工具
 *
 * 参考 .trae/ref/zeroCameraControl.js 的"镜头视角模式"改写为 TS：
 *  - 从相机视角观察源图平面（无控制柄/指示器，界面更干净）
 *  - 按住拖拽：轨道旋转（方位角/仰角）
 *  - 滚轮：镜头拉近/拉远（距离）
 *  - 实时根据 方位角/仰角/距离 生成镜头提示词（供图生图模型使用）
 *
 * 本模块不依赖 Vue：只负责 three.js 场景与交互，状态通过 onStateChange 通知上层。
 */
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'

export interface MultiangleState {
  azimuth: number
  elevation: number
  distance: number
}

export interface MultiangleControlOptions {
  /** 挂载容器（将 3D canvas 插入其中） */
  container: HTMLElement
  /** 源图 URL（可后续通过 setImage 更新） */
  imageUrl?: string | null
  /** 初始镜头参数 */
  initial?: Partial<MultiangleState>
  /** 状态变化回调（拖拽/缩放/重置时触发） */
  onStateChange?: (state: MultiangleState) => void
}

const DEFAULT_STATE: MultiangleState = { azimuth: 0, elevation: 0, distance: 3 }

/** 方位角分档 → 方向描述 */
const AZIMUTH_NAMES: Array<[number, string]> = [
  [22.5, '正面'],
  [67.5, '右前四分之三'],
  [112.5, '右侧面'],
  [157.5, '右后四分之三'],
  [202.5, '背面'],
  [247.5, '左后四分之三'],
  [292.5, '左侧面'],
  [337.5, '左前四分之三']
]

export class MultiangleControl {
  private container: HTMLElement
  private onStateChange?: (state: MultiangleState) => void

  private state: MultiangleState
  private liveAzimuth: number
  private liveElevation: number
  private liveDistance: number

  // three.js
  private scene!: THREE.Scene
  private camera!: THREE.PerspectiveCamera
  private renderer!: THREE.WebGLRenderer
  private time = 0
  private animationId: number | null = null
  private resizeObserver: ResizeObserver | null = null

  // 场景对象
  private subjectBox!: THREE.Mesh
  private imagePlane!: THREE.Mesh
  private planeMat!: THREE.MeshBasicMaterial

  // 交互状态
  private isDragging = false
  private orbitStartX = 0
  private orbitStartY = 0
  private orbitStartAzimuth = 0
  private orbitStartElevation = 0

  private readonly CENTER = new THREE.Vector3(0, 0.5, 0)

  constructor(options: MultiangleControlOptions) {
    this.container = options.container
    this.onStateChange = options.onStateChange
    this.state = { ...DEFAULT_STATE, ...options.initial }
    this.liveAzimuth = this.state.azimuth
    this.liveElevation = this.state.elevation
    this.liveDistance = this.state.distance

    this.initThreeJS()
    this.bindEvents()
    this.updateCamera()
    this.animate()
    if (options.imageUrl) this.setImage(options.imageUrl)
  }

  /* -------------------- 场景初始化 -------------------- */

  private initThreeJS() {
    const width = this.container.clientWidth || 320
    const height = this.container.clientHeight || 320

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(0x0a0a0f)

    this.camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 1000)

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    this.renderer.setSize(width, height)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.container.appendChild(this.renderer.domElement)

    // 照明整体提亮：环境光 + 主光 + 补光，避免视口黑乎乎看不清细节
    const ambientLight = new THREE.AmbientLight(0xffffff, 1.8)
    this.scene.add(ambientLight)

    const mainLight = new THREE.DirectionalLight(0xffffff, 2.4)
    mainLight.position.set(5, 10, 5)
    this.scene.add(mainLight)

    const fillLight = new THREE.DirectionalLight(0x59bcf7, 0.6)
    fillLight.position.set(-5, 5, -5)
    this.scene.add(fillLight)

    const gridHelper = new THREE.GridHelper(5, 20, 0x2a2a44, 0x1c1c2a)
    gridHelper.position.y = -0.01
    this.scene.add(gridHelper)

    this.createSubject()
  }

  private createSubject() {
    // 主体：圆角正方体（8 角圆角）；与正面贴图板同为不受光照影响的基础材质，亮度观感一致
    const size = 1.2
    this.subjectBox = new THREE.Mesh(
      new RoundedBoxGeometry(size, size, size, 4, 0.18),
      new THREE.MeshBasicMaterial({ color: 0x808080 })
    )
    this.subjectBox.position.copy(this.CENTER)
    this.scene.add(this.subjectBox)

    // 正面贴图薄板：贴合圆角正方体正面的有效平面区域（1.2 - 2×0.18 ≈ 0.84）
    this.planeMat = new THREE.MeshBasicMaterial({ color: 0x3a3a4a })
    this.imagePlane = new THREE.Mesh(
      new RoundedBoxGeometry(0.84, 0.84, 0.02, 4, 0.1),
      this.planeMat
    )
    this.imagePlane.position.set(this.CENTER.x, this.CENTER.y, this.CENTER.z + size / 2 + 0.012)
    this.scene.add(this.imagePlane)
  }

  /* -------------------- 相机与视觉更新 -------------------- */

  private updateCamera() {
    const azRad = (this.liveAzimuth * Math.PI) / 180
    const elRad = (this.liveElevation * Math.PI) / 180
    // distance 越大相机越近（0 → 全景 / 10 → 特写）
    const visualDist = 2.6 - (this.liveDistance / 10) * 2.0

    const x = visualDist * Math.sin(azRad) * Math.cos(elRad)
    const y = this.CENTER.y + visualDist * Math.sin(elRad)
    const z = visualDist * Math.cos(azRad) * Math.cos(elRad)

    this.camera.position.set(x, y, z)
    this.camera.lookAt(this.CENTER)

    if (this.onStateChange) {
      this.onStateChange({ ...this.state })
    }
  }

  /** 生成镜头提示词（供图生图模型使用） */
  generatePrompt(): string {
    const hAngle = ((this.state.azimuth % 360) + 360) % 360
    let hDirection: string
    if (hAngle < 22.5 || hAngle >= 337.5) hDirection = 'front view'
    else if (hAngle < 67.5) hDirection = 'front-right quarter view'
    else if (hAngle < 112.5) hDirection = 'right side view'
    else if (hAngle < 157.5) hDirection = 'back-right quarter view'
    else if (hAngle < 202.5) hDirection = 'back view'
    else if (hAngle < 247.5) hDirection = 'back-left quarter view'
    else if (hAngle < 292.5) hDirection = 'left side view'
    else hDirection = 'front-left quarter view'

    let vDirection: string
    if (this.state.elevation < -15) vDirection = 'low-angle shot'
    else if (this.state.elevation < 15) vDirection = 'eye-level shot'
    else if (this.state.elevation < 45) vDirection = 'elevated shot'
    else vDirection = 'high-angle shot'

    let distance: string
    if (this.state.distance < 2) distance = 'wide shot'
    else if (this.state.distance < 6) distance = 'medium shot'
    else distance = 'close-up'

    return `<sks> ${hDirection} ${vDirection} ${distance}`
  }

  /** 生成中文镜头描述（UI 展示用） */
  generatePromptZh(): string {
    const hAngle = ((this.state.azimuth % 360) + 360) % 360
    let hDirection = AZIMUTH_NAMES[0][1]
    for (const [bound, name] of AZIMUTH_NAMES) {
      if (hAngle < bound) {
        hDirection = name
        break
      }
    }

    let vDirection: string
    if (this.state.elevation < -15) vDirection = '低角度仰拍'
    else if (this.state.elevation < 15) vDirection = '平视'
    else if (this.state.elevation < 45) vDirection = '俯视'
    else vDirection = '高角度俯拍'

    let distance: string
    if (this.state.distance < 2) distance = '全景'
    else if (this.state.distance < 6) distance = '中景'
    else distance = '特写'

    return `${hDirection} · ${vDirection} · ${distance}`
  }

  /* -------------------- 交互 -------------------- */

  private bindEvents() {
    const canvas = this.renderer.domElement

    canvas.addEventListener('mousedown', this.onPointerDown)
    canvas.addEventListener('mousemove', this.onPointerMove)
    canvas.addEventListener('mouseup', this.onPointerUp)
    canvas.addEventListener('mouseleave', this.onPointerUp)
    canvas.addEventListener('contextmenu', e => e.preventDefault())

    // 触摸支持
    canvas.addEventListener(
      'touchstart',
      e => {
        e.preventDefault()
        const touch = e.touches[0]
        this.onPointerDown({ clientX: touch.clientX, clientY: touch.clientY } as MouseEvent)
      },
      { passive: false }
    )
    canvas.addEventListener(
      'touchmove',
      e => {
        e.preventDefault()
        const touch = e.touches[0]
        this.onPointerMove({ clientX: touch.clientX, clientY: touch.clientY } as MouseEvent)
      },
      { passive: false }
    )
    canvas.addEventListener('touchend', () => this.onPointerUp())

    // 滚轮缩放（拉近/拉远）
    canvas.addEventListener(
      'wheel',
      e => {
        e.preventDefault()
        const delta = e.deltaY * 0.01
        this.liveDistance = Math.max(0, Math.min(10, this.liveDistance - delta))
        this.state.distance = Math.round(this.liveDistance * 10) / 10
        this.updateCamera()
      },
      { passive: false }
    )

    // 尺寸自适应
    this.resizeObserver = new ResizeObserver(() => this.onResize())
    this.resizeObserver.observe(this.container)
  }

  private onPointerDown = (event: MouseEvent) => {
    this.isDragging = true
    this.orbitStartX = event.clientX
    this.orbitStartY = event.clientY
    this.orbitStartAzimuth = this.liveAzimuth
    this.orbitStartElevation = this.liveElevation
    this.renderer.domElement.style.cursor = 'grabbing'
  }

  private onPointerMove = (event: MouseEvent) => {
    if (!this.isDragging) return
    const deltaX = event.clientX - this.orbitStartX
    const deltaY = event.clientY - this.orbitStartY
    const sensitivity = 0.5

    let newAzimuth = this.orbitStartAzimuth - deltaX * sensitivity
    while (newAzimuth < 0) newAzimuth += 360
    while (newAzimuth >= 360) newAzimuth -= 360
    this.liveAzimuth = newAzimuth
    this.state.azimuth = Math.round(this.liveAzimuth)

    let newElevation = this.orbitStartElevation + deltaY * sensitivity
    newElevation = Math.max(-30, Math.min(60, newElevation))
    this.liveElevation = newElevation
    this.state.elevation = Math.round(this.liveElevation)

    this.updateCamera()
  }

  private onPointerUp = () => {
    this.isDragging = false
    this.renderer.domElement.style.cursor = 'grab'
  }

  private onResize() {
    const w = this.container.clientWidth
    const h = this.container.clientHeight
    if (!w || !h) return
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
  }

  /* -------------------- 动画 -------------------- */

  private animate = () => {
    this.animationId = requestAnimationFrame(this.animate)
    this.time += 0.01
    this.renderer.render(this.scene, this.camera)
  }

  /* -------------------- 公共 API -------------------- */

  getState(): MultiangleState {
    return { ...this.state }
  }

  /** 别名：返回当前镜头提示词（与 getState 配套的公共 API） */
  getPrompt(): string {
    return this.generatePrompt()
  }

  setState(partial: Partial<MultiangleState>) {
    if (partial.azimuth !== undefined) {
      this.liveAzimuth = partial.azimuth
      this.state.azimuth = Math.round(partial.azimuth)
    }
    if (partial.elevation !== undefined) {
      this.liveElevation = partial.elevation
      this.state.elevation = Math.round(partial.elevation)
    }
    if (partial.distance !== undefined) {
      this.liveDistance = partial.distance
      this.state.distance = Math.round(partial.distance * 10) / 10
    }
    this.updateCamera()
  }

  reset() {
    this.liveAzimuth = DEFAULT_STATE.azimuth
    this.liveElevation = DEFAULT_STATE.elevation
    this.liveDistance = DEFAULT_STATE.distance
    this.state = { ...DEFAULT_STATE }
    this.updateCamera()
  }

  setImage(url: string | null) {
    if (!url) {
      this.planeMat.map = null
      this.planeMat.color.set(0x3a3a4a)
      this.planeMat.needsUpdate = true
      this.imagePlane.scale.set(1, 1, 1)
      return
    }

    const img = new Image()
    if (!url.startsWith('data:')) img.crossOrigin = 'anonymous'

    img.onload = () => {
      const tex = new THREE.Texture(img)
      tex.colorSpace = THREE.SRGBColorSpace
      tex.needsUpdate = true
      this.planeMat.map = tex
      this.planeMat.color.set(0xffffff)
      this.planeMat.needsUpdate = true

      const ar = img.width / img.height
      const maxSize = 0.7
      let scaleX: number
      let scaleY: number
      if (ar > 1) {
        scaleX = maxSize
        scaleY = maxSize / ar
      } else {
        scaleY = maxSize
        scaleX = maxSize * ar
      }
      this.imagePlane.scale.set(scaleX, scaleY, 1)
    }

    img.onerror = () => {
      this.planeMat.map = null
      this.planeMat.color.set(0x59bcf7)
      this.planeMat.needsUpdate = true
    }

    img.src = url
  }

  dispose() {
    if (this.animationId !== null) cancelAnimationFrame(this.animationId)
    this.animationId = null
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    try {
      this.renderer.dispose()
    } catch {
      // ignore
    }
    try {
      this.scene.clear()
    } catch {
      // ignore
    }
    this.renderer.domElement.remove()
  }
}
