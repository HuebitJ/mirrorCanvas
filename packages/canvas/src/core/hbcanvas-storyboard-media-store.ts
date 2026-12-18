import { reactive } from 'vue'

/**
 * 故事板 媒体生成/上传 运行状态共享存储（模块级单例）。
 *
 * 详情编辑器组件在「面板收缩」（B 模式 → A 模式，v-if 卸载）或切换环节/节点时会被卸载/重建，
 * 组件内局部状态（如 Map keyed by 对象）随之丢失，导致运行中（尚未完成）的生图/生视频/上传
 * 无法展示运行状态，回调也写向已卸载的草稿、结果不持久化。
 *
 * 此存储以「nodeId + 条目稳定ID(_k)」字符串为键，跨组件卸载、重建稳定存活，
 * 供宿主与编辑器读写同一份运行状态。
 */

export type SbMediaOp = '生成' | '上传'

/** 运行中任务表：key = nodeId::itemKey → 操作类型 */
const running = reactive(new Map<string, SbMediaOp>())

/** 组装稳定的运行状态键 */
export function sbMediaKey(nodeId: string, itemKey: string): string {
  return `${nodeId}::${itemKey}`
}

/** 标记任务开始；若该键已在运行则返回 false（防重入守卫） */
export function sbMediaBegin(nodeId: string, itemKey: string, op: SbMediaOp): boolean {
  const k = sbMediaKey(nodeId, itemKey)
  if (running.has(k)) return false
  running.set(k, op)
  return true
}

/** 标记任务结束（无论成功失败，统一清除运行态） */
export function sbMediaEnd(nodeId: string, itemKey: string): void {
  running.delete(sbMediaKey(nodeId, itemKey))
}

/** 读取条目当前运行态：'' 空闲 / '生成' / '上传' */
export function sbMediaLabel(nodeId: string, itemKey: string): '' | SbMediaOp {
  return running.get(sbMediaKey(nodeId, itemKey)) ?? ''
}