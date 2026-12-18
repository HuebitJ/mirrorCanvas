/**
 * 扩展节点配置 —— 控制扩展节点（start 开始节点 / skill Skill 节点）是否启用使用。
 *
 * 机制：
 *  - 出厂默认在 DEFAULT_EXTENSIONS 中声明，运行期通过 setExtensionEnabled /
 *    setExtensionConfig 动态开启/关闭（切换项目前可 resetExtensionConfigs 恢复出厂）。
 *  - 关闭后该扩展节点仍保留类型与构建定义（已有节点不受影响），
 *    但工具栏不再展示添加入口，宿主也可据此隐藏相关 UI。
 *
 * 与模型配置（hbcanvas-model-config）的关系：
 *  - 每个扩展节点仍有对应类型的模型配置（skill 参数只能选 Skill；start 为流程标记无实际模型）。
 */
import type { NodeKind } from './hbcanvas-types'

/** 单个扩展节点配置 */
export interface ExtensionNodeConfig {
  /** 是否启用（启用后在工具栏展示添加入口、宿主可添加该类型节点） */
  enabled: boolean
  /** 展示名称（缺省取节点定义 name） */
  name?: string
  /** Element Plus 图标名（缺省取节点定义 icon） */
  icon?: string
  /** 扩展节点说明 */
  description?: string
}

/** 节点类型 → 扩展配置 */
export type ExtensionNodeMap = Partial<Record<NodeKind, ExtensionNodeConfig>>

/** 出厂默认扩展节点 */
const DEFAULT_EXTENSIONS: ExtensionNodeMap = {
  start: {
    enabled: true,
    name: '开始',
    icon: 'CaretRight',
    description: '流程起始节点，一个画布只能有一个'
  },
  skill: {
    enabled: true,
    name: 'Skill',
    icon: 'MagicStick',
    description: 'Skill 节点，输入输出受文件约束'
  },
  storyboard: {
    enabled: true,
    name: '超级故事板',
    icon: 'Film',
    description: '大型复合节点：大纲 / 剧本 / 资产 / 分镜 / 合成'
  },
  videoedit: {
    enabled: true,
    name: '视频编辑',
    icon: 'VideoPlay',
    description: '视频播放时间轴节点，支持在画面上绘制区域检测框'
  },
  character: {
    enabled: true,
    name: '角色',
    icon: 'Avatar',
    description: '角色资产节点：左侧封面 + 多个变体视图（不同年龄 / 服装等）'
  },
  scene: {
    enabled: true,
    name: '场景',
    icon: 'Place',
    description: '场景资产节点：左侧封面 + 多个视角图像'
  },
  prop: {
    enabled: true,
    name: '道具',
    icon: 'Box',
    description: '道具资产节点：左侧封面 + 多个状态图像'
  },
  model3d: {
    // 默认不开放：需要在宿主侧调用 setExtensionEnabled('model3d', true) 后才在工具栏展示入口
    enabled: false,
    name: '3D 模型',
    icon: 'Coordinate',
    description: '3D 模型节点：卡片显示静态封面，悬停后在卡片内拖动旋转查看模型'
  }
}

/** 当前生效的扩展节点配置容器（宿主可运行期修改） */
let extensionMap: ExtensionNodeMap = JSON.parse(JSON.stringify(DEFAULT_EXTENSIONS))

/** 是否为扩展节点类型（出厂声明过即为扩展类型） */
export function isExtensionKind(kind: NodeKind): boolean {
  return !!DEFAULT_EXTENSIONS[kind]
}

/** 某扩展节点是否启用（非扩展类型返回 false） */
export function isExtensionEnabled(kind: NodeKind): boolean {
  return extensionMap[kind]?.enabled ?? false
}

/** 获取扩展节点配置（不存在返回 undefined） */
export function getExtensionConfig(kind: NodeKind): ExtensionNodeConfig | undefined {
  return extensionMap[kind]
}

/** 设置扩展节点配置（合并覆盖） */
export function setExtensionConfig(kind: NodeKind, config: Partial<ExtensionNodeConfig>): void {
  if (!extensionMap[kind]) return
  extensionMap[kind] = { ...extensionMap[kind], ...config }
}

/** 开关某扩展节点 */
export function setExtensionEnabled(kind: NodeKind, enabled: boolean): void {
  if (!extensionMap[kind]) return
  extensionMap[kind].enabled = enabled
}

/** 已启用的扩展节点类型列表（工具栏据此渲染添加入口） */
export function listEnabledExtensions(): NodeKind[] {
  return (Object.keys(extensionMap) as NodeKind[]).filter(k => extensionMap[k]?.enabled)
}

/** 恢复出厂默认扩展节点配置（切换项目前调用） */
export function resetExtensionConfigs(): void {
  extensionMap = JSON.parse(JSON.stringify(DEFAULT_EXTENSIONS))
}
