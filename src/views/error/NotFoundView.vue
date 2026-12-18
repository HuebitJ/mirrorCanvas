<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
</script>

<template>
  <div class="not-found-view">
    <el-result icon="error" title="404" :sub-title="t('common.welcome')">
      <template #extra>
        <el-button type="primary" @click="$router.push('/editor')">{{ t('common.editor') }}</el-button>
      </template>
    </el-result>
  </div>
</template>

<style scoped lang="scss">
.not-found-view {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
}
</style>
