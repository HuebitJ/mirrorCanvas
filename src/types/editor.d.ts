export interface Scene {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
  description?: string
  mediaUrl?: string
  cover?: string
  createdAt: number
  updatedAt: number
}

export interface Branch {
  id: string
  fromId: string
  toId: string
  condition?: string
  label?: string
}

export interface Project {
  id: string
  name: string
  description?: string
  scenes: Scene[]
  branches: Branch[]
  createdAt: number
  updatedAt: number
}
