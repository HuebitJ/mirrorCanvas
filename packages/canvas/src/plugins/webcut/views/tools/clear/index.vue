<script setup lang="ts">
import { NIcon, NPopover, NButton } from 'naive-ui';
import { Broom16Regular } from '@vicons/fluent';
import { useWebCutContext } from '../../../hooks';
import { useT } from '../../../hooks/i18n';
import { useWebCutHistory } from '../../../hooks/history';
import { useWebCutManager } from '../../../hooks/manager';

const { selected, current, rails } = useWebCutContext();
const { push: pushHistory } = useWebCutHistory();
const { deleteSegment } = useWebCutManager();
const t = useT();

async function handleClear() {
    // 复制一份再遍历：deleteSegment 内部会改动 selected
    const items = [...selected.value];
    for (const { segmentId, railId } of items) {
        const rail = rails.value.find(r => r.id === railId);
        const segment = rail?.segments.find(s => s.id === segmentId);
        if (rail && segment) {
            deleteSegment({ segment, rail });
        }
    }
    selected.value = [];
    current.value = null;
    await pushHistory();
}
</script>

<template>
    <n-popover :delay="200" placement="top" :flip="false" class="webcut-tooltip">
        <template #trigger>
            <n-button quaternary :focusable="false" @click="handleClear" class="webcut-tool-button" :disabled="selected.length === 0">
                <template #icon>
                    <n-icon :component="Broom16Regular" size="16px"></n-icon>
                </template>
            </n-button>
        </template>
        <small>{{ t('清除选中') }}</small>
    </n-popover>
</template>
