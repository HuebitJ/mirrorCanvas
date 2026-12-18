import type { NodeTool } from '../hbcanvas-node-tools'
import { invokeNodeToolRun } from '../hbcanvas-node-tools'

export const textToolsSummarize: NodeTool = {
  id: 'text:summarize',
  kind: 'text',
  label: '摘要',
  icon: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
  order: 50,
  run: ctx => invokeNodeToolRun('text:summarize', ctx.nodeId)
}
