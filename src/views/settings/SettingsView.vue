<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useAppStore, type Theme, type Locale } from '@/stores/app'

const { t } = useI18n()
const appStore = useAppStore()

const themes: { label: string; value: Theme }[] = [
  { label: '浅色', value: 'light' },
  { label: '深色', value: 'dark' }
]

const locales: { label: string; value: Locale }[] = [
  { label: '简体中文', value: 'zh-CN' },
  { label: 'English', value: 'en-US' }
]
</script>

<template>
  <div class="settings-view">
    <h2 class="section-title">{{ t('common.settings') }}</h2>

    <el-card class="settings-card" shadow="never">
      <template #header>
        <span>{{ t('settings.appearance') }}</span>
      </template>

      <div class="setting-row">
        <span class="setting-label">{{ t('settings.themeMode') }}</span>
        <el-radio-group v-model="appStore.theme">
          <el-radio-button v-for="item in themes" :key="item.value" :label="item.value">
            {{ item.label }}
          </el-radio-button>
        </el-radio-group>
      </div>

      <el-divider />

      <div class="setting-row">
        <span class="setting-label">{{ t('settings.language') }}</span>
        <el-radio-group v-model="appStore.locale" @change="(val: string | number | boolean | undefined) => val && appStore.setLocale(val as Locale)">
          <el-radio-button v-for="item in locales" :key="item.value" :label="item.value">
            {{ item.label }}
          </el-radio-button>
        </el-radio-group>
      </div>
    </el-card>

    <el-card class="settings-card" shadow="never">
      <template #header>
        <span>{{ t('settings.about') }}</span>
      </template>
      <p class="about-text">Mirror Creator v0.0.1</p>
      <p class="about-text">云端互动影游与多分支创作工具</p>
    </el-card>
  </div>
</template>

<style scoped lang="scss">
.settings-view {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.section-title {
  margin: 0;
  font-size: 22px;
  font-weight: 700;
  color: var(--mc-text-primary);
}

.settings-card {
  border-radius: var(--mc-radius-large);
  border-color: var(--mc-border-color);
  background-color: var(--mc-bg-primary);
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.setting-label {
  font-size: 14px;
  color: var(--mc-text-primary);
}

.about-text {
  margin: 4px 0;
  font-size: 14px;
  color: var(--mc-text-secondary);
}
</style>
