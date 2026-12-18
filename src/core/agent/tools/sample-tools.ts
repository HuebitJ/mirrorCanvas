import type { AgentTool } from '@/types/agent'

export const generateSceneTool: AgentTool = {
  name: 'generate-scene',
  description: '根据描述生成一个新的场景节点',
  run: async (parameters: Record<string, unknown>) => {
    const description = String(parameters.description || '')
    return {
      type: 'scene',
      name: `场景 ${Math.floor(Math.random() * 1000)}`,
      description,
      x: Math.random() * 400,
      y: Math.random() * 300,
      width: 200,
      height: 120
    }
  }
}

export const autoLayoutTool: AgentTool = {
  name: 'auto-layout',
  description: '自动排列当前所有场景节点',
  run: async () => {
    return { type: 'layout', algorithm: 'grid', applied: true }
  }
}

export const suggestAssetTool: AgentTool = {
  name: 'suggest-asset',
  description: '根据场景内容推荐素材',
  run: async (parameters: Record<string, unknown>) => {
    const keyword = String(parameters.keyword || '默认')
    return {
      type: 'assets',
      keyword,
      suggestions: [`${keyword}_bg_01.jpg`, `${keyword}_character_01.png`]
    }
  }
}
