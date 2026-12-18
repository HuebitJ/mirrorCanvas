import type { NodeTool } from '../hbcanvas-node-tools'
import { invokeNodeToolRun } from '../hbcanvas-node-tools'

export const imageToolsLighting: NodeTool = {
  id: 'image:lighting',
  kind: 'image',
  label: '打光',
  icon: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  order: 30,
  run: ctx => invokeNodeToolRun('image:lighting', ctx.nodeId)
}
