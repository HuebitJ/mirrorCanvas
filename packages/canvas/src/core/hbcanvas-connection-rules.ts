/**
 * 节点连接约束规则 —— 集中管理不同节点之间能否连接、以及可连接数量。
 *
 * 结构：
 *  - 规则按 `fromKind -> toKind` 定向组织（CONNECTION_RULES）
 *  - 每条规则可声明：是否允许（allowed）、目标侧最大接入数（maxInput）、
 *    源侧最大输出数（maxOutput）、不允许/超限时的提示文案（reason / maxedReason）
 *  - 判定上下文（ConnectContext）提供两端节点、当前入/出边数量、以及
 *    节点当前选择的模型 id，因此规则可同时受「节点类型」和「所选模型」影响
 *
 * 新增具体条件：在 CONNECTION_RULES 中补充对应 fromKind -> toKind 的规则，
 * 或调用 registerConnectionRule() 动态注册/覆盖。
 */

import type { CanvasNodeData, NodeKind } from './hbcanvas-types'

/** 连接判定上下文 */
export interface ConnectContext {
  /** 源节点 */
  from: CanvasNodeData
  /** 目标节点 */
  to: CanvasNodeData
  /** 目标节点当前已接入的连线数（所有入边） */
  currentInputCount: number
  /** 源节点当前已输出的连线数（所有出边） */
  currentOutputCount: number
  /** 取某节点当前选择的模型 id（节点未挂载/无模型选择时可能为 undefined） */
  getModelId?: (nodeId: string) => string | undefined
}

/** 连接判定结果 */
export interface ConnectVerdict {
  /** 是否允许连接 */
  allowed: boolean
  /** 不允许时的原因（allowed 为 false 时展示给用户） */
  reason?: string
  /** 是否因数量达到上限而不允许 */
  maxed?: boolean
  /** 达到上限时的最大接入数 */
  limit?: number
}

/** 单条规则：按 fromKind -> toKind 定向 */
export interface ConnectionRule {
  /** 基础允许性；返回 false 时给出 reason */
  allowed?: (ctx: ConnectContext) => boolean
  /** 目标节点该方向最大接入数（<0 或省略表示不限） */
  maxInput?: (ctx: ConnectContext) => number
  /** 源节点该方向最大输出数（<0 或省略表示不限；与 currentOutputCount 比较，用于"最多输出 N 条"约束） */
  maxOutput?: (ctx: ConnectContext) => number
  /** 不允许连接时的提示 */
  reason?: string | ((ctx: ConnectContext) => string)
  /** 达到上限时的提示 */
  maxedReason?: string | ((ctx: ConnectContext) => string)
}

/** fromKind -> toKind 的规则表 */
export type KindRuleMap = Partial<Record<NodeKind, Partial<Record<NodeKind, ConnectionRule>>>>

/** 开始节点输出只能连接图片或视频 */
const START_LIMIT_REASON = '开始节点输出只能连接图片或视频'
/** 开始节点输出最多 1 条 */
const START_MAXED_REASON = '开始节点输出只能连接 1 个节点'

/** 脚本节点行输出暂时只能连接图片或视频（作为参考素材接入） */
const SCRIPT_LIMIT_REASON = '脚本节点输出暂时只能连接图像或视频节点'

/** 视频融合节点来源限制（node 作为输出源时）：仅允许作为视频输入汇聚端，不可向外输出 */
const VF_SOURCE_REASON = '视频融合节点只能接收视频输入，不能作为输出'
/** 其它节点指向视频融合时：仅视频节点可接入 */
const VF_TARGET_REASON = '视频融合节点只能连接视频节点'

/** 视频编辑节点来源限制（node 作为输出源时）：仅接收视频输入，不可向外输出 */
const VE_SOURCE_REASON = '视频编辑节点只能接收视频输入，不能作为输出'
/** 其它节点指向视频编辑时：仅视频节点可接入 */
const VE_TARGET_REASON = '视频编辑节点只能连接视频节点'

/** 视频节点输出限制：不能连接文本、图像、音频节点 */
const VIDEO_TARGET_REASON = '视频节点输出不能连接文本、图像或音频节点'

/** 资产节点（图像语义）作为输出源时的目标约束 */
const ASSET_IMAGE_RULES: Partial<Record<NodeKind, ConnectionRule>> = {
  videofusion: { allowed: () => false, reason: VF_TARGET_REASON },
  videoedit: { allowed: () => false, reason: VE_TARGET_REASON },
  audio: { allowed: () => false, reason: '图像类节点不能直接连接音频节点' }
}

/**
 * 连接规则注册表。
 * 未声明任何规则的方向对默认允许连接、数量不限。
 * 用户在此逐步添加具体条件。
 */
const CONNECTION_RULES: KindRuleMap = {
  // 示例：音频节点不能直接连接图像节点
  audio: {
    image: {
      allowed: () => false,
      reason: '音频节点不能直接连接图像节点'
    },
    videofusion: { allowed: () => false, reason: VF_TARGET_REASON },
    videoedit: { allowed: () => false, reason: VE_TARGET_REASON }
  },

  // 文本/图片/分组/Skill/故事板等普通节点：不允许指向视频融合
  text: {
    videofusion: { allowed: () => false, reason: VF_TARGET_REASON },
    videoedit: { allowed: () => false, reason: VE_TARGET_REASON }
  },
  image: {
    videofusion: { allowed: () => false, reason: VF_TARGET_REASON },
    videoedit: { allowed: () => false, reason: VE_TARGET_REASON },
    // 图像 → 音频：禁止（图像无法转音频）
    audio: { allowed: () => false, reason: '图像节点不能直接连接音频节点' }
  },
  group: {
    videofusion: { allowed: () => false, reason: VF_TARGET_REASON },
    videoedit: { allowed: () => false, reason: VE_TARGET_REASON }
  },
  // 资产节点（角色/场景/道具）：图片语义，禁止接入视频融合/视频编辑与音频
  character: ASSET_IMAGE_RULES,
  scene: ASSET_IMAGE_RULES,
  prop: ASSET_IMAGE_RULES,
  skill: {
    videofusion: { allowed: () => false, reason: VF_TARGET_REASON },
    videoedit: { allowed: () => false, reason: VE_TARGET_REASON }
  },
  storyboard: {
    videofusion: { allowed: () => false, reason: VF_TARGET_REASON },
    videoedit: { allowed: () => false, reason: VE_TARGET_REASON }
  },

  // 视频节点：输出不能连接文本、图像、音频节点（视频产物只允许流向视频类节点）。
  // video → video 默认允许（无规则即放行）；video → videofusion 显式允许（组成融合序列）。
  video: {
    text: { allowed: () => false, reason: VIDEO_TARGET_REASON },
    image: { allowed: () => false, reason: VIDEO_TARGET_REASON },
    audio: { allowed: () => false, reason: VIDEO_TARGET_REASON },
    character: { allowed: () => false, reason: VIDEO_TARGET_REASON },
    scene: { allowed: () => false, reason: VIDEO_TARGET_REASON },
    prop: { allowed: () => false, reason: VIDEO_TARGET_REASON },
    videofusion: { allowed: () => true },
    videoedit: { allowed: () => true }
  },

  // 开始节点（扩展节点1）：输出只能连接 1 个节点，且目标只能是图片或视频。
  // maxOutput 与 currentOutputCount（开始节点的全部出边）比较，实现"总输出 ≤ 1"。
  start: {
    text: { allowed: () => false, reason: START_LIMIT_REASON },
    audio: { allowed: () => false, reason: START_LIMIT_REASON },
    group: { allowed: () => false, reason: START_LIMIT_REASON },
    videofusion: { allowed: () => false, reason: START_LIMIT_REASON },
    videoedit: { allowed: () => false, reason: START_LIMIT_REASON },
    image: { maxOutput: () => 1, maxedReason: START_MAXED_REASON },
    video: { maxOutput: () => 1, maxedReason: START_MAXED_REASON }
  },

  // 脚本节点：行输出暂时只能连接图像或视频节点（该行媒体作为生成参考素材接入），
  // 其余类型（文本/音频/分组/开始/Skill/故事板/脚本）全部禁止。
  script: {
    text: { allowed: () => false, reason: SCRIPT_LIMIT_REASON },
    audio: { allowed: () => false, reason: SCRIPT_LIMIT_REASON },
    group: { allowed: () => false, reason: SCRIPT_LIMIT_REASON },
    start: { allowed: () => false, reason: SCRIPT_LIMIT_REASON },
    skill: { allowed: () => false, reason: SCRIPT_LIMIT_REASON },
    storyboard: { allowed: () => false, reason: SCRIPT_LIMIT_REASON },
    script: { allowed: () => false, reason: SCRIPT_LIMIT_REASON },
    videofusion: { allowed: () => false, reason: SCRIPT_LIMIT_REASON },
    videoedit: { allowed: () => false, reason: SCRIPT_LIMIT_REASON }
  },

  // 视频融合节点：只能接收视频输入，不能作为任何节点的输出源
  videofusion: {
    text: { allowed: () => false, reason: VF_SOURCE_REASON },
    image: { allowed: () => false, reason: VF_SOURCE_REASON },
    audio: { allowed: () => false, reason: VF_SOURCE_REASON },
    video: { allowed: () => false, reason: VF_SOURCE_REASON },
    group: { allowed: () => false, reason: VF_SOURCE_REASON },
    start: { allowed: () => false, reason: VF_SOURCE_REASON },
    skill: { allowed: () => false, reason: VF_SOURCE_REASON },
    storyboard: { allowed: () => false, reason: VF_SOURCE_REASON },
    script: { allowed: () => false, reason: VF_SOURCE_REASON },
    videofusion: { allowed: () => false, reason: VF_SOURCE_REASON },
    videoedit: { allowed: () => false, reason: VF_SOURCE_REASON }
  },

  // 视频编辑节点：只能接收视频节点的输入，不能作为任何节点的输出源
  videoedit: {
    text: { allowed: () => false, reason: VE_SOURCE_REASON },
    image: { allowed: () => false, reason: VE_SOURCE_REASON },
    audio: { allowed: () => false, reason: VE_SOURCE_REASON },
    video: { allowed: () => false, reason: VE_SOURCE_REASON },
    group: { allowed: () => false, reason: VE_SOURCE_REASON },
    start: { allowed: () => false, reason: VE_SOURCE_REASON },
    skill: { allowed: () => false, reason: VE_SOURCE_REASON },
    storyboard: { allowed: () => false, reason: VE_SOURCE_REASON },
    script: { allowed: () => false, reason: VE_SOURCE_REASON },
    videofusion: { allowed: () => false, reason: VE_SOURCE_REASON },
    videoedit: { allowed: () => false, reason: VE_SOURCE_REASON }
  }

  // 说明：Skill 节点（扩展节点2）输入输出均不受限制，故不注册任何 skill 相关规则，
  // 未声明的方向默认允许连接。
}

/**
 * 判断 from 是否能连向 to。
 * 规则的判定顺序：先基础允许性，再数量上限（先目标接入数，再源输出数）。
 */
export function canConnect(ctx: ConnectContext): ConnectVerdict {
  const rule = CONNECTION_RULES[ctx.from.kind]?.[ctx.to.kind]
  if (!rule) return { allowed: true }

  // 1. 基础允许性
  if (rule.allowed) {
    if (!rule.allowed(ctx)) {
      const reason = typeof rule.reason === 'function' ? rule.reason(ctx) : rule.reason
      return { allowed: false, reason }
    }
  }

  // 2. 数量上限：目标侧最大接入数
  if (rule.maxInput) {
    const limit = rule.maxInput(ctx)
    if (limit >= 0 && ctx.currentInputCount >= limit) {
      const msg =
        typeof rule.maxedReason === 'function' ? rule.maxedReason(ctx) : rule.maxedReason
      return {
        allowed: false,
        maxed: true,
        limit,
        reason: msg ?? `最多只能接入 ${limit} 个该类型的节点`
      }
    }
  }

  // 3. 数量上限：源侧最大输出数
  if (rule.maxOutput) {
    const limit = rule.maxOutput(ctx)
    if (limit >= 0 && ctx.currentOutputCount >= limit) {
      const msg =
        typeof rule.maxedReason === 'function' ? rule.maxedReason(ctx) : rule.maxedReason
      return {
        allowed: false,
        maxed: true,
        limit,
        reason: msg ?? `最多只能输出 ${limit} 条连线`
      }
    }
  }

  return { allowed: true }
}

/** 获取整个规则表（便于查看/调试） */
export function getConnectionRules(): KindRuleMap {
  return CONNECTION_RULES
}

/** 注册 / 覆盖某方向对（from → to）的连接规则 */
export function registerConnectionRule(
  from: NodeKind,
  to: NodeKind,
  rule: ConnectionRule
): void {
  if (!CONNECTION_RULES[from]) CONNECTION_RULES[from] = {}
  CONNECTION_RULES[from]![to] = { ...CONNECTION_RULES[from]![to], ...rule }
}