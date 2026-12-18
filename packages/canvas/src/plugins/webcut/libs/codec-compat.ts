/**
 * WebCodecs 编解码兼容层（重点面向 Edge）。
 *
 * 背景：Edge 与 Chrome 的 WebCodecs 支持并不完全一致：
 *  - 编码：部分 H.264 档位（如 hvc1、High 5.x、Baseline 3.0）不能编码，硬编码档位会直接抛
 *    NotSupportedError，Combinator 导出流随即中断；
 *  - 解码：@webav 的 MP4Clip 遇到不支持的编码/容器（HEVC、AV1、WebM、MKV 等）时只在控制台
 *    打一条日志，不会抛错，表现就是"素材加进时间轴了，但预览黑屏、导出也失败"。
 *
 * 本模块负责：
 *  1. 能力探测（WebCodecs / 视频编码档位 / AAC）；
 *  2. 导出参数按浏览器真实支持情况回退，避免硬编码档位在 Edge 上直接失败；
 *  3. 素材解码探测 + 转码兜底（首帧解不出来时用 <video> + MediaRecorder 转成 H.264 MP4 再试）。
 */
import { MP4Clip } from '@webav/av-cliper';

/** 视频编码档位候选：画质优先 → 兼容性优先，逐个探测浏览器真实支持情况 */
const VIDEO_ENCODER_CANDIDATES = [
    'avc1.640028', // H.264 High 4.0
    'avc1.4D4028', // H.264 Main 4.0
    'avc1.4D401F', // H.264 Main 3.1
    'avc1.42E032', // H.264 Baseline 5.0（@webav 默认档位）
    'avc1.42E01F', // H.264 Baseline 3.1
];

/** 转码目标格式：H.264 + AAC 的 MP4，WebCodecs 解码最稳 */
const MP4_RECORDER_CANDIDATES = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=avc1',
    'video/mp4',
];

/** 首帧解码探测的超时时间（毫秒），超时视为解码不可用 */
const DECODE_PROBE_TIMEOUT = 20_000;

/** 当前环境是否具备 WebCodecs 编解码能力 */
export function hasWebCodecs(): boolean {
    return typeof VideoDecoder !== 'undefined'
        && typeof VideoEncoder !== 'undefined'
        && typeof VideoFrame !== 'undefined'
        && typeof AudioDecoder !== 'undefined'
        && typeof AudioEncoder !== 'undefined'
        && typeof AudioData !== 'undefined';
}

/** WebCodecs 不可用时的可读原因（可用时返回空字符串） */
export function getWebCodecsUnavailableReason(): string {
    if (hasWebCodecs()) return '';
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
        return '当前页面不是安全上下文（需 https 或 localhost），浏览器已禁用视频编解码能力，请换用 https/localhost 访问';
    }
    return '当前浏览器不支持视频编解码（WebCodecs），请升级到最新版 Edge 后重试';
}

/** 单个视频编码档位在当前环境是否可用 */
async function isVideoEncoderConfigSupported(codec: string, size: { width: number; height: number; fps: number; bitrate: number }): Promise<boolean> {
    if (typeof VideoEncoder === 'undefined') return false;
    const { width, height, fps, bitrate } = size;
    if (!width || !height) return false;
    try {
        const { supported } = await VideoEncoder.isConfigSupported({
            codec,
            width,
            height,
            framerate: fps,
            bitrate,
            // 与 @webav 内部实际下发的编码配置保持一致，避免探测通过但 configure 失败
            avc: { format: 'avc' },
            alpha: 'discard',
        } as VideoEncoderConfig);
        return !!supported;
    }
    catch {
        // 某些实现遇到不认识的档位会直接抛错，跳过继续探测
        return false;
    }
}

/** 探测当前浏览器支持的第一个视频编码档位，全部不支持时返回 null */
export async function pickVideoEncoderCodec(options: { width: number; height: number; fps?: number; bitrate?: number }): Promise<string | null> {
    const fps = options.fps ?? 30;
    const bitrate = options.bitrate ?? 5e6;
    for (const codec of VIDEO_ENCODER_CANDIDATES) {
        if (await isVideoEncoderConfigSupported(codec, { width: options.width, height: options.height, fps, bitrate })) {
            return codec;
        }
    }
    return null;
}

/** AAC 音频编码是否可用（不可用时导出必须关闭音频，否则编码器配置直接失败） */
export async function isAudioEncoderSupported(codec = 'mp4a.40.2'): Promise<boolean> {
    if (typeof AudioEncoder === 'undefined') return false;
    try {
        const { supported } = await AudioEncoder.isConfigSupported({ codec, sampleRate: 48000, numberOfChannels: 2 });
        return !!supported;
    }
    catch {
        return false;
    }
}

/**
 * 计算 Combinator 的导出参数：按当前浏览器真实支持情况选择编码档位、是否保留音频。
 * @param options.videoCodec 期望档位（用户显式选择时传入），不被支持时自动回退
 * @param options.audio 是否包含音频，音频编码不可用时自动关闭
 */
export async function resolveCombinatorOptions(options: {
    width: number;
    height: number;
    fps?: number;
    bitrate?: number;
    videoCodec?: string;
    audio?: boolean;
}) {
    const reason = getWebCodecsUnavailableReason();
    if (reason) throw new Error(reason);

    const { width, height, fps = 30, bitrate = 5e6, audio = true } = options;
    const hasVideo = width > 0 && height > 0;

    let videoCodec: string | null = null;
    if (hasVideo) {
        if (options.videoCodec && await isVideoEncoderConfigSupported(options.videoCodec, { width, height, fps, bitrate })) {
            videoCodec = options.videoCodec;
        }
        else {
            videoCodec = await pickVideoEncoderCodec({ width, height, fps, bitrate });
        }
        if (!videoCodec) {
            throw new Error('当前浏览器不支持 H.264 视频编码，无法导出。请升级 Edge 到最新版，或在「设置 → 系统和性能」中开启图形加速后重试');
        }
    }

    const audioSupported = audio ? await isAudioEncoderSupported() : true;
    // @webav 的 audio 选项只接受 false（缺省即保留音频），因此不可用时显式传 false
    const keepAudio = audio && audioSupported;
    if (audio && !audioSupported) {
        console.warn('[webcut] 当前浏览器不支持 AAC 音频编码，导出将不含音轨');
    }

    return {
        ...(videoCodec ? { videoCodec } : {}),
        ...(keepAudio ? {} : { audio: false as const }),
        fps,
        bitrate,
    };
}

/**
 * 探测 MP4Clip 能否真的解码出画面。
 * @webav 在编码不受支持时只打日志不抛错，必须主动试解一帧才能发现"黑屏"。
 */
export async function probeClipDecodable(clip: MP4Clip): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
        await clip.ready;
        const { width, height } = clip.meta;
        // 无视频轨（纯音频素材）没有画面可解码，跳过探测
        if (!width || !height) return true;

        const ret = await Promise.race([
            clip.tick(0),
            new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), DECODE_PROBE_TIMEOUT);
            }),
        ]);
        if (timer) clearTimeout(timer);
        if (!ret) return false;

        const frame = (ret as { video?: VideoFrame }).video;
        if (!frame) return false;
        // 探测帧用完即释放，避免占用显存
        try {
            frame.close();
        }
        catch {
            // 已关闭则忽略
        }
        return true;
    }
    catch (e) {
        console.warn('[webcut] 视频首帧解码失败，可能是不支持的编码（HEVC/AV1/WebM 等）', e);
        return false;
    }
    finally {
        if (timer) clearTimeout(timer);
    }
}

/** 挑选可用的 MP4 录制格式（转码兜底用） */
function pickMp4RecorderMime(): string | null {
    if (typeof MediaRecorder === 'undefined') return null;
    return MP4_RECORDER_CANDIDATES.find(mime => MediaRecorder.isTypeSupported(mime)) ?? null;
}

/**
 * 把浏览器能播放的视频转码成 H.264 MP4。
 * 用于 WebCodecs 解不了的素材（Edge 上常见于 HEVC、AV1、WebM/MKV 容器）：
 * 用 <video> 播放并实时录制，音频走 AudioContext 图，避免转码过程外放声音。
 * @param src 可直接给 <video> 的地址（blob:/data:/http(s):）
 */
export async function transcodeVideoToMp4(src: string): Promise<Blob> {
    const mime = pickMp4RecorderMime();
    if (!mime) {
        throw new Error('无法解码该视频：当前浏览器不支持 MP4 录制，无法自动转码。请先把视频转成 H.264 的 MP4 再导入');
    }

    const video = document.createElement('video');
    video.src = src;
    video.playsInline = true;
    video.preload = 'auto';
    video.style.cssText = 'position:fixed;left:-9999px;top:0;width:320px;height:auto;opacity:0;pointer-events:none;';
    document.body.appendChild(video);

    let audioCtx: AudioContext | null = null;
    let recorder: MediaRecorder | null = null;

    try {
        await new Promise<void>((resolve, reject) => {
            video.onloadedmetadata = () => resolve();
            video.onerror = () => reject(new Error('该视频无法被当前浏览器解码，无法自动转码。请先转成 H.264 的 MP4 再导入'));
        });
        if (!Number.isFinite(video.duration) || video.duration <= 0) {
            throw new Error('该视频时长信息异常，无法自动转码。请先转成 H.264 的 MP4 再导入');
        }

        // 视频轨：<video>.captureStream；音频轨：AudioContext 图（零增益接扬声器，录制但不外放）
        const stream = (video as HTMLVideoElement & { captureStream: (fps?: number) => MediaStream }).captureStream(30);
        let audioTrack: MediaStreamTrack | null = null;
        try {
            const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
            if (AudioCtor) {
                audioCtx = new AudioCtor();
                const source = audioCtx.createMediaElementSource(video);
                const dest = audioCtx.createMediaStreamDestination();
                const silentGain = audioCtx.createGain();
                silentGain.gain.value = 0;
                source.connect(dest);
                source.connect(silentGain);
                silentGain.connect(audioCtx.destination);
                video.muted = false;
                await audioCtx.resume().catch(() => {});
                audioTrack = dest.stream.getAudioTracks()[0] ?? null;
            }
        }
        catch {
            audioTrack = null;
        }

        const tracks: MediaStreamTrack[] = [...stream.getVideoTracks()];
        if (audioTrack) tracks.push(audioTrack);
        const combined = new MediaStream(tracks);

        const chunks: BlobPart[] = [];
        const recording = new MediaRecorder(combined, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
        recorder = recording;
        const done = new Promise<Blob>((resolve, reject) => {
            recording.ondataavailable = (ev) => {
                if (ev.data.size) chunks.push(ev.data);
            };
            recording.onstop = () => resolve(new Blob(chunks, { type: 'video/mp4' }));
            recording.onerror = () => reject(new Error('自动转码失败，请先转成 H.264 的 MP4 再导入'));
        });

        recording.start(1000);
        await video.play();
        // 等待播放结束；兜底超时避免异常素材让流程卡死
        await new Promise<void>((resolve) => {
            const guard = setTimeout(resolve, (Number.isFinite(video.duration) ? video.duration : 60) * 1000 + 15_000);
            video.onended = () => {
                clearTimeout(guard);
                resolve();
            };
        });
        recording.stop();

        const blob = await done;
        if (!blob.size) {
            throw new Error('自动转码失败，请先转成 H.264 的 MP4 再导入');
        }
        return blob;
    }
    finally {
        try {
            if (recorder && recorder.state !== 'inactive') recorder.stop();
        }
        catch {
            // 已停止则忽略
        }
        video.pause();
        video.removeAttribute('src');
        video.remove();
        try {
            await audioCtx?.close();
        }
        catch {
            // 关闭失败忽略
        }
    }
}

/**
 * 创建 MP4Clip 并确保它能真的解出画面；解不出时自动转码成 H.264 MP4 再试一次。
 * @param input.file 本地素材（File/Blob），优先使用
 * @param input.url 远程素材地址，没有 file 时使用
 * @param input.options 传给 MP4Clip 的选项（音量/是否解码音频等）
 */
export async function createDecodableVideoClip(input: {
    file?: Blob;
    url?: string;
    options?: Record<string, unknown>;
}): Promise<MP4Clip> {
    const { file, url } = input;
    const options = (input.options ?? {}) as ConstructorParameters<typeof MP4Clip>[1];
    if (!file && !url) throw new Error('视频素材为空');

    const createClip = async (source: Blob | string) => {
        if (source instanceof Blob) return new MP4Clip(source.stream(), options);
        const res = await fetch(source);
        return new MP4Clip(res.body!, options);
    };

    const clip = await createClip(file ?? url!);
    if (await probeClipDecodable(clip)) return clip;

    // 首帧解不出来：多半是编码/容器不被 WebCodecs 支持，转成 H.264 MP4 再试一次
    clip.destroy();
    const objectUrl = file ? URL.createObjectURL(file) : '';
    try {
        const transcoded = await transcodeVideoToMp4(objectUrl || url!);
        const retry = new MP4Clip(transcoded.stream(), options);
        if (await probeClipDecodable(retry)) return retry;
        retry.destroy();
    }
    finally {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
    }

    throw new Error('无法解码该视频：当前浏览器不支持其编码格式（常见为 HEVC/H.265、AV1 或 WebM/MKV 容器），自动转码也未成功。请先把视频转成 H.264 的 MP4 再导入');
}
