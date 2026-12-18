import { agentCore } from './agent-core'
import { generateSceneTool, autoLayoutTool, suggestAssetTool } from './tools/sample-tools'

agentCore.registerTool(generateSceneTool)
agentCore.registerTool(autoLayoutTool)
agentCore.registerTool(suggestAssetTool)

export { agentCore }
export * from './agent-core'
