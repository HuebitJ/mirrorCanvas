<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useAppStore } from '@/stores/app'

const route = useRoute()
const { t } = useI18n()
const appStore = useAppStore()

const isEditor = computed(() => route.name === 'Editor')

const activeMenu = computed(() => route.name as string)
const sidebarWidth = computed(() => (appStore.sidebarCollapsed ? '64px' : 'var(--mc-sidebar-width)'))

const mainNavItems = computed(() => [
  { name: 'Editor', title: t('common.editor'), icon: 'EditPen', path: '/editor' }
])

const bottomNavItems = computed(() => [
  { name: 'Settings', title: t('common.settings'), icon: 'Setting', path: '/settings' }
])

function toggleTheme() {
  appStore.toggleTheme()
}

function toggleLocale() {
  appStore.setLocale(appStore.locale === 'zh-CN' ? 'en-US' : 'zh-CN')
}
</script>

<template>
  <el-container class="main-layout">
    <!-- 非编辑器页的常规侧边栏 -->
    <el-aside v-if="!isEditor" class="sidebar" :style="{ width: sidebarWidth }">
      <div class="logo">
        <el-icon size="28" color="var(--mc-accent)"><Connection /></el-icon>
        <span v-show="!appStore.sidebarCollapsed" class="logo-text">Mirror Creator</span>
      </div>

      <el-menu
        :default-active="activeMenu"
        :collapse="appStore.sidebarCollapsed"
        :collapse-transition="false"
        router
        class="sidebar-menu"
      >
        <el-menu-item v-for="item in mainNavItems" :key="item.name" :index="item.name" :route="item.path">
          <el-icon><component :is="item.icon" /></el-icon>
          <template #title>{{ item.title }}</template>
        </el-menu-item>
      </el-menu>

      <div class="sidebar-bottom">
        <el-menu
          :default-active="activeMenu"
          :collapse="appStore.sidebarCollapsed"
          :collapse-transition="false"
          router
          class="sidebar-menu"
        >
          <el-menu-item v-for="item in bottomNavItems" :key="item.name" :index="item.name" :route="item.path">
            <el-icon><component :is="item.icon" /></el-icon>
            <template #title>{{ item.title }}</template>
          </el-menu-item>
        </el-menu>
      </div>
    </el-aside>

    <el-container class="main-container">
      <el-header v-if="!isEditor" class="main-header">
        <div class="header-left">
          <el-icon class="collapse-btn" @click="appStore.toggleSidebar">
            <Fold v-if="!appStore.sidebarCollapsed" />
            <Expand v-else />
          </el-icon>
          <span class="page-title">{{ route.meta.title ? t(String(route.meta.title)) : 'Mirror Creator' }}</span>
        </div>

        <div class="header-right">
          <el-tooltip :content="t('common.theme')" placement="bottom">
            <el-icon class="header-icon" @click="toggleTheme">
              <Sunny v-if="appStore.theme === 'dark'" />
              <Moon v-else />
            </el-icon>
          </el-tooltip>

          <el-tooltip :content="t('common.language')" placement="bottom">
            <el-button class="lang-btn" text @click="toggleLocale">
              {{ appStore.locale === 'zh-CN' ? 'EN' : '中' }}
            </el-button>
          </el-tooltip>

          <el-icon class="header-icon"><Bell /></el-icon>
          <el-avatar :size="32" class="user-avatar">导</el-avatar>
        </div>
      </el-header>

      <el-main class="main-content" :class="{ 'is-editor': isEditor }">
        <router-view />
      </el-main>
    </el-container>
  </el-container>
</template>

<style scoped lang="scss">
.main-layout {
  width: 100%;
  height: 100%;
  background-color: var(--mc-bg-secondary);
}

/* 常规侧边栏 */
.sidebar {
  display: flex;
  flex-direction: column;
  background-color: var(--mc-bg-primary);
  border-right: 1px solid var(--mc-border-color);
  transition: width var(--mc-transition-base);
}

.logo {
  display: flex;
  align-items: center;
  gap: 12px;
  height: var(--mc-header-height);
  padding: 0 18px;
  border-bottom: 1px solid var(--mc-border-color);
}

.logo-text {
  font-size: 18px;
  font-weight: 700;
  color: var(--mc-text-primary);
  white-space: nowrap;
}

.sidebar-menu {
  flex: 1;
  border-right: none;
  background-color: transparent;
}

.sidebar-bottom {
  margin-top: auto;
  border-top: 1px solid var(--mc-border-color);
}

:deep(.el-menu-item) {
  color: var(--mc-text-secondary);

  &.is-active {
    color: var(--mc-accent);
    background-color: var(--mc-accent-light);
  }

  &:hover {
    color: var(--mc-text-primary);
    background-color: var(--mc-bg-hover);
  }
}

.main-container {
  overflow: hidden;
}

.main-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: var(--mc-header-height);
  padding: 0 24px;
  background-color: var(--mc-bg-primary);
  border-bottom: none;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 16px;
}

.collapse-btn {
  font-size: 18px;
  color: var(--mc-text-secondary);
  cursor: pointer;

  &:hover {
    color: var(--mc-accent);
  }
}

.page-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--mc-text-primary);
}

.header-right {
  display: flex;
  align-items: center;
  gap: 16px;
}

.header-icon {
  font-size: 20px;
  color: var(--mc-text-secondary);
  cursor: pointer;

  &:hover {
    color: var(--mc-accent);
  }
}

.lang-btn {
  font-size: 13px;
  color: var(--mc-text-secondary);
}

.user-avatar {
  background: linear-gradient(135deg, #f59e0b, #ef4444);
  color: #fff;
  font-weight: 600;
}

.main-content {
  padding: 16px;
  overflow: auto;
  background-color: var(--mc-bg-secondary);

  &.is-editor {
    padding: 0;
    overflow: hidden;
  }
}
</style>
