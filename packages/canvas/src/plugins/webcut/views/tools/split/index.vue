<script setup lang="ts">
import { NIcon, NPopover, NButton } from 'naive-ui';
import { SplitVertical16Filled } from '@vicons/fluent';
import { useWebCutContext } from '../../../hooks';
import { useWebCutHistory } from '../../../hooks/history';
import { useWebCutManager } from '../../../hooks/manager';
import { useT } from '../../../hooks/i18n';
import { computed } from 'vue';

const { rails, current, cursorTime } = useWebCutContext();
const { splitSegment } = useWebCutManager();
const { push: pushHistory } = useWebCutHistory();
const t = useT();

const currentSelected = computed(() => {
    if (!current.value || !current.value.segmentId) {
        return;
    }
    const { railId, segmentId } = current.value;
    const rail = rails.value.find(item => item.id === railId);
    if (!rail) {
        return;
    }
    const segment = rail.segments.find(item => item.id === segmentId);
    if (!segment) {
        return;
    }
    return { rail, segment };
});
const canSplit = computed(() => {
    if (!currentSelected.value) {
        return false;
    }
    const { segment } = currentSelected.value;
    const time = cursorTime.value;
    const { start, end } = segment;
    return time > start && time < end;
});

async function handleSplit() {
    if (!currentSelected.value) {
        return;
    }

    try {
        const { segment, rail } = currentSelected.value;
        await splitSegment({ segment, rail });
        await pushHistory();
    }
    catch (e) {
        console.error(e);
    }
}
</script>

<template>
    <n-popover :delay="200" placement="top" :flip="false" class="webcut-tooltip">
        <template #trigger>
            <n-button quaternary size="small" :focusable="false" @click="handleSplit" class="webcut-tool-button webcut-split-tool-button" :disabled="!current || !current.segmentId || !canSplit">
                <template #icon>
                    <n-icon :component="SplitVertical16Filled" size="16px"></n-icon>
                </template>
                <span class="webcut-split-label">{{ t('分割') }}</span>
            </n-button>
        </template>
        <small>{{ t('分割当前选中') }}</small>
    </n-popover>
</template>

<style scoped>
.webcut-split-tool-button {
    background-color: var(--primary-color, #67c23a) !important;
    color: #fff !important;
    border-radius: 4px;
    padding: 0 8px !important;
    width: auto !important;
    min-width: 56px !important;
    height: 22px !important;
    gap: 2px;
}
.webcut-split-tool-button:hover:not(:disabled) {
    background-color: var(--primary-color-hover, #58b334) !important;
    color: #fff !important;
}
.webcut-split-tool-button:disabled {
    opacity: .5;
    color: #fff !important;
}
.webcut-split-label {
    font-size: 12px;
    line-height: 1;
    white-space: nowrap;
}
</style>
