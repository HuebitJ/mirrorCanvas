import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import femaleModelUrl from '../../../resource/female.fbx?url'
import maleModelUrl from '../../../resource/male.fbx?url'
import type {
  DirectorActor,
  DirectorAnimProperty,
  DirectorAnimationTrack,
  DirectorCamera,
  DirectorEnvironment,
  DirectorGeometry,
  DirectorGeometryKind,
  DirectorKeyframe,
  DirectorObject,
  DirectorTransformMode
} from './director-types'

const DEFAULT_ACTOR_COLORS = ['#ef4444', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6']

/** 预置角色模型标识 */
type ActorModelKind = 'male' | 'female'
/** 模型身高（米），用于把任意尺度 FBX 归一化到与既有底座/标签一致的尺寸 */
const ACTOR_MODEL_HEIGHT = 1.8
/** 原地行走步态倍率：绝对时间(秒) -> 动作时间(秒) 的比例 */
const ACTOR_WALK_SPEED = 1.2
/** 根骨骼匹配：剔除会产生整体平移(前进锻炼)的根/髋位置轨道，保证原地走路不漂移 */
const ACTOR_ROOT_MOTION_RE = /(root|hips|mixamorig)/i

/** 深拷贝单个属性关键帧 */
function cloneKeyframe(kf: DirectorKeyframe): DirectorKeyframe {
  return { time: kf.time, value: { ...kf.value } }
}

/** 各属性显示名 */
const PROPERTY_LABELS: Record<DirectorAnimProperty, string> = {
  position: '位置',
  view: '视角',
  focus: '焦点'
}

/** 不同类型对象拥有的可动画属性 */
function propertiesOf(type: string): DirectorAnimProperty[] {
  if (type === 'camera') return ['position', 'view', 'focus']
  return ['position', 'view']
}

/** 视锥默认长度 */
const FRUSTUM_LENGTH = 6

/** 几何体元数据：构造器 / 贴地高度 / 标签高度 / 名称 */
const GEOMETRY_META: Record<
  DirectorGeometryKind,
  { build: () => THREE.BufferGeometry; groundY: number; labelHeight: number; name: string }
> = {
  box: { build: () => new THREE.BoxGeometry(1, 1, 1), groundY: 0.5, labelHeight: 1, name: '立方体' },
  sphere: { build: () => new THREE.SphereGeometry(0.6, 32, 24), groundY: 0.6, labelHeight: 1.2, name: '球体' },
  cylinder: { build: () => new THREE.CylinderGeometry(0.5, 0.5, 1.2, 28), groundY: 0.6, labelHeight: 1.2, name: '圆柱' },
  cone: { build: () => new THREE.ConeGeometry(0.7, 1.2, 28), groundY: 0.6, labelHeight: 1.2, name: '圆锥' },
  torus: { build: () => new THREE.TorusGeometry(0.55, 0.2, 20, 40), groundY: 0.75, labelHeight: 1.5, name: '圆环' },
  plane: { build: () => new THREE.BoxGeometry(2.2, 0.12, 2.2), groundY: 0.06, labelHeight: 0.12, name: '平板' }
}

interface SceneObject {
  id: string
  type: 'actor' | 'camera' | 'geometry'
  name: string
  group: THREE.Group
  /** 跟随主色变化的 mesh 列表（角色服装部位 / 几何体表面） */
  colorParts?: THREE.Mesh[]
  /** 3D 名称标签 */
  label?: THREE.Sprite
  /** 底座选中圆环（仅 actor，主题色） */
  ring?: THREE.Mesh
  /** 几何体种类（仅 geometry） */
  geometryKind?: DirectorGeometryKind
  // 预置模型角色特有（真实 FBX 模型）
  /** 是否为预置模型角色（白膜固定色，不参与换色） */
  isModel?: boolean
  /** 预置模型种类（male/female），用于快照重建时重新加载对应 FBX */
  modelKind?: ActorModelKind
  /** 异步加载完成后的模型根（挂载在 group 内） */
  modelRoot?: THREE.Group
  /** 模型骨骼动画混音器（仅模型角色） */
  modelMixer?: THREE.AnimationMixer
  /** 正在播放(循环)的行走动作 */
  walkAction?: THREE.AnimationAction
  /** 待机动作（编辑态停在首帧；模型未内置 idle 片段时为空） */
  idleAction?: THREE.AnimationAction
  /** 行走动作的片段时长（秒），用于绝对时间驱动归一化 */
  modelClipDur?: number
  // 相机特有
  camera?: THREE.PerspectiveCamera
  /** 视锥组（半透明面 + 边线） */
  frustum?: THREE.Group
  /** 相机焦点目标（镜头对准的点，世界坐标） */
  focusTarget?: THREE.Vector3
}

/** 单对象轨道数据：对象存在区间 + 各属性关键帧 */
interface TrackData {
  start: number
  end: number
  props: Partial<Record<DirectorAnimProperty, DirectorKeyframe[]>>
}

/** 移动轨迹的形态：折线 / 平滑曲线 */
type PathShape = 'polyline' | 'curve'

/** 单条移动轨迹（可编辑）：控制点 + 形态 + 可视化组 */
interface PathData {
  shape: PathShape
  /** 起始时间（秒） */
  base: number
  /** 相邻控制点之间的秒数 */
  spacing: number
  /** 控制点（世界坐标），与轨迹节点一一对应 */
  points: THREE.Vector3[]
  /** 可视化组（节点手柄 + 轨迹线） */
  group: THREE.Group
}

// ==================== 撤销/重做快照序列化结构（不含 three.js 可视化对象） ====================

/** 快照中的单个对象（纯数据） */
interface SnapshotObject {
  id: string
  type: 'actor' | 'camera' | 'geometry'
  name: string
  visible: boolean
  /** 位置（世界坐标） */
  position: [number, number, number]
  /** 旋转（欧拉角，度） */
  rotation: [number, number, number]
  scale: [number, number, number]
  /** 主色（actor 服装 / geometry 表面），从 colorParts 材质读取 */
  color?: string
  /** 模型角色种类（male/female，仅模型角色，用于重建时重新加载对应 FBX） */
  modelKind?: ActorModelKind
  /** 几何体种类（仅 geometry） */
  geometryKind?: DirectorGeometryKind
  /** 相机参数（仅 camera） */
  fov?: number
  near?: number
  far?: number
  /** 相机焦点目标（世界坐标，仅 camera） */
  focusTarget?: [number, number, number]
}

/** 快照中的单条动画轨道（全量深拷贝） */
interface SnapshotTrack {
  id: string
  start: number
  end: number
  props: Partial<Record<DirectorAnimProperty, { time: number; value: { x: number; y: number; z: number } }[]>>
}

/** 快照中的单条移动轨迹 */
interface SnapshotPath {
  objectId: string
  shape: PathShape
  base: number
  spacing: number
  points: [number, number, number][]
}

/** 导演台完整状态快照 */
interface DirectorSnapshot {
  objects: SnapshotObject[]
  tracks: SnapshotTrack[]
  cameraCuts: { cameraId: string; at: number }[]
  paths: SnapshotPath[]
  environment: DirectorEnvironment
}

/**
 * 3D 导演台场景封装
 * - 管理 three.js 场景、渲染、对象、交互
 * - 对外暴露类型化 API，屏蔽 three.js 细节
 */
export class DirectorScene {
  private container: HTMLElement | null = null
  private scene: THREE.Scene | null = null
  private directorCamera: THREE.PerspectiveCamera | null = null
  private activeCamera: THREE.PerspectiveCamera | null = null
  private renderer: THREE.WebGLRenderer | null = null
  private orbitControls: OrbitControls | null = null
  private transformControls: TransformControls | null = null
  /** TransformControls 的可视化 helper（r169+ 与控制器分离），机位视角下需隐藏 */
  private transformHelper: THREE.Object3D | null = null
  private raycaster = new THREE.Raycaster()
  private pointer = new THREE.Vector2()
  private objects = new Map<string, SceneObject>()
  private selectedId: string | null = null
  private changeListeners: (() => void)[] = []
  private rafId = 0
  private isDisposed = false

  private environment: DirectorEnvironment = {
    backgroundColor: '#1b1f27',
    showGrid: true,
    mainLightIntensity: 1.6,
    mainLightAzimuth: 45,
    mainLightPolar: 60
  }

  private gridHelper: THREE.GridHelper | null = null
  private mainLight: THREE.DirectionalLight | null = null

  private actorColorIndex = 0

  

  /** 视锥反缩放日志节流：记录每个相机最近一次打印的组缩放值 */
  private frustumLogScale = new Map<string, number>()

  /** 机位视角下被隐藏的相机自身模型 group（退出机位视角时恢复显示） */
  private hiddenCameraModelGroups = new Set<THREE.Group>()

  /** 动画轨道：对象 id -> 轨道数据（对象区间 + 属性关键帧） */
  private tracks = new Map<string, TrackData>()
  /** 是否正在播放 */
  private isPlayingState = false
  private playRafId = 0
  /** 当前播放时间（秒） */
  private playTime = 0
  /** 播放基准：启动墙钟 + 起始时间，用于推算当前时间 */
  private playStartedAt = 0
  private playBaseTime = 0

  // ==================== 多相机镜头切换（时间轴自动切镜头） ====================
  /** 镜头切换序列：按切入时间升序，表示从 at 时刻起画面切到 cameraId 机位 */
  private cameraCuts: { cameraId: string; at: number }[] = []
  /** 播放开始时保存的渲染相机，播放结束后用于恢复视角 */
  private playRestoreCamera: THREE.PerspectiveCamera | null = null
  /** 播放开始时轨道控制的状态，用于恢复 */
  private playRestoreOrbitEnabled = true

  // ==================== 移动轨迹绘制与编辑 ====================
  /** 画面中「画轨迹」工具当前使用的形态（UI 可选择折线/曲线） */
  private pathPendingShape: PathShape = 'polyline'
  /** 是否正在绘制轨迹 */
  private pathDrawing = false
  /** 正在绘制轨迹的对象 id */
  private pathDrawObjectId: string | null = null
  /** 已绘制的路径点（世界坐标，按绘制顺序）＝ 控制点 */
  private pathPoints: THREE.Vector3[] = []
  /** 轨迹关键帧的时间基准：起点时间 + 相邻点间隔 */
  private pathBase = { start: 0, spacing: 1 }
  /** 当前绘制中的可视化（路径点小球 + 连线） */
  private pathVisGroup: THREE.Group | null = null
  /** 已完成的轨迹（对象 id -> 可编辑轨迹数据），轨迹线 + 节点被持久化在场景中 */
  private paths = new Map<string, PathData>()
  /** 当前正被选中并可用 gizmo 拖拽调整的轨迹节点 (对象id, 控制点下标) */
  private selectedPathNode: { objectId: string; index: number } | null = null
  /** 选中节点时的临时可被 TransformControls 拖动的代理对象 */
  private pathNodeProxy: THREE.Object3D | null = null
  /** 轨迹主题色 */
  private readonly PATH_COLOR = 0x4cd9a8

  // ==================== 撤销/重做（快照式历史） ====================
  /** 历史快照栈（JSON 字符串） */
  private history: string[] = []
  /** 当前指向的快照下标（-1 表示空栈） */
  private historyIndex = -1
  /** 快照栈容量上限 */
  private readonly HISTORY_MAX = 50
  /** 连续操作的合并键（700ms 内同 key 合并为一次快照） */
  private historyCoalesceKey: string | null = null
  /** 上次提交历史的时间戳 */
  private historyCoalesceAt = 0
  /** 恢复快照/初始化期间置 true：抑制 emitChange 风暴与 commitHistory，结束后统一通知 */
  private restoring = false
  /** 普通对象 gizmo 拖拽进行中（mouseUp 时提交变换历史） */
  private gizmoMoved = false

  // ==================== 相机焦点目标视口 helper ====================
  /** 焦点目标标记（环形 + 十字线，accent 绿），位置实时同步选中相机的 focusTarget */
  private focusHelper: THREE.Group | null = null
  /** 焦点编辑模式：gizmo attach 到不可见的 focusProxy，拖拽改写焦点目标 */
  private focusEditMode = false
  /** 焦点编辑用的代理对象（位置 = 焦点目标） */
  private focusProxy: THREE.Object3D | null = null
  /** 焦点编辑前的变换模式，退出时恢复 */
  private transformModeState: DirectorTransformMode = 'translate'

  init(container: HTMLElement) {
    if (this.scene) return
    this.isDisposed = false
    this.container = container

    // 主题 accent（在创建任何可视化对象前读取，gizmo/圆环/视锥/焦点标记统一跟随）
    this.accentHex = this.resolveAccent()

    // 场景
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(this.environment.backgroundColor)
    scene.fog = new THREE.Fog(this.environment.backgroundColor, 25, 140)
    this.scene = scene

    // 导演相机
    const width = container.clientWidth
    const height = container.clientHeight
    const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 1000)
    camera.position.set(14, 11, 14)
    camera.lookAt(0, 1, 0)
    this.directorCamera = camera
    this.activeCamera = camera

    // 渲染器
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    renderer.setSize(width, height)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    container.appendChild(renderer.domElement)
    this.renderer = renderer

    // 轨道控制器
    const orbit = new OrbitControls(camera, renderer.domElement)
    orbit.enableDamping = true
    orbit.dampingFactor = 0.05
    orbit.maxPolarAngle = Math.PI / 2 - 0.02
    orbit.minDistance = 2
    orbit.maxDistance = 80
    orbit.target.set(0, 1, 0)
    this.orbitControls = orbit

    // 变换控制器
    const transform = new TransformControls(camera, renderer.domElement)
    transform.addEventListener('change', () => this.render())
    // r185 中 TransformControls 无 dragging-changed 事件，改用 mouseDown/mouseUp
    // 在拖动 gizmo 时禁用轨道控制器，避免视角跟着旋转，松开后恢复
    transform.addEventListener('mouseDown', () => {
      if (this.orbitControls) this.orbitControls.enabled = false
      // 记录普通对象 gizmo 拖拽（焦点代理 / 轨迹节点代理另有提交逻辑）
      this.gizmoMoved = !this.focusEditMode && !this.selectedPathNode
    })
    transform.addEventListener('mouseUp', () => {
      if (this.orbitControls) this.orbitControls.enabled = true
      // 焦点编辑模式：把代理位置写回相机焦点目标（内部重新对准镜头）并提交历史
      if (this.focusEditMode && this.focusProxy && this.selectedId) {
        const sel = this.objects.get(this.selectedId)
        if (sel && sel.type === 'camera' && sel.focusTarget) {
          this.setCameraFocus(
            this.selectedId,
            { x: this.focusProxy.position.x, y: this.focusProxy.position.y, z: this.focusProxy.position.z },
            'focus-gizmo'
          )
        }
      } else if (this.gizmoMoved) {
        // 普通对象 gizmo 拖拽结束：提交变换历史
        this.commitHistory('transform-gizmo')
      }
      this.gizmoMoved = false
      // 若正在拖拽轨迹节点，提交新位置并重写对应 position 关键帧
      if (this.selectedPathNode && this.pathNodeProxy) this.commitPathNodeDrag()
      this.emitChange()
    })
    // three.js r169+ TransformControls 不再继承 Object3D，需通过 getHelper() 获取可添加的可视化对象
    const transformHelper = (transform as unknown as { getHelper?: () => THREE.Object3D }).getHelper
      ? (transform as unknown as { getHelper: () => THREE.Object3D }).getHelper()
      : (transform as unknown as THREE.Object3D)
    scene.add(transformHelper)
    this.transformControls = transform
    this.transformHelper = transformHelper
    // gizmo 三轴配色改为主题绿系
    this.themeTransformControls()

    // 地面（网格 + 坐标轴）
    this.buildGround()

    // 灯光
    this.buildLights()

    // 焦点目标标记（选中相机时显示）
    this.buildFocusHelper()

    // 事件
    renderer.domElement.addEventListener('pointerdown', this.onPointerDown)
    window.addEventListener('resize', this.onResize)

    // 默认对象（初始化期间抑制变更通知与历史提交，完成后统一提交初始快照）
    this.restoring = true
    this.addActor('角色 1', 'male')
    this.addActor('角色 2', 'female')
    this.addCamera('相机 1')
    // 默认角色创建时场景里还没有相机，相机建好后统一把它们转向拍摄镜头
    this.objects.forEach(obj => {
      if (obj.type === 'actor') obj.group.rotation.y = this.yawToFaceCamera(obj.group.position)
    })
    this.restoring = false
    this.commitHistory()

    this.animate()
  }

  dispose() {
    if (this.isDisposed) return
    this.isDisposed = true
    cancelAnimationFrame(this.rafId)
    this.isPlayingState = false
    if (this.playRafId) cancelAnimationFrame(this.playRafId)
    this.playRafId = 0

    this.renderer?.domElement.removeEventListener('pointerdown', this.onPointerDown)
    window.removeEventListener('resize', this.onResize)

    // 清理轨迹绘制可视化与已完成轨迹线
    this.pathDrawing = false
    this.pathDrawObjectId = null
    this.pathPoints = []
    if (this.pathVisGroup) {
      this.scene?.remove(this.pathVisGroup)
      this.disposePathGroup(this.pathVisGroup)
      this.pathVisGroup = null
    }
    this.paths.forEach(pd => {
      if (pd.group) {
        this.scene?.remove(pd.group)
        this.disposePathGroup(pd.group)
      }
    })
    this.paths.clear()
    this.pathNodeProxy = null
    this.selectedPathNode = null

    this.cameraCuts = []
    this.playRestoreCamera = null

    // 焦点编辑状态与标记清理
    this.focusEditMode = false
    this.focusProxy = null
    if (this.focusHelper) {
      this.focusHelper.traverse(child => {
        if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
          child.geometry?.dispose()
          const mats = Array.isArray(child.material) ? child.material : [child.material]
          mats.forEach(m => m?.dispose())
        }
      })
      this.focusHelper = null
    }

    // 重置快照历史（弹窗重开后 init 会重新提交初始快照）
    this.history = []
    this.historyIndex = -1
    this.historyCoalesceKey = null

    this.objects.forEach(obj => this.disposeObject(obj))
    this.objects.clear()
    this.tracks.clear()
    this.frustumLogScale.clear()

    this.transformControls?.dispose()
    this.orbitControls?.dispose()
    this.renderer?.dispose()
    if (this.renderer?.domElement.parentElement) {
      this.renderer.domElement.parentElement.removeChild(this.renderer.domElement)
    }

    this.scene = null
    this.directorCamera = null
    this.activeCamera = null
    this.renderer = null
    this.orbitControls = null
    this.transformControls = null
  }

  /** 释放单个对象的所有资源（mesh/线/标签纹理/模型动画） */
  private disposeObject(obj: SceneObject) {
    obj.modelMixer?.stopAllAction()
    obj.modelMixer = undefined
    obj.walkAction = undefined
    obj.idleAction = undefined
    obj.group.traverse(child => {
      if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
        child.geometry?.dispose()
        const materials = Array.isArray(child.material) ? child.material : [child.material]
        materials.forEach(m => m?.dispose())
      }
      if (child instanceof THREE.Sprite) {
        const mat = child.material as THREE.SpriteMaterial
        mat?.map?.dispose()
        mat?.dispose()
      }
    })
    this.scene?.remove(obj.group)
  }

  /** 地面：远端网格 + 中央舞台圆盘 + 边缘装饰环 + 原点坐标轴 */
  private buildGround() {
    if (!this.scene) return

    // 远端网格（淡色，作为空间参考）
    const grid = new THREE.GridHelper(100, 50, 0x2a2f36, 0x1a1d22)
    grid.position.y = 0.005
    grid.material.transparent = true
    grid.material.opacity = 0.6
    this.scene.add(grid)
    this.gridHelper = grid

    // 地面平面（接收阴影，纯色底）
    const planeGeo = new THREE.PlaneGeometry(200, 200)
    const planeMat = new THREE.MeshStandardMaterial({
      color: 0x0a0c0f,
      roughness: 0.95,
      metalness: 0.05
    })
    const plane = new THREE.Mesh(planeGeo, planeMat)
    plane.rotation.x = -Math.PI / 2
    plane.receiveShadow = true
    this.scene.add(plane)

    // 原点坐标轴指示器（红 X / 绿 Y / 蓝 Z）
    const axes = new THREE.AxesHelper(1.2)
    axes.position.set(0, 0.02, 0)
    const axesMat = axes.material as THREE.Material
    axesMat.transparent = true
    axesMat.opacity = 0.9
    this.scene.add(axes)
  }

  private buildLights() {
    if (!this.scene) return
    const ambient = new THREE.AmbientLight(0xffffff, 0.7)
    this.scene.add(ambient)

    // 主光（带阴影）
    const main = new THREE.DirectionalLight(0xffffff, this.environment.mainLightIntensity)
    this.updateLightPosition(main)
    main.castShadow = true
    main.shadow.mapSize.set(2048, 2048)
    main.shadow.camera.near = 0.5
    main.shadow.camera.far = 100
    main.shadow.camera.left = -30
    main.shadow.camera.right = 30
    main.shadow.camera.top = 30
    main.shadow.camera.bottom = -30
    this.scene.add(main)
    this.mainLight = main

    // 补光（冷色调，从对侧打）
    const fill = new THREE.DirectionalLight(0x88aaff, 0.4)
    fill.position.set(-10, 8, -10)
    this.scene.add(fill)
  }

  private updateLightPosition(light: THREE.DirectionalLight) {
    const az = THREE.MathUtils.degToRad(this.environment.mainLightAzimuth)
    const po = THREE.MathUtils.degToRad(this.environment.mainLightPolar)
    const r = 30
    light.position.set(
      r * Math.sin(po) * Math.cos(az),
      r * Math.cos(po),
      r * Math.sin(po) * Math.sin(az)
    )
    light.lookAt(0, 0, 0)
  }

  private onPointerDown = (e: PointerEvent) => {
    if (!this.container || !this.renderer || !this.directorCamera || !this.scene) return
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1

    // 轨迹绘制模式下：点击画布 = 在地面放置路径点（不参与对象选中）
    if (this.pathDrawing && this.pathDrawObjectId) {
      this.placePathPointAtPointer()
      return
    }

    // 如果点中了变换控制器的 gizmo，不切换选中
    if (this.transformControls?.dragging) return

    this.raycaster.setFromCamera(this.pointer, this.activeCamera || this.directorCamera)

    // 优先拾取已完成轨迹的控制节点：点到则进入节点编辑（可拖动调整空间位置）
    const pathNodeHit = this.pickPathNode()
    if (pathNodeHit) {
      // 焦点编辑中先退出，避免节点代理与焦点代理抢占 gizmo
      if (this.focusEditMode) this.setFocusEditMode(false)
      this.clearPathNodeSelection()
      this.selectPathNode(pathNodeHit.objectId, pathNodeHit.index)
      return
    }

    // 焦点标记拾取：选中相机时点中焦点标记 → 进入焦点编辑模式（在对象拾取之前）
    if (this.focusHelper && this.focusHelper.visible && !this.focusEditMode) {
      const helperMeshes: THREE.Mesh[] = []
      this.focusHelper.traverse(child => {
        if ((child as THREE.Mesh).isMesh) helperMeshes.push(child as THREE.Mesh)
      })
      if (helperMeshes.length && this.raycaster.intersectObjects(helperMeshes, false).length > 0) {
        this.setFocusEditMode(true)
        return
      }
    }

    // 收集所有可选中的 mesh（标签 sprite 不参与选中；nonPickable 的可视化件如视锥面不参与选中）
    const selectable: THREE.Object3D[] = []
    this.objects.forEach(obj => {
      obj.group.traverse(child => {
        if (child.userData?.nonPickable) return
        if ((child as THREE.Mesh).isMesh) selectable.push(child)
      })
    })

    const intersects = this.raycaster.intersectObjects(selectable, false)
    if (intersects.length > 0) {
      // 向上查找 group 拿到对象 id
      let target = intersects[0].object
      while (target && target !== this.scene) {
        const id = target.userData?.directorId
        if (id && this.objects.has(id)) {
          if (this.selectedPathNode) this.clearPathNodeSelection()
          this.selectObject(id)
          return
        }
        target = target.parent as THREE.Object3D
      }
    } else {
      if (this.selectedPathNode) this.clearPathNodeSelection()
      this.selectObject(null)
    }
  }

  private onResize = () => {
    this.resize()
  }

  resize() {
    if (!this.container || !this.directorCamera || !this.renderer) return
    const width = this.container.clientWidth
    const height = this.container.clientHeight
    this.directorCamera.aspect = width / height
    this.directorCamera.updateProjectionMatrix()
    // 机位视角下的活动相机同步画布比例
    if (this.activeCamera && this.activeCamera !== this.directorCamera) {
      this.activeCamera.aspect = width / height
      this.activeCamera.updateProjectionMatrix()
    }
    this.renderer.setSize(width, height)
    this.render()
  }

  private animate = () => {
    if (this.isDisposed) return
    this.rafId = requestAnimationFrame(this.animate)
    this.orbitControls?.update()
    // 模型角色行走：仅播放态用时间轴驱动；编辑态保持站立姿势。导出确定性见 renderFrameToCanvas
    this.tickActorModels(this.isPlayingState ? this.playTime : 0)
    // 相机缩放时保持视锥世界尺寸不变，避免视锥随模型一起变大
    this.objects.forEach(obj => {
      if (obj.type === 'camera' && obj.frustum && obj.camera) {
        const s = obj.group.scale.x || 1
        const invS = 1 / s
        obj.frustum.scale.setScalar(invS)
        obj.frustum.position.copy(obj.camera.position).divideScalar(s)
        // 调试日志：仅当组缩放值变化时才打印，避免每帧刷屏
        const last = this.frustumLogScale.get(obj.id) ?? 1
        if (Math.abs(s - last) > 0.001) {
          this.frustumLogScale.set(obj.id, s)
          console.log(
            `[DirectorScene] frustum 反缩放: id=${obj.id} group.scale=${s.toFixed(3)} ` +
              `frustum.scale=${invS.toFixed(3)} ` +
              `frustum.pos=(${obj.frustum.position.x.toFixed(2)}, ${obj.frustum.position.y.toFixed(2)}, ${obj.frustum.position.z.toFixed(2)})`
          )
        }
      }
    })
    // 焦点标记：位置实时同步选中相机的焦点目标（播放中焦点动画同样跟随），并朝向当前渲染相机
    if (this.focusHelper && this.focusHelper.visible) {
      if (this.focusEditMode && this.focusProxy && this.transformControls?.dragging) {
        // 拖拽中：标记实时跟随代理，提供即时反馈
        this.focusHelper.position.copy(this.focusProxy.position)
      } else {
        const sel = this.selectedId ? this.objects.get(this.selectedId) : null
        if (sel && sel.type === 'camera' && sel.focusTarget) this.focusHelper.position.copy(sel.focusTarget)
      }
      const cam = this.activeCamera || this.directorCamera
      if (cam) this.focusHelper.quaternion.copy(cam.quaternion)
    }
    this.render()
  }

  private render() {
    if (!this.scene || !this.activeCamera || !this.renderer) return
    this.renderer.render(this.scene, this.activeCamera)
  }

  private emitChange() {
    // 恢复快照/初始化期间抑制通知，结束后统一 emit
    if (this.restoring) return
    this.changeListeners.forEach(cb => cb())
  }

  onChange(cb: () => void) {
    this.changeListeners.push(cb)
    return () => {
      const idx = this.changeListeners.indexOf(cb)
      if (idx > -1) this.changeListeners.splice(idx, 1)
    }
  }

  /** 添加角色：同步建壳（底座圆环 + 名称标签 + 逻辑位姿容器），真实 FBX 模型异步加载填充 */
  addActor(name?: string, modelKind?: ActorModelKind): DirectorActor {
    if (!this.scene) throw new Error('Scene not initialized')
    const id = crypto.randomUUID()
    // 序号与模型种类都以「角色数量」为准，避免相机/几何体把编号和奇偶带偏
    const actorCount = this.countActors()
    const actorName = name || `角色 ${actorCount + 1}`
    // 未指定模型种类时按角色次序交替分配（男/女/男/女…），保证新增角色两种模型都会出现
    const kind: ActorModelKind = modelKind ?? (actorCount % 2 === 0 ? 'male' : 'female')

    // 模型角色为白色遮罩（白膜），固定 colorParts 为空即可（toDirectorActor 回退白色）
    const colorParts: THREE.Mesh[] = []

    const group = new THREE.Group()
    group.userData = { directorId: id }

    // 底座圆环（选中视觉锚点：主题色，选中的高亮、未选中的淡显）
    const ringGeo = new THREE.RingGeometry(0.4, 0.5, 32)
    const ringMat = new THREE.MeshBasicMaterial({
      color: this.accentHex,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide
    })
    const ring = new THREE.Mesh(ringGeo, ringMat)
    ring.rotation.x = -Math.PI / 2
    ring.position.y = 0.02
    group.add(ring)

    // 名称标签
    const label = this.makeTextSprite(actorName)
    label.position.y = 2.0
    group.add(label)

    // 站位沿 X 轴取最近的空位，多角色依次排开且不与已有角色重叠
    const spawn = this.findActorSpawnPosition()
    group.position.copy(spawn)
    // 出生即正面朝向拍摄镜头（相机 1 的镜头方向），预置模型静止姿态的正面为局部 +X
    group.rotation.y = this.yawToFaceCamera(spawn)

    this.scene.add(group)

    const actor: SceneObject = {
      id,
      type: 'actor',
      name: actorName,
      group,
      colorParts,
      label,
      ring,
      isModel: true,
      modelKind: kind
    }
    this.objects.set(id, actor)
    // 异步加载预置模型（不阻塞返回角色句柄）
    this.loadActorModel(actor, kind)
    this.selectObject(id)
    this.emitChange()
    this.commitHistory()
    return this.toDirectorActor(actor)
  }

  /** 场景内角色数量 */
  private countActors(): number {
    let n = 0
    this.objects.forEach(obj => {
      if (obj.type === 'actor') n++
    })
    return n
  }

  /** 沿 X 轴为新角色找最近的空位（0, +2, -2, +4 …），避免多角色叠在一起 */
  private findActorSpawnPosition(): THREE.Vector3 {
    const occupied: number[] = []
    this.objects.forEach(obj => {
      if (obj.type === 'actor') occupied.push(obj.group.position.x)
    })
    const step = 2.0
    for (let i = 0; i < 32; i++) {
      const x = i === 0 ? 0 : (i % 2 === 1 ? 1 : -1) * Math.ceil(i / 2) * step
      if (!occupied.some(px => Math.abs(px - x) < step * 0.75)) return new THREE.Vector3(x, 0, 0)
    }
    return new THREE.Vector3(occupied.length * step, 0, 0)
  }

  /** 让角色正面朝向某个镜头位置的绕 Y 旋转角（预置模型静止姿态的正面为局部 +X：旋转 θ 后世界前向为 (cosθ, 0, -sinθ)） */
  private yawToFace(pos: THREE.Vector3, camPos: THREE.Vector3): number {
    const dx = camPos.x - pos.x
    const dz = camPos.z - pos.z
    if (Math.hypot(dx, dz) < 1e-4) return 0
    return Math.atan2(-dz, dx)
  }

  /** 「面向镜头」的目标相机：机位视角为当前渲染相机；否则优先选中相机，其次场景内第一台相机，最后退回导演镜头 */
  private resolveFacingCamera(): THREE.Object3D | null {
    if (this.isCameraView() && this.activeCamera) return this.activeCamera
    const sel = this.selectedId ? this.objects.get(this.selectedId) : null
    if (sel && sel.type === 'camera' && sel.camera) return sel.camera
    for (const obj of this.objects.values()) {
      if (obj.type === 'camera' && obj.camera) return obj.camera
    }
    return this.directorCamera
  }

  /** 让角色正面朝向拍摄镜头的绕 Y 旋转角（相机取其世界坐标，机位视角下局部坐标不可用） */
  private yawToFaceCamera(pos: THREE.Vector3): number {
    const cam = this.resolveFacingCamera()
    if (!cam) return 0
    // getWorldPosition 会先刷新祖先矩阵，避免刚创建的相机/尚未渲染时取到过期世界坐标
    const camWorld = cam.getWorldPosition(new THREE.Vector3())
    return this.yawToFace(pos, camWorld)
  }

  /** 让指定角色正面朝向拍摄镜头（手动校正朝向，已摆放的角色也可随时调用） */
  faceActorToCamera(id: string) {
    const obj = this.objects.get(id)
    if (!obj || obj.type !== 'actor') return
    obj.group.rotation.y = this.yawToFaceCamera(obj.group.position)
    this.emitChange()
    this.commitHistory()
  }

  /** 切换预置模型角色的模型（男/女），重新加载对应 FBX 并保留原站位/朝向 */
  setActorModelKind(id: string, kind: ActorModelKind) {
    const obj = this.objects.get(id)
    if (!obj || obj.type !== 'actor' || !obj.isModel) return
    if (obj.modelKind === kind) return
    obj.modelKind = kind
    if (obj.modelRoot) {
      obj.modelMixer?.stopAllAction()
      obj.modelMixer = undefined
      obj.walkAction = undefined
      obj.idleAction = undefined
      obj.modelClipDur = undefined
      obj.group.remove(obj.modelRoot)
      obj.modelRoot.traverse(child => {
        const mesh = child as THREE.Mesh
        if (!mesh.isMesh) return
        mesh.geometry?.dispose()
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        mats.forEach(m => m?.dispose())
      })
      obj.modelRoot = undefined
    }
    this.loadActorModel(obj, kind)
    this.emitChange()
    this.commitHistory()
  }

  /** 异步加载预置 FBX 模型：归一化到身高 1.8、脚底贴地，白膜化，并接入行走动画 */
  private loadActorModel(obj: SceneObject, kind: ActorModelKind) {
    if (!this.scene) return
    const url = kind === 'male' ? maleModelUrl : femaleModelUrl
    new FBXLoader().load(
      url,
      fbx => {
        // 模型异步期间可能已被删除/还原，需兜底
        if (!this.objects.get(obj.id) || !obj.group.parent) return
        const model = this.finalizeModel(fbx)
        obj.group.add(model)
        obj.modelRoot = model
        this.setupActorAnimations(obj, model)
        this.emitChange()
        this.render()
      },
      undefined,
      err => console.warn('[DirectorScene] FBX 模型加载失败', kind, err)
    )
  }

  /** 对载入的 FBX 做最终处理：白膜换材质 + 包围盒归一化(身高 1.8、脚底 y=0、水平居中) + 阴影 */
  private finalizeModel(fbx: THREE.Group): THREE.Group {
    // 归一化到目标身高：先缩放，再以缩放后的包围盒求中心/最低点
    const box = new THREE.Box3().setFromObject(fbx)
    const size = box.getSize(new THREE.Vector3())
    const scale = ACTOR_MODEL_HEIGHT / (size.y || ACTOR_MODEL_HEIGHT)
    fbx.scale.multiplyScalar(scale)
    fbx.updateWorldMatrix(true, true)
    const box2 = new THREE.Box3().setFromObject(fbx)
    const center = box2.getCenter(new THREE.Vector3())
    fbx.position.x -= center.x
    fbx.position.z -= center.z
    fbx.position.y = -box2.min.y

    // 白膜：统一替换为纯白标准材质；旧材质一次性释放
    const oldMats = new Set<THREE.Material>()
    fbx.traverse(child => {
      const mesh = child as THREE.Mesh
      if (!mesh.isMesh) return
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      mats.forEach(m => oldMats.add(m))
      mesh.material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 })
      mesh.castShadow = true
      mesh.receiveShadow = true
    })
    oldMats.forEach(m => m.dispose())
    return fbx
  }

  /** 为模型角色创建 AnimationMixer：内置 walk 片段用于播放态，idle 片段用于编辑态静止待机 */
  private setupActorAnimations(obj: SceneObject, model: THREE.Group) {
    const clips = model.animations
    if (!clips?.length) return
    // 按片段名挑选待机/行走（模型内置 walk + idle）；找不到时退回首个片段
    const walkClip = clips.find(c => /walk|run|行走/i.test(c.name)) ?? clips[0]
    const idleClip = clips.find(c => /idle|stand|待机|站立/i.test(c.name)) ?? clips.find(c => c !== walkClip)
    const mixer = new THREE.AnimationMixer(model)

    const walk = mixer.clipAction(this.staticClip(walkClip))
    walk.play()
    obj.walkAction = walk
    obj.modelClipDur = walkClip.duration || 1

    if (idleClip) {
      const idle = mixer.clipAction(this.staticClip(idleClip))
      idle.play()
      obj.idleAction = idle
    }
    obj.modelMixer = mixer
    // 立即按当前状态（编辑态=待机）落到正确姿态，避免加载完成瞬间闪一帧行走
    this.tickActorModels(this.isPlayingState ? this.playTime : 0)
  }

  /** 剔除根/髋位移轨道，转为原地循环动画（避免整体漂移） */
  private staticClip(clip: THREE.AnimationClip): THREE.AnimationClip {
    const filtered = clip.tracks.filter(
      t => !(t.name.endsWith('.position') && ACTOR_ROOT_MOTION_RE.test(t.name.split('.')[0]))
    )
    if (filtered.length === clip.tracks.length) return clip
    const c = clip.clone()
    c.tracks = filtered
    return c
  }

  /** 驱动所有模型角色：播放态按时间轴走行走动作，编辑态保持待机首帧（确定性，导出/实时一致） */
  private tickActorModels(timeSec: number) {
    const playing = this.isPlayingState
    this.objects.forEach(obj => {
      const mixer = obj.modelMixer
      if (!mixer) return
      const walk = obj.walkAction
      const idle = obj.idleAction
      if (playing && walk) {
        walk.enabled = true
        walk.setEffectiveWeight(1)
        walk.time = obj.modelClipDur ? (timeSec * ACTOR_WALK_SPEED) % obj.modelClipDur : 0
        if (idle) idle.enabled = false
      } else if (idle) {
        idle.enabled = true
        idle.setEffectiveWeight(1)
        idle.time = 0
        if (walk) walk.enabled = false
      } else if (walk) {
        // 旧模型只有单个（行走）片段：编辑态停在首帧站立
        walk.enabled = true
        walk.setEffectiveWeight(1)
        walk.time = 0
      }
      mixer.update(0)
    })
  }

  /** 添加基础几何体（立方体/球/圆柱/圆锥/圆环/平面） */
  addGeometry(kind?: DirectorGeometryKind, color?: string, name?: string): DirectorGeometry {
    if (!this.scene) throw new Error('Scene not initialized')
    const id = crypto.randomUUID()
    const geoKind: DirectorGeometryKind = kind || 'box'
    const meta = GEOMETRY_META[geoKind]
    const geoColor = color || DEFAULT_ACTOR_COLORS[this.actorColorIndex++ % DEFAULT_ACTOR_COLORS.length]
    const geoName = name || meta.name

    const group = new THREE.Group()
    group.userData = { directorId: id }

    const mat = new THREE.MeshStandardMaterial({ color: geoColor, roughness: 0.6, metalness: 0.1 })
    const mesh = new THREE.Mesh(meta.build(), mat)
    mesh.position.y = meta.groundY
    mesh.castShadow = true
    mesh.receiveShadow = true
    group.add(mesh)

    // 名称标签（位于几何体上方）
    const label = this.makeTextSprite(geoName)
    label.position.y = meta.labelHeight + 0.4
    group.add(label)

    // 默认位置错开（蹭地面，避免落在角色身上）
    const offset = (this.objects.size % 5) * 1.6
    group.position.set(offset + 1.2, 0, 0.4)

    this.scene.add(group)

    const geometry: SceneObject = {
      id,
      type: 'geometry',
      name: geoName,
      group,
      colorParts: [mesh],
      label,
      geometryKind: geoKind
    }
    this.objects.set(id, geometry)
    this.selectObject(id)
    this.emitChange()
    this.commitHistory()
    return this.toDirectorGeometry(geometry)
  }

  /** 添加相机（专业摄影机：机身/镜头/取景器/手柄/三脚架） */
  addCamera(name?: string): DirectorCamera {
    if (!this.scene) throw new Error('Scene not initialized')
    const id = crypto.randomUUID()
    const cameraName = name || `相机 ${this.objects.size + 1}`

    const group = new THREE.Group()
    group.userData = { directorId: id }

    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.4, metalness: 0.5 })
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.3, metalness: 0.4 })
    const lensMat = new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.2, metalness: 0.6 })

    // 机身主体（盒子）
    const bodyGeo = new THREE.BoxGeometry(0.7, 0.42, 0.32)
    const body = new THREE.Mesh(bodyGeo, bodyMat)
    body.castShadow = true
    group.add(body)

    // 顶部装饰条（黄色，专业感）
    const topGeo = new THREE.BoxGeometry(0.7, 0.06, 0.32)
    const top = new THREE.Mesh(topGeo, accentMat)
    top.position.y = 0.24
    group.add(top)

    // 取景器（顶部后侧突起，位于 +Z 后侧）
    const evfGeo = new THREE.BoxGeometry(0.22, 0.14, 0.2)
    const evf = new THREE.Mesh(evfGeo, bodyMat)
    evf.position.set(0, 0.28, 0.18)
    group.add(evf)

    // 镜头（圆柱，朝 -Z 前方突出，与相机渲染方向一致）
    const lensGeo = new THREE.CylinderGeometry(0.13, 0.15, 0.45, 24)
    const lens = new THREE.Mesh(lensGeo, lensMat)
    lens.rotation.x = Math.PI / 2
    lens.position.z = -0.36
    lens.castShadow = true
    group.add(lens)

    // 镜头前端（黄色装饰环）
    const lensRingGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.05, 24)
    const lensRing = new THREE.Mesh(lensRingGeo, accentMat)
    lensRing.rotation.x = Math.PI / 2
    lensRing.position.z = -0.58
    group.add(lensRing)

    // 手柄（右侧突起，便于握持造型）
    const gripGeo = new THREE.BoxGeometry(0.16, 0.42, 0.28)
    const grip = new THREE.Mesh(gripGeo, bodyMat)
    grip.position.set(0.42, -0.02, 0)
    grip.castShadow = true
    group.add(grip)

    // 实际拍摄相机（视点位于镜头前端，避免机身遮挡视角）
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 100)
    camera.position.set(0, 0, -0.65)
    group.add(camera)

    // 视锥（半透明锥面 + 边线），原点对齐相机视点位置
    const frustum = this.buildFrustum(camera)
    frustum.position.copy(camera.position)
    group.add(frustum)

    // 名称标签
    const label = this.makeTextSprite(cameraName)
    label.position.y = 0.55
    group.add(label)

    // 相机朝向正前方（-Z 指向人物/场景中心）
    // 旋转置零：与地面/坐标轴完全对齐（无俯仰、无翻滚）
    group.position.set(0, 2, 8)
    group.rotation.set(0, 0, 0)

    this.scene.add(group)

    const sceneObj: SceneObject = { id, type: 'camera', name: cameraName, group, camera, frustum, label, focusTarget: new THREE.Vector3(0, 1, 0) }
    this.objects.set(id, sceneObj)
    this.selectObject(id)
    this.emitChange()
    this.commitHistory()
    console.log(
      `[DirectorScene] addCamera: id=${id} name=${cameraName} ` +
        `group.pos=(${group.position.x.toFixed(2)}, ${group.position.y.toFixed(2)}, ${group.position.z.toFixed(2)}) ` +
        `group.rotation=(${group.rotation.x.toFixed(3)}, ${group.rotation.y.toFixed(3)}, ${group.rotation.z.toFixed(3)}) ` +
        `viewpoint.local=(${camera.position.x.toFixed(2)}, ${camera.position.y.toFixed(2)}, ${camera.position.z.toFixed(2)}) ` +
        `fov=${camera.fov} near=${camera.near} far=${camera.far} aspect=${camera.aspect}`
    )
    return this.toDirectorCamera(sceneObj)
  }

  /**
   * 构建视锥：近裁剪面与远裁剪面之间的四棱台（截锥体）
   * - 近面在 -near 处、远面在 -far 处（far 不超过 FRUSTUM_LENGTH）
   * - 调整 FOV/近裁剪/远裁剪时形状会实时变化
   */
  private buildFrustum(camera: THREE.PerspectiveCamera): THREE.Group {
    const group = new THREE.Group()
    const vFov = THREE.MathUtils.degToRad(camera.fov)
    const aspect = camera.aspect || 16 / 9
    const near = Math.max(camera.near, 0.01)
    const far = Math.min(Math.max(camera.far, near + 0.5), FRUSTUM_LENGTH)

    const halfHNear = Math.tan(vFov / 2) * near
    const halfWNear = halfHNear * aspect
    const halfHFar = Math.tan(vFov / 2) * far
    const halfWFar = halfHFar * aspect

    console.log(
      `[DirectorScene] buildFrustum: fov=${camera.fov} near=${near} far=${far} ` +
        `aspect=${aspect} nearHalf=(${halfWNear.toFixed(3)}, ${halfHNear.toFixed(3)}) ` +
        `farHalf=(${halfWFar.toFixed(3)}, ${halfHFar.toFixed(3)})`
    )

    // 近面 4 角（-Z 方向）
    const ntl = new THREE.Vector3(-halfWNear, halfHNear, -near)
    const ntr = new THREE.Vector3(halfWNear, halfHNear, -near)
    const nbr = new THREE.Vector3(halfWNear, -halfHNear, -near)
    const nbl = new THREE.Vector3(-halfWNear, -halfHNear, -near)
    // 远面 4 角（-Z 方向）
    const ftl = new THREE.Vector3(-halfWFar, halfHFar, -far)
    const ftr = new THREE.Vector3(halfWFar, halfHFar, -far)
    const fbr = new THREE.Vector3(halfWFar, -halfHFar, -far)
    const fbl = new THREE.Vector3(-halfWFar, -halfHFar, -far)

    // 4 个侧面（每个侧面由近边 + 远边组成四边形，拆成 2 个三角形）
    const faceVerts: number[] = []
    const pushQuad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => {
      faceVerts.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z)
      faceVerts.push(a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z)
    }
    pushQuad(ntl, ntr, ftr, ftl) // 上侧面
    pushQuad(ntr, nbr, fbr, ftr) // 右侧面
    pushQuad(nbr, nbl, fbl, fbr) // 下侧面
    pushQuad(nbl, ntl, ftl, fbl) // 左侧面

    const faceGeo = new THREE.BufferGeometry()
    faceGeo.setAttribute('position', new THREE.Float32BufferAttribute(faceVerts, 3))
    faceGeo.computeVertexNormals()
    const faceMat = new THREE.MeshBasicMaterial({
      color: this.accentHex,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false
    })
    const face = new THREE.Mesh(faceGeo, faceMat)
    // 视锥面仅作可视化，不参与点击拾取（避免挡住选择后面的对象）
    face.userData.nonPickable = true
    group.add(face)

    // 边线（近面矩形 + 远面矩形 + 4 条连接边）
    const lineVerts: THREE.Vector3[] = [
      ntl, ntr, ntr, nbr, nbr, nbl, nbl, ntl,
      ftl, ftr, ftr, fbr, fbr, fbl, fbl, ftl,
      ntl, ftl, ntr, ftr, nbr, fbr, nbl, fbl
    ]
    const lineGeo = new THREE.BufferGeometry().setFromPoints(lineVerts)
    const lineMat = new THREE.LineBasicMaterial({
      color: this.accentHex,
      transparent: true,
      opacity: 0.28
    })
    const lines = new THREE.LineSegments(lineGeo, lineMat)
    lines.userData.nonPickable = true
    group.add(lines)

    return group
  }

  /** 文字标签 Sprite（始终面向相机） */
  private makeTextSprite(text: string): THREE.Sprite {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')!
    const fontSize = 48
    const padding = 18
    ctx.font = `bold ${fontSize}px "PingFang SC", "Microsoft YaHei", sans-serif`
    const metrics = ctx.measureText(text)
    canvas.width = Math.ceil(metrics.width) + padding * 2
    canvas.height = fontSize + padding * 2

    // canvas resize 后 context 状态被重置，重新设置
    ctx.font = `bold ${fontSize}px "PingFang SC", "Microsoft YaHei", sans-serif`
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'center'

    // 圆角背景
    const r = 10
    ctx.fillStyle = 'rgba(0,0,0,0.65)'
    ctx.beginPath()
    ctx.moveTo(r, 0)
    ctx.arcTo(canvas.width, 0, canvas.width, canvas.height, r)
    ctx.arcTo(canvas.width, canvas.height, 0, canvas.height, r)
    ctx.arcTo(0, canvas.height, 0, 0, r)
    ctx.arcTo(0, 0, canvas.width, 0, r)
    ctx.closePath()
    ctx.fill()

    // accent 边框（跟随主题色）
    const hn = parseInt(this.accentHex.slice(1), 16)
    ctx.strokeStyle = `rgba(${(hn >> 16) & 255},${(hn >> 8) & 255},${hn & 255},0.85)`
    ctx.lineWidth = 2
    ctx.stroke()

    // 文字
    ctx.fillStyle = '#ffffff'
    ctx.fillText(text, canvas.width / 2, canvas.height / 2)

    const texture = new THREE.CanvasTexture(canvas)
    texture.minFilter = THREE.LinearFilter
    texture.needsUpdate = true

    const material = new THREE.SpriteMaterial({ map: texture, depthTest: true, transparent: true })
    const sprite = new THREE.Sprite(material)
    // 缩放到世界空间合理尺寸
    const scale = 0.006
    sprite.scale.set(canvas.width * scale, canvas.height * scale, 1)
    return sprite
  }

  /** 更新对象名称标签 */
  private updateLabel(obj: SceneObject) {
    if (obj.label) {
      const mat = obj.label.material as THREE.SpriteMaterial
      mat.map?.dispose()
      mat.dispose()
      obj.group.remove(obj.label)
      obj.label = undefined
    }
    const label = this.makeTextSprite(obj.name)
    if (obj.type === 'actor') {
      label.position.y = 2.0
    } else if (obj.type === 'geometry') {
      label.position.y = GEOMETRY_META[obj.geometryKind ?? 'box'].labelHeight + 0.4
    } else {
      label.position.y = 0.55
    }
    obj.group.add(label)
    obj.label = label
  }

  removeObject(id: string) {
    const obj = this.objects.get(id)
    if (!obj) return
    // 移除该对象的已完成轨迹线
    const pathData = this.paths.get(id)
    if (pathData) {
      if (pathData.group) {
        this.scene?.remove(pathData.group)
        this.disposePathGroup(pathData.group)
      }
      this.paths.delete(id)
    }
    // 若正在编辑该对象的轨迹节点，一并退出
    if (this.selectedPathNode?.objectId === id) this.clearPathNodeSelection()
    // 若正在绘制该对象的轨迹，一并结束绘制
    if (this.pathDrawing && this.pathDrawObjectId === id) {
      this.pathDrawing = false
      this.pathDrawObjectId = null
      this.pathPoints = []
      if (this.pathVisGroup) {
        this.scene?.remove(this.pathVisGroup)
        this.disposePathGroup(this.pathVisGroup)
        this.pathVisGroup = null
      }
      this.updateGizmoVisibility()
    }
    // 移除该对象在镜头切换序列中的切入指令
    if (obj.type === 'camera' && this.cameraCuts.some(c => c.cameraId === id)) {
      this.cameraCuts = this.cameraCuts.filter(c => c.cameraId !== id)
    }
    if (this.selectedId === id) this.selectObject(null)
    this.disposeObject(obj)
    this.objects.delete(id)
    this.tracks.delete(id)
    this.emitChange()
    this.commitHistory()
  }

  selectObject(id: string | null) {
    // 切换选中：先退出焦点编辑模式（gizmo 交还/释放）
    if (this.focusEditMode) this.setFocusEditMode(false)
    this.selectedId = id
    const obj = id ? this.objects.get(id) : null
    if (obj && this.transformControls && this.scene) {
      this.transformControls.attach(obj.group)
    } else {
      this.transformControls?.detach()
    }
    // 机位视角下选中也不显示控制器箭头
    this.updateGizmoVisibility()
    // 焦点标记：仅选中相机（导演视角、非播放）时显示
    this.updateFocusHelperVisibility()
    // 底座圆环选中态
    this.updateRingVisuals()
    this.emitChange()
  }

  /** 底座圆环选中态：选中的不透明度抬高为主题绿高亮，其余淡显 */
  private updateRingVisuals() {
    this.objects.forEach(obj => {
      if (!obj.ring) return
      const mat = obj.ring.material as THREE.MeshBasicMaterial
      mat.opacity = obj.id === this.selectedId ? 0.95 : 0.28
    })
  }

  /** 主题 accent 色（init 时从画布 CSS 变量 --mc-accent 读取，宿主/画布设置自定义主题色时自动跟随） */
  private accentHex = '#67c23a'

  /** 读取画布主题 accent 色（--mc-accent），取不到或非法时回退主题绿 */
  private resolveAccent(): string {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue('--mc-accent').trim()
      if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) return v
    } catch {
      // 非浏览器环境忽略
    }
    return '#67c23a'
  }

  /** 颜色明暗变体：amt > 0 向白混合（变亮），amt < 0 向黑混合（变暗），范围 -1~1 */
  private shadeHex(hex: string, amt: number): string {
    const n = parseInt(hex.slice(1), 16)
    let r = (n >> 16) & 255
    let g = (n >> 8) & 255
    let b = n & 255
    const t = amt > 0 ? 255 : 0
    const p = Math.abs(amt)
    r = Math.round(r + (t - r) * p)
    g = Math.round(g + (t - g) * p)
    b = Math.round(b + (t - b) * p)
    return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)
  }

  /** 把 TransformControls 的三轴配色改为主题 accent 色系（X 亮 / Y 原色 / Z 暗，保留轴向明暗区分）。
   *  用 three 官方 setColors API（写 materialLib，hover/拖拽激活态高亮色一并换掉），不影响透明度反馈 */
  private themeTransformControls() {
    const tc = this.transformControls as unknown as {
      setColors?: (xAxis: string, yAxis: string, zAxis: string, active: string) => void
    } | null
    if (!tc || typeof tc.setColors !== 'function') return
    const accent = this.accentHex
    tc.setColors(this.shadeHex(accent, 0.28), accent, this.shadeHex(accent, -0.38), this.shadeHex(accent, 0.72))
  }

  getSelectedId(): string | null {
    return this.selectedId
  }

  getObject(id: string): DirectorObject | undefined {
    const obj = this.objects.get(id)
    if (!obj) return undefined
    return this.toDirectorObject(obj)
  }

  getObjects(): DirectorObject[] {
    return Array.from(this.objects.values()).map(obj => this.toDirectorObject(obj))
  }

  setObjectName(id: string, name: string) {
    const obj = this.objects.get(id)
    if (!obj) return
    obj.name = name
    this.updateLabel(obj)
    this.emitChange()
    this.commitHistory('name')
  }

  /** 更新对象主色（actor 服装部位 / geometry 表面）；底座圆环固定为主题色不跟随 */
  setObjectColor(id: string, color: string) {
    const obj = this.objects.get(id)
    if (!obj || !obj.colorParts) return
    // 预置模型角色固定白色遮罩（白膜），不允许换色
    if (obj.isModel) return
    obj.colorParts.forEach(mesh => {
      const mat = mesh.material as THREE.MeshStandardMaterial
      mat.color.set(color)
    })
    this.emitChange()
    this.commitHistory('color')
  }

  setCameraFov(id: string, fov: number) {
    const obj = this.objects.get(id)
    if (!obj || obj.type !== 'camera' || !obj.camera) return
    console.log(`[DirectorScene] setCameraFov: id=${id} fov=${obj.camera.fov} -> ${fov}`)
    obj.camera.fov = fov
    obj.camera.updateProjectionMatrix()
    this.rebuildFrustum(obj)
    this.emitChange()
    this.commitHistory('camera-props')
  }

  setCameraNear(id: string, near: number) {
    const obj = this.objects.get(id)
    if (!obj || obj.type !== 'camera' || !obj.camera) return
    console.log(`[DirectorScene] setCameraNear: id=${id} near=${obj.camera.near} -> ${near}`)
    obj.camera.near = near
    obj.camera.updateProjectionMatrix()
    this.rebuildFrustum(obj)
    this.emitChange()
    this.commitHistory('camera-props')
  }

  setCameraFar(id: string, far: number) {
    const obj = this.objects.get(id)
    if (!obj || obj.type !== 'camera' || !obj.camera) return
    console.log(`[DirectorScene] setCameraFar: id=${id} far=${obj.camera.far} -> ${far}`)
    obj.camera.far = far
    obj.camera.updateProjectionMatrix()
    this.rebuildFrustum(obj)
    this.emitChange()
    this.commitHistory('camera-props')
  }

  /** 获取相机焦点目标（世界坐标） */
  getCameraFocus(id: string): { x: number; y: number; z: number } | null {
    const obj = this.objects.get(id)
    if (!obj || obj.type !== 'camera' || !obj.focusTarget) return null
    return { x: obj.focusTarget.x, y: obj.focusTarget.y, z: obj.focusTarget.z }
  }

  /** 读取对象某属性的当前值（供时间轴左列实时展示），对象不存在或属性不适用返回 null */
  getPropertyValue(id: string, property: DirectorAnimProperty): { x: number; y: number; z: number } | null {
    const obj = this.objects.get(id)
    if (!obj) return null
    if (!propertiesOf(obj.type).includes(property)) return null
    return this.readPropertyValue(obj, property)
  }

  /** 设置相机焦点目标并让镜头对准它（historyKey 供历史合并：gizmo 拖拽用 focus-gizmo 区分于数字输入） */
  setCameraFocus(id: string, target: { x: number; y: number; z: number }, historyKey: string = 'focus') {
    const obj = this.objects.get(id)
    if (!obj || obj.type !== 'camera' || !obj.focusTarget) return
    obj.focusTarget.set(target.x, target.y, target.z)
    this.aimCameraAt(obj, obj.focusTarget)
    this.emitChange()
    this.commitHistory(historyKey)
  }

  /** 让相机 group 的 -Z 轴（镜头方向）对准目标世界点 */
  private aimCameraAt(obj: SceneObject, target: THREE.Vector3) {
    if (obj.type !== 'camera') return
    // 相机渲染相机位于 group 局部 (0,0,-0.65)，镜头朝向 local -Z；
    // 计算 group 朝向使 local -Z 指向目标。lookAt 让对象 +Z 指向目标，
    // 因此求目标方向的向量后，将对象 -Z 对齐即可。这里用 setFromUnitVectors 把 local -Z 转到目标方向
    const worldPos = new THREE.Vector3().setFromMatrixPosition(obj.group.matrixWorld)
    const dir = new THREE.Vector3().subVectors(target, worldPos)
    if (dir.lengthSq() < 1e-6) return
    obj.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), dir.normalize())
  }

  private rebuildFrustum(obj: SceneObject) {
    if (!obj.camera || !obj.frustum || !obj.group) {
      console.warn(`[DirectorScene] rebuildFrustum 忽略：id=${obj.id} 缺少相机/视锥/组`)
      return
    }
    console.log(
      `[DirectorScene] rebuildFrustum: id=${obj.id} name=${obj.name} ` +
        `group.scale=(${obj.group.scale.x.toFixed(3)}, ${obj.group.scale.y.toFixed(3)}, ${obj.group.scale.z.toFixed(3)})`
    )
    // 释放旧视锥资源
    obj.frustum.traverse(child => {
      if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
        child.geometry?.dispose()
        const materials = Array.isArray(child.material) ? child.material : [child.material]
        materials.forEach(m => m?.dispose())
      }
    })
    obj.frustum.removeFromParent()
    const newFrustum = this.buildFrustum(obj.camera)
    newFrustum.position.copy(obj.camera.position)
    obj.group.add(newFrustum)
    obj.frustum = newFrustum
  }

  getTransform(id: string) {
    const obj = this.objects.get(id)
    if (!obj) return null
    return {
      position: obj.group.position.clone(),
      rotation: obj.group.rotation.clone(),
      scale: obj.group.scale.clone()
    }
  }

  setTransform(
    id: string,
    transform: Partial<{
      position: { x: number; y: number; z: number }
      rotation: { x: number; y: number; z: number }
      scale: { x: number; y: number; z: number }
    }>
  ) {
    const obj = this.objects.get(id)
    if (!obj) return
    if (transform.position) {
      obj.group.position.set(transform.position.x, transform.position.y, transform.position.z)
    }
    if (transform.rotation) {
      obj.group.rotation.set(
        THREE.MathUtils.degToRad(transform.rotation.x),
        THREE.MathUtils.degToRad(transform.rotation.y),
        THREE.MathUtils.degToRad(transform.rotation.z)
      )
    }
    if (transform.scale) {
      obj.group.scale.set(transform.scale.x, transform.scale.y, transform.scale.z)
    }
    this.emitChange()
    this.commitHistory('transform')
  }

  setTransformMode(mode: DirectorTransformMode) {
    if (!this.transformControls) return
    // 焦点编辑模式下 gizmo 只允许平移
    if (this.focusEditMode && mode !== 'translate') return
    this.transformModeState = mode
    this.transformControls.setMode(mode)
  }

  // ==================== 撤销/重做（快照式历史） ====================

  /** 序列化当前全部状态为 JSON 快照（对象/轨道/镜头切入/移动轨迹/环境，不含 three.js 可视化对象） */
  private captureState(): string {
    const objects: SnapshotObject[] = []
    this.objects.forEach(obj => {
      const mat = obj.colorParts?.[0]?.material as THREE.MeshStandardMaterial | undefined
      const snap: SnapshotObject = {
        id: obj.id,
        type: obj.type,
        name: obj.name,
        visible: obj.group.visible,
        position: [obj.group.position.x, obj.group.position.y, obj.group.position.z],
        rotation: [
          THREE.MathUtils.radToDeg(obj.group.rotation.x),
          THREE.MathUtils.radToDeg(obj.group.rotation.y),
          THREE.MathUtils.radToDeg(obj.group.rotation.z)
        ],
        scale: [obj.group.scale.x, obj.group.scale.y, obj.group.scale.z]
      }
      if (obj.type === 'actor' || obj.type === 'geometry') {
        snap.color = mat ? `#${mat.color.getHexString()}` : '#ffffff'
      }
      if (obj.type === 'actor' && obj.isModel) {
        snap.modelKind = obj.modelKind ?? 'male'
      }
      if (obj.type === 'geometry') {
        snap.geometryKind = obj.geometryKind ?? 'box'
      }
      if (obj.type === 'camera' && obj.camera) {
        snap.fov = obj.camera.fov
        snap.near = obj.camera.near
        snap.far = obj.camera.far
        if (obj.focusTarget) {
          snap.focusTarget = [obj.focusTarget.x, obj.focusTarget.y, obj.focusTarget.z]
        }
      }
      objects.push(snap)
    })
    const tracks: SnapshotTrack[] = []
    this.tracks.forEach((track, id) => {
      const props: SnapshotTrack['props'] = {}
      Object.entries(track.props).forEach(([prop, kfs]) => {
        if (!kfs?.length) return
        props[prop as DirectorAnimProperty] = kfs.map(kf => ({
          time: kf.time,
          value: { x: kf.value.x, y: kf.value.y, z: kf.value.z }
        }))
      })
      tracks.push({ id, start: track.start, end: track.end, props })
    })
    const paths: SnapshotPath[] = []
    this.paths.forEach(pd => {
      const objectId = (pd.group.userData.pathObjectId as string) || ''
      paths.push({
        objectId,
        shape: pd.shape,
        base: pd.base,
        spacing: pd.spacing,
        points: pd.points.map(p => [p.x, p.y, p.z])
      })
    })
    const snapshot: DirectorSnapshot = {
      objects,
      tracks,
      cameraCuts: this.cameraCuts.map(c => ({ cameraId: c.cameraId, at: c.at })),
      paths,
      environment: { ...this.environment }
    }
    return JSON.stringify(snapshot)
  }

  /** 从 JSON 快照恢复全部状态：先清场（复用 removeObject 清理逻辑）再经公开 API 重建 */
  private restoreState(json: string) {
    const state = JSON.parse(json) as DirectorSnapshot
    this.restoring = true
    // 退出机位视角与焦点编辑，避免活动相机/代理被清理后状态错乱
    if (this.isCameraView()) this.exitCameraView()
    if (this.focusEditMode) this.setFocusEditMode(false)

    // 清场：逐个 removeObject（内部清理轨迹线/节点编辑/绘制状态/切入指令/轨道）
    Array.from(this.objects.keys()).forEach(id => this.removeObject(id))
    // 兜底清理可能残留的绘制可视化
    if (this.pathVisGroup) {
      this.scene?.remove(this.pathVisGroup)
      this.disposePathGroup(this.pathVisGroup)
      this.pathVisGroup = null
    }
    this.pathDrawing = false
    this.pathDrawObjectId = null
    this.pathPoints = []
    this.cameraCuts = []
    this.tracks = new Map()
    this.paths = new Map()

    // 重建对象（会生成新 id），建立 oldId -> newId 映射
    const idMap = new Map<string, string>()
    // 旧快照没有 modelKind：按角色次序交替补全，避免全部回落成男模
    let actorIndex = 0
    for (const so of state.objects) {
      if (so.type === 'actor') {
        const fallbackKind: ActorModelKind = actorIndex % 2 === 0 ? 'male' : 'female'
        const added = this.addActor(so.name, so.modelKind ?? fallbackKind)
        actorIndex++
        idMap.set(so.id, added.id)
      } else if (so.type === 'geometry') {
        const added = this.addGeometry(so.geometryKind ?? 'box', so.color, so.name)
        idMap.set(so.id, added.id)
      } else {
        const added = this.addCamera(so.name)
        idMap.set(so.id, added.id)
      }
    }

    // 恢复属性（可见性 / 颜色 / 相机参数 / 焦点 / 变换）
    for (const so of state.objects) {
      const nid = idMap.get(so.id)
      const target = nid ? this.objects.get(nid) : undefined
      if (!nid || !target) continue
      target.group.visible = so.visible
      if (so.color && (so.type === 'actor' || so.type === 'geometry')) {
        this.setObjectColor(nid, so.color)
      }
      if (so.type === 'camera') {
        if (so.fov != null) this.setCameraFov(nid, so.fov)
        if (so.near != null) this.setCameraNear(nid, so.near)
        if (so.far != null) this.setCameraFar(nid, so.far)
        // 先对准焦点，再用快照旋转覆盖（两者在快照中本就一致）
        if (so.focusTarget) {
          this.setCameraFocus(nid, { x: so.focusTarget[0], y: so.focusTarget[1], z: so.focusTarget[2] })
        }
      }
      // 角色旋转为 0（模型替换前/朝向逻辑前保存的快照）时补成面向镜头，避免恢复后侧身站立
      const isZeroRotationActor =
        so.type === 'actor' &&
        Math.abs(so.rotation[0]) < 1e-3 &&
        Math.abs(so.rotation[1]) < 1e-3 &&
        Math.abs(so.rotation[2]) < 1e-3
      const rotation = isZeroRotationActor
        ? {
            x: 0,
            y: THREE.MathUtils.radToDeg(
              this.yawToFaceCamera(new THREE.Vector3(so.position[0], so.position[1], so.position[2]))
            ),
            z: 0
          }
        : { x: so.rotation[0], y: so.rotation[1], z: so.rotation[2] }
      this.setTransform(nid, {
        position: { x: so.position[0], y: so.position[1], z: so.position[2] },
        rotation,
        scale: { x: so.scale[0], y: so.scale[1], z: so.scale[2] }
      })
    }

    // 重建动画轨道（key 用映射后 id）
    for (const st of state.tracks) {
      const nid = idMap.get(st.id)
      if (!nid) continue
      const props: TrackData['props'] = {}
      ;(Object.keys(st.props) as DirectorAnimProperty[]).forEach(prop => {
        const kfs = st.props[prop]
        if (!kfs?.length) return
        props[prop] = kfs.map(kf => ({
          time: kf.time,
          value: { x: kf.value.x, y: kf.value.y, z: kf.value.z }
        }))
      })
      this.tracks.set(nid, { start: st.start, end: st.end, props })
    }

    // 重建镜头切入序列（映射 cameraId，按时间升序）
    this.cameraCuts = state.cameraCuts
      .map(c => ({ cameraId: idMap.get(c.cameraId) ?? '', at: c.at }))
      .filter(c => c.cameraId && this.objects.has(c.cameraId))
      .sort((a, b) => a.at - b.at)

    // 重建移动轨迹（映射 objectId 后经 rebuildPath 重建可视化）
    for (const sp of state.paths) {
      const nid = idMap.get(sp.objectId)
      if (!nid) continue
      const points = sp.points.map(a => new THREE.Vector3(a[0], a[1], a[2]))
      const group = new THREE.Group()
      group.userData.pathObjectId = nid
      this.scene?.add(group)
      const pd: PathData = { shape: sp.shape, base: sp.base, spacing: sp.spacing, points, group }
      this.paths.set(nid, pd)
      this.rebuildPath(pd)
    }

    // 恢复环境（背景/网格/主光）
    this.setEnvironment(state.environment)

    // 播放头收敛到新时长内
    this.playTime = Math.min(this.playTime, this.getAnimationDuration())

    this.restoring = false
    this.historyCoalesceKey = null
    this.selectObject(null)
    this.emitChange()
  }

  /**
   * 提交一条历史快照。
   * - 不传 key：立即 push（离散操作）
   * - 传 key：700ms 内同 key 合并（替换栈顶），否则新 push（连续操作）
   */
  commitHistory(key?: string) {
    if (this.restoring) return
    const now = Date.now()
    const atTop = this.historyIndex === this.history.length - 1
    if (key && atTop && this.historyCoalesceKey === key && now - this.historyCoalesceAt < 700) {
      // 连续操作合并：仅替换栈顶快照
      this.history[this.historyIndex] = this.captureState()
      this.historyCoalesceAt = now
      return
    }
    this.historyCoalesceKey = key ?? null
    this.historyCoalesceAt = now
    if (!atTop) this.history = this.history.slice(0, this.historyIndex + 1)
    this.history.push(this.captureState())
    if (this.history.length > this.HISTORY_MAX) this.history.shift()
    this.historyIndex = this.history.length - 1
  }

  /** 撤销：回到上一条快照（播放中/绘制轨迹中不可用） */
  undo() {
    if (this.isPlayingState || this.pathDrawing) return
    if (this.historyIndex <= 0) return
    this.historyIndex--
    this.restoreState(this.history[this.historyIndex])
  }

  /** 重做：前进到下一条快照（播放中/绘制轨迹中不可用） */
  redo() {
    if (this.isPlayingState || this.pathDrawing) return
    if (this.historyIndex >= this.history.length - 1) return
    this.historyIndex++
    this.restoreState(this.history[this.historyIndex])
  }

  /** 是否可撤销 */
  canUndo(): boolean {
    return !this.isPlayingState && !this.pathDrawing && this.historyIndex > 0
  }

  /** 是否可重做 */
  canRedo(): boolean {
    return !this.isPlayingState && !this.pathDrawing && this.historyIndex < this.history.length - 1
  }

  // ==================== 动画：关键帧与播放 ====================

  /** 为对象新建（或已存在则保持）一条对象轨道，并设定存在区间 */
  addObjectTrack(id: string, start: number, end: number): boolean {
    const obj = this.objects.get(id)
    if (!obj) return false
    const track = this.tracks.get(id)
    if (track) {
      // 已存在：仅扩展区间
      track.start = Math.min(track.start, start)
      track.end = Math.max(track.end, end)
    } else {
      this.tracks.set(id, { start, end, props: {} })
    }
    this.emitChange()
    this.commitHistory()
    return true
  }

  /** 平移对象轨道：整体移动（保持时长） */
  moveObjectTrack(id: string, start: number): boolean {
    const track = this.tracks.get(id)
    if (!track) return false
    const len = track.end - track.start
    const duration = this.getAnimationDuration()
    track.start = THREE.MathUtils.clamp(start, 0, Math.max(0, duration - len))
    track.end = track.start + len
    this.emitChange()
    this.commitHistory('track-move')
    return true
  }

  /** 调整对象轨道区间（移动左右边界，从而改变持续时间） */
  resizeObjectTrack(id: string, start: number, end: number): boolean {
    const track = this.tracks.get(id)
    if (!track) return false
    const duration = this.getAnimationDuration()
    const s = THREE.MathUtils.clamp(start, 0, Math.max(0, end - 0.1))
    const e = THREE.MathUtils.clamp(end, s + 0.1, duration)
    track.start = s
    track.end = e
    this.emitChange()
    this.commitHistory('track-resize')
    return true
  }

  /** 记录关键帧：把对象某属性的当前值快照写入指定时间（同时间 ±0.01s 内覆盖），并自动为其扩展对象轨道 */
  addKeyframe(id: string, property: DirectorAnimProperty, time: number): boolean {
    const obj = this.objects.get(id)
    if (!obj) return false
    const value = this.readPropertyValue(obj, property)
    if (!value) return false
    const ok = this.writeKeyframe(obj, property, time, value)
    if (ok) {
      this.emitChange()
      this.commitHistory()
    }
    return ok
  }

  /** 把指定数值作为关键帧写入属性轨道（不读对象当前值），供轨迹绘制/程序化落关键帧使用 */
  private writeKeyframe(
    obj: SceneObject,
    property: DirectorAnimProperty,
    time: number,
    value: { x: number; y: number; z: number }
  ): boolean {
    const id = obj.id
    const props = propertiesOf(obj.type)
    if (!props.includes(property)) return false
    const kf: DirectorKeyframe = {
      time: Math.max(0, Math.round(time * 100) / 100),
      value: { x: value.x, y: value.y, z: value.z }
    }
    // 若尚无对象轨道则自动创建，并把区间包住关键帧时刻
    let track = this.tracks.get(id)
    if (!track) {
      track = { start: kf.time, end: Math.max(kf.time + 2, kf.time), props: {} }
      this.tracks.set(id, track)
    } else {
      track.start = Math.min(track.start, kf.time)
      track.end = Math.max(track.end, kf.time)
    }
    const list = track.props[property] ?? []
    const existIdx = list.findIndex(k => Math.abs(k.time - kf.time) < 0.01)
    if (existIdx > -1) list.splice(existIdx, 1)
    list.push(kf)
    list.sort((a, b) => a.time - b.time)
    track.props[property] = list
    return true
  }

  /** 删除对象某属性在指定时间点最近的关键帧（±0.05s 内才算命中） */
  removeKeyframe(id: string, property: DirectorAnimProperty, time: number): boolean {
    const track = this.tracks.get(id)
    const list = track?.props[property]
    if (!list?.length) return false
    let bestIdx = -1
    let bestDist = Infinity
    list.forEach((kf, i) => {
      const d = Math.abs(kf.time - time)
      if (d < bestDist) {
        bestDist = d
        bestIdx = i
      }
    })
    if (bestIdx < 0 || bestDist > 0.05) return false
    list.splice(bestIdx, 1)
    if (list.length === 0) {
      if (track) delete track.props[property]
      // 轨道区间仍保留（对象轨道不因关键帧删空而消失）
    }
    this.emitChange()
    this.commitHistory()
    return true
  }

  /** 移动关键帧时间：把属性轨道中 fromTime（±0.05s 命中）的关键帧改到 toTime
   *  （保留数值；若目标时间已有同属性关键帧则覆盖之；排序并扩展轨道区间） */
  moveKeyframe(id: string, property: DirectorAnimProperty, fromTime: number, toTime: number): boolean {
    const track = this.tracks.get(id)
    const list = track?.props[property]
    if (!track || !list?.length) return false
    // ±0.05s 内最近的关键帧即命中目标
    let hitIdx = -1
    let bestDist = Infinity
    list.forEach((kf, i) => {
      const d = Math.abs(kf.time - fromTime)
      if (d < bestDist) {
        bestDist = d
        hitIdx = i
      }
    })
    if (hitIdx < 0 || bestDist > 0.05) return false

    const newTime = Math.max(0, Math.round(toTime * 100) / 100)
    const moved = list[hitIdx]
    // 已就位则无需操作
    if (Math.abs(moved.time - newTime) < 0.01) return false

    list.splice(hitIdx, 1)
    moved.time = newTime
    // 覆盖目标时间处已存在的关键帧
    const existIdx = list.findIndex(k => Math.abs(k.time - newTime) < 0.01)
    if (existIdx > -1) list.splice(existIdx, 1)
    list.push(moved)
    list.sort((a, b) => a.time - b.time)
    track.props[property] = list
    // 扩展轨道区间以包含新关键帧
    if (newTime < track.start) track.start = newTime
    if (newTime > track.end) track.end = newTime
    this.emitChange()
    this.commitHistory('kf-move')
    return true
  }

  /** 写入关键帧数值：把属性轨道中距 time（±0.05s）最近的关键帧的三分量改为 value（不改变时间） */
  setKeyframeValue(
    id: string,
    property: DirectorAnimProperty,
    time: number,
    value: { x: number; y: number; z: number }
  ): boolean {
    const track = this.tracks.get(id)
    const list = track?.props[property]
    if (!list?.length) return false
    let bestIdx = -1
    let bestDist = Infinity
    list.forEach((kf, i) => {
      const d = Math.abs(kf.time - time)
      if (d < bestDist) {
        bestDist = d
        bestIdx = i
      }
    })
    if (bestIdx < 0 || bestDist > 0.05) return false
    const kf = list[bestIdx]
    kf.value = { x: value.x, y: value.y, z: value.z }
    this.emitChange()
    this.commitHistory('kf-value')
    return true
  }

  /** 读取对象某属性当前值（位置为 world pos，视角为欧拉角(度)，焦点为瞄准点） */
  private readPropertyValue(
    obj: SceneObject,
    property: DirectorAnimProperty
  ): { x: number; y: number; z: number } | null {
    if (property === 'position') {
      return { x: obj.group.position.x, y: obj.group.position.y, z: obj.group.position.z }
    }
    if (property === 'view') {
      return {
        x: THREE.MathUtils.radToDeg(obj.group.rotation.x),
        y: THREE.MathUtils.radToDeg(obj.group.rotation.y),
        z: THREE.MathUtils.radToDeg(obj.group.rotation.z)
      }
    }
    // focus（仅相机）
    if (obj.type === 'camera' && obj.focusTarget) {
      return { x: obj.focusTarget.x, y: obj.focusTarget.y, z: obj.focusTarget.z }
    }
    return null
  }

  /** 获取对象某属性的关键帧（副本） */
  getTrack(id: string, property: DirectorAnimProperty): DirectorKeyframe[] {
    const track = this.tracks.get(id)
    const list = track?.props[property]
    return list ? list.map(cloneKeyframe) : []
  }

  /** 获取全部对象轨道（含对象存在区间 + 属性子轨道，供时间轴 UI 展示） */
  getAllTracks(): DirectorAnimationTrack[] {
    const result: DirectorAnimationTrack[] = []
    this.tracks.forEach((track, id) => {
      const obj = this.objects.get(id)
      const props = propertiesOf(obj?.type ?? 'actor')
      const lanes = props
        .map(property => ({
          property,
          label: PROPERTY_LABELS[property],
          keyframes: (track.props[property] ?? []).map(cloneKeyframe)
        }))
        .filter(lane => lane.keyframes.length > 0)
      result.push({
        objectId: id,
        objectName: obj?.name ?? id,
        start: track.start,
        end: track.end,
        properties: props,
        lanes
      })
    })
    return result
  }

  /** 动画总时长（秒）：至少 2 分钟（120s），且覆盖最后一个关键帧与最远的轨道端 */
  getAnimationDuration(): number {
    let maxTime = 0
    this.tracks.forEach(track => {
      if (track.end > maxTime) maxTime = track.end
      Object.values(track.props).forEach(list => {
        list.forEach(kf => {
          if (kf.time > maxTime) maxTime = kf.time
        })
      })
    })
    return Math.max(120, Math.ceil(maxTime))
  }

  isPlaying(): boolean {
    return this.isPlayingState
  }

  getCurrentTime(): number {
    return this.playTime
  }

  /** 播放：从当前时间开始，到结尾自动暂停停住 */
  play() {
    if (this.isPlayingState) return
    // 播放前退出焦点编辑模式，避免 gizmo/标记残留在播放画面
    if (this.focusEditMode) this.setFocusEditMode(false)
    this.isPlayingState = true
    // 记录进入播放前的视角，结束后恢复
    this.playRestoreCamera = this.activeCamera
    this.playRestoreOrbitEnabled = !this.orbitControls || this.orbitControls.enabled
    // 播放期间 detach 变换 gizmo，避免残留在画面里
    this.transformControls?.detach()
    // 停在结尾时重新播放则从头开始
    if (this.playTime >= this.getAnimationDuration()) this.playTime = 0
    this.playBaseTime = this.playTime
    this.playStartedAt = performance.now()
    this.playRafId = requestAnimationFrame(this.playTick)
    this.emitChange()
  }

  /** 暂停：停在当前位置 */
  pause() {
    if (!this.isPlayingState) return
    this.isPlayingState = false
    if (this.playRafId) cancelAnimationFrame(this.playRafId)
    this.playRafId = 0
    this.restoreCameraViewAfterPlayback()
    this.restoreGizmoAfterPlayback()
    this.emitChange()
  }

  /** 停止：暂停并回到开头 */
  stop() {
    this.isPlayingState = false
    if (this.playRafId) cancelAnimationFrame(this.playRafId)
    this.playRafId = 0
    this.playTime = 0
    this.applyAnimation(0)
    this.restoreCameraViewAfterPlayback()
    this.restoreGizmoAfterPlayback()
    this.emitChange()
  }

  /** 跳转到指定时间（播放中也可调用，会重新锚定播放基准避免时间被拉回） */
  seek(time: number) {
    this.playTime = THREE.MathUtils.clamp(time, 0, this.getAnimationDuration())
    this.applyAnimation(this.playTime)
    if (this.isPlayingState) {
      this.playBaseTime = this.playTime
      this.playStartedAt = performance.now()
    } else {
      this.emitChange()
    }
  }

  /** 播放循环：按墙钟推算当前时间并应用插值姿态 */
  private playTick = () => {
    if (!this.isPlayingState) return
    const elapsed = (performance.now() - this.playStartedAt) / 1000
    let t = this.playBaseTime + elapsed
    const duration = this.getAnimationDuration()
    if (t >= duration) {
      t = duration
      this.playTime = t
      this.applyAnimation(t)
      this.pause()
      return
    }
    this.playTime = t
    this.applyAnimation(t)
    // 每帧通知 UI 刷新时间显示与播放头
    this.emitChange()
    this.playRafId = requestAnimationFrame(this.playTick)
  }

  /** 将所有轨道在指定时间插值出的各属性写入对象 */
  private applyAnimation(time: number) {
    this.tracks.forEach((track, id) => {
      const obj = this.objects.get(id)
      if (!obj) return
      // 位置（折线沿关键帧线性插值 / 曲线形态沿路径样条插值）
      const pd = this.paths.get(id)
      const pos =
        pd && pd.shape === 'curve'
          ? this.samplePathCurve(pd, time)
          : track.props.position && this.sampleProperty(track.props.position, time)
      if (pos) obj.group.position.set(pos.x, pos.y, pos.z)
      // 视角（欧拉角，度）
      const view = track.props.view && this.sampleProperty(track.props.view, time)
      if (view) {
        obj.group.rotation.set(
          THREE.MathUtils.degToRad(view.x),
          THREE.MathUtils.degToRad(view.y),
          THREE.MathUtils.degToRad(view.z)
        )
        obj.group.updateMatrixWorld()
      }
      // 焦点（相机）：动画焦点则让镜头始终朝向插值出的目标点
      const focus =
        obj.type === 'camera' && obj.focusTarget && track.props.focus && this.sampleProperty(track.props.focus, time)
      if (focus && obj.focusTarget) {
        obj.group.updateMatrixWorld()
        this.aimCameraAt(obj, new THREE.Vector3(focus.x, focus.y, focus.z))
      }
    })
    // 多相机镜头切换：播放时按时间切换渲染相机
    this.applyCameraCutsForTime(time)
  }

  /** 播放时按当前时间应用镜头切换序列：切到「at <= time」的最后一条 cut 指向的机位 */
  private applyCameraCutsForTime(time: number) {
    if (!this.isPlayingState) return
    const target = this.resolveCameraCutAt(time)
    if (!target) return
    const obj = this.objects.get(target.cameraId)
    if (!obj || obj.type !== 'camera' || !obj.camera) return
    if (obj.camera === this.activeCamera) return
    this.switchActiveCameraTo(obj)
  }

  /** 找出 at <= time 的最后一条镜头切换指令，找不到返回 null */
  private resolveCameraCutAt(time: number): { cameraId: string; at: number } | null {
    let best: { cameraId: string; at: number } | null = null
    for (const cut of this.cameraCuts) {
      if (cut.at <= time) best = cut
      else break
    }
    return best
  }

  /**
   * 把渲染相机切到指定机位（仅换渲染相机与模型显隐，不重置其 position，
   * 避免覆盖播放中由 position 轨道驱动的机位动画）。
   */
  private switchActiveCameraTo(obj: SceneObject) {
    if (!obj.camera || !this.renderer) return
    // 恢复此前因视角隐藏的相机模型，再隐藏当前机位自身模型
    this.showActiveCameraModel()
    this.hideActiveCameraModel(obj.group)
    const w = this.renderer.domElement.clientWidth
    const h = this.renderer.domElement.clientHeight
    if (w > 0 && h > 0) {
      obj.camera.aspect = w / h
      obj.camera.updateProjectionMatrix()
    }
    this.activeCamera = obj.camera
    // 机位视角下禁用轨道控制，避免用户拖动干扰镜头
    if (this.orbitControls) {
      this.orbitControls.object = this.directorCamera as THREE.PerspectiveCamera
      this.orbitControls.enabled = false
    }
    this.updateGizmoVisibility()
    this.render()
  }

  /** 播放结束后恢复进入播放前的视角（渲染相机、相机模型、轨道控制） */
  private restoreCameraViewAfterPlayback() {
    if (!this.activeCamera) return
    if (this.playRestoreCamera && this.activeCamera !== this.playRestoreCamera) {
      this.activeCamera = this.playRestoreCamera
    }
    this.showActiveCameraModel()
    if (this.orbitControls) {
      this.orbitControls.object = this.directorCamera as THREE.PerspectiveCamera
      this.orbitControls.enabled = this.playRestoreOrbitEnabled
    }
    this.updateGizmoVisibility()
    this.render()
    this.playRestoreCamera = null
  }

  /** 在单条属性轨道上按时间线性插值（首尾之外取端点值） */
  private sampleProperty(
    keyframes: DirectorKeyframe[],
    time: number
  ): { x: number; y: number; z: number } | null {
    const first = keyframes[0]
    const last = keyframes[keyframes.length - 1]
    if (time <= first.time) return { ...first.value }
    if (time >= last.time) return { ...last.value }
    for (let i = 0; i < keyframes.length - 1; i++) {
      const a = keyframes[i]
      const b = keyframes[i + 1]
      if (time >= a.time && time <= b.time) {
        const span = b.time - a.time
        const k = span > 1e-6 ? (time - a.time) / span : 0
        const lerp = (x: number, y: number) => x + (y - x) * k
        return {
          x: lerp(a.value.x, b.value.x),
          y: lerp(a.value.y, b.value.y),
          z: lerp(a.value.z, b.value.z)
        }
      }
    }
    return { ...last.value }
  }

  /** 位置采样：沿已持久化曲线路径（PathData.points）用 CatmullRom 样条按弧长参数化插值，实现近匀速平滑移动 */
  private samplePathCurve(pd: PathData, time: number): { x: number; y: number; z: number } | null {
    const n = pd.points.length
    if (n === 0) return null
    const t0 = pd.base
    const t1 = pd.base + (n - 1) * pd.spacing
    if (time <= t0) {
      const p0 = pd.points[0]
      return { x: p0.x, y: p0.y, z: p0.z }
    }
    if (time >= t1 || n === 1) {
      const p1 = pd.points[n - 1]
      return { x: p1.x, y: p1.y, z: p1.z }
    }
    const u = Math.min(1, Math.max(0, (time - t0) / (t1 - t0)))
    const catmull = new THREE.CatmullRomCurve3(pd.points)
    const pt = catmull.getPointAt(u)
    return { x: pt.x, y: pt.y, z: pt.z }
  }

  /** 暂停/停止后恢复选中对象的变换 gizmo */
  private restoreGizmoAfterPlayback() {
    // 播放结束若仍选中相机，焦点标记恢复显示
    this.updateFocusHelperVisibility()
    if (!this.selectedId) return
    const obj = this.objects.get(this.selectedId)
    if (obj) this.transformControls?.attach(obj.group)
    this.updateGizmoVisibility()
  }

  // ==================== 移动轨迹绘制 ====================

  /** 开始可视化绘制某对象的移动轨迹：后续点击画布（地面）将依次放置路径点并自动生成 position 关键帧 */
  beginPathDraw(id: string): boolean {
    const obj = this.objects.get(id)
    if (!obj) return false
    // 若正在绘制其他对象，先结束
    if (this.pathDrawing) this.endPathDraw()
    // 轨迹需在导演视角的可视地面上绘制，机位视角下自动退回导演视角
    if (this.isCameraView()) this.exitCameraView()

    this.pathDrawing = true
    this.pathDrawObjectId = id
    this.pathPoints = []
    // 时间基准：起点取对象轨道起点（无轨道则从 0s 起），相邻路径点间隔 1s
    const track = this.tracks.get(id)
    this.pathBase = { start: track ? track.start : 0, spacing: 1 }
    // 开始绘制时退出任何节点编辑状态
    if (this.selectedPathNode) this.clearPathNodeSelection()
    if (this.pathVisGroup) {
      this.scene?.remove(this.pathVisGroup)
      this.disposePathGroup(this.pathVisGroup)
      this.pathVisGroup = null
    }
    // 绘制期间隐藏变换 gizmo，避免干扰描点
    if (this.transformHelper) this.transformHelper.visible = false
    if (this.transformControls) this.transformControls.enabled = false
    this.emitChange()
    return true
  }

  /** 是否正在绘制轨迹 */
  isPathDrawing(): boolean {
    return this.pathDrawing
  }

  /** 绘制状态（供 UI 显示提示与已绘点数） */
  getPathDrawState(): { drawing: boolean; objectId: string | null; objectName: string; count: number } {
    const obj = this.pathDrawObjectId ? this.objects.get(this.pathDrawObjectId) : null
    return {
      drawing: this.pathDrawing,
      objectId: this.pathDrawObjectId,
      objectName: obj?.name ?? '',
      count: this.pathPoints.length
    }
  }

  /** 把当前指针位置在地平面（y=0）处落一个路径点，并自动写入 position 关键帧 */
  private placePathPointAtPointer() {
    if (!this.pathDrawing || !this.pathDrawObjectId || !this.scene) return
    const cam = this.activeCamera || this.directorCamera
    if (!cam) return
    this.raycaster.setFromCamera(this.pointer, cam)
    const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
    const hit = new THREE.Vector3()
    if (!this.raycaster.ray.intersectPlane(ground, hit)) return
    this.pushPathPoint(hit)
  }

  /** 追加一个路径点：更新可视化并把该点写入 position 关键帧（时间随点数递增） */
  pushPathPoint(p: { x: number; y: number; z: number }): boolean {
    if (!this.pathDrawing || !this.pathDrawObjectId) return false
    const point = new THREE.Vector3(p.x, p.y, p.z)
    const time = this.pathBase.start + this.pathPoints.length * this.pathBase.spacing
    const obj = this.objects.get(this.pathDrawObjectId)
    if (!obj) return false
    this.writeKeyframe(obj, 'position', time, { x: point.x, y: point.y, z: point.z })
    this.pathPoints.push(point)
    this.rebuildPathVisual()
    this.emitChange()
    return true
  }

  /** 撤销最后一个路径点及其对应 position 关键帧 */
  undoPathPoint(): boolean {
    if (!this.pathDrawing || !this.pathDrawObjectId || this.pathPoints.length === 0) return false
    this.pathPoints.pop()
    const time = this.pathBase.start + this.pathPoints.length * this.pathBase.spacing
    this.removeKeyframe(this.pathDrawObjectId, 'position', time)
    this.rebuildPathVisual()
    this.emitChange()
    return true
  }

  /** 结束绘制：把轨迹持久化为可编辑 PathData（节点可随后选中、拖动调整空间位置），恢复变换 gizmo */
  endPathDraw(): boolean {
    if (!this.pathDrawing) return false
    const id = this.pathDrawObjectId
    if (id && this.pathPoints.length >= 2) {
      // 覆盖同一对象已存在的轨迹可视化
      const old = this.paths.get(id)
      if (old && old.group) {
        this.scene?.remove(old.group)
        this.disposePathGroup(old.group)
      }
      const shape = this.pathPendingShape
      const group = this.buildPathGroup(id, shape, this.pathPoints)
      this.scene?.add(group)
      this.paths.set(id, {
        shape,
        base: this.pathBase.start,
        spacing: this.pathBase.spacing,
        points: this.pathPoints.map(p => p.clone()),
        group
      })
    }
    this.pathDrawing = false
    this.pathDrawObjectId = null
    this.pathPoints = []
    if (this.selectedPathNode) this.clearPathNodeSelection()
    if (this.pathVisGroup) {
      this.scene?.remove(this.pathVisGroup)
      this.disposePathGroup(this.pathVisGroup)
      this.pathVisGroup = null
    }
    this.updateGizmoVisibility()
    this.emitChange()
    this.commitHistory()
    return true
  }

  /** 重建绘制中的可视化：路径点小球（末点高亮）+ 连接线（curve 形态显示平滑样条） */
  private rebuildPathVisual() {
    if (!this.scene) return
    if (this.pathVisGroup) {
      this.scene.remove(this.pathVisGroup)
      this.disposePathGroup(this.pathVisGroup)
      this.pathVisGroup = null
    }
    const group = new THREE.Group()
    if (this.pathPoints.length >= 2) {
      const positions =
        this.pathPendingShape === 'curve'
          ? new THREE.CatmullRomCurve3(this.pathPoints).getPoints(Math.max(24, this.pathPoints.length * 24))
          : this.pathPoints
      const geo = new THREE.BufferGeometry().setFromPoints(positions)
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: this.PATH_COLOR }))
      group.add(line)
    }
    this.pathPoints.forEach((p, i) => {
      const isLast = i === this.pathPoints.length - 1
      const mat = new THREE.MeshBasicMaterial({ color: isLast ? 0xffffff : this.PATH_COLOR })
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 12), mat)
      mesh.position.copy(p)
      group.add(mesh)
    })
    this.scene.add(group)
    this.pathVisGroup = group
    this.render()
  }

  /** 构建一条可编辑轨迹的可视化组：曲线/折线连线 + 控制节点手柄（节点带 userData.pathNode） */
  private buildPathGroup(objectId: string, shape: PathShape, points: THREE.Vector3[]): THREE.Group {
    const group = new THREE.Group()
    group.userData.pathObjectId = objectId
    this.populatePathGroup(group, objectId, shape, points)
    return group
  }

  /** 填充轨迹可视化组（清空旧子节点后重建连线与节点） */
  private populatePathGroup(
    group: THREE.Group,
    objectId: string,
    shape: PathShape,
    points: THREE.Vector3[]
  ) {
    // 清理旧子节点
    while (group.children.length) {
      const child = group.children.pop()!
      this.disposePathObject(child)
    }
    const core = new THREE.Group()
    if (points.length >= 2) {
      const positions =
        shape === 'curve'
          ? new THREE.CatmullRomCurve3(points).getPoints(Math.max(24, points.length * 24))
          : points
      const geo = new THREE.BufferGeometry().setFromPoints(positions)
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: this.PATH_COLOR, transparent: true, opacity: 0.6 }))
      core.add(line)
    }
    points.forEach((p, i) => {
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.13, 16, 12),
        new THREE.MeshBasicMaterial({ color: this.PATH_COLOR })
      )
      mesh.position.copy(p)
      mesh.userData.pathNode = { objectId, index: i }
      core.add(mesh)
    })
    group.add(core)
  }

  /** 释放轨迹可视化下级联对象（连线/小球）的几何与材质 */
  private disposePathObject(o: THREE.Object3D) {
    if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
      o.geometry?.dispose()
      ;(o.material as THREE.Material)?.dispose()
    }
  }

  /** 重建某条已持久化轨迹的可视化组（节点位置变化后调用） */
  private rebuildPath(pd: PathData) {
    if (!pd.group) return
    const objectId = (pd.group.userData.pathObjectId as string) || ''
    this.populatePathGroup(pd.group, objectId, pd.shape, pd.points)
    this.highlightPathNode(pd, this.selectedPathNode ? this.selectedPathNode.index : -1)
    this.render()
  }

  /** 高亮/复位某条轨迹的指定节点（index<0 则全部复位） */
  private highlightPathNode(pd: PathData, index: number) {
    pd.group.traverse(child => {
      const nd = child.userData?.pathNode
      if (!nd) return
      const mesh = child as THREE.Mesh
      if (nd.index === index) {
        mesh.scale.setScalar(1.7)
        ;(mesh.material as THREE.MeshBasicMaterial).color.setHex(0xffffff)
      } else {
        mesh.scale.setScalar(1)
        ;(mesh.material as THREE.MeshBasicMaterial).color.setHex(this.PATH_COLOR)
      }
    })
  }

  /** 射线拾取用户点中的轨迹控制节点（返回其对象id与下标），未点中返回 null */
  private pickPathNode(): { objectId: string; index: number } | null {
    if (!this.scene) return null
    const handles: THREE.Mesh[] = []
    this.paths.forEach(pd => {
      pd.group.traverse(child => {
        if (child instanceof THREE.Mesh && child.userData?.pathNode) handles.push(child)
      })
    })
    if (!handles.length) return null
    const hits = this.raycaster.intersectObjects(handles, false)
    if (!hits.length) return null
    const d = hits[0].object.userData.pathNode
    return d ? { objectId: d.objectId, index: d.index } : null
  }

  /** 选中某个轨迹节点：用代理对象挂到 TransformControls 以便在 3D 空间拖动调整位置 */
  selectPathNode(objectId: string, index: number): boolean {
    const pd = this.paths.get(objectId)
    if (!pd || index < 0 || index >= pd.points.length) return false
    // 先清除对象选中的 gizmo 绑定，改为绑定到节点代理
    this.transformControls?.detach()
    const proxy = new THREE.Object3D()
    proxy.position.copy(pd.points[index])
    this.scene?.add(proxy)
    proxy.updateMatrixWorld()
    if (this.transformControls) {
      this.transformControls.setMode('translate')
      this.transformControls.attach(proxy)
    }
    this.selectedPathNode = { objectId, index }
    this.pathNodeProxy = proxy
    this.highlightPathNode(pd, index)
    this.emitChange()
    return true
  }

  /** 拖拽结束后提交节点新位置：更新 PathData 控制点并重写对应的 position 关键帧 */
  private commitPathNodeDrag() {
    const sn = this.selectedPathNode
    const proxy = this.pathNodeProxy
    if (!sn || !proxy) return
    const pd = this.paths.get(sn.objectId)
    if (!pd || sn.index < 0 || sn.index >= pd.points.length) return
    const newPos = proxy.position.clone()
    pd.points[sn.index].copy(newPos)
    // 重写该控制点对应时刻的 position 关键帧（不触发 emitChange，由调用方统一触发）
    const time = pd.base + sn.index * pd.spacing
    const obj = this.objects.get(sn.objectId)
    if (obj) this.writeKeyframe(obj, 'position', time, { x: newPos.x, y: newPos.y, z: newPos.z })
    this.rebuildPath(pd)
    // 节点拖拽结束：提交历史（离散操作）
    this.commitHistory()
  }

  /** 退出节点编辑：释放代理、复位节点高亮、恢复对象 gizmo */
  private clearPathNodeSelection() {
    if (this.pathNodeProxy) {
      if (this.pathNodeProxy.parent) this.scene?.remove(this.pathNodeProxy)
      this.pathNodeProxy = null
    }
    this.selectedPathNode = null
    this.paths.forEach(pd => this.highlightPathNode(pd, -1))
    // 恢复原先选中对象的 gizmo
    if (this.selectedId) {
      const obj = this.objects.get(this.selectedId)
      if (obj && this.transformControls) this.transformControls.attach(obj.group)
    }
    this.updateGizmoVisibility()
  }

  /** 是否正在编辑轨迹节点 */
  isPathNodeEditing(): boolean {
    return this.selectedPathNode !== null
  }

  /** 当前编辑中的轨迹节点（对象id, 下标）或 null */
  getPathNodeEditing(): { objectId: string; index: number } | null {
    return this.selectedPathNode ? { ...this.selectedPathNode } : null
  }

  /** 取消正在编辑的轨迹节点（供 UI 的取消按钮 / ESC 调用） */
  cancelPathNodeEdit(): boolean {
    if (!this.selectedPathNode) return false
    this.clearPathNodeSelection()
    this.emitChange()
    return true
  }

  /** 设置「画轨迹」工具的目标形态（折线 / 曲线） */
  setPathShape(shape: PathShape) {
    this.pathPendingShape = shape
  }

  /** 读取「画轨迹」工具当前形态 */
  getPathShape(): PathShape {
    return this.pathPendingShape
  }

  /** 释放轨迹可视化 group 下的几何与材质 */
  private disposePathGroup(group: THREE.Group) {
    group.traverse(child => {
      if (child instanceof THREE.Mesh) {
        child.geometry?.dispose()
        ;(child.material as THREE.Material)?.dispose()
      } else if (child instanceof THREE.Line) {
        child.geometry?.dispose()
        ;(child.material as THREE.Material)?.dispose()
      }
    })
  }

  getEnvironment(): DirectorEnvironment {
    return { ...this.environment }
  }

  setEnvironment(partial: Partial<DirectorEnvironment>) {
    Object.assign(this.environment, partial)
    if (this.scene) {
      this.scene.background = new THREE.Color(this.environment.backgroundColor)
      if (this.scene.fog) {
        this.scene.fog.color.set(this.environment.backgroundColor)
      }
    }
    if (this.gridHelper) this.gridHelper.visible = this.environment.showGrid
    if (this.mainLight) {
      this.mainLight.intensity = this.environment.mainLightIntensity
      this.updateLightPosition(this.mainLight)
    }
    this.render()
    this.emitChange()
    this.commitHistory('environment')
  }

  takeScreenshot(): string {
    if (!this.renderer) return ''
    this.render()
    return this.renderer.domElement.toDataURL('image/png')
  }

  /** 返回渲染器画布（视频录制 captureStream 等用） */
  getCanvas(): HTMLCanvasElement | null {
    return this.renderer ? this.renderer.domElement : null
  }

  /**
   * 统一调整所有相机视锥「边线」的透明度（导出视频时调淡、结束后恢复）。
   * - 只影响 Line/LineSegments 边线，不改半透明面，避免录制画面中视锥线过重。
   * - 传 undefined 时恢复为该视锥当前的基准边线透明度（0.28）。
   */
  setFrustumLineOpacity(opacity?: number): void {
    const target = opacity === undefined ? 0.28 : opacity
    this.objects.forEach(obj => {
      if (obj.type !== 'camera' || !obj.frustum) return
      obj.frustum.traverse(child => {
        if (child instanceof THREE.Line || child instanceof THREE.LineSegments) {
          const mat = child.material as THREE.LineBasicMaterial | undefined
          if (mat) {
            mat.transparent = true
            mat.opacity = target
          }
        }
      })
    })
  }

  /**
   * 把指定时间点的一帧离线渲染并复制到目标 2D 画布（导出 GIF/视频帧用）。
   * - applyCameraCutsForTime 依赖 isPlayingState，这里临时开启以支持「镜头切入」。
   * - resetCamera=true 时先复位到导演视角、re-enable 轨道控制并 detach gizmo（用于导出首帧）。
   */
  renderFrameToCanvas(
    out: HTMLCanvasElement,
    time: number,
    width: number,
    height: number,
    resetCamera = false
  ): boolean {
    if (!this.renderer || !this.scene) return false
    if (resetCamera) {
      this.activeCamera = this.directorCamera
      this.transformControls?.detach()
      if (this.orbitControls) {
        this.orbitControls.object = this.directorCamera as THREE.PerspectiveCamera
        this.orbitControls.enabled = true
      }
      if (this.focusEditMode) this.setFocusEditMode(false)
    }
    const prevPlaying = this.isPlayingState
    this.isPlayingState = true
    this.playTime = THREE.MathUtils.clamp(time, 0, this.getAnimationDuration())
    this.applyAnimation(this.playTime)
    // 模型角色行走姿态按导出帧时间确定推进（与实时编辑态解耦，保证 GIF 每帧可复现）
    this.tickActorModels(this.playTime)
    this.isPlayingState = prevPlaying
    this.render()
    const ctx = out.getContext('2d')
    if (!ctx) return false
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(this.renderer.domElement, 0, 0, width, height)
    return true
  }

  /** 切换到选中相机的视角预览 */
  setCameraView(id: string) {
    const obj = this.objects.get(id)
    if (!obj || obj.type !== 'camera' || !obj.camera) {
      console.warn(`[DirectorScene] setCameraView 忽略：id=${id} 未找到有效相机`, { obj })
      return
    }
    // 进入机位视角前退出焦点编辑模式，且机位视角下焦点标记必须隐藏
    if (this.focusEditMode) this.setFocusEditMode(false)
    // 同步画布比例，避免机位画面拉伸变形
    if (this.renderer) {
      const w = this.renderer.domElement.clientWidth
      const h = this.renderer.domElement.clientHeight
      if (w > 0 && h > 0) {
        obj.camera.aspect = w / h
        obj.camera.updateProjectionMatrix()
      }
    }
    // 重置相机视点位置（防止历史操作将局部坐标改乱）
    obj.camera.position.set(0, 0, -0.65)
    this.activeCamera = obj.camera

    // 机位视角下隐藏相机自身模型（机身/镜头/取景器/手柄/视锥/标签），
    // 避免视点嵌在自身几何内部导致画面被 own 模型填满（播放时看似"不动"）
    this.hideActiveCameraModel(obj.group)
    // 机位视角下禁用轨道控制：
    // 1) 相机是 group 子节点，OrbitControls 直接操作其局部坐标会与 target 世界坐标错乱
    // 2) 相机模型自身朝 -Z 对准场景，无需 OrbitControls 调整朝向
    if (this.orbitControls) {
      this.orbitControls.object = this.directorCamera as THREE.PerspectiveCamera
      this.orbitControls.enabled = false
    }
    // 机位视角下隐藏控制器箭头（gizmo），避免残留在机位画面里
    this.updateGizmoVisibility()
    // 机位视角下隐藏焦点标记
    this.updateFocusHelperVisibility()
    this.render()
    this.emitChange()
    const wp = obj.group.position
    console.log(
      `[DirectorScene] setCameraView: id=${id} name=${obj.name} ` +
        `worldPos=(${wp.x.toFixed(2)}, ${wp.y.toFixed(2)}, ${wp.z.toFixed(2)}) ` +
        `viewpoint.local=(${obj.camera.position.x.toFixed(2)}, ${obj.camera.position.y.toFixed(2)}, ${obj.camera.position.z.toFixed(2)}) ` +
        `lookDirection=-Z(指向场景中心) aspect=${obj.camera.aspect.toFixed(3)} fov=${obj.camera.fov}`
    )
  }

  /** 退出相机视角，恢复导演视角 */
  exitCameraView() {
    if (!this.directorCamera || !this.orbitControls) {
      console.warn('[DirectorScene] exitCameraView 忽略：导演相机或轨道控制器未初始化')
      return
    }
    this.activeCamera = this.directorCamera
    this.orbitControls.object = this.directorCamera
    this.orbitControls.enabled = true
    this.orbitControls.target.set(0, 1, 0)
    this.orbitControls.update()
    // 恢复机位视角下隐藏的相机自身模型
    this.showActiveCameraModel()
    // 退出机位视角后恢复控制器箭头显示
    this.updateGizmoVisibility()
    // 退出机位视角后若仍选中相机，焦点标记恢复显示
    this.updateFocusHelperVisibility()
    this.emitChange()
    console.log(
      `[DirectorScene] exitCameraView: 已恢复导演视角 ` +
        `pos=(${this.directorCamera.position.x.toFixed(2)}, ${this.directorCamera.position.y.toFixed(2)}, ${this.directorCamera.position.z.toFixed(2)}) ` +
        `target=(0, 1, 0)`
    )
  }

  isCameraView(): boolean {
    return this.activeCamera !== this.directorCamera
  }

  // ==================== 相机焦点目标视口 helper ====================

  /** 构建焦点目标标记（环形 + 十字线，accent 绿，约 0.5 世界单位），初始隐藏 */
  private buildFocusHelper() {
    if (!this.scene || this.focusHelper) return
    const group = new THREE.Group()
    group.visible = false
    group.userData.focusHelper = true
    const accent = this.accentHex
    // 环形
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.24, 40),
      new THREE.MeshBasicMaterial({
        color: accent,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
        depthTest: false
      })
    )
    ring.userData.focusHelper = true
    group.add(ring)
    // 十字线（环形内留空，四段短线向外延伸）
    const cross = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-0.36, 0, 0), new THREE.Vector3(-0.12, 0, 0),
        new THREE.Vector3(0.12, 0, 0), new THREE.Vector3(0.36, 0, 0),
        new THREE.Vector3(0, -0.36, 0), new THREE.Vector3(0, -0.12, 0),
        new THREE.Vector3(0, 0.12, 0), new THREE.Vector3(0, 0.36, 0)
      ]),
      new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.95, depthTest: false })
    )
    cross.userData.focusHelper = true
    group.add(cross)
    // 透明命中球（仅扩大点击热区，不渲染；raycast 不检查 material.visible）
    const hit = new THREE.Mesh(
      new THREE.SphereGeometry(0.45, 12, 10),
      new THREE.MeshBasicMaterial({ visible: false })
    )
    hit.userData.focusHelper = true
    group.add(hit)
    group.renderOrder = 999
    this.scene.add(group)
    this.focusHelper = group
  }

  /** 焦点标记可见性：仅当选中相机且处于导演视角且未在播放时显示 */
  private updateFocusHelperVisibility() {
    if (!this.focusHelper) return
    const obj = this.selectedId ? this.objects.get(this.selectedId) : null
    this.focusHelper.visible = !!obj && obj.type === 'camera' && !this.isCameraView() && !this.isPlayingState
  }

  /**
   * 进入/退出焦点编辑模式：
   * - 进入：gizmo 从相机 group 换 attach 到不可见的 focusProxy（位置=焦点目标），仅允许平移
   * - 退出：若仍是同一台相机选中则把 gizmo 交还相机 group（并恢复此前的变换模式）
   */
  setFocusEditMode(on: boolean) {
    if (on) {
      if (this.focusEditMode) return
      const obj = this.selectedId ? this.objects.get(this.selectedId) : null
      if (!obj || obj.type !== 'camera' || !obj.focusTarget || !this.transformControls || !this.scene) return
      if (!this.focusProxy) this.focusProxy = new THREE.Object3D()
      this.focusProxy.visible = false
      this.focusProxy.position.copy(obj.focusTarget)
      if (!this.focusProxy.parent) this.scene.add(this.focusProxy)
      this.focusProxy.updateMatrixWorld()
      this.transformControls.setMode('translate')
      this.transformControls.attach(this.focusProxy)
      this.focusEditMode = true
      this.updateFocusHelperVisibility()
    } else {
      if (!this.focusEditMode) {
        // 未在编辑态：按可见性规则刷新（机位视角/播放时自然隐藏，选中相机则显示）
        this.updateFocusHelperVisibility()
        return
      }
      this.focusEditMode = false
      if (this.focusProxy?.parent) this.scene?.remove(this.focusProxy)
      // 退出后相机仍在选中态，按规则恢复标记显示而非硬隐藏
      this.updateFocusHelperVisibility()
      if (this.selectedId) {
        const so = this.objects.get(this.selectedId)
        if (so) this.transformControls?.attach(so.group)
      }
      // 恢复焦点编辑前的变换模式
      this.transformControls?.setMode(this.transformModeState)
    }
    this.updateGizmoVisibility()
    this.emitChange()
  }

  /** 是否处于焦点编辑模式 */
  isFocusEditMode(): boolean {
    return this.focusEditMode
  }

  // ==================== 多相机镜头切换 API ====================

  /** 新增一条镜头切换指令：从 at 时刻起画面切到 objectId 相机机位（按时间升序生效） */
  addCameraCut(objectId: string, at: number): boolean {
    const obj = this.objects.get(objectId)
    if (!obj || obj.type !== 'camera') return false
    const time = Math.max(0, at)
    // 同一相机在完全相同（±0.05s）时间点的指令去重
    const exist = this.cameraCuts.find(c => c.cameraId === objectId && Math.abs(c.at - time) < 0.05)
    if (exist) return false
    this.cameraCuts.push({ cameraId: objectId, at: time })
    this.cameraCuts.sort((a, b) => a.at - b.at)
    this.emitChange()
    this.commitHistory()
    return true
  }

  /** 移除下标为 index 的镜头切换指令 */
  removeCameraCut(index: number): boolean {
    if (index < 0 || index >= this.cameraCuts.length) return false
    this.cameraCuts.splice(index, 1)
    this.emitChange()
    this.commitHistory()
    return true
  }

  /** 清空所有镜头切换指令 */
  clearCameraCuts() {
    if (!this.cameraCuts.length) return
    this.cameraCuts = []
    this.emitChange()
    this.commitHistory()
  }

  /** 读取镜头切换序列（含相机名，供 UI 展示） */
  getCameraCuts(): { cameraId: string; at: number; name: string }[] {
    return this.cameraCuts.map(cut => {
      const obj = this.objects.get(cut.cameraId)
      return { cameraId: cut.cameraId, at: cut.at, name: obj?.name ?? '' }
    })
  }

  /** 是否配置了至少一条镜头切换 */
  hasCameraCuts(): boolean {
    return this.cameraCuts.length > 0
  }

  /** 某相机当前的切入时间点列表（升序），供时间轴「切入」轨道渲染 */
  cameraCutsOf(objectId: string): number[] {
    return this.cameraCuts.filter(c => c.cameraId === objectId).map(c => c.at)
  }

  /** 该相机在 time（±0.05s）处是否存在切入 */
  cameraCutAt(objectId: string, time: number): boolean {
    return this.cameraCuts.some(c => c.cameraId === objectId && Math.abs(c.at - time) < 0.05)
  }

  /** 轨道式切入开关：on=true 在 time 加切入，否则移除该相机 time（±0.05s）处的切入。返回是否发生变化 */
  setCameraCutAt(objectId: string, time: number, on: boolean): boolean {
    const obj = this.objects.get(objectId)
    if (!obj || obj.type !== 'camera') return false
    if (on) return this.addCameraCut(objectId, time)
    const t = Math.max(0, time)
    const idx = this.cameraCuts.findIndex(c => c.cameraId === objectId && Math.abs(c.at - t) < 0.05)
    if (idx < 0) return false
    this.cameraCuts.splice(idx, 1)
    this.emitChange()
    this.commitHistory()
    return true
  }

  /** 拖动切入 marker：把该相机 from（±0.05s）处的切入改到 to（去重同相机同时间）。返回是否成功 */
  moveCameraCut(objectId: string, from: number, to: number): boolean {
    const obj = this.objects.get(objectId)
    if (!obj || obj.type !== 'camera') return false
    const dest = Math.max(0, to)
    if (Math.abs(dest - from) < 0.05) return false
    const idx = this.cameraCuts.findIndex(c => c.cameraId === objectId && Math.abs(c.at - from) < 0.05)
    if (idx < 0) return false
    // 落点已有同相机切入则合并（移除原 marker），否则移动到新时间
    const dupIdx = this.cameraCuts.findIndex(c => c.cameraId === objectId && Math.abs(c.at - dest) < 0.05)
    if (dupIdx >= 0 && dupIdx !== idx) {
      this.cameraCuts.splice(idx, 1)
    } else {
      this.cameraCuts[idx].at = dest
      this.cameraCuts.sort((a, b) => a.at - b.at)
    }
    this.emitChange()
    this.commitHistory('cut-move')
    return true
  }

  /** 机位视角下隐藏 TransformControls 的箭头 helper，普通视角恢复显示 */
  private updateGizmoVisibility() {
    // 必须同时满足「非机位视角」与「控制器确实挂着一个对象」：
    // TransformControls.detach() 会把 helper 根节点置为不可见，若此处无条件再置 true，
    // 就会出现「对象已删除、控制器残留在原地」的问题
    const visible = !this.isCameraView() && !!this.transformControls?.object
    if (this.transformHelper) {
      this.transformHelper.visible = visible
    }
    // 隐藏的同时禁用指针响应，避免不可见仍可误拖
    if (this.transformControls) {
      this.transformControls.enabled = visible
    }
  }

  /** 机位视角：隐藏相机自身模型（机身/镜头/取景器/手柄/视锥/标签），
   *  让视点"看穿"机身望向场景，否则画面会被随自身刚性移动的几何填满 */
  private hideActiveCameraModel(group: THREE.Group) {
    if (group.visible === false) return
    group.visible = false
    this.hiddenCameraModelGroups.add(group)
    // 相机作为 group 子节点，group.visible=false 不影响其世界矩阵（renderer 仍用 activeCamera 渲染）
    this.render()
  }

  /** 退出机位视角：恢复相机自身模型显示 */
  private showActiveCameraModel() {
    this.hiddenCameraModelGroups.forEach((g) => {
      g.visible = true
    })
    this.hiddenCameraModelGroups.clear()
  }

  private toDirectorActor(obj: SceneObject): DirectorActor {
    // 颜色取躯干材质（第一个 colorPart）；预置模型角色固定白色
    const mat = obj.colorParts?.[0]?.material as THREE.MeshStandardMaterial | undefined
    return {
      id: obj.id,
      type: 'actor',
      name: obj.name,
      visible: obj.group.visible,
      color: mat ? `#${mat.color.getHexString()}` : '#ffffff',
      isModel: obj.isModel ?? false,
      modelKind: obj.modelKind
    }
  }

  private toDirectorCamera(obj: SceneObject): DirectorCamera {
    return {
      id: obj.id,
      type: 'camera',
      name: obj.name,
      visible: obj.group.visible,
      fov: obj.camera?.fov || 50,
      near: obj.camera?.near || 0.1,
      far: obj.camera?.far || 100
    }
  }

  private toDirectorGeometry(obj: SceneObject): DirectorGeometry {
    const mat = obj.colorParts?.[0]?.material as THREE.MeshStandardMaterial | undefined
    return {
      id: obj.id,
      type: 'geometry',
      name: obj.name,
      visible: obj.group.visible,
      kind: (obj.geometryKind ?? 'box') as DirectorGeometryKind,
      color: mat ? `#${mat.color.getHexString()}` : '#ffffff'
    }
  }

  private toDirectorObject(obj: SceneObject): DirectorObject {
    if (obj.type === 'actor') return this.toDirectorActor(obj)
    if (obj.type === 'camera') return this.toDirectorCamera(obj)
    return this.toDirectorGeometry(obj)
  }
}
