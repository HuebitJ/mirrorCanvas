/**
 * 画布撤销/重做
 * 采用"全量快照 + 指针"策略：每次提交一个 CanvasSnapshot，undo/redo 在快照栈中移动指针。
 *
 * 优点：实现简单、绝对正确、与具体操作类型解耦。
 * 取舍：内存占用随操作数线性增长，通过 maxSize 上限 + 旧快照裁剪控制。
 *
 * 上层（CanvasManager）负责：
 *  - 在每次"可撤销"操作完成后调用 push(snapshot)
 *  - undo/redo 后取回快照，并据其 rebuildAll 画布
 */
import type { CanvasSnapshot, CanvasState, CanvasViewport } from './hbcanvas-types'

export interface CanvasHistoryOptions {
  /** 最大快照数量 */
  maxSize?: number
  /** 是否合并相邻相同类型的快照（默认不合并） */
  mergeWindow?: number
}

const DEFAULT_MAX_SIZE = 60

export class CanvasHistory {
  private stack: CanvasSnapshot[] = []
  /** 当前指针指向"已应用"的快照索引，-1 表示尚无快照 */
  private pointer = -1
  private maxSize: number
  private mergeWindow: number

  constructor(options: CanvasHistoryOptions = {}) {
    this.maxSize = options.maxSize ?? DEFAULT_MAX_SIZE
    this.mergeWindow = options.mergeWindow ?? 0
  }

  /** 当前是否可撤销 */
  get canUndo(): boolean {
    return this.pointer > 0
  }

  /** 当前是否可重做 */
  get canRedo(): boolean {
    return this.pointer >= 0 && this.pointer < this.stack.length - 1
  }

  /** 已记录的快照总数 */
  get size(): number {
    return this.stack.length
  }

  /** 当前指针位置（-1 表示无） */
  get currentPointer(): number {
    return this.pointer
  }

  /**
   * 提交一个快照
   * @param state 当前画布数据状态（会被深拷贝存储）
   * @param viewport 当前视口
   * @param label 操作标签（便于调试/展示）
   */
  push(state: CanvasState, viewport: CanvasViewport, label = 'change'): void {
    // 尝试与上一条合并（在合并窗口内且标签相同）
    if (this.mergeWindow > 0 && this.canMergeWithTop(label)) {
      this.replaceTop(state, viewport, label)
      return
    }

    // 丢弃指针之后的所有快照（新分支）
    this.stack = this.stack.slice(0, this.pointer + 1)

    const snapshot: CanvasSnapshot = {
      version: 1,
      label,
      timestamp: Date.now(),
      state: this.clone(state),
      viewport: { ...viewport }
    }
    this.stack.push(snapshot)

    // 超出上限裁剪最早快照
    if (this.stack.length > this.maxSize) {
      this.stack.shift()
    } else {
      this.pointer++
    }
  }

  /** 撤销：返回上一个快照（不修改栈，仅移动指针） */
  undo(): CanvasSnapshot | null {
    if (!this.canUndo) return null
    this.pointer--
    return this.stack[this.pointer] ?? null
  }

  /** 重做：返回下一个快照 */
  redo(): CanvasSnapshot | null {
    if (!this.canRedo) return null
    this.pointer++
    return this.stack[this.pointer] ?? null
  }

  /** 获取当前快照 */
  current(): CanvasSnapshot | null {
    return this.pointer >= 0 ? this.stack[this.pointer] : null
  }

  /** 重置历史（清空所有快照） */
  clear(): void {
    this.stack = []
    this.pointer = -1
  }

  /** 初始化首个快照（加载项目后调用，作为撤销底线） */
  init(state: CanvasState, viewport: CanvasViewport, label = 'init'): void {
    this.clear()
    this.push(state, viewport, label)
  }

  // -------------------- 内部工具 --------------------

  private canMergeWithTop(label: string): boolean {
    const top = this.stack[this.pointer]
    if (!top) return false
    if (top.label !== label) return false
    return Date.now() - top.timestamp < this.mergeWindow
  }

  private replaceTop(state: CanvasState, viewport: CanvasViewport, label: string): void {
    if (this.pointer < 0) {
      this.push(state, viewport, label)
      return
    }
    this.stack[this.pointer] = {
      version: 1,
      label,
      timestamp: Date.now(),
      state: this.clone(state),
      viewport: { ...viewport }
    }
  }

  private clone(state: CanvasState): CanvasState {
    return {
      nodes: state.nodes.map(n => ({ ...n, props: n.props ? { ...n.props } : undefined })),
      edges: state.edges.map(e => ({ ...e }))
    }
  }
}
