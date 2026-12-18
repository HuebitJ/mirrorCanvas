export interface MenuItem {
  name: string
  path: string
  title: string
  icon?: string
  children?: MenuItem[]
}

export interface AppMeta {
  id: string
  name: string
  title: string
  description: string
  icon: string
  path: string
  color: string
}
