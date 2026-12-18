import type { NodeTool } from '../hbcanvas-node-tools'
import { invokeNodeToolRun } from '../hbcanvas-node-tools'

export const videoToolsSeparateAudio: NodeTool = {
  id: 'video:separate-audio',
  kind: 'video',
  label: '音视频分离',
  icon: '<circle cx="12" cy="6" r="2"/><line x1="5" y1="12" x2="19" y2="12"/><circle cx="12" cy="18" r="2"/>',
  order: 30,
  run: ctx => invokeNodeToolRun('video:separate-audio', ctx.nodeId)
}