import type { NodeTool } from '../hbcanvas-node-tools'
import { invokeNodeToolRun } from '../hbcanvas-node-tools'

export const videoToolsRemoveSubtitle: NodeTool = {
  id: 'video:remove-subtitle',
  kind: 'video',
  label: '去除字幕',
  icon: '<circle cx="12" cy="12" r="10"/><line x1="8" y1="12" x2="16" y2="12"/>',
  order: 20,
  run: ctx => invokeNodeToolRun('video:remove-subtitle', ctx.nodeId)
}