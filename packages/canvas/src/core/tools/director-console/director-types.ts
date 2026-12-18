/**
 * 3D 导演台类型定义
 */

/** 场景对象类型 */
export type DirectorObjectType = 'actor' | 'camera' | 'geometry'

/** 几何体种类 */
export type DirectorGeometryKind =
  | 'box'
  | 'sphere'
  | 'cylinder'
  | 'cone'
  | 'torus'
  | 'plane'

/** 导演台场景对象 */
export interface DirectorObject {
  id: string
  type: DirectorObjectType
  name: string
  /** 是否可见 */
  visible: boolean
}

/** 角色对象 */
export interface DirectorActor extends DirectorObject {
  type: 'actor'
  /** 角色颜色（hex） */
  color: string
  /** 是否为预置模型角色（真实 FBX 白膜），为 true 时不支持主色换色 */
  isModel?: boolean
  /** 预置模型种类（男/女），仅模型角色有效 */
  modelKind?: 'male' | 'female'
}

/** 相机对象 */
export interface DirectorCamera extends DirectorObject {
  type: 'camera'
  /** 视野角度 */
  fov: number
  /** 近裁剪面 */
  near: number
  /** 远裁剪面 */
  far: number
}

/** 几何体对象（基础场景几何体） */
export interface DirectorGeometry extends DirectorObject {
  type: 'geometry'
  /** 几何体种类 */
  kind: DirectorGeometryKind
  /** 几何体颜色（hex） */
  color: string
}

/** 场景环境配置 */
export interface DirectorEnvironment {
  /** 背景色（hex） */
  backgroundColor: string
  /** 是否显示网格 */
  showGrid: boolean
  /** 主光强度 */
  mainLightIntensity: number
  /** 主光水平角度（度） */
  mainLightAzimuth: number
  /** 主光垂直角度（度） */
  mainLightPolar: number
}

/** 变换模式 */
export type DirectorTransformMode = 'translate' | 'rotate' | 'scale'

/** 可动画的属性（子轨道） */
export type DirectorAnimProperty = 'position' | 'view' | 'focus'

/** 属性关键帧：某属性在特定时刻的三分量取值 */
export interface DirectorKeyframe {
  /** 时间（秒） */
  time: number
  value: { x: number; y: number; z: number }
}

/** 单条属性子轨道 */
export interface DirectorAnimLane {
  property: DirectorAnimProperty
  /** 轨道显示名（位置/视角/焦点） */
  label: string
  keyframes: DirectorKeyframe[]
}

/** 对象动画轨道（含对象存在时长 + 若干属性子轨道） */
export interface DirectorAnimationTrack {
  objectId: string
  objectName: string
  /** 对象轨道存在区间的起始时间（秒） */
  start: number
  /** 对象轨道存在区间的结束时间（秒） */
  end: number
  /** 该对象类型拥有的可动画属性 */
  properties: DirectorAnimProperty[]
  lanes: DirectorAnimLane[]
}

/** 导出结果 */
export type DirectorCompleteResult =
  | {
      kind: 'image'
      dataUrl: string
    }
  | {
      kind: 'gif' | 'video'
      /** 导出的媒体文件（GIF 图片 / 视频），由外部接管上传与落位 */
      file: File
    }
