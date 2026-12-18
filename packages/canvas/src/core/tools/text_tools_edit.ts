import type { NodeTool } from '../hbcanvas-node-tools'
import { invokeNodeToolRun } from '../hbcanvas-node-tools'

export const textToolsEdit: NodeTool = {
  id: 'text:edit',
  kind: 'text',
  label: '编辑',
  icon: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>',
  order: 10,
  run: ctx => invokeNodeToolRun('text:edit', ctx.nodeId)
}