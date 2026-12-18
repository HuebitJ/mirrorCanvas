import type { NodeTool } from '../hbcanvas-node-tools'
import { invokeNodeToolRun } from '../hbcanvas-node-tools'

export const videoToolsAddSubtitle: NodeTool = {
  id: 'video:add-subtitle',
  kind: 'video',
  label: '添加字幕',
  icon: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>',
  order: 40,
  run: ctx => invokeNodeToolRun('video:add-subtitle', ctx.nodeId)
}