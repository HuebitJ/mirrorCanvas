import type { NodeTool } from '../hbcanvas-node-tools'
import { invokeNodeToolRun } from '../hbcanvas-node-tools'

export const imageToolsPanorama: NodeTool = {
  id: 'image:panorama',
  kind: 'image',
  label: '全景',
  icon: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  order: 10,
  run: ctx => invokeNodeToolRun('image:panorama', ctx.nodeId)
}
