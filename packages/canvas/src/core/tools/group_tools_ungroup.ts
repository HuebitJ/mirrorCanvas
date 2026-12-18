import type { NodeTool } from '../hbcanvas-node-tools'

export const groupToolsUngroup: NodeTool = {
  id: 'group:ungroup',
  kind: 'group',
  label: '取消分组',
  icon: '<rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/><line x1="11" y1="7" x2="13" y2="7"/><line x1="17" y1="11" x2="17" y2="13"/>',
  order: 20
}
