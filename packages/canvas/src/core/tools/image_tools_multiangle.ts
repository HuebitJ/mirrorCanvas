import type { NodeTool } from '../hbcanvas-node-tools'
import { invokeNodeToolRun } from '../hbcanvas-node-tools'

export const imageToolsMultiangle: NodeTool = {
  id: 'image:multiangle',
  kind: 'image',
  label: '多角度',
  icon: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
  order: 20,
  run: ctx => invokeNodeToolRun('image:multiangle', ctx.nodeId)
}
