import { ChatModelId, LlmBackend } from '../types/enums';
import type {
    ChatModel,
    GpuAdapter,
    GpuNavigator,
    MobileNavigator,
} from '../types';

/** Default model probed once */
let defaultModel: Promise<ChatModelId | undefined> | undefined;

const
    /** GPU adapter request timeout */
    gpuProbeTimeout = 3000,
    /** Gap before adapter retry */
    gpuRetryDelay = 250,
    llmModels: ChatModel[] = [
        {
            id: ChatModelId.qwen3_vl_2b,
            backend: LlmBackend.cpu,
            reasoning: true,
            context: 8192,
            vision: { context: 128, cell: 32 },
            model: {
                repo: `Qwen/Qwen3-VL-2B-Thinking-GGUF`,
                file: `Qwen3VL-2B-Thinking-Q4_K_M.gguf`,
                revision: `76646427920e08bd278e46af11c5db8532e6a657`,
            },
            mmproj: {
                repo: `Qwen/Qwen3-VL-2B-Thinking-GGUF`,
                file: `mmproj-Qwen3VL-2B-Thinking-Q8_0.gguf`,
                revision: `76646427920e08bd278e46af11c5db8532e6a657`,
            },
        },
        {
            id: ChatModelId.qwen3_vl_2b_instruct,
            backend: LlmBackend.cpu,
            context: 8192,
            vision: { context: 128, cell: 32 },
            model: {
                repo: `unsloth/Qwen3-VL-2B-Instruct-GGUF`,
                file: `Qwen3-VL-2B-Instruct-Q4_K_M.gguf`,
                revision: `8dcb98e52a1d1d02dce9249e5ab15bae8121c666`,
            },
            mmproj: {
                repo: `Qwen/Qwen3-VL-2B-Instruct-GGUF`,
                file: `mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf`,
                revision: `52d6c8ffea26cc873ac5ad116f8631268d7eb503`,
            },
        },
        {
            id: ChatModelId.qwen3_8_1b,
            backend: LlmBackend.cpu,
            reasoning: true,
            context: 8192,
            vision: { context: 128, cell: 32 }, // max context 576, reduced for speed gain
            model: {
                repo: `khazarai/Qwen3.8-max-Reasoning-Distilled-GGUF`,
                file: `Qwen3.5-0.8B.Q4_K_M.gguf`,
                revision: `bfbfddc0f9d2d9ca99129fe9e781e9f5bb0dcb8c`,
            },
            mmproj: {
                repo: `khazarai/Qwen3.8-max-Reasoning-Distilled-GGUF`,
                file: `Qwen3.5-0.8B.F16-mmproj.gguf`,
                revision: `bfbfddc0f9d2d9ca99129fe9e781e9f5bb0dcb8c`,
            },
        },
        {
            // text-only CPU QAT build
            id: ChatModelId.gemma4_e2b_qat,
            backend: LlmBackend.cpu,
            reasoning: true,
            context: 8192,
            model: {
                repo: `unsloth/gemma-4-E2B-it-qat-GGUF`,
                file: `gemma-4-E2B-it-qat-UD-Q4_K_XL.gguf`,
                revision: `66a399f68ddd113b06dff02fca9523e55465d11d`,
            },
        },
        {
            // text-only web build
            id: ChatModelId.gemma4_e2b_web,
            backend: LlmBackend.gpu,
            reasoning: true,
            context: 32768,
            model: {
                repo: `litert-community/gemma-4-E2B-it-litert-lm`,
                file: `gemma-4-E2B-it-web.litertlm`,
                revision: `3d48132a00cf76de57d926de30f5c5c5ed9b8c0d`,
            },
        },
        {
            // text-only 2B GPU
            id: ChatModelId.qwen3_5_2b,
            backend: LlmBackend.gpu,
            context: 4096,
            model: {
                repo: `litert-community/Qwen3.5-2B`,
                file: `Qwen3.5-2B_int8.litertlm`,
                revision: `ab919e9d348ec29deb9b5c3c9c559dd50a3a147d`,
            },
        },
        {
            // text-only 2B GPU
            id: ChatModelId.minicpm5_2b,
            backend: LlmBackend.gpu,
            reasoning: true,
            context: 4096,
            model: {
                repo: `litert-community/MiniCPM5-2B`,
                file: `MiniCPM5-2B_int4.litertlm`,
                revision: `ad9c1b589c56dd3f442788ac4271d43983de6fb3`,
            },
        },
    ],
    /** CPU context window, 8k tokens */
    cpuContextWindow = 8192, // max 262_400
    /** Phone CPU window, 4096 tokens */
    mobileCpuContextWindow = 4096, // max 32_768
    /** GPU context window, 32k tokens */
    litertContextWindow = 32768, // max 32_768
    /** Phone GPU window, 16k tokens */
    mobileLitertContextWindow = 16384, // max 32_768
    /** Whether this client is mobile */
    mobileDevice = (nav?: MobileNavigator): boolean => {
        const client = nav ?? (typeof navigator == `undefined`
            ? undefined
            : navigator as MobileNavigator);
        if (!client) return false;
        if (typeof client.userAgentData?.mobile == `boolean`)
            return client.userAgentData.mobile;
        const agent = client.userAgent || ``;
        return /Android|iPhone|iPad|iPod|Mobile/i.test(agent)
            || (/Macintosh/.test(agent) && client.maxTouchPoints > 1);
    },
    /** Context window of one model */
    contextWindow = (model: ChatModel): number => {
        const
            mobile = mobileDevice(),
            gpuWindow = mobile
                ? mobileLitertContextWindow
                : litertContextWindow,
            cpuWindow = mobile
                ? mobileCpuContextWindow
                : cpuContextWindow,
            window = model.backend == LlmBackend.gpu
                ? gpuWindow
                : cpuWindow;
        return model.context ? Math.min(model.context, window) : window;
    },
    /** Find catalog entry by id */
    findLlmModel = (id?: string): ChatModel | undefined => {
        // deprecated ids map current
        const resolved =
            id == ChatModelId.gemma4_e2b_limited
                || id == ChatModelId.internvl3_5_2b
                ? ChatModelId.gemma4_e2b_web

                : id == ChatModelId.qwen3_5_4b
                    ? ChatModelId.qwen3_5_2b

                    : id == ChatModelId.qwen3_vl_2b_instruct_q3
                        ? ChatModelId.qwen3_vl_2b_instruct

                        : id;
        return resolved
            ? llmModels.find(model => model.id == resolved)
            : undefined;
    },
    /** Whether adapter is hardware */
    usableGpu = (adapter: GpuAdapter): boolean =>
        adapter.info?.isFallbackAdapter !== true
        && adapter.isFallbackAdapter !== true,
    /** Adapter probe timeout marker */
    gpuTimeout = Symbol(`gpu-timeout`),
    /** Request adapter, retrying startup null */
    requestGpuAdapter = async (
        gpu: NonNullable<GpuNavigator[`gpu`]>,
    ): Promise<GpuAdapter | null | undefined> => {
        const
            /** Request one adapter */
            ask = (options?: {
                powerPreference?: `low-power` | `high-performance`,
            }) => gpu.requestAdapter(options).catch(() => null);
        // hint can hide hardware
        let adapter = await ask({ powerPreference: `high-performance` });
        if (!adapter) adapter = await ask();
        // early null precedes GPU start
        if (!adapter) {
            await new Promise(resolve => setTimeout(resolve, gpuRetryDelay));
            adapter = await ask();
        };
        return adapter;
    },
    /** Whether browser has WebGPU adapter */
    gpuAdapter = async (force = false): Promise<boolean> => {
        const gpu = typeof navigator == `undefined`
            ? undefined
            : (navigator as GpuNavigator).gpu;
        if (!gpu) return false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const adapter = await Promise.race([
                requestGpuAdapter(gpu),
                new Promise<typeof gpuTimeout>(resolve => {
                    timer = setTimeout(
                        () => resolve(gpuTimeout),
                        gpuProbeTimeout,
                    );
                }),
            ]) as GpuAdapter | null | undefined | typeof gpuTimeout;
            // slow adapter still counts
            if (adapter === gpuTimeout) return true;
            return !!adapter && (force || usableGpu(adapter));
        } catch { return false; }
        finally { if (timer) clearTimeout(timer); };
    },
    /** Default model, GPU when available */
    defaultLlmModel = async (): Promise<ChatModelId | undefined> => {
        if (defaultModel) return await defaultModel;
        // only GPU stays cached
        if (!await gpuAdapter()) return ChatModelId.qwen3_vl_2b;
        defaultModel = Promise.resolve(ChatModelId.gemma4_e2b_web);
        return ChatModelId.gemma4_e2b_web;
    },
    /** Resolve requested model or default */
    resolveLlmModel = async (id?: ChatModelId): Promise<ChatModel | undefined> =>
        findLlmModel(id ?? await defaultLlmModel()),
    /** Whether a model accepts images */
    supportsImages = (model: ChatModel): boolean => (model.vision?.context ?? 0) > 0,
    /** Whether a model accepts audio */
    supportsAudio = (model: ChatModel): boolean => (model.audio ?? 0) > 0;

export {
    llmModels,
    cpuContextWindow,
    mobileCpuContextWindow,
    litertContextWindow,
    mobileLitertContextWindow,
    contextWindow,
    mobileDevice,
    findLlmModel,
    gpuAdapter,
    defaultLlmModel,
    resolveLlmModel,
    supportsImages,
    supportsAudio,
};
