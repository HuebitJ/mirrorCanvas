/**
 * 画布业务模型类型（收编自主应用 @/types/editor）
 * 供序列化层与外部业务模型（Scene/Branch/Project）互转使用。
 */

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
