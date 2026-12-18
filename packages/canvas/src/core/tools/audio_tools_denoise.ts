import type { NodeTool } from '../hbcanvas-node-tools'

export const audioToolsDenoise: NodeTool = {
  id: 'audio:denoise',
  kind: 'audio',
  label: '降噪',
  icon: '<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
  order: 10
}
