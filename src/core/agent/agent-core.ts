import type { UserIntent, AgentTool, AgentMessage } from '@/types/agent'

export class AgentCore {
  private tools = new Map<string, AgentTool>()

  registerTool(tool: AgentTool) {
    this.tools.set(tool.name, tool)
  }

  unregisterTool(name: string) {
    this.tools.delete(name)
  }

  resolveTool(intent: UserIntent): AgentTool | null {
    return this.tools.get(intent.type) || null
  }

  async execute(intent: UserIntent): Promise<unknown> {
    const tool = this.resolveTool(intent)
    if (!tool) {
      throw new Error(`未找到适合的工具: ${intent.type}`)
    }
    return tool.run(intent.parameters)
  }

  listTools(): AgentTool[] {
    return Array.from(this.tools.values())
  }

  buildReplyMessage(result: unknown): AgentMessage {
    return {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: typeof result === 'string' ? result : JSON.stringify(result),
      timestamp: Date.now()
    }
  }
}

export const agentCore = new AgentCore()
