<template>
  <div class="hbcanvas-credit-badge" :title="`本次操作预计消耗 ${credits} 积分`">
    <svg class="credit-icon" viewBox="0 0 24 24" width="13" height="13" fill="none">
      <!-- 金币徽章：外环金币 + 中心菱形宝石（与节点面板积分徽标同款） -->
      <path
        d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 3a7 7 0 1 1 0 14 7 7 0 0 1 0-14z"
        fill="currentColor"
      />
      <path d="M12 7.6 L16.4 12 L12 16.4 L7.6 12 Z" fill="currentColor" />
    </svg>
    <span>{{ credits }}</span>
  </div>
</template>

<script setup lang="ts">
/**
 * 快捷功能弹窗积分徽标：展示本次操作的积分消耗，
 * 与节点输入面板（panel-ui）的积分徽标同款样式。
 * credits 支持外部传入覆盖，默认 1。
 */
withDefaults(defineProps<{ credits?: number }>(), { credits: 1 })
</script>

<style scoped>
.hbcanvas-credit-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 30px;
  padding: 0 10px;
  border-radius: 6px;
  box-sizing: border-box;
  color: var(--mc-accent, #f5b942);
  background: color-mix(in srgb, transparent 88%, var(--mc-accent, #f5b942));
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  vertical-align: middle;
}
.credit-icon {
  display: block;
  flex-shrink: 0;
}
</style>
