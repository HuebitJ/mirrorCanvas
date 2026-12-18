import type { NodeTool } from '../hbcanvas-node-tools'
import { invokeNodeToolRun } from '../hbcanvas-node-tools'

export const imageToolsCut: NodeTool = {
  id: 'image:cut',
  kind: 'image',
  label: '剪裁',
  icon: '<path d="M6 9l3-3"/><path d="M6 9H3"/><path d="M6 9h9"/><path d="M9 6l3-3"/><path d="M21 15l-3-3"/><path d="M18 15l3-3"/><path d="M18 15H9"/><path d="M15 18l-3 3"/>',
  order: 70,
  run: ctx => invokeNodeToolRun('image:cut', ctx.nodeId)
}