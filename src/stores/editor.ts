import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { Scene, Branch } from '@/types/editor'

export const useEditorStore = defineStore('editor', () => {
  const scenes = ref<Scene[]>([])
  const branches = ref<Branch[]>([])
  const activeSceneId = ref<string | null>(null)
  const zoom = ref(1)

  const activeScene = computed(() => scenes.value.find(s => s.id === activeSceneId.value) || null)

  function addScene(scene: Scene) {
    scenes.value.push(scene)
    activeSceneId.value = scene.id
  }

  function removeScene(id: string) {
    scenes.value = scenes.value.filter(s => s.id !== id)
    branches.value = branches.value.filter(b => b.fromId !== id && b.toId !== id)
    if (activeSceneId.value === id) {
      activeSceneId.value = scenes.value[0]?.id || null
    }
  }

  function setActiveScene(id: string) {
    activeSceneId.value = id
  }

  function addBranch(branch: Branch) {
    branches.value.push(branch)
  }

  function setZoom(value: number) {
    zoom.value = Math.max(0.1, Math.min(4, value))
  }

  function reset() {
    scenes.value = []
    branches.value = []
    activeSceneId.value = null
    zoom.value = 1
  }

  return {
    scenes,
    branches,
    activeSceneId,
    activeScene,
    zoom,
    addScene,
    removeScene,
    setActiveScene,
    addBranch,
    setZoom,
    reset
  }
})
