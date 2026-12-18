import { WebCutBaseAnimation } from './base-animation';
import { WebCutAnimationKeyframe, WebCutAnimationParams, WebCutAnimationType, WebCutAnimationsMap } from '../../types';
import { VisibleSprite } from '@webav/av-cliper';

/**
 * 动画管理器类
 */
export class AnimationManager {
    private animations: Map<string, WebCutBaseAnimation> = new Map();

    /**
     * 注册动画
     * @param animation 动画实例
     */
    registerAnimation(animation: WebCutBaseAnimation): void {
        this.animations.set(animation.name, animation);
    }

    /**
     * 获取动画实例
     * @param name 动画名称
     * @returns 动画实例
     */
    getAnimation(name: string): WebCutBaseAnimation | undefined {
        return this.animations.get(name);
    }

    /**
     * 获取所有注册的动画名称
     * @returns 动画名称数组
     */
    getAnimationNames(): string[] {
        return Array.from(this.animations.keys());
    }

    /**
     * 获取动画的默认配置
     */
    getAnimationDefaults() {
        const names = this.getAnimationNames();
        const defaults: Record<string, {
            type: WebCutAnimationType;
            name: string;
            title?: string;
            defaultParams: WebCutAnimationParams;
        }> = {};
        names.forEach((name) => {
            const anim = this.getAnimation(name);
            if (!anim) {
                return;
            }
            defaults[name] = {
                name,
                title: anim.title || anim.name,
                type: anim.type,
                defaultParams: anim?.defaultParams || {},
            };
        });
        return defaults;
    }

    /**
     * 应用动画到素材
     * @returns 动画参数
     */
    applyAnimation(data: {
        /** 素材对象 */
        sprite: VisibleSprite;
        /** 动画名 */
        animationName: string;
        /** 动画参数 */
        params: WebCutAnimationParams;
        /** 画布大小 */
        canvasSize: { width: number; height: number };
        /** 最大动画时长 */
        maxDuration: number;
        /** 初始状态，所有动画都是基于该初始状态来执行的，当移除动画时，会将素材恢复到该初始状态 */
        initState: Required<WebCutAnimationKeyframe[keyof WebCutAnimationKeyframe]>;
    }): WebCutAnimationParams | null {
        const { sprite, animationName, params, canvasSize, maxDuration, initState } = data;

        const anim = this.getAnimation(animationName);
        if (!anim) {
            return null;
        }

        const keyframe: WebCutAnimationKeyframe = anim.calcKeyframe(initState, canvasSize);
        const keyframeParams = anim.processParams(params || {}, maxDuration);

        // 恢复素材到初始状态
        const { x, y, w, h, angle, opacity } = initState!;
        Object.assign(sprite.rect, { x, y, w, h, angle });
        sprite.opacity = opacity || 1;

        sprite.setAnimation(keyframe, keyframeParams);

        return keyframeParams;
    }

    async clearAnimation(data: {
        sprite: VisibleSprite;
        initState: Required<WebCutAnimationKeyframe[keyof WebCutAnimationKeyframe]>;
    }) {
        const { sprite, initState } = data;

        // 恢复素材到初始状态
        const { x, y, w, h, angle, opacity } = initState!;
        Object.assign(sprite.rect, { x, y, w, h, angle });
        sprite.opacity = opacity || 1;

        if (sprite.setAnimation) {
            sprite.setAnimation({}, { duration: 0 });
        }
    }

    /**
     * 解析关键帧键为百分比数值（'from' → 0，'to' → 100，'N%' → N）
     */
    private resolveKeyframePercent(key: string): number {
        if (key === 'from') {
            return 0;
        }
        if (key === 'to') {
            return 100;
        }
        const value = parseFloat(key);
        return Number.isFinite(value) ? value : 0;
    }

    /**
     * 应用组合动画（入场 / 出场 / 动效可同时存在）
     * 入场只在片段开头执行、出场只在片段结尾执行、动效在中间的剩余区间内循环，
     * 三者合并为一条覆盖整个片段的关键帧，避免相互挤压时长。
     * @returns 归一化后的动画配置（各类型最终生效的参数），无有效动画时返回 null
     */
    applyCompositeAnimation(data: {
        /** 素材对象 */
        sprite: VisibleSprite;
        /** 按类型分组的动画配置 */
        animations: WebCutAnimationsMap;
        /** 画布大小 */
        canvasSize: { width: number; height: number };
        /** 片段总时长（纳秒） */
        segmentDuration: number;
        /** 初始状态 */
        initState: NonNullable<Required<WebCutAnimationKeyframe[keyof WebCutAnimationKeyframe]>>;
    }): WebCutAnimationsMap | null {
        const { sprite, animations, canvasSize, segmentDuration, initState } = data;
        const base = { ...initState };
        const total = Math.max(segmentDuration || 0, 1);

        const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);
        const resolve = (type: WebCutAnimationType) => {
            const item = animations?.[type];
            if (!item?.name) {
                return null;
            }
            const anim = this.getAnimation(item.name);
            if (!anim) {
                return null;
            }
            const duration = typeof item.params?.duration === 'number' ? item.params.duration : anim.defaultParams.duration;
            return { type, name: item.name, params: item.params, anim, duration };
        };

        const enter = resolve(WebCutAnimationType.Enter);
        const exit = resolve(WebCutAnimationType.Exit);
        const motion = resolve(WebCutAnimationType.Motion);
        const actives = [enter, exit, motion].filter(Boolean) as Array<NonNullable<ReturnType<typeof resolve>>>;

        // 无有效动画：恢复初始状态并清空动画
        if (!actives.length) {
            this.clearAnimation({ sprite, initState: base });
            return null;
        }

        // 单一动画：沿用原有语义（保留出场 delay、动效循环次数的处理）
        if (actives.length === 1) {
            const single = actives[0];
            const finalParams = this.applyAnimation({
                sprite,
                animationName: single.name,
                params: single.params,
                canvasSize,
                maxDuration: total,
                initState: base,
            });
            if (!finalParams) {
                this.clearAnimation({ sprite, initState: base });
                return null;
            }
            return {
                [single.type]: { type: single.type, name: single.name, params: finalParams },
            } as WebCutAnimationsMap;
        }

        // 多个动画：合并为一条覆盖整个片段的关键帧
        const enterEndPct = enter ? clamp01(enter.duration / total) * 100 : 0;
        const exitStartPct = exit ? clamp01((total - exit.duration) / total) * 100 : 100;
        const motionPeriodPct = motion ? clamp01(motion.duration / total) * 100 : 0;

        const points = new Map<number, any>();
        const put = (percent: number, state: any) => {
            const p = Math.round(Math.min(Math.max(percent, 0), 100) * 1000) / 1000;
            points.set(p, { ...base, ...state });
        };

        // 首尾兜底，保证 0% / 100% 一定存在
        put(0, base);
        put(100, base);

        if (enter) {
            const keyframe = enter.anim.calcKeyframe(base, canvasSize) as Record<string, any>;
            for (const key of Object.keys(keyframe)) {
                put(this.resolveKeyframePercent(key) / 100 * enterEndPct, keyframe[key]);
            }
        }

        if (motion) {
            const keyframe = motion.anim.calcKeyframe(base, canvasSize) as Record<string, any>;
            const keys = Object.keys(keyframe).map(key => ({ percent: this.resolveKeyframePercent(key), state: keyframe[key] }));
            const period = motionPeriodPct > 0 ? motionPeriodPct : 100;
            const motionEnd = exitStartPct;
            let cycleStart = enterEndPct;
            let guard = 0;
            while (cycleStart < motionEnd - 1e-6 && guard < 200) {
                for (const { percent, state } of keys) {
                    const p = cycleStart + percent / 100 * period;
                    if (p <= motionEnd + 1e-6) {
                        put(p, state);
                    }
                }
                cycleStart += period;
                guard += 1;
            }
            // 循环区间末尾保持基准状态，避免与出场之间出现空档
            put(motionEnd, base);
        }

        if (exit) {
            const keyframe = exit.anim.calcKeyframe(base, canvasSize) as Record<string, any>;
            for (const key of Object.keys(keyframe)) {
                put(exitStartPct + this.resolveKeyframePercent(key) / 100 * (100 - exitStartPct), keyframe[key]);
            }
        }

        const keyframe: WebCutAnimationKeyframe = {};
        const sorted = Array.from(points.entries()).sort((a, b) => a[0] - b[0]);
        for (const [percent, state] of sorted) {
            (keyframe as Record<string, any>)[`${percent}%`] = state;
        }

        // 恢复素材到初始状态后应用整段关键帧
        const { x, y, w, h, angle, opacity } = base;
        Object.assign(sprite.rect, { x, y, w, h, angle });
        sprite.opacity = opacity || 1;
        sprite.setAnimation(keyframe, { duration: total, delay: 0, iterCount: 1 });

        const result: WebCutAnimationsMap = {};
        if (enter) {
            result[WebCutAnimationType.Enter] = {
                type: WebCutAnimationType.Enter,
                name: enter.name,
                params: { duration: Math.round(enterEndPct / 100 * total), delay: 0, iterCount: 1 },
            };
        }
        if (motion) {
            result[WebCutAnimationType.Motion] = {
                type: WebCutAnimationType.Motion,
                name: motion.name,
                params: {
                    duration: Math.round(motionPeriodPct / 100 * total),
                    delay: 0,
                    iterCount: motionPeriodPct > 0 ? Math.ceil((100 - enterEndPct) / motionPeriodPct) : 0,
                },
            };
        }
        if (exit) {
            result[WebCutAnimationType.Exit] = {
                type: WebCutAnimationType.Exit,
                name: exit.name,
                params: {
                    duration: Math.round((100 - exitStartPct) / 100 * total),
                    delay: Math.round(exitStartPct / 100 * total),
                    iterCount: 1,
                },
            };
        }
        return result;
    }

    /**
     * 关闭动画管理器，释放所有动画资源
     */
    dispose(): void {
        for (const animation of this.animations.values()) {
            animation.dispose();
        }
        this.animations.clear();
    }
}
