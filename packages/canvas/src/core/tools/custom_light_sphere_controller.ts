/**
 * 3D 交互式光照方向控制器（LightSphereController）
 *
 * 参考 .trae/documents/LightSphereController_Design.md 实现核心能力：
 *  - 半透明线框参考球体 + 经纬网格 + 赤道/子午线基准 + 球心参考物体（实时被方向光照射，直观展示光照效果）
 *  - 三种光源（主光 key / 轮廓光 rim / 补光 fill）在球面上各有一个可拖拽光点与光线指示线
 *  - 左键拖拽光点 → 改变该光源方位（theta 方位角 / phi 极角，phi 限 10°~170°）
 *  - 接近正方向自动吸附（默认阈值 5°）
 *  - 右键拖拽空白旋转视角、滚轮缩放、双击空白复位视角
 *  - 实时输出方向向量 + 球面坐标 + 自然语言描述，并生成英文打光提示词供图生图模型使用
 *  - 回调：onLightChange（节流 60fps）/ onLightChangeEnd / onLightSelect / onLightToggle
 *
 * 本模块不依赖 Vue：只负责 three.js 场景与交互，状态通过回调通知上层。
 */
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'

export type LightType = 'key' | 'rim' | 'fill'

export interface LightSourceState {
  id: string
  type: LightType
  name: string
  enabled: boolean
  /** 方位角 [0, 360)，0 = 正前（+Z），顺时针增大 */
  theta: number
  /** 极角 [10, 170]，与 +Y 夹角（90 = 水平） */
  phi: number
  /** 强度 0-100 */
  intensity: number
  /** HEX 颜色 */
  color: string
}

export interface LightDirectionResult {
  id: string
  type: LightType
  name: string
  direction: { x: number; y: number; z: number }
  spherical: { theta: number; phi: number }
  intensity: number
  color: string
}

export interface LightSphereControlOptions {
  container: HTMLElement
  /** 初始光源配置（缺省使用默认三光源） */
  lights?: LightSourceState[]
  /** 当前编辑光源 id */
  activeLightId?: string
  /** 吸附角度阈值（度，默认 5） */
  snapThreshold?: number
  /** 光点拖拽中（节流 60fps） */
  onLightChange?: (result: LightDirectionResult) => void
  /** 光点拖拽结束 */
  onLightChangeEnd?: (result: LightDirectionResult) => void
  /** 切换选中光源 */
  onLightSelect?: (id: string) => void
  /** 光源开关变化 */
  onLightToggle?: (id: string, enabled: boolean) => void
}

const DEFAULT_LIGHTS: LightSourceState[] = [
  { id: 'key', type: 'key', name: '主光', enabled: true, theta: 315, phi: 60, intensity: 100, color: '#ffd28a' },
  { id: 'rim', type: 'rim', name: '轮廓光', enabled: false, theta: 135, phi: 70, intensity: 60, color: '#59bcf7' },
  { id: 'fill', type: 'fill', name: '补光', enabled: false, theta: 45, phi: 90, intensity: 40, color: '#d8b8ff' }
]

/** 方位角分档 → 中文描述（theta 0=正前） */
const AZIMUTH_ZH: Array<[number, string]> = [
  [22.5, '正前方'],
  [67.5, '右前方'],
  [112.5, '正右方'],
  [157.5, '右后方'],
  [202.5, '正后方'],
  [247.5, '左后方'],
  [292.5, '正左方'],
  [337.5, '左前方'],
  [360, '正前方']
]

/** 方位角分档 → 英文描述 */
const AZIMUTH_EN: Array<[number, string]> = [
  [22.5, 'front'],
  [67.5, 'front-right'],
  [112.5, 'right'],
  [157.5, 'back-right'],
  [202.5, 'back'],
  [247.5, 'back-left'],
  [292.5, 'left'],
  [337.5, 'front-left'],
  [360, 'front']
]

/** 预设方向：方位角 + 极角 */
const PRESETS: Array<{ name: string; theta: number; phi: number }> = [
  { name: '前', theta: 0, phi: 90 },
  { name: '后', theta: 180, phi: 90 },
  { name: '左', theta: 270, phi: 90 },
  { name: '右', theta: 90, phi: 90 },
  { name: '上', theta: 0, phi: 20 },
  { name: '下', theta: 0, phi: 160 },
  { name: '左上', theta: 315, phi: 40 },
  { name: '右上', theta: 45, phi: 40 }
]

const SPHERE_RADIUS = 1.7
const CENTER_Y = 0

function lightColor(color: string): THREE.Color {
  return new THREE.Color(color)
}

/** 球面坐标 → 三维向量（theta: 方位角，phi: 与 +Y 夹角） */
function sphericalToVector(theta: number, phi: number): THREE.Vector3 {
  const t = (theta * Math.PI) / 180
  const p = (phi * Math.PI) / 180
  return new THREE.Vector3(
    Math.sin(p) * Math.sin(t),
    Math.cos(p),
    Math.sin(p) * Math.cos(t)
  )
}

/** 角度吸附：接近 step 的倍数且差值 ≤ threshold 时吸附 */
function snapAngle(v: number, threshold: number, step = 45): number {
  const nearest = Math.round(v / step) * step
  if (Math.abs(v - nearest) <= threshold) return nearest
  return v
}

export class LightSphereControl {
  private container: HTMLElement
  private options: LightSphereControlOptions
  private snapThreshold: number

  private lights: LightSourceState[]
  private activeLightId: string

  // three.js
  private scene!: THREE.Scene
  private camera!: THREE.PerspectiveCamera
  private renderer!: THREE.WebGLRenderer
  private raycaster = new THREE.Raycaster()
  private pointerNdc = new THREE.Vector2()
  private animationId: number | null = null
  private resizeObserver: ResizeObserver | null = null

  // 可旋转场景组：球体/标注/参考物体/光点/方向光整体随拖拽旋转（灯光跟随，视觉等价任意视角）
  private sphereGroup!: THREE.Group

  // 场景对象
  private subject!: THREE.Mesh
  private lightMarkers = new Map<
    string,
    { marker: THREE.Mesh; hitMesh: THREE.Mesh; ray: THREE.Line; halo: THREE.Sprite }
  >()
  private keyLightObj!: THREE.DirectionalLight
  private rimLightObj!: THREE.DirectionalLight
  private fillLightObj!: THREE.DirectionalLight

  // 视角（相机固定沿 +Z，缩放改距离；拖拽旋转 sphereGroup）
  private viewDistance = 5.6
  private orbitStartRotX = 0
  private orbitStartRotY = 0

  // 交互（按下先判定候选，移动超过阈值才激活，避免拖光点时误旋转球体）
  private draggingLightId: string | null = null
  private rotatingGroup = false
  private pointerActive = false
  private pointerCandidate: string | 'view' | null = null
  private downX = 0
  private downY = 0
  private dragStartX = 0
  private dragStartY = 0
  private dragStartTheta = 0
  private dragStartPhi = 0
  private lastEmit = 0

  constructor(options: LightSphereControlOptions) {
    this.container = options.container
    this.options = options
    this.snapThreshold = options.snapThreshold ?? 5
    this.lights = (options.lights ?? DEFAULT_LIGHTS).map(l => ({ ...l }))
    this.activeLightId = options.activeLightId ?? this.lights[0].id

    this.initThreeJS()
    this.bindEvents()
    this.updateCamera()
    this.animate()
  }

  /* -------------------- 场景初始化 -------------------- */

  private initThreeJS() {
    const width = this.container.clientWidth || 320
    const height = this.container.clientHeight || 320

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(0x0a0a0f)

    this.camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100)

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    this.renderer.setSize(width, height)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.container.appendChild(this.renderer.domElement)

    // 环境光（球体线框与参考物体可见）
    const ambient = new THREE.AmbientLight(0xffffff, 0.35)
    this.scene.add(ambient)

    // 可旋转场景组：球体/标注/参考物体/光点/方向光整体随拖拽旋转
    this.sphereGroup = new THREE.Group()
    this.scene.add(this.sphereGroup)

    // 参考球体：半透明线框 + 经纬网格
    const sphereWire = new THREE.Mesh(
      new THREE.SphereGeometry(SPHERE_RADIUS, 32, 20),
      new THREE.MeshBasicMaterial({
        color: 0x5a6a8a,
        wireframe: true,
        transparent: true,
        opacity: 0.18
      })
    )
    this.sphereGroup.add(sphereWire)

    // 赤道环 + 本初子午线（方向参考基准）
    const ring = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(
        Array.from({ length: 64 }, (_, i) => {
          const a = (i / 64) * Math.PI * 2
          return new THREE.Vector3(Math.cos(a) * SPHERE_RADIUS, CENTER_Y, Math.sin(a) * SPHERE_RADIUS)
        })
      ),
      new THREE.LineBasicMaterial({ color: 0x9aa7bd, transparent: true, opacity: 0.5 })
    )
    this.sphereGroup.add(ring)

    // 球心参考物体：圆角方块，被三个方向光实时照射，直观展示光照效果
    this.subject = new THREE.Mesh(
      new RoundedBoxGeometry(0.9, 0.9, 0.9, 4, 0.12),
      new THREE.MeshStandardMaterial({
        color: 0x9aa0b0,
        metalness: 0.1,
        roughness: 0.55
      })
    )
    this.subject.position.y = CENTER_Y
    this.sphereGroup.add(this.subject)

    // 三方向光（方向随光点实时更新）
    this.keyLightObj = new THREE.DirectionalLight(0xffffff, 1)
    this.sphereGroup.add(this.keyLightObj)
    this.rimLightObj = new THREE.DirectionalLight(0xffffff, 0)
    this.sphereGroup.add(this.rimLightObj)
    this.fillLightObj = new THREE.DirectionalLight(0xffffff, 0)
    this.sphereGroup.add(this.fillLightObj)

    // 光点 + 光线指示 + halo
    for (const light of this.lights) {
      this.lightMarkers.set(light.id, this.buildMarker(light))
    }

    // 方向标注（billboard Sprite）
    this.buildDirectionLabels()

    this.sphereGroup.rotation.set(0.5, 0, 0)

    this.applyLightStates()
    this.refreshMarkerAppearance()
  }

  private buildMarker(light: LightSourceState) {
    const group = new THREE.Group()
    const color = lightColor(light.color)

    // 光点
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 16, 12),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1 })
    )
    group.add(marker)

    // 透明命中区：放大可点区域，拖拽/选中判定更稳
    const hitMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.24, 12, 8),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
    )
    group.add(hitMesh)

    // 光线指示线（球心 → 光点，向外延伸）
    const ray = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0)]),
      new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 })
    )
    group.add(ray)

    // halo（选中时放大高亮）
    const haloCanvas = document.createElement('canvas')
    haloCanvas.width = 64
    haloCanvas.height = 64
    const ctx = haloCanvas.getContext('2d')
    if (ctx) {
      const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 32)
      grad.addColorStop(0, color.getStyle())
      grad.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(32, 32, 32, 0, Math.PI * 2)
      ctx.fill()
    }
    const haloTex = new THREE.CanvasTexture(haloCanvas)
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTex, transparent: true, opacity: 0.7 }))
    halo.scale.set(0.5, 0.5, 1)
    group.add(halo)

    this.sphereGroup.add(group)
    return { marker, hitMesh, ray, halo }
  }

  private buildDirectionLabels() {
    const labels: Array<[string, THREE.Vector3]> = [
      ['前', new THREE.Vector3(0, CENTER_Y, SPHERE_RADIUS + 0.3)],
      ['后', new THREE.Vector3(0, CENTER_Y, -(SPHERE_RADIUS + 0.3))],
      ['左', new THREE.Vector3(-(SPHERE_RADIUS + 0.3), CENTER_Y, 0)],
      ['右', new THREE.Vector3(SPHERE_RADIUS + 0.3, CENTER_Y, 0)],
      ['上', new THREE.Vector3(0, SPHERE_RADIUS + 0.3, 0)],
      ['下', new THREE.Vector3(0, -(SPHERE_RADIUS + 0.3), 0)]
    ]
    for (const [text, pos] of labels) {
      const sprite = makeTextSprite(text)
      sprite.position.copy(pos)
      sprite.scale.set(0.34, 0.2, 1)
      this.sphereGroup.add(sprite)
    }
  }

  /** 光源状态 → three 灯光/光点/光线位置 */
  private applyLightStates() {
    const lightObjMap: Record<LightType, THREE.DirectionalLight> = {
      key: this.keyLightObj,
      rim: this.rimLightObj,
      fill: this.fillLightObj
    }
    for (const light of this.lights) {
      const dir = sphericalToVector(light.theta, light.phi)
      const obj = lightObjMap[light.type]
      obj.position.copy(dir.clone().multiplyScalar(2))
      obj.intensity = light.enabled ? light.intensity / 100 : 0
      obj.color = lightColor(light.color)

      const m = this.lightMarkers.get(light.id)
      if (!m) continue
      m.marker.position.copy(dir.clone().multiplyScalar(SPHERE_RADIUS))
      m.hitMesh.position.copy(dir.clone().multiplyScalar(SPHERE_RADIUS))
      const rayEnd = dir.clone().multiplyScalar(SPHERE_RADIUS + 0.35)
      m.ray.geometry.setFromPoints([new THREE.Vector3(0, CENTER_Y, 0), rayEnd])
    }
  }

  private refreshMarkerAppearance() {
    for (const light of this.lights) {
      const m = this.lightMarkers.get(light.id)
      if (!m) continue
      const active = light.id === this.activeLightId
      const color = lightColor(light.color)
      ;(m.marker.material as THREE.MeshBasicMaterial).color = color
      ;(m.marker.material as THREE.MeshBasicMaterial).opacity = light.enabled ? (active ? 1 : 0.45) : 0.12
      const targetScale = active ? 1.35 : 0.8
      m.marker.scale.setScalar(light.enabled ? targetScale : 0.6)
      ;(m.ray.material as THREE.LineBasicMaterial).opacity = light.enabled ? (active ? 0.9 : 0.35) : 0.08
      m.halo.visible = active && light.enabled
    }
  }

  /* -------------------- 视角与渲染 -------------------- */

  /** 相机固定沿 +Z 观察，缩放即调整观察距离；角度通过旋转 sphereGroup 实现 */
  private updateCamera() {
    this.camera.position.set(0, CENTER_Y, this.viewDistance)
    this.camera.lookAt(0, CENTER_Y, 0)
  }

  private animate = () => {
    this.animationId = requestAnimationFrame(this.animate)
    this.renderer.render(this.scene, this.camera)
  }

  /* -------------------- 交互 -------------------- */

  private bindEvents() {
    const canvas = this.renderer.domElement

    canvas.addEventListener('pointerdown', this.onPointerDown)
    canvas.addEventListener('pointermove', this.onPointerMove)
    canvas.addEventListener('pointerup', this.onPointerUp)
    canvas.addEventListener('pointerleave', this.onPointerUp)
    canvas.addEventListener('dblclick', this.onDoubleClick)
    canvas.addEventListener('contextmenu', e => e.preventDefault())

    canvas.addEventListener(
      'wheel',
      e => {
        e.preventDefault()
        const delta = e.deltaY * 0.002
        this.viewDistance = Math.max(2.8, Math.min(9, this.viewDistance + delta))
        this.updateCamera()
      },
      { passive: false }
    )

    this.resizeObserver = new ResizeObserver(() => {
      const w = this.container.clientWidth
      const h = this.container.clientHeight
      if (!w || !h) return
      this.camera.aspect = w / h
      this.camera.updateProjectionMatrix()
      this.renderer.setSize(w, h)
    })
    this.resizeObserver.observe(this.container)
  }

  private onPointerDown = (event: PointerEvent) => {
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointerNdc.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    )

    // 仅记录按下位置与候选（命中光点 → 调光；否则 → 旋转视角），移动超过阈值才激活
    this.pointerActive = false
    this.pointerCandidate = null
    this.downX = event.clientX
    this.downY = event.clientY
    if (event.button === 0) {
      this.pointerCandidate = this.hitTestMarker() ?? 'view'
    } else if (event.button === 2) {
      this.pointerCandidate = 'view'
    }
  }

  private startActiveDrag() {
    this.pointerActive = true
    this.dragStartX = this.downX
    this.dragStartY = this.downY
    this.renderer.domElement.style.cursor = 'grabbing'
    if (this.pointerCandidate === 'view') {
      this.rotatingGroup = true
      this.orbitStartRotX = this.sphereGroup.rotation.x
      this.orbitStartRotY = this.sphereGroup.rotation.y
    } else {
      this.draggingLightId = this.pointerCandidate
      const light = this.lights.find(l => l.id === this.pointerCandidate)
      if (light) {
        this.dragStartTheta = light.theta
        this.dragStartPhi = light.phi
      }
    }
  }

  private onPointerMove = (event: PointerEvent) => {
    if (this.pointerCandidate === null) return
    // 未越过阈值前不激活，避免点光点时误旋转球体
    if (!this.pointerActive) {
      const dx = event.clientX - this.downX
      const dy = event.clientY - this.downY
      if (Math.hypot(dx, dy) < 4) return
      this.startActiveDrag()
    }

    if (this.draggingLightId) {
      const light = this.lights.find(l => l.id === this.draggingLightId)
      if (!light) return
      const dx = event.clientX - this.dragStartX
      const dy = event.clientY - this.dragStartY
      const sensitivity = 0.45
      // 向右拖 → theta 增大 → 光点向右侧移动（与视觉一致）
      let theta = this.dragStartTheta + dx * sensitivity
      theta = ((theta % 360) + 360) % 360
      let phi = this.dragStartPhi + dy * sensitivity
      phi = Math.max(10, Math.min(170, phi))

      // 吸附正方向
      theta = snapAngle(theta, this.snapThreshold)
      phi = snapAngle(phi, this.snapThreshold, 45)
      if (phi < 10) phi = 10
      if (phi > 170) phi = 170

      light.theta = Math.round(theta)
      light.phi = Math.round(phi)
      this.applyLightStates()
      this.refreshMarkerAppearance()
      this.emitChange()
      return
    }

    if (this.rotatingGroup) {
      const dx = event.clientX - this.dragStartX
      const dy = event.clientY - this.dragStartY
      const sensitivity = 0.006
      this.sphereGroup.rotation.y = this.orbitStartRotY + dx * sensitivity
      this.sphereGroup.rotation.x = Math.max(-1.6, Math.min(1.6, this.orbitStartRotX + dy * sensitivity))
    }
  }

  private onPointerUp = () => {
    // 点击（未拖拽）：命中光点则选中该光源
    if (!this.pointerActive && this.pointerCandidate && this.pointerCandidate !== 'view') {
      this.selectLight(this.pointerCandidate)
    }
    if (this.draggingLightId) {
      const light = this.lights.find(l => l.id === this.draggingLightId)
      if (light) this.emitChangeEnd(light)
    }
    this.draggingLightId = null
    this.rotatingGroup = false
    this.pointerActive = false
    this.pointerCandidate = null
    this.renderer.domElement.style.cursor = 'grab'
  }

  private onDoubleClick = () => {
    // 双击复位球体角度与观察距离
    this.sphereGroup.rotation.set(0.5, 0, 0)
    this.viewDistance = 5.6
    this.updateCamera()
  }

  private hitTestMarker(): string | null {
    this.raycaster.setFromCamera(this.pointerNdc, this.camera)
    const meshes: THREE.Mesh[] = []
    for (const light of this.lights) {
      const m = this.lightMarkers.get(light.id)
      if (m) meshes.push(m.hitMesh)
    }
    const hits = this.raycaster.intersectObjects(meshes, false)
    if (hits.length === 0) return null
    const hitObj = hits[0].object as THREE.Mesh
    for (const light of this.lights) {
      const m = this.lightMarkers.get(light.id)
      if (m && m.hitMesh === hitObj) return light.id
    }
    return null
  }

  /* -------------------- 回调与输出 -------------------- */

  private buildResult(light: LightSourceState): LightDirectionResult {
    const dir = sphericalToVector(light.theta, light.phi)
    return {
      id: light.id,
      type: light.type,
      name: light.name,
      direction: { x: dir.x, y: dir.y, z: dir.z },
      spherical: { theta: light.theta, phi: light.phi },
      intensity: light.intensity,
      color: light.color
    }
  }

  /** 节流 60fps 回调 */
  private emitChange() {
    const now = performance.now()
    if (now - this.lastEmit < 16) return
    this.lastEmit = now
    const light = this.lights.find(l => l.id === this.activeLightId)
    if (light && this.options.onLightChange) this.options.onLightChange(this.buildResult(light))
  }

  private emitChangeEnd(light: LightSourceState) {
    if (this.options.onLightChangeEnd) this.options.onLightChangeEnd(this.buildResult(light))
  }

  /* -------------------- 方向描述与提示词 -------------------- */

  private azimuthZh(theta: number): string {
    const t = ((theta % 360) + 360) % 360
    for (const [bound, name] of AZIMUTH_ZH) {
      if (t < bound) return name
    }
    return '正前方'
  }

  private azimuthEn(theta: number): string {
    const t = ((theta % 360) + 360) % 360
    for (const [bound, name] of AZIMUTH_EN) {
      if (t < bound) return name
    }
    return 'front'
  }

  private elevationZh(phi: number): string {
    if (phi < 40) return '顶部'
    if (phi < 70) return '高位'
    if (phi <= 110) return '水平'
    if (phi <= 140) return '低位'
    return '底部'
  }

  private elevationEn(phi: number): string {
    if (phi < 40) return 'from above'
    if (phi < 70) return 'from a high angle'
    if (phi <= 110) return 'at eye level'
    if (phi <= 140) return 'from a low angle'
    return 'from below'
  }

  /** 中文方向描述（UI 展示） */
  describeZh(): string {
    const light = this.lights.find(l => l.id === this.activeLightId)
    if (!light) return ''
    return `${this.azimuthZh(light.theta)} · ${this.elevationZh(light.phi)}`
  }

  /** 英文打光提示词（供图生图模型使用） */
  generatePrompt(): string {
    const parts: string[] = ['<sks>']
    const active = this.lights.find(l => l.id === this.activeLightId)
    if (active) {
      parts.push(`main light from the ${this.azimuthEn(active.theta)} ${this.elevationEn(active.phi)}`)
    }
    for (const type of ['rim', 'fill'] as LightType[]) {
      const light = this.lights.find(l => l.type === type && l.enabled)
      if (!light) continue
      const role = type === 'rim' ? 'rim light' : 'fill light'
      parts.push(`${role} from the ${this.azimuthEn(light.theta)} ${this.elevationEn(light.phi)}`)
    }
    parts.push('relight the subject, soft realistic shadows, cinematic studio lighting')
    return parts.join(', ')
  }

  /* -------------------- 公共 API -------------------- */

  getLights(): LightSourceState[] {
    return this.lights.map(l => ({ ...l }))
  }

  getActiveLightId(): string {
    return this.activeLightId
  }

  getActiveLightResult(): LightDirectionResult | null {
    const light = this.lights.find(l => l.id === this.activeLightId)
    return light ? this.buildResult(light) : null
  }

  getPresets(): Array<{ name: string; theta: number; phi: number }> {
    return PRESETS.map(p => ({ ...p }))
  }

  selectLight(id: string) {
    if (!this.lights.some(l => l.id === id)) return
    if (this.activeLightId === id) return
    this.activeLightId = id
    this.refreshMarkerAppearance()
    if (this.options.onLightSelect) this.options.onLightSelect(id)
  }

  setLightEnabled(id: string, enabled: boolean) {
    const light = this.lights.find(l => l.id === id)
    if (!light || light.enabled === enabled) return
    light.enabled = enabled
    this.applyLightStates()
    this.refreshMarkerAppearance()
    if (this.options.onLightToggle) this.options.onLightToggle(id, enabled)
  }

  setLightIntensity(id: string, intensity: number) {
    const light = this.lights.find(l => l.id === id)
    if (!light) return
    light.intensity = Math.max(0, Math.min(100, Math.round(intensity)))
    this.applyLightStates()
    if (this.options.onLightChange) this.options.onLightChange(this.buildResult(light))
  }

  /** 应用预设方向（平滑过渡由上层控制，这里直接设置） */
  setPreset(preset: { theta: number; phi: number }) {
    const light = this.lights.find(l => l.id === this.activeLightId)
    if (!light) return
    light.theta = preset.theta
    light.phi = preset.phi
    this.applyLightStates()
    this.refreshMarkerAppearance()
    this.emitChangeEnd(light)
  }

  /** 重置当前光源到默认位置（主光：正面偏上） */
  resetLight() {
    const def = DEFAULT_LIGHTS.find(l => l.id === this.activeLightId)
    const light = this.lights.find(l => l.id === this.activeLightId)
    if (!light || !def) return
    light.theta = def.theta
    light.phi = def.phi
    this.applyLightStates()
    this.refreshMarkerAppearance()
    this.emitChangeEnd(light)
  }

  /** 重置视角（复位球体角度与观察距离） */
  resetView() {
    this.sphereGroup.rotation.set(0.5, 0, 0)
    this.viewDistance = 5.6
    this.updateCamera()
  }

  setLights(lights: LightSourceState[]) {
    this.lights = lights.map(l => ({ ...l }))
    this.applyLightStates()
    this.refreshMarkerAppearance()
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

/** 生成 billboard 文字 Sprite（CanvasTexture） */
function makeTextSprite(text: string): THREE.Sprite {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.clearRect(0, 0, 256, 128)
    ctx.fillStyle = 'rgba(180, 195, 220, 0.9)'
    ctx.font = 'bold 64px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, 128, 64)
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }))
  return sprite
}
