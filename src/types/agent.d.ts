export type AgentRole = 'user' | 'assistant' | 'system'

export interface AgentMessage {
  id: string
  role: AgentRole
  content: string
  timestamp: number
  metadata?: Record<string, unknown>
}

export interface AgentSession {
  id: string
  title: string
  messages: AgentMessage[]
  createdAt: number
}

export interface UserIntent {
  type: string
  parameters: Record<string, unknown>
}

export interface AgentTool {
  name: string
  description: string
  run: (parameters: Record<string, unknown>) => Promise<unknown>
}
