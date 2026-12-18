import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { AgentMessage, AgentSession } from '@/types/agent'

export const useAgentStore = defineStore('agent', () => {
  const sessions = ref<AgentSession[]>([])
  const activeSessionId = ref<string | null>(null)
  const isProcessing = ref(false)

  function createSession(title: string): AgentSession {
    const session: AgentSession = {
      id: crypto.randomUUID(),
      title,
      messages: [],
      createdAt: Date.now()
    }
    sessions.value.unshift(session)
    activeSessionId.value = session.id
    return session
  }

  function addMessage(sessionId: string, message: AgentMessage) {
    const session = sessions.value.find(s => s.id === sessionId)
    if (session) {
      session.messages.push(message)
    }
  }

  function setActiveSession(id: string) {
    activeSessionId.value = id
  }

  function setProcessing(value: boolean) {
    isProcessing.value = value
  }

  return {
    sessions,
    activeSessionId,
    isProcessing,
    createSession,
    addMessage,
    setActiveSession,
    setProcessing
  }
})
