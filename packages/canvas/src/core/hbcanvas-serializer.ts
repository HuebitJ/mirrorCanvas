/**
 * 画布序列化 / 存储 / 加载
 * 职责：
 *  - 在 CanvasState 与可持久化 JSON 之间互转
 *  - localStorage 增删改查（离线草稿）
 *  - 服务端项目存取（通过 CanvasModelApi / request）
 *  - 在 CanvasState 与外部 Project/Scene/Branch 模型之间互转
 *
 * 该模块不依赖 Leafer，纯数据操作，便于在 Web Worker / 测试环境复用。
 */
import { CANVAS_SCHEMA_VERSION } from './hbcanvas-types'
import type { CanvasState, CanvasNodeData, CanvasEdgeData, CanvasViewport } from './hbcanvas-types'
import type { Project, Scene, Branch } from '../types/business'
import { CanvasModelApi, type SaveProjectPayload } from './hbcanvas-model-api'

export interface SerializedCanvas {
  version: number
  state: CanvasState
  viewport: CanvasViewport
  savedAt: number
}

const LOCAL_PREFIX = 'mc-canvas-'

export class CanvasSerializer {
  constructor(private modelApi: CanvasModelApi) {}

  // -------------------- JSON 序列化 --------------------

  /** 序列化为 JSON 字符串 */
  serialize(state: CanvasState, viewport: CanvasViewport): string {
    const payload: SerializedCanvas = {
      version: CANVAS_SCHEMA_VERSION,
      state,
      viewport,
      savedAt: Date.now()
    }
    return JSON.stringify(payload)
  }

  /** 反序列化 JSON 字符串 */
  deserialize(json: string): SerializedCanvas | null {
    try {
      const data = JSON.parse(json) as SerializedCanvas
      if (!data || !data.state) return null
      return this.migrate(data)
    } catch (err) {
      console.error('[CanvasSerializer] 反序列化失败：', err)
      return null
    }
  }

  /** 版本迁移（预留，未来 schema 升级时在此分支处理） */
  private migrate(data: SerializedCanvas): SerializedCanvas {
    // if (data.version < 2) { ... }
    return data
  }

  // -------------------- localStorage --------------------

  /** 保存到 localStorage */
  saveLocal(key: string, state: CanvasState, viewport: CanvasViewport): boolean {
    try {
      localStorage.setItem(LOCAL_PREFIX + key, this.serialize(state, viewport))
      return true
    } catch (err) {
      console.error('[CanvasSerializer] localStorage 写入失败：', err)
      return false
    }
  }

  /** 从 localStorage 读取 */
  loadLocal(key: string): SerializedCanvas | null {
    const raw = localStorage.getItem(LOCAL_PREFIX + key)
    if (!raw) return null
    return this.deserialize(raw)
  }

  /** 删除本地草稿 */
  removeLocal(key: string): void {
    localStorage.removeItem(LOCAL_PREFIX + key)
  }

  /** 列出所有本地草稿 key */
  listLocalKeys(): string[] {
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith(LOCAL_PREFIX)) {
        keys.push(k.slice(LOCAL_PREFIX.length))
      }
    }
    return keys
  }

  // -------------------- 服务端 --------------------

  /** 保存到服务端 */
  async saveServer(
    projectId: string,
    name: string,
    state: CanvasState,
    description?: string
  ): Promise<{ id: string }> {
    const payload: SaveProjectPayload = { id: projectId, name, description, state }
    return this.modelApi.saveProject(payload)
  }

  /** 从服务端加载 */
  async loadServer(projectId: string): Promise<SaveProjectPayload | null> {
    return this.modelApi.loadProject(projectId)
  }

  // -------------------- 与 Project 模型互转 --------------------

  /** CanvasState -> Project（用于导出/兼容旧 store 结构） */
  toProject(id: string, name: string, state: CanvasState, now = Date.now()): Project {
    return {
      id,
      name,
      scenes: state.nodes.map(n => this.nodeToScene(n)),
      branches: state.edges.map(e => this.edgeToBranch(e)),
      createdAt: now,
      updatedAt: now
    }
  }

  /** Project -> CanvasState */
  fromProject(project: Project): CanvasState {
    return {
      nodes: project.scenes.map(s => this.sceneToNode(s)),
      edges: project.branches.map(b => this.branchToEdge(b))
    }
  }

  /** Scene -> CanvasNodeData（映射为 group 节点） */
  sceneToNode(scene: Scene): CanvasNodeData {
    return {
      id: scene.id,
      kind: 'group',
      name: scene.name,
      x: scene.x,
      y: scene.y,
      width: scene.width,
      height: scene.height,
      description: scene.description,
      mediaUrl: scene.mediaUrl,
      cover: scene.cover,
      createdAt: scene.createdAt,
      updatedAt: scene.updatedAt
    }
  }

  /** CanvasNodeData -> Scene */
  nodeToScene(node: CanvasNodeData): Scene {
    return {
      id: node.id,
      name: node.name,
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
      description: node.description,
      mediaUrl: node.mediaUrl,
      cover: node.cover,
      createdAt: node.createdAt,
      updatedAt: node.updatedAt
    }
  }

  /** Branch -> CanvasEdgeData */
  branchToEdge(branch: Branch): CanvasEdgeData {
    return {
      id: branch.id,
      kind: 'branch',
      fromId: branch.fromId,
      toId: branch.toId,
      label: branch.label,
      condition: branch.condition
    }
  }

  /** CanvasEdgeData -> Branch */
  edgeToBranch(edge: CanvasEdgeData): Branch {
    return {
      id: edge.id,
      fromId: edge.fromId,
      toId: edge.toId,
      label: edge.label,
      condition: edge.condition
    }
  }
}
