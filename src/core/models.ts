import { ChatModelId } from '../types/enums';
import type {
    ChatModel,
    GpuAdapter,
    GpuNavigator,
    MobileNavigator,
} from '../types';

/** Default model probed once */
let defaultModel: Promise<ChatModelId | undefined> | undefined;

const
    /** WebGPU adapter probe timeout */
    gpuProbeTimeout = 1500,
    llmModels: ChatModel[] = [
        {
            id: ChatModelId.qwen3_vl_2b,
            reasoning: true,
            cpu: {
                repo: `Qwen/Qwen3-VL-2B-Thinking-GGUF`,
                file: `Qwen3VL-2B-Thinking-Q4_K_M.gguf`,
                revision: `76646427920e08bd278e46af11c5db8532e6a657`,
                mmproj: {
                    file: `mmproj-Qwen3VL-2B-Thinking-Q8_0.gguf`,
                    revision: `76646427920e08bd278e46af11c5db8532e6a657`,
                },
            },
        },
        {
            id: ChatModelId.qwen3_vl_2b_instruct,
            reasoning: false,
            cpu: {
                repo: `unsloth/Qwen3-VL-2B-Instruct-GGUF`,
                file: `Qwen3-VL-2B-Instruct-Q4_K_M.gguf`,
                revision: `8dcb98e52a1d1d02dce9249e5ab15bae8121c666`,
                mmproj: {
                    repo: `Qwen/Qwen3-VL-2B-Instruct-GGUF`,
                    file: `mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf`,
                    revision: `52d6c8ffea26cc873ac5ad116f8631268d7eb503`,
                },
            },
        },
        {
            // smaller instruct build
            id: ChatModelId.qwen3_vl_2b_instruct_q3,
            reasoning: false,
            cpu: {
                repo: `unsloth/Qwen3-VL-2B-Instruct-GGUF`,
                file: `Qwen3-VL-2B-Instruct-Q3_K_M.gguf`,
                revision: `8dcb98e52a1d1d02dce9249e5ab15bae8121c666`,
                mmproj: {
                    repo: `Qwen/Qwen3-VL-2B-Instruct-GGUF`,
                    file: `mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf`,
                    revision: `52d6c8ffea26cc873ac5ad116f8631268d7eb503`,
                },
            },
        },
        {
            // text-only CPU QAT build
            id: ChatModelId.gemma4_e2b_qat,
            reasoning: true,
            cpu: {
                repo: `unsloth/gemma-4-E2B-it-qat-GGUF`,
                file: `gemma-4-E2B-it-qat-UD-Q4_K_XL.gguf`,
                revision: `66a399f68ddd113b06dff02fca9523e55465d11d`,
            },
        },
        {
            // text-only GPU build
            id: ChatModelId.gemma4_e2b_limited,
            reasoning: true,
            litert: {
                repo: `litert-community/gemma-4-E2B-it-litert-lm`,
                file: `gemma-4-E2B-it-gpu.litertlm`,
                // pinned before web build
                revision: `3d48132a00cf76de57d926de30f5c5c5ed9b8c0d`,
                vision: false,
                audio: false,
            },
        },
        {
            // text-only web build
            id: ChatModelId.gemma4_e2b_web,
            reasoning: true,
            litert: {
                repo: `litert-community/gemma-4-E2B-it-litert-lm`,
                file: `gemma-4-E2B-it-web.litertlm`,
                // pinned web build
                revision: `3d48132a00cf76de57d926de30f5c5c5ed9b8c0d`,
                vision: false,
                audio: false,
            },
        },
        {
            // text-only 2B GPU
            id: ChatModelId.qwen3_5_2b,
            reasoning: false,
            litert: {
                repo: `litert-community/Qwen3.5-2B`,
                file: `Qwen3.5-2B_int8.litertlm`,
                revision: `ab919e9d348ec29deb9b5c3c9c559dd50a3a147d`,
                context: 4096,
                vision: false,
                audio: false,
            },
        },
        {
            // text-only 4B GPU
            id: ChatModelId.qwen3_5_4b,
            reasoning: true,
            litert: {
                repo: `litert-community/Qwen3.5-4B`,
                file: `Qwen3.5-4B_mixed_int4_gpu_composite_v0190.litertlm`,
                revision: `fbb2224ddec0ae5e4c834547c2e2fc326736477a`,
                context: 4096,
                vision: false,
                audio: false,
            },
        },
        {
            // text-only 2B GPU
            id: ChatModelId.minicpm5_2b,
            reasoning: true,
            litert: {
                repo: `litert-community/MiniCPM5-2B`,
                file: `MiniCPM5-2B_int4.litertlm`,
                revision: `ad9c1b589c56dd3f442788ac4271d43983de6fb3`,
                context: 4096,
                vision: false,
                audio: false,
            },
        },
        {
            // vision 2B GPU
            id: ChatModelId.internvl3_5_2b,
            reasoning: false,
            litert: {
                repo: `litert-community/InternVL3_5-2B`,
                file: `model.litertlm`,
                revision: `1779652e5c421462d35583c4218864404154fbc9`,
                context: 2048,
                visionTokens: 256,
                vision: true,
                audio: false,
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
            litert = model.litert;
        if (litert) {
            const gpuWindow = mobile
                ? mobileLitertContextWindow
                : litertContextWindow;
            return litert.context
                ? Math.min(litert.context, gpuWindow)
                : gpuWindow;
        }
        return mobile ? mobileCpuContextWindow : cpuContextWindow;
    },
    /** Find catalog entry by id */
    findLlmModel = (id?: string): ChatModel | undefined =>
        id ? llmModels.find(model => model.id == id) : undefined,
    /** Whether adapter is hardware */
    usableGpu = (adapter: GpuAdapter): boolean =>
        adapter.info?.isFallbackAdapter !== true
        && adapter.isFallbackAdapter !== true,
    /** Whether browser has WebGPU adapter */
    gpuAdapter = async (force = false): Promise<boolean> => {
        const gpu = typeof navigator == `undefined`
            ? undefined
            : (navigator as GpuNavigator).gpu;
        if (!gpu) return false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const adapter = await Promise.race([
                gpu.requestAdapter({
                    powerPreference: `high-performance`,
                }),
                new Promise<undefined>(resolve => {
                    timer = setTimeout(() => resolve(undefined), gpuProbeTimeout);
                }),
            ]) as GpuAdapter | null | undefined;
            return !!adapter && (force || usableGpu(adapter));
        } catch { return false; }
        finally { if (timer) clearTimeout(timer); };
    },
    /** Default model, GPU when available */
    defaultLlmModel = async (): Promise<ChatModelId | undefined> => {
        if (!defaultModel)
            defaultModel = (async () => (await gpuAdapter()
                ? ChatModelId.gemma4_e2b_limited
                : ChatModelId.qwen3_vl_2b))();
        return await defaultModel;
    },
    /** Resolve requested model or default */
    resolveLlmModel = async (id?: ChatModelId): Promise<ChatModel | undefined> =>
        findLlmModel(id ?? await defaultLlmModel()),
    /** Whether a model accepts images */
    supportsImages = (model: ChatModel): boolean =>
        !!model.cpu?.mmproj || model.litert?.vision === true,
    /** Whether a model accepts audio */
    supportsAudio = (model: ChatModel): boolean =>
        !!model.cpu?.mmproj?.audio || model.litert?.audio === true;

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
