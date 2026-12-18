import { computed, inject, watch, type InjectionKey } from 'vue';
import { getProject, addFile, addFileToProject, removeFileFromProject, getAllFiles } from '../db';
import { useWebCutContext } from './index';
import { source } from 'fods';
import { useSource } from 'fods-vue';
import { getFileMd5 } from '../libs/file';

/** 外部素材项（宿主通过「外部」素材库按需提供） */
export interface ExternalMaterial {
    url: string;
    name: string;
}

/** 外部素材加载器：按素材类型异步返回对应列表，由宿主注入 */
export type ExternalMaterialLoader = (
    type: 'video' | 'audio' | 'image'
) => Promise<ExternalMaterial[]> | ExternalMaterial[];

/** 注入 key：宿主在剪辑弹窗 provide，素材面板 inject */
export const EXTERNAL_MATERIALS_KEY: InjectionKey<ExternalMaterialLoader | undefined> =
    Symbol('hbcanva-webcut-external-materials');

/** 供素材面板读取宿主注入的外部素材加载器 */
export function useExternalMaterials() {
    return inject(EXTERNAL_MATERIALS_KEY, undefined);
}

const getProjectData = source((projectId: string) => getProject(projectId));
const getFiles = source<{ id: string; type: string; name: string; size: number, time: number }[], []>(async () => {
    const allFiles = await getAllFiles();
    return allFiles;
});

export function useWebCutLibrary() {
    const { id: projectId, loading } = useWebCutContext();
    const { data: projectData, init: initProjectData, refresh: refreshProjectData } = useSource(getProjectData, {});
    const { data: files, init: initFiles, refresh: refreshFiles } = useSource(getFiles, []);

    const projectFiles = computed(() => {
        const fileMetas: { id: string; time: number }[] = projectData.value?.files || [];
        return files.value.filter((item: any) => fileMetas.some((meta: any) => meta.id === item.id));
    });

    watch(projectId, () => {
        if (!projectId.value) {
            return;
        }
        initProjectData(projectId.value);
        initFiles();
    }, { immediate: true });

    async function addNewFile(file: File) {
        loading.value = true;
        try {
            let fileId = await getFileMd5(file);
            if (projectFiles.value.some((item: any) => item.id === fileId)) {
                return;
            }
            if (!files.value.some((item: any) => item.id === fileId)) {
                await addFile(file);
            }
            await addFileToProject(projectId.value, fileId);
            await refreshProjectData();
            await refreshFiles();
        } finally {
            loading.value = false;
        }
    }

    async function removeFile(fileId: string) {
        loading.value = true;
        try {
            await removeFileFromProject(projectId.value, fileId);
            await refreshProjectData();
            await refreshFiles();
        } finally {
            loading.value = false;
        }
    }

    return {
        projectId,
        projectData,
        projectFiles,
        files,
        addNewFile,
        removeFile,
    };
}
