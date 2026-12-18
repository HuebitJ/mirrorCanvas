import type { NodeTool } from '../hbcanvas-node-tools'
import { invokeNodeToolRun } from '../hbcanvas-node-tools'

export const imageToolsSplit: NodeTool = {
  id: 'image:split',
  kind: 'image',
  label: '宫格切分',
  icon: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/>',
  order: 60,
  run: ctx => invokeNodeToolRun('image:split', ctx.nodeId)
}