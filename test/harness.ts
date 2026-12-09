// Browser test harness for @degreesign/chat.
import * as entry from "../src/index";
import {
    clearModelCache,
    createChat,
    preloadModel,
} from "../src/index";import { createChatOn, createPreloadOn } from "../src/chat/chat";
import {
    createDescribeImageOn,
    createDescriptionEnhancedOn,
    describeImage,
    describeModelId,
    descriptionEnhanced,
    imageReplyTokens,
    imageTranslateTokens,
} from "../src/describe/describe";
import {
    createDescribeImagesOn,
    createDescribeTranslatedOn,
} from "../src/describe/deprecated";
import { createRuntime } from "../src/chat/service";
import {
    buildMessages,
    createThinkSplitter,
    defaultLlmLimits,
    hasAudio,
    hasImages,
    modelUrl,
    replyOptions,
    resolveLlmLimits,
    runEngineChat,
    streamReply,
} from "../src/engines/engine";
import {
    contextWindow,
    cpuContextWindow,
    defaultLlmModel,
    findLlmModel,
    gpuAdapter,
    litertContextWindow,
    llmModels,
    mobileCpuContextWindow,
    mobileDevice,
    mobileLitertContextWindow,
    resolveLlmModel,
    supportsAudio,
    supportsImages,
} from "../src/core/models";
import {
    cpuFiles,
    storedBlobs,
    streamBlobs,
    tailBlob,
    toWllamaMessages,
    visionLimits,
} from "../src/engines/wllama";
import { heuristicThreads } from "../src/engines/threads";
import {
    cacheModel,
    continuesHistory,
    gpuShare,
    litertSettings,
    maxRestMs,
    releaseDevice,
    restFor,
    streamLitert,
    throttledDevice,
    toLitertMessages,
} from "../src/engines/litert";
import {
    chainParts,
    createModelStore,
    isQuotaError,
    isStoreError,
    resumePlan,
} from "../src/engines/store";
import {
    gpuImageSize,
    tokenSlack,
    visionSize,
    contentBuffer,
    resizeImageUrl,
    resizeImages,
} from "../src/engines/images";
import {
    ChatModelId,
    ChatPreloadField,
    ChatStatus,
    BuiltinTool,
    DescriptionEnhancedStage,
    EstimateOperation,
    LlmBackend,
    LlmPhase,
    LlmRole,
    LlmStatus,
    WebSearchProvider,
} from "../src/types/enums";
import {
    estimateReport,
    recordEstimate,
    resetEstimates,
} from "../src/describe/estimate";
import { imageNote, imageSystem } from "../src/describe/prompts";
import {
    builtinTools,
    calculateTool,
    currencyTool,
    webSearchTool,
} from "../src/tools";
import {
    calculate,
    evaluateExpression,
    normalizeExpression,
} from "../src/tools/calculator";
import {
    duckDuckGoResults,
    searchSettings,
    wikipediaResults,
} from "../src/tools/search";
import {
    convert,
    resetPrices,
    sectionsFor,
} from "../src/tools/currency";
import {
    clampNumber,
    decodeEntity,
    plainText,
} from "../src/tools/text";
import type {
    ChatMessage,
    ChatModel,
    ChatStatusSnapshot,
    ChatTool,
    EstimateReport,
    EngineChatParams,
    EngineMessage,
    ImageSize,
    LitertEngine,
    LitertModule,
    LitertSession,
    PriceSnapshot,
} from "../src/types";
import type { FakeEngineOptions } from "./fixtures.js";
import { createFakeEngine } from "./fixtures.js";

/** One test outcome. */
interface Outcome {
    name: string;
    ok: boolean;
    error?: string;
}

const
    outcomes: Outcome[] = [],
    testStore = createModelStore(`ds-chat-test-store`),
    cpuStore = createModelStore(`wllama-store`),
    sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
    /** Run one test, record outcome */
    test = async (name: string, run: () => void | Promise<void>) => {
        try {
            await run();
            outcomes.push({ name, ok: true });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            outcomes.push({ name, ok: false, error: message });
        }
    },
    assert = (condition: unknown, message: string): void => {
        if (!condition) throw new Error(message);
    },
    assertEqual = (actual: unknown, expected: unknown, label: string): void => {
        if (actual !== expected)
            throw new Error(`${label}: expected ${String(expected)} got ${String(actual)}`);
    },
    /** Promise the test resolves */
    deferred = () => {
        let resolve = () => { };
        const promise = new Promise<void>(result => { resolve = result; });
        return { promise, resolve };
    },
    /** Poll until a condition holds */
    waitFor = async (check: () => boolean, label: string) => {
        for (let i = 0; i < 100; i++) {
            if (check()) return;
            await sleep(2);
        };
        throw new Error(`${label}: timed out`);
    },
    /** Resolve one catalog model */
    modelOf = (id: ChatModelId): ChatModel => {
        const model = findLlmModel(id);
        if (!model) throw new Error(`missing model ${id}`);
        return model;
    },
    /** Build runtime over fake engine */
    runtimeWith = (options: FakeEngineOptions = {}) => {
        const
            backend = options.backend ?? LlmBackend.cpu,
            engine = createFakeEngine({ backend, ...options }),
            runtime = createRuntime({
                engines: backend == LlmBackend.gpu
                    ? { litert: engine.engine }
                    : { cpu: engine.engine },
                backend,
            });
        return { ...engine, runtime };
    },
    /** One-shot chat, fake CPU engine */
    chatWith = (options: FakeEngineOptions = {}) => {
        const base = runtimeWith(options);
        return { ...base, chat: createChatOn(base.runtime) };
    },
    userMessage = (content: string): ChatMessage => ({
        role: LlmRole.user,
        content,
    }),
    /** Consume one fake engine stream. */
    streamOf = (...chunks: unknown[]) => (async function* () {
        for (const chunk of chunks) yield chunk;
    })(),
    /** Real JPEG, centered square */
    paintImage = (width: number, height: number): string => {
        const canvas = document.createElement(`canvas`);
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext(`2d`);
        if (!context) throw new Error(`canvas unavailable`);
        context.fillStyle = `#c00`;
        context.fillRect(0, 0, width, height);
        const side = Math.min(width, height);
        context.fillStyle = `#0a0`;
        context.fillRect(
            (width - side) / 2,
            (height - side) / 2,
            side,
            side,
        );
        return canvas.toDataURL(`image/jpeg`, 0.95);
    },
    /** Run test with stubbed fetch */
    withFetch = async (
        impl: typeof fetch,
        run: () => Promise<void>,
    ): Promise<void> => {
        const original = globalThis.fetch;
        globalThis.fetch = impl;
        try { await run(); } finally { globalThis.fetch = original; };
    },
    /** One JSON response, stubbed fetch */
    jsonResponse = (body: unknown, status = 200): Response =>
        new Response(JSON.stringify(body), {
            status,
            headers: { 'content-type': `application/json` },
        }),
    /** Failure message, empty when resolved */
    errorOf = async (run: () => Promise<unknown>): Promise<string> => {
        try {
            await run();
            return ``;
        } catch (error) {
            return (error as Error).message;
        };
    },
    /** Stub clock, restore after test */
    withClock = (start: number): {
        now: () => number,
        at: (value: number) => void,
        done: () => void,
    } => {
        const
            original = Date.now,
            state = { value: start };
        Date.now = () => state.value;
        return {
            now: () => state.value,
            at: value => { state.value = value; },
            done: () => { Date.now = original; },
        };
    },
    /** Price cache storage key */
    priceStorageKey = `degreesign-chat-prices-v1`,
    /** Drop the stored price cache. */
    clearPriceStorage = () => {
        try { localStorage.removeItem(priceStorageKey); } catch { };
    },
    /** One registry test tool */
    toolNamed = (name: string, execute?: ChatTool[`execute`]): ChatTool => ({
        name,
        description: `${name} tool`,
        parameters: { type: `object`, properties: {} },
        execute: execute ?? (() => `ok`),
    }),
    /** Test with stubbed WebGPU adapter */
    withGpu = async (
        run: () => Promise<void>,
        adapter: unknown = { info: { vendor: `test`, architecture: `test` } },
    ): Promise<void> => {
        const
            nav = navigator as Navigator & {
                gpu?: { requestAdapter: () => Promise<unknown> },
            },
            hadGpu = Object.prototype.hasOwnProperty.call(nav, `gpu`),
            original = nav.gpu;
        Object.defineProperty(nav, `gpu`, {
            configurable: true,
            value: adapter === null
                ? undefined
                : { requestAdapter: async () => adapter },
        });
        try { await run(); } finally {
            if (hadGpu)
                Object.defineProperty(nav, `gpu`, {
                    configurable: true,
                    value: original,
                });
            else delete nav.gpu;
        };
    };

const definitions: Array<{
    name: string;
    run: () => void | Promise<void>;
}> = [
        {
            name: `exports`,
            run: () => {
                assertEqual(typeof createChat, `function`, `createChat`);
                assertEqual(typeof preloadModel, `function`, `preloadModel`);
                assertEqual(typeof clearModelCache, `function`, `clearModelCache`);
                assertEqual(typeof describeImage, `function`, `describeImage`);
                assertEqual(
                    typeof descriptionEnhanced,
                    `function`,
                    `descriptionEnhanced`,
                );
                assertEqual(
                    typeof entry.describeImages,
                    `function`,
                    `deprecated describeImages`,
                );
                assertEqual(
                    typeof entry.describeTranslated,
                    `function`,
                    `deprecated describeTranslated`,
                );
                assertEqual(imageReplyTokens, 128, `imageReplyTokens`);
                assertEqual(imageTranslateTokens, 256, `imageTranslateTokens`);
                assertEqual(typeof createChatOn, `function`, `createChatOn`);
                assertEqual(typeof createPreloadOn, `function`, `createPreloadOn`);
                assertEqual(typeof createRuntime, `function`, `createRuntime`);
                const names = Object.keys(entry).sort();
                assertEqual(
                    names.join(`,`),
                    [
                        `BuiltinTool`,
                        `ChatModelId`,
                        `ChatPreloadField`,
                        `ChatStatus`,
                        `DescriptionEnhancedStage`,
                        `EstimateOperation`,
                        `LlmBackend`,
                        `LlmPhase`,
                        `LlmRole`,
                        `LlmStatus`,
                        `WebSearchProvider`,
                        `builtinTools`,
                        `calculateTool`,
                        `clearModelCache`,
                        `createChat`,
                        `currencyTool`,
                        `describeImage`,
                        `describeImages`,
                        `describeModelId`,
                        `describeTranslated`,
                        `descriptionEnhanced`,
                        `gpuAdapter`,
                        `imageReplyTokens`,
                        `preloadModel`,
                        `translateTags`,
                        `webSearchTool`,
                    ].join(`,`),
                    `public names`,
                );
                assertEqual(`createChatOn` in entry, false, `internal chat factory`);
                assertEqual(
                    `createDescriptionEnhancedOn` in entry,
                    false,
                    `internal enhance factory`,
                );
                assertEqual(ChatStatus.online, 0, `online`);
                assertEqual(ChatStatus.away, 1, `away`);
                assertEqual(ChatStatus.offline, 2, `offline`);
                assertEqual(LlmStatus.ready, 2, `ready`);
                assertEqual(LlmBackend.cpu, `cpu`, `cpu backend`);
                assertEqual(LlmBackend.gpu, `gpu`, `gpu backend`);
                assertEqual(LlmPhase.download, `download`, `download phase`);
                assertEqual(LlmRole.assistant, `assistant`, `assistant role`);
                assertEqual(
                    ChatPreloadField.logging,
                    `logging`,
                    `preload field`,
                );
                assertEqual(
                    DescriptionEnhancedStage.tags,
                    `tags`,
                    `enhance stage`,
                );
                assertEqual(
                    EstimateOperation.tags,
                    `tags`,
                    `estimate operation`,
                );
                assertEqual(ChatModelId.qwen3_vl_2b, `qwen3-vl-2b`, `qwen id`);
                assertEqual(
                    ChatModelId.qwen3_vl_2b_instruct,
                    `qwen3-vl-2b-instruct`,
                    `qwen instruct id`,
                );
                assertEqual(
                    ChatModelId.qwen3_8_1b,
                    `qwen3.8-0.8b`,
                    `distilled qwen id`,
                );
                assertEqual(
                    ChatModelId.qwen3_vl_2b_instruct_q3,
                    `qwen3-vl-2b-instruct-q3`,
                    `deprecated instruct q3 id`,
                );
                assertEqual(
                    ChatModelId.gemma4_e2b_limited,
                    `gemma4-e2b-limited`,
                    `deprecated gemma id`,
                );
                assertEqual(
                    ChatModelId.gemma4_e2b_web,
                    `gemma4-e2b-web`,
                    `web gemma id`,
                );
                assertEqual(
                    ChatModelId.qwen3_5_2b,
                    `qwen3.5-2b`,
                    `qwen35 small id`,
                );
                assertEqual(
                    ChatModelId.qwen3_5_4b,
                    `qwen3.5-4b`,
                    `deprecated qwen35 id`,
                );
                assertEqual(
                    ChatModelId.minicpm5_2b,
                    `minicpm5-2b`,
                    `minicpm5 id`,
                );
                assertEqual(
                    ChatModelId.internvl3_5_2b,
                    `internvl3.5-2b`,
                    `deprecated custom id`,
                );
                assertEqual(BuiltinTool.websearch, `websearch`, `websearch tool`);
                assertEqual(BuiltinTool.calculate, `calculate`, `calculate tool`);
                assertEqual(BuiltinTool.currency, `currency`, `currency tool`);
                assertEqual(
                    WebSearchProvider.wikipedia,
                    `wikipedia`,
                    `wikipedia provider`,
                );
                assertEqual(
                    WebSearchProvider.duckduckgo,
                    `duckduckgo`,
                    `duckduckgo provider`,
                );
            },
        },
        {
            name: `models/catalog`,
            run: () => {
                assertEqual(llmModels.length, 7, `catalog size`);
                for (const model of llmModels)
                    assertEqual(
                        typeof model.context,
                        `number`,
                        `model context`,
                    );
                assertEqual(cpuContextWindow, 8192, `cpu window`);
                assertEqual(litertContextWindow, 32768, `gpu window`);
                assertEqual(
                    litertContextWindow % 1024,
                    0,
                    `gpu window step`,
                );
                assertEqual(
                    modelOf(ChatModelId.qwen3_vl_2b).reasoning,
                    true,
                    `qwen reasoning`,
                );
                assertEqual(
                    modelOf(ChatModelId.qwen3_vl_2b).context,
                    8192,
                    `qwen ctx`,
                );
                assertEqual(
                    modelOf(ChatModelId.qwen3_vl_2b).mmproj?.file,
                    `mmproj-Qwen3VL-2B-Thinking-Q8_0.gguf`,
                    `vision projector`,
                );
                assertEqual(
                    supportsImages(modelOf(ChatModelId.qwen3_vl_2b)),
                    true,
                    `cpu images`,
                );
                assertEqual(
                    supportsAudio(modelOf(ChatModelId.qwen3_vl_2b)),
                    false,
                    `cpu no audio`,
                );
                const instruct = modelOf(ChatModelId.qwen3_vl_2b_instruct);
                assertEqual(instruct.reasoning, undefined, `instruct no thinking`);
                assertEqual(
                    instruct.model.repo,
                    `unsloth/Qwen3-VL-2B-Instruct-GGUF`,
                    `instruct repo`,
                );
                assertEqual(
                    instruct.model.file,
                    `Qwen3-VL-2B-Instruct-Q4_K_M.gguf`,
                    `instruct file`,
                );
                assertEqual(
                    instruct.mmproj?.repo,
                    `Qwen/Qwen3-VL-2B-Instruct-GGUF`,
                    `instruct projector repo`,
                );
                assertEqual(
                    instruct.mmproj?.file,
                    `mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf`,
                    `instruct projector`,
                );
                assertEqual(supportsImages(instruct), true, `instruct images`);
                const distilled = modelOf(ChatModelId.qwen3_8_1b);
                assertEqual(distilled.reasoning, true, `distilled reasoning`);
                assertEqual(distilled.vision?.context, 576, `distilled vision`);
                assertEqual(distilled.vision?.cell, 32, `distilled cell`);
                assertEqual(
                    distilled.model.repo,
                    `khazarai/Qwen3.8-max-Reasoning-Distilled-GGUF`,
                    `distilled repo`,
                );
                assertEqual(
                    distilled.model.file,
                    `Qwen3.5-0.8B.Q4_K_M.gguf`,
                    `distilled file`,
                );
                assertEqual(
                    distilled.mmproj?.file,
                    `Qwen3.5-0.8B.F16-mmproj.gguf`,
                    `distilled projector`,
                );
                assertEqual(supportsImages(distilled), true, `distilled images`);
                assertEqual(distilled.context, 8192, `distilled ctx`);
                assertEqual(
                    contextWindow(distilled),
                    8192,
                    `distilled window`,
                );
                assertEqual(
                    supportsAudio(distilled),
                    false,
                    `distilled no audio`,
                );
                const web = modelOf(ChatModelId.gemma4_e2b_web);
                assertEqual(web.reasoning, true, `web reasoning`);
                assertEqual(
                    web.model.repo,
                    `litert-community/gemma-4-E2B-it-litert-lm`,
                    `web repo`,
                );
                assertEqual(
                    web.model.file,
                    `gemma-4-E2B-it-web.litertlm`,
                    `web file`,
                );
                assertEqual(web.context, 32768, `web ctx`);
                assertEqual(supportsImages(web), false, `web images`);
                assertEqual(supportsAudio(web), false, `web audio support`);
                const qwenSmall = modelOf(ChatModelId.qwen3_5_2b);
                assertEqual(qwenSmall.reasoning, undefined, `qwen35 small thinking`);
                assertEqual(
                    qwenSmall.model.file,
                    `Qwen3.5-2B_int8.litertlm`,
                    `qwen35 small file`,
                );
                assertEqual(qwenSmall.context, 4096, `qwen35 small ctx`);
                assertEqual(supportsImages(qwenSmall), false, `qwen35 text`);
                const minicpm = modelOf(ChatModelId.minicpm5_2b);
                assertEqual(minicpm.reasoning, true, `minicpm thinking`);
                assertEqual(
                    minicpm.model.file,
                    `MiniCPM5-2B_int4.litertlm`,
                    `minicpm file`,
                );
                assertEqual(minicpm.context, 4096, `minicpm ctx`);
                assertEqual(supportsImages(minicpm), false, `minicpm text`);
                assertEqual(
                    contextWindow(modelOf(ChatModelId.qwen3_vl_2b)),
                    8192,
                    `cpu window`,
                );
                assertEqual(
                    contextWindow(qwenSmall),
                    4096,
                    `qwen35 small window`,
                );
                const artifacts = llmModels.flatMap(model => model.mmproj
                    ? [model.model, model.mmproj]
                    : [model.model]);
                assertEqual(artifacts.length, 10, `artifact count`);
                for (const artifact of artifacts)
                    assertEqual(
                        artifact.revision?.length,
                        40,
                        `pinned ${artifact.file}`,
                    );
                const textOnly: ChatModel = {
                    id: ChatModelId.qwen3_vl_2b,
                    backend: LlmBackend.cpu,
                    model: { repo: `text-only`, file: `text-only.gguf` },
                };
                assertEqual(
                    supportsImages(textOnly),
                    false,
                    `text images`,
                );
                assertEqual(supportsAudio(textOnly), false, `text audio`);
                const cpuAudio: ChatModel = {
                    id: ChatModelId.qwen3_vl_2b,
                    backend: LlmBackend.cpu,
                    model: { repo: `audio`, file: `audio.gguf` },
                    audio: 128,
                };
                assertEqual(supportsAudio(cpuAudio), true, `cpu audio`);
                const textOnlyGpu: ChatModel = {
                    id: ChatModelId.gemma4_e2b_web,
                    backend: LlmBackend.gpu,
                    model: { repo: `text-only`, file: `text-only.litertlm` },
                };
                assertEqual(
                    supportsImages(textOnlyGpu),
                    false,
                    `gpu text images`,
                );
                assertEqual(supportsAudio(textOnlyGpu), false, `gpu text audio`);
                const audioGpu: ChatModel = {
                    id: ChatModelId.gemma4_e2b_web,
                    backend: LlmBackend.gpu,
                    model: { repo: `audio`, file: `audio.litertlm` },
                    audio: 128,
                };
                assertEqual(supportsImages(audioGpu), false, `gpu audio images`);
                assertEqual(supportsAudio(audioGpu), true, `gpu audio only`);
                assertEqual(findLlmModel(`missing`), undefined, `unknown model`);
            },
        },
        {
            name: `models/default`,
            run: async () => {
                const picked = await defaultLlmModel();
                assertEqual(
                    llmModels.some(model => model.id == picked),
                    true,
                    `default pick`,
                );
                assertEqual(
                    picked,
                    await gpuAdapter()
                        ? ChatModelId.gemma4_e2b_web
                        : ChatModelId.qwen3_vl_2b,
                    `default device pick`,
                );
                assertEqual((await resolveLlmModel())?.id, picked, `resolved default`);
                assertEqual(
                    (await resolveLlmModel(ChatModelId.qwen3_vl_2b))?.id,
                    ChatModelId.qwen3_vl_2b,
                    `asked model`,
                );
                assertEqual(
                    (await resolveLlmModel(ChatModelId.gemma4_e2b_limited))?.id,
                    ChatModelId.gemma4_e2b_web,
                    `deprecated gemma aliases web`,
                );
                assertEqual(
                    (await resolveLlmModel(ChatModelId.qwen3_5_4b))?.id,
                    ChatModelId.qwen3_5_2b,
                    `deprecated qwen aliases 2b`,
                );
                assertEqual(
                    (await resolveLlmModel(
                        ChatModelId.qwen3_vl_2b_instruct_q3,
                    ))?.id,
                    ChatModelId.qwen3_vl_2b_instruct,
                    `deprecated q3 aliases instruct`,
                );
                assertEqual(
                    await resolveLlmModel(`missing` as ChatModelId),
                    undefined,
                    `unknown model`,
                );
            },
        },
        {
            name: `models/gpu timeout`,
            run: async () => {
                const
                    nav = navigator as Navigator & {
                        gpu?: { requestAdapter: () => Promise<unknown> },
                    },
                    hadGpu = Object.prototype.hasOwnProperty.call(nav, `gpu`),
                    original = nav.gpu;
                Object.defineProperty(nav, `gpu`, {
                    configurable: true,
                    value: { requestAdapter: () => new Promise(() => { }) },
                });
                try {
                    const started = Date.now();
                    assertEqual(await gpuAdapter(), false, `hanging adapter`);
                    assert(Date.now() - started < 3000, `bounded probe`);
                } finally {
                    if (hadGpu)
                        Object.defineProperty(nav, `gpu`, {
                            configurable: true,
                            value: original,
                        });
                    else delete nav.gpu;
                };
            },
        },
        {
            name: `models/gpu usable`,
            run: async () => {
                await withGpu(async () => {
                    assertEqual(await gpuAdapter(), true, `sparse adapter`);
                    assertEqual(await gpuAdapter(true), true, `forced adapter`);
                }, { info: {} });
                await withGpu(async () => {
                    assertEqual(await gpuAdapter(), true, `bare adapter`);
                }, {});
                await withGpu(async () => {
                    assertEqual(await gpuAdapter(), true, `complete adapter`);
                }, { info: { vendor: `intel`, architecture: `gen-12lp` } });
                await withGpu(async () => {
                    assertEqual(await gpuAdapter(), false, `software adapter`);
                }, { info: { vendor: `google`, architecture: `swiftshader` }, isFallbackAdapter: true });
            },
        },
        {
            name: `models/mobile`,
            run: () => {
                assertEqual(
                    mobileDevice({
                        userAgent: `Mozilla/5.0 (Linux; Android 14)`,
                        maxTouchPoints: 5,
                    }),
                    true,
                    `android mobile`,
                );
                assertEqual(
                    mobileDevice({
                        userAgent: `Mozilla/5.0 (X11; Linux x86_64)`,
                        maxTouchPoints: 0,
                    }),
                    false,
                    `desktop`,
                );
                assertEqual(
                    mobileDevice({
                        userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)`,
                        maxTouchPoints: 5,
                    }),
                    true,
                    `ipad desktop agent`,
                );
                assertEqual(
                    mobileDevice({
                        userAgent: `Mozilla/5.0 (X11; Linux x86_64)`,
                        maxTouchPoints: 0,
                        userAgentData: { mobile: true },
                    }),
                    true,
                    `client hint wins`,
                );
                assertEqual(mobileCpuContextWindow, 4096, `mobile window`);
                assertEqual(
                    mobileLitertContextWindow,
                    16384,
                    `mobile gpu window`,
                );
                assertEqual(
                    mobileLitertContextWindow % 1024,
                    0,
                    `mobile gpu window step`,
                );
                assertEqual(
                    supportsImages(modelOf(ChatModelId.gemma4_e2b_web)),
                    false,
                    `web images`,
                );
                assertEqual(
                    supportsAudio(modelOf(ChatModelId.gemma4_e2b_web)),
                    false,
                    `web audio`,
                );
            },
        },
        {
            name: `limits/defaults`,
            run: () => {
                const defaults = resolveLlmLimits();
                assertEqual(defaults.maxReplyTokens, defaultLlmLimits.maxReplyTokens, `reply`);
                assertEqual(defaults.promptCharBudget, 10_000, `budget`);
                assertEqual(defaults.maxImages, 2, `images`);
                assertEqual(defaults.maxAudio, 1, `audio`);
                assertEqual(defaults.maxThreads, 32, `threads`);
                assertEqual(defaults.gpuShare, 1, `gpu share`);
                assertEqual(
                    resolveLlmLimits({ gpuShare: 0.35 }).gpuShare,
                    0.35,
                    `share override`,
                );
                assertEqual(resolveLlmLimits({ gpuShare: 1 }).gpuShare, 1, `no rest`);
                assertEqual(resolveLlmLimits({ gpuShare: 0 }).gpuShare, 1, `bad share`);
                assertEqual(resolveLlmLimits({ gpuShare: 2 }).gpuShare, 1, `clamped share`);
                assertEqual(
                    resolveLlmLimits({ gpuShare: 0.01 }).gpuShare,
                    0.05,
                    `min share`,
                );
                assertEqual(defaults.maxContentLength, 1_000, `content`);
                assertEqual(
                    defaults.maxReasoningTokens,
                    defaultLlmLimits.maxReasoningTokens,
                    `cpu reasoning`,
                );
                assertEqual(
                    resolveLlmLimits(undefined, true).maxReasoningTokens,
                    1200,
                    `gpu reasoning`,
                );
                assertEqual(
                    resolveLlmLimits({ maxReasoningTokens: 500 }, true).maxReasoningTokens,
                    500,
                    `gpu override`,
                );
                assertEqual(resolveLlmLimits({ maxThreads: 1 }).maxThreads, 1, `one thread`);
                assertEqual(resolveLlmLimits({ maxThreads: 8 }).maxThreads, 8, `eight threads`);
                assertEqual(resolveLlmLimits({ maxThreads: 0 }).maxThreads, 32, `bad threads`);
                const custom = resolveLlmLimits({
                    maxReplyTokens: 40,
                    promptCharBudget: 12.9,
                });
                assertEqual(custom.maxReplyTokens, 40, `custom reply`);
                assertEqual(custom.promptCharBudget, 12, `floored budget`);
                assertEqual(resolveLlmLimits({ maxImages: 3 }).maxImages, 3, `custom images`);
                assertEqual(resolveLlmLimits({ maxImages: 0 }).maxImages, 0, `zero images`);
                assertEqual(resolveLlmLimits({ maxAudio: 2 }).maxAudio, 2, `custom audio`);
                assertEqual(resolveLlmLimits({ maxAudio: 0 }).maxAudio, 0, `zero audio`);
                const invalid = resolveLlmLimits({
                    maxReplyTokens: 0,
                    maxThinkingTokens: -1,
                    maxImages: -1,
                    maxAudio: -1,
                    maxThreads: 0,
                });
                assertEqual(invalid.maxReplyTokens, defaultLlmLimits.maxReplyTokens, `bad reply`);
                assertEqual(
                    invalid.maxThinkingTokens,
                    defaultLlmLimits.maxThinkingTokens,
                    `bad thinking`,
                );
                assertEqual(invalid.maxImages, defaultLlmLimits.maxImages, `bad images`);
                assertEqual(invalid.maxAudio, defaultLlmLimits.maxAudio, `bad audio`);
                assertEqual(invalid.maxThreads, defaultLlmLimits.maxThreads, `bad threads`);
            },
        },
        {
            name: `limits/reply options`,
            run: () => {
                const plain = replyOptions(defaultLlmLimits, false);
                assertEqual(plain.max_tokens, defaultLlmLimits.maxReplyTokens, `plain tokens`);
                assertEqual(plain.stream, true, `stream`);
                assertEqual(plain.temperature, 0.7, `temperature`);
                const reasoning = replyOptions(
                    { ...defaultLlmLimits, maxReasoningTokens: 321 },
                    true,
                );
                assertEqual(reasoning.max_tokens, 321, `reasoning tokens`);
            },
        },
        {
            name: `prompt/system and alternation`,
            run: () => {
                const messages = buildMessages([
                    { role: LlmRole.system, content: `A` },
                    { role: LlmRole.user, content: `u1` },
                    { role: LlmRole.assistant, content: `a1` },
                    { role: LlmRole.system, content: `B` },
                    { role: LlmRole.user, content: `u2` },
                ]);
                assertEqual(messages.length, 4, `turn count`);
                assertEqual(messages[0].role, `system`, `system first`);
                assertEqual(messages[0].content, `A\n\nB`, `system order`);
                assertEqual(messages[1].content, `u1`, `user one`);
                assertEqual(messages[2].content, `a1`, `assistant one`);
                assertEqual(messages[3].content, `u2`, `user two`);
                const merged = buildMessages([
                    { role: LlmRole.user, content: `one` },
                    { role: LlmRole.user, content: `two` },
                ]);
                assertEqual(merged.length, 1, `merged length`);
                assertEqual(merged[0].content, `one\ntwo`, `merged text`);
                const leading = buildMessages([
                    { role: LlmRole.assistant, content: `a` },
                    { role: LlmRole.user, content: `u` },
                ]);
                assertEqual(leading.length, 1, `leading dropped`);
                assertEqual(leading[0].role, `user`, `starts with user`);
            },
        },
        {
            name: `prompt/clip and budgets`,
            run: () => {
                const clipped = buildMessages(
                    [{ role: LlmRole.user, content: `abcdef` }],
                    { ...defaultLlmLimits, maxContentLength: 3 },
                );
                assertEqual(clipped[0].content, `abc`, `content clip`);
                const budgeted = buildMessages(
                    [
                        { role: LlmRole.user, content: `12345` },
                        { role: LlmRole.user, content: `67890` },
                    ],
                    { ...defaultLlmLimits, promptCharBudget: 5 },
                );
                assertEqual(budgeted.length, 1, `budget length`);
                assertEqual(budgeted[0].content, `67890`, `budget tail`);
                assertEqual(buildMessages([]).length, 0, `empty prompt`);
                const systemOnly = buildMessages([
                    { role: LlmRole.system, content: `only` },
                ]);
                assertEqual(systemOnly.length, 1, `system only`);
                assertEqual(systemOnly[0].role, `system`, `system only role`);
            },
        },
        {
            name: `prompt/images`,
            run: async () => {
                const
                    image = `data:image/png;base64,QQ==`,
                    limits = { ...defaultLlmLimits, maxImages: 2 },
                    partsOf = (message?: EngineMessage) =>
                        (message?.content || []) as Array<{
                            type: string,
                            text?: string,
                            url?: string,
                        }>;
                const only = buildMessages([
                    { role: LlmRole.user, content: ``, images: [image] },
                ], limits);
                assertEqual(only.length, 1, `image only turn`);
                const onlyParts = partsOf(only[0]);
                assertEqual(onlyParts.length, 1, `image only parts`);
                assertEqual(onlyParts[0].type, `image`, `image only type`);
                assertEqual(onlyParts[0].url, image, `image only url`);
                const mixed = buildMessages([
                    { role: LlmRole.user, content: `look`, images: [image] },
                ], limits);
                const mixedParts = partsOf(mixed[0]);
                assertEqual(mixedParts.length, 2, `mixed parts`);
                assertEqual(mixedParts[0].text, `look`, `text first`);
                assertEqual(mixedParts[1].type, `image`, `image second`);
                const capped = buildMessages([
                    { role: LlmRole.user, content: `one`, images: [`a`, `b`] },
                    { role: LlmRole.assistant, content: `ok` },
                    { role: LlmRole.user, content: `two`, images: [`c`] },
                ], limits);
                assertEqual(capped.length, 3, `capped turns`);
                const olderParts = partsOf(capped[0]);
                assertEqual(
                    olderParts.filter(part => part.type == `image`).length,
                    1,
                    `older image cap`,
                );
                const newestParts = partsOf(capped[2]);
                assertEqual(newestParts[1].url, `c`, `newest image`);
                const zero = buildMessages([
                    { role: LlmRole.user, content: `hi`, images: [image] },
                ], { ...limits, maxImages: 0 });
                assertEqual(typeof zero[0].content, `string`, `zero images`);
                const systemImages = buildMessages([
                    { role: LlmRole.system, content: `sys`, images: [image] },
                    { role: LlmRole.user, content: `hi` },
                ], limits);
                assertEqual(systemImages[0].content, `sys`, `system image ignored`);
                const assistantImages = buildMessages([
                    { role: LlmRole.user, content: `hi` },
                    { role: LlmRole.assistant, content: `ok`, images: [image] },
                ], limits);
                assertEqual(assistantImages[1].content, `ok`, `assistant image ignored`);
                const
                    buffer = await contentBuffer(image),
                    wllama = await toWllamaMessages(mixed),
                    wllamaParts = wllama[0].content as Array<{
                        type: string,
                        text?: string,
                        data?: ArrayBuffer,
                    }>,
                    litert = await toLitertMessages(mixed),
                    litertParts = litert[0].content as Array<{
                        type: string,
                        text?: string,
                        data?: ArrayBuffer,
                    }>;
                assertEqual(new Uint8Array(buffer)[0], 65, `decoded image`);
                assertEqual(wllamaParts[0].type, `text`, `wllama text`);
                assertEqual(wllamaParts[1].type, `image`, `wllama image`);
                assertEqual(wllamaParts[1].data?.byteLength, 1, `wllama bytes`);
                assertEqual(litertParts[0].text, `look`, `litert text`);
                assertEqual(litertParts[1].type, `image`, `litert image`);
                assertEqual(litertParts[1].data?.byteLength, 1, `litert bytes`);
                const
                    preface = await toLitertMessages([mixed[0]], false),
                    prefaceParts = preface[0].content as Array<{
                        type: string,
                        text?: string,
                    }>;
                assertEqual(prefaceParts[1].type, `text`, `preface text`);
                assertEqual(prefaceParts[1].text, `[image]`, `preface note`);
                assertEqual(
                    modelUrl(`repo`, `file.gguf`),
                    `https://huggingface.co/repo/resolve/main/file.gguf`,
                    `model url`,
                );
                assertEqual(hasImages(mixed), true, `has images`);
                assertEqual(
                    hasImages([{ role: LlmRole.user, content: `plain` }]),
                    false,
                    `no images`,
                );
            },
        },
        {
            name: `prompt/audio`,
            run: async () => {
                const
                    audio = `data:audio/wav;base64,QQ==`,
                    image = `data:image/png;base64,QQ==`,
                    limits = { ...defaultLlmLimits, maxAudio: 2 },
                    partsOf = (message?: EngineMessage): Array<{
                        type: string,
                        text?: string,
                        url?: string,
                    }> => typeof message?.content == `string`
                        ? message.content
                            ? [{ type: `text`, text: message.content }]
                            : []
                        : message?.content || [];
                const only = buildMessages([
                    { role: LlmRole.user, content: ``, audio: [audio] },
                ], limits);
                assertEqual(only.length, 1, `audio only turn`);
                const onlyParts = partsOf(only[0]);
                assertEqual(onlyParts.length, 1, `audio only parts`);
                assertEqual(onlyParts[0].type, `audio`, `audio only type`);
                assertEqual(onlyParts[0].url, audio, `audio only url`);
                const mixed = buildMessages([
                    {
                        role: LlmRole.user,
                        content: `hear`,
                        images: [image],
                        audio: [audio],
                    },
                ], limits);
                const mixedParts = partsOf(mixed[0]);
                assertEqual(mixedParts.length, 3, `mixed media parts`);
                assertEqual(mixedParts[0].text, `hear`, `audio text first`);
                assertEqual(mixedParts[1].type, `image`, `audio image second`);
                assertEqual(mixedParts[2].type, `audio`, `audio third`);
                const capped = buildMessages([
                    { role: LlmRole.user, content: `one`, audio: [`a`, `b`] },
                    { role: LlmRole.assistant, content: `ok` },
                    { role: LlmRole.user, content: `two`, audio: [`c`] },
                ], { ...limits, maxAudio: 1 });
                assertEqual(capped.length, 3, `audio capped turns`);
                assertEqual(
                    partsOf(capped[0])
                        .filter(part => part.type == `audio`).length,
                    0,
                    `older audio cap`,
                );
                const newestParts = partsOf(capped[2]);
                assertEqual(newestParts[1].url, `c`, `newest audio`);
                const zero = buildMessages([
                    { role: LlmRole.user, content: `hi`, audio: [audio] },
                ], { ...limits, maxAudio: 0 });
                assertEqual(typeof zero[0].content, `string`, `zero audio`);
                const systemAudio = buildMessages([
                    { role: LlmRole.system, content: `sys`, audio: [audio] },
                    { role: LlmRole.user, content: `hi` },
                ], limits);
                assertEqual(systemAudio[0].content, `sys`, `system audio ignored`);
                const assistantAudio = buildMessages([
                    { role: LlmRole.user, content: `hi` },
                    { role: LlmRole.assistant, content: `ok`, audio: [audio] },
                ], limits);
                assertEqual(
                    assistantAudio[1].content,
                    `ok`,
                    `assistant audio ignored`,
                );
                const
                    buffer = await contentBuffer(audio),
                    wllama = await toWllamaMessages(mixed),
                    wllamaParts = wllama[0].content as Array<{
                        type: string,
                        text?: string,
                        data?: ArrayBuffer,
                    }>,
                    litert = await toLitertMessages(mixed),
                    litertParts = litert[0].content as Array<{
                        type: string,
                        text?: string,
                        data?: ArrayBuffer,
                    }>;
                assertEqual(new Uint8Array(buffer)[0], 65, `decoded audio`);
                assertEqual(wllamaParts[2].type, `audio`, `wllama audio`);
                assertEqual(wllamaParts[2].data?.byteLength, 1, `wllama audio bytes`);
                assertEqual(litertParts[2].type, `audio`, `litert audio`);
                assertEqual(litertParts[2].data?.byteLength, 1, `litert audio bytes`);
                const
                    preface = await toLitertMessages([mixed[0]], false),
                    prefaceParts = preface[0].content as Array<{
                        type: string,
                        text?: string,
                    }>;
                assertEqual(prefaceParts[1].text, `[image]`, `preface image note`);
                assertEqual(prefaceParts[2].text, `[audio]`, `preface audio note`);
                assertEqual(hasAudio(mixed), true, `has audio`);
                assertEqual(
                    hasAudio([{ role: LlmRole.user, content: `plain` }]),
                    false,
                    `no audio`,
                );
            },
        },
        {
            name: `prompt/history`,
            run: () => {
                const
                    system: EngineMessage = { role: LlmRole.system, content: `sys` },
                    user = (text: string): EngineMessage => ({
                        role: LlmRole.user,
                        content: text,
                    }),
                    assistant = (text: string): EngineMessage => ({
                        role: LlmRole.assistant,
                        content: text,
                    }),
                    first = [system, user(`one`), assistant(`first`)],
                    full = [...first, user(`two`), assistant(`second`)];
                assertEqual(continuesHistory(first, first), true, `same history`);
                assertEqual(continuesHistory(full, first), false, `old prefix`);
                assertEqual(
                    continuesHistory(full, [system, user(`two`), assistant(`second`)]),
                    true,
                    `trimmed history`,
                );
                assertEqual(
                    continuesHistory(full, [system, user(`edited`), assistant(`second`)]),
                    false,
                    `edited turn`,
                );
                assertEqual(
                    continuesHistory(full, [{ role: LlmRole.system, content: `new` }]),
                    false,
                    `changed system`,
                );
                assertEqual(continuesHistory(full, [system]), false, `empty turns`);
                assertEqual(continuesHistory([], []), false, `empty history`);
                assertEqual(
                    continuesHistory(
                        [system, user(`one`),
                            assistant(`<|channel>thought\nhmm<channel|>first`)],
                        [system, user(`one`), assistant(`first`)],
                    ),
                    true,
                    `thinking channel ignored`,
                );
                assertEqual(
                    continuesHistory(
                        [user(`one`), assistant(`first`)],
                        [user(`one`), assistant(`other`)],
                    ),
                    false,
                    `changed reply`,
                );
                const
                    stored = [{
                        role: LlmRole.user,
                        content: [
                            { type: `text`, text: `look` },
                            { type: `image`, url: `one` },
                        ],
                    }] as EngineMessage[],
                    reencoded = [{
                        role: LlmRole.user,
                        content: [
                            { type: `text`, text: `look` },
                            { type: `image`, url: `two` },
                        ],
                    }] as EngineMessage[],
                    recodedAudio = [{
                        role: LlmRole.user,
                        content: [
                            { type: `text`, text: `look` },
                            { type: `audio`, url: `one` },
                        ],
                    }] as EngineMessage[];
                assertEqual(
                    continuesHistory(stored, reencoded),
                    true,
                    `re-encoded image`,
                );
                assertEqual(
                    continuesHistory(stored, recodedAudio),
                    false,
                    `file kind changed`,
                );
                const
                    left = [user(`look`)],
                    right = [{
                        role: LlmRole.user,
                        content: [
                            { type: `text`, text: `look` },
                            { type: `image`, url: `one` },
                        ],
                    }] as EngineMessage[];
                assertEqual(continuesHistory(left, right), false, `image added`);
                const audioRight = [{
                    role: LlmRole.user,
                    content: [
                        { type: `text`, text: `hear` },
                        { type: `audio`, url: `one` },
                    ],
                }] as EngineMessage[];
                assertEqual(
                    continuesHistory([user(`hear`)], audioRight),
                    false,
                    `audio added`,
                );
            },
        },
        {
            name: `litert/reuse`,
            run: async () => {
                interface FakeConversation {
                    config?: unknown,
                    prompts: unknown[],
                    deleted: number,
                }
                const
                    conversations: FakeConversation[] = [],
                    streamOf = (text: string) => new ReadableStream({
                        start(controller) {
                            controller.enqueue({
                                role: `assistant`,
                                content: [{ type: `text`, text }],
                            });
                            controller.close();
                        },
                    }),
                    engine = {
                        createConversation: async (config?: unknown) => {
                            const record: FakeConversation = {
                                config,
                                prompts: [],
                                deleted: 0,
                            };
                            conversations.push(record);
                            return {
                                sendMessageStreaming: (prompt: unknown) => {
                                    record.prompts.push(prompt);
                                    return streamOf(`reply ${conversations.length}`);
                                },
                                cancel: () => { },
                                delete: async () => { record.deleted += 1; },
                            };
                        },
                    } as unknown as LitertEngine,
                    mod = {
                        SamplerType: { TOP_K: 0 },
                    } as unknown as LitertModule,
                    session: LitertSession = {
                        sent: [],
                        reasoning: false,
                        maxTokens: 0,
                    },
                    params: EngineChatParams = {
                        messages: [],
                        limits: defaultLlmLimits,
                        reasoning: false,
                        onReason: () => { },
                        onText: () => { },
                    },
                    run = async (messages: EngineMessage[]) => {
                        let text = ``;
                        for await (const chunk of streamLitert({
                            engine,
                            mod,
                            params,
                            messages,
                            maxTokens: params.limits.maxReplyTokens,
                            session,
                        }))
                            text += chunk.choices?.[0]?.delta?.content || ``;
                        return text;
                    },
                    system: EngineMessage = {
                        role: LlmRole.system,
                        content: `sys`,
                    },
                    user = (text: string): EngineMessage => ({
                        role: LlmRole.user,
                        content: text,
                    }),
                    assistant = (text: string): EngineMessage => ({
                        role: LlmRole.assistant,
                        content: text,
                    });
                assertEqual(await run([system, user(`one`)]), `reply 1`, `first reply`);
                assertEqual(conversations.length, 1, `first conversation`);
                assertEqual(session.sent.length, 3, `first history`);
                assertEqual(
                    (session.sent[2] as { content: string }).content,
                    `reply 1`,
                    `assistant turn`,
                );
                assertEqual(
                    await run([system, user(`one`), assistant(`reply 1`), user(`two`)]),
                    `reply 1`,
                    `second reply`,
                );
                assertEqual(conversations.length, 1, `reused conversation`);
                assertEqual(conversations[0].prompts.length, 2, `two prompts`);
                assertEqual(
                    (conversations[0].prompts[1] as { content: string }).content,
                    `two`,
                    `second prompt`,
                );
                assertEqual(
                    await run([
                        system,
                        user(`edited`),
                        assistant(`reply 1`),
                        user(`two`),
                    ]),
                    `reply 2`,
                    `third reply`,
                );
                assertEqual(conversations.length, 2, `changed history`);
                assertEqual(conversations[0].deleted, 0, `no delete`);
                assertEqual(conversations[1].deleted, 0, `no new delete`);
            },
        },
        {
            name: `litert/vision budget`,
            run: () => {
                const
                    model: ChatModel = {
                        id: ChatModelId.gemma4_e2b_web,
                        backend: LlmBackend.gpu,
                        model: { repo: `vision`, file: `vision.litertlm` },
                        vision: { context: 70, cell: 32 },
                        audio: 128,
                    },
                    mod = { Backend: { GPU: 3, CPU: 1 } } as unknown as LitertModule,
                    source = new ReadableStream<Uint8Array>(),
                    vision = litertSettings({
                        model,
                        limits: defaultLlmLimits,
                        contextSize: litertContextWindow,
                        source,
                        mod,
                    }),
                    text = litertSettings({
                        model: {
                            id: ChatModelId.gemma4_e2b_web,
                            backend: LlmBackend.gpu,
                            model: {
                                repo: `text-only`,
                                file: `text-only.litertlm`,
                            },
                        },
                        limits: defaultLlmLimits,
                        contextSize: litertContextWindow,
                        source,
                        mod,
                    }),
                    audio = litertSettings({
                        model: {
                            id: ChatModelId.gemma4_e2b_web,
                            backend: LlmBackend.gpu,
                            model: {
                                repo: `audio-only`,
                                file: `audio-only.litertlm`,
                            },
                            audio: 128,
                        },
                        limits: defaultLlmLimits,
                        contextSize: litertContextWindow,
                        source,
                        mod,
                    }),
                    custom = litertSettings({
                        model: {
                            id: ChatModelId.qwen3_vl_2b,
                            backend: LlmBackend.gpu,
                            model: { repo: `vision`, file: `vision.litertlm` },
                            vision: { context: 256, cell: 32 },
                        },
                        limits: defaultLlmLimits,
                        contextSize: 2048,
                        source,
                        mod,
                    });
                assertEqual(
                    custom.maxVisionTokensPerImage,
                    256,
                    `model vision tokens`,
                );
                assertEqual(
                    custom.minVisionTokensPerImage,
                    256,
                    `model vision min`,
                );
                assertEqual(
                    vision.mainExecutorSettings?.maxNumTokens,
                    litertContextWindow,
                    `gpu context`,
                );
                assertEqual(vision.maxVisionTokensPerImage, 70, `max tokens`);
                assertEqual(vision.minVisionTokensPerImage, 70, `min tokens`);
                assertEqual(vision.visionBackend, 3, `vision backend`);
                assertEqual(vision.audioBackend, 1, `audio backend`);
                assertEqual(
                    vision.mainExecutorSettings?.maxNumImages,
                    1,
                    `max images`,
                );
                assertEqual(text.visionBackend, undefined, `no text vision`);
                assertEqual(text.maxVisionTokensPerImage, undefined, `no text tokens`);
                assertEqual(text.minVisionTokensPerImage, undefined, `no text min`);
                assertEqual(text.audioBackend, undefined, `no text audio`);
                assertEqual(audio.visionBackend, undefined, `no audio vision`);
                assertEqual(audio.audioBackend, 1, `audio only backend`);
            },
        },
        {
            name: `litert/gpu rest`,
            run: async () => {
                let
                    mapped = 0,
                    paced = 0;
                const
                    device = {
                        createBuffer: () => ({
                            mapAsync: async () => { mapped += 1; },
                        }),
                    },
                    wrapped = throttledDevice({
                        device,
                        pace: async () => { paced += 1; },
                    }),
                    buffer = wrapped.createBuffer?.();
                assertEqual(restFor(0), 0, `no rest`);
                assertEqual(restFor(maxRestMs * 10, 0.05), maxRestMs, `rest capped`);
                assertEqual(restFor(40, 1), 0, `no rest share`);
                assertEqual(restFor(40), 0, `default share rests none`);
                assertEqual(restFor(200, 0.5), 200, `half rest`);
                assertEqual(restFor(40, 0.5), 40, `half share rest`);
                assertEqual(
                    Math.round(restFor(40)),
                    Math.round(40 * (1 / gpuShare - 1)),
                    `rest share`,
                );
                if (!buffer) throw new Error(`missing buffer`);
                await buffer.mapAsync();
                assertEqual(mapped, 1, `buffer mapped`);
                assertEqual(paced, 1, `buffer paced`);
            },
        },
        {
            name: `litert/device release`,
            run: () => {
                let
                    destroyed = 0,
                    unloaded = 0;
                const
                    device = {
                        queue: { onSubmittedWorkDone: async () => { } },
                        destroy: () => { destroyed += 1; },
                    },
                    wasm = {
                        preinitializedWebGPUDevice: device,
                        WebGPU: { preinitializedDeviceId: 7 as number | undefined },
                    },
                    mod = {
                        getGlobalLiteRtLm: () => ({ liteRtLmWasm: wasm }),
                        unloadLiteRtLm: () => { unloaded += 1; },
                    } as unknown as LitertModule;
                releaseDevice(mod);
                assertEqual(
                    wasm.preinitializedWebGPUDevice,
                    undefined,
                    `device cleared`,
                );
                assertEqual(
                    wasm.WebGPU.preinitializedDeviceId,
                    undefined,
                    `id cleared`,
                );
                assertEqual(destroyed, 1, `device destroyed`);
                assertEqual(unloaded, 1, `wasm unloaded`);
            },
        },
        {
            name: `stream/stall`,
            run: async () => {
                const
                    model = modelOf(ChatModelId.gemma4_e2b_web),
                    silent = async function* () {
                        await new Promise(() => { });
                    },
                    first = await streamReply({
                        model,
                        onReason: () => { },
                        onText: () => { },
                        start: async () => silent(),
                        stopped: () => false,
                        firstTimeoutMs: 20,
                        idleTimeoutMs: 20,
                    }).then(
                        () => ``,
                        (error: Error) => error.message,
                    ),
                    partial = async function* () {
                        yield { choices: [{ delta: { content: `hi` } }] };
                        await new Promise(() => { });
                    };
                let stalled = 0;
                const text = await streamReply({
                    model,
                    onReason: () => { },
                    onText: () => { },
                    start: async () => partial(),
                    stopped: () => false,
                    firstTimeoutMs: 20,
                    idleTimeoutMs: 20,
                    onStall: () => { stalled += 1; },
                });
                assertEqual(first, `Model did not reply`, `first stall`);
                assertEqual(text, `hi`, `partial reply`);
                assertEqual(stalled, 1, `stall kept text`);
            },
        },
        {
            name: `think/splitter`,
            run: () => {
                const
                    reasoned: string[] = [],
                    text: string[] = [],
                    splitter = createThinkSplitter(
                        value => reasoned.push(value),
                        value => text.push(value),
                    );
                splitter.feed(`hello <|channel>thought\nwhy<channel|>world`);
                splitter.flush();
                assertEqual(text.join(``), `hello world`, `visible text`);
                assertEqual(reasoned.join(``), `why`, `reasoning text`);
                const
                    partialReason: string[] = [],
                    partialText: string[] = [],
                    partial = createThinkSplitter(
                        value => partialReason.push(value),
                        value => partialText.push(value),
                    );
                partial.feed(`hi <|chan`);
                assertEqual(partialText.join(``), `hi `, `held partial`);
                partial.feed(`nel>thought\nx`);
                partial.flush();
                assertEqual(partialText.join(``), `hi `, `held no leak`);
                assertEqual(partialReason.join(``), `x`, `held reasoning`);
                const
                    ellipsisReason: string[] = [],
                    ellipsisText: string[] = [],
                    ellipsis = createThinkSplitter(
                        value => ellipsisReason.push(value),
                        value => ellipsisText.push(value),
                    );
                ellipsis.feed(`wait ... done`);
                ellipsis.flush();
                assertEqual(
                    ellipsisText.join(``),
                    `wait ... done`,
                    `ellipsis stays text`,
                );
                assertEqual(ellipsisReason.join(``), ``, `ellipsis not reason`);
            },
        },
        {
            name: `stream/reply`,
            run: async () => {
                const
                    model = modelOf(ChatModelId.qwen3_vl_2b),
                    reasoned: string[] = [],
                    text: string[] = [],
                    result = await streamReply({
                        model,
                        onReason: value => reasoned.push(value),
                        onText: value => text.push(value),
                        start: async () => streamOf(
                            { choices: [{ delta: { reasoning_content: `why` } }] },
                            { choices: [{ delta: { content: `hello ` } }] },
                            {
                                choices: [{
                                    delta: { content: `world` },
                                    finish_reason: `stop`,
                                }],
                            },
                        ),
                        stopped: () => false,
                    });
                assertEqual(result, `hello world`, `reply text`);
                assertEqual(reasoned.join(``), `why`, `reasoning deltas`);
                assertEqual(text.join(``), `hello world`, `text deltas`);
                const inline = await streamReply({
                    model,
                    onReason: () => { },
                    onText: () => { },
                    start: async () => streamOf({
                        choices: [{
                            delta: { content: `<|channel>thought\nwhy<channel|>answer` },
                        }],
                    }),
                    stopped: () => false,
                });
                assertEqual(inline, `answer`, `inline reasoning`);
                const stopped = await streamReply({
                    model,
                    onReason: () => { },
                    onText: () => { },
                    start: async () => streamOf({
                        choices: [{ delta: { content: `hidden` } }],
                    }),
                    stopped: () => true,
                });
                assertEqual(stopped, undefined, `stopped reply`);
                const failed = await streamReply({
                    model,
                    onReason: () => { },
                    onText: () => { },
                    start: async () => { throw new Error(`boom`); },
                    stopped: () => false,
                });
                assertEqual(failed, undefined, `failed reply`);
                const
                    sent: EngineMessage[] = [],
                    built = await runEngineChat({
                        model,
                        params: {
                            messages: [
                                { role: LlmRole.system, content: `sys` },
                                userMessage(`hi`),
                            ],
                            limits: defaultLlmLimits,
                            reasoning: false,
                            onReason: () => { },
                            onText: () => { },
                        },
                        stopped: () => false,
                        start: async messages => {
                            sent.push(...messages);
                            return streamOf({
                                choices: [{ delta: { content: `ok` } }],
                            });
                        },
                    });
                assertEqual(built, `ok`, `engine run`);
                assertEqual(sent[0].role, `system`, `engine system`);
                assertEqual(sent[1].content, `hi`, `engine user`);
            },
        },
        {
            name: `engine/context-fit`,
            run: async () => {
                const
                    model = modelOf(ChatModelId.qwen3_vl_2b),
                    long = `x`.repeat(2000),
                    captured: { messages: EngineMessage[], maxTokens: number }[] = [],
                    history: { role: LlmRole, content: string }[] = [];
                for (let i = 0; i < 20; i++)
                    history.push(
                        userMessage(long),
                        { role: LlmRole.assistant, content: long },
                    );
                const built = await runEngineChat({
                    model,
                    params: {
                        messages: [
                            { role: LlmRole.system, content: `sys` },
                            ...history,
                        ],
                        limits: {
                            ...defaultLlmLimits,
                            maxReplyTokens: 100000,
                            promptCharBudget: 1000000,
                        },
                        reasoning: false,
                        onReason: () => { },
                        onText: () => { },
                    },
                    stopped: () => false,
                    start: async (messages, maxTokens) => {
                        captured.push({ messages, maxTokens });
                        return streamOf({
                            choices: [{ delta: { content: `ok` } }],
                        });
                    },
                });
                assertEqual(built, `ok`, `fit reply`);
                assertEqual(captured.length, 1, `fit call`);
                assert(
                    captured[0].maxTokens <= cpuContextWindow,
                    `reply fits context`,
                );
                assert(captured[0].maxTokens >= 64, `reply minimum kept`);
                assert(
                    captured[0].messages.length < history.length + 1,
                    `old turns dropped`,
                );
                assertEqual(
                    captured[0].messages[0].role,
                    LlmRole.system,
                    `system kept`,
                );
                const
                    audioBudget = async (audio: number): Promise<number> => {
                        let maxTokens = 0;
                        await runEngineChat({
                            model: { ...model, audio },
                            params: {
                                messages: [{
                                    role: LlmRole.user,
                                    content: ``,
                                    audio: [`clip`],
                                }],
                                limits: {
                                    ...defaultLlmLimits,
                                    maxReplyTokens: 100000,
                                    promptCharBudget: 1000000,
                                },
                                reasoning: false,
                                onReason: () => { },
                                onText: () => { },
                            },
                            stopped: () => false,
                            start: async (messages, budget) => {
                                maxTokens = budget;
                                return streamOf({
                                    choices: [{ delta: { content: `ok` } }],
                                });
                            },
                        });
                        return maxTokens;
                    },
                    quiet = await audioBudget(0),
                    loud = await audioBudget(4096);
                assert(quiet - loud >= 4096, `audio tokens counted`);
            },
        },
        {
            name: `speed/stream`,
            run: async () => {
                const
                    model = modelOf(ChatModelId.qwen3_vl_2b),
                    speeds: number[] = [],
                    result = await streamReply({
                        model,
                        onReason: () => { },
                        onText: () => { },
                        onSpeed: value => speeds.push(value),
                        start: async () => (async function* () {
                            yield { choices: [{ delta: { reasoning_content: `why` } }] };
                            await sleep(10);
                            yield { choices: [{ delta: { content: `hel` } }] };
                            await sleep(10);
                            yield { choices: [{ delta: { content: `lo` } }] };
                        })(),
                        stopped: () => false,
                    });
                assertEqual(result, `hello`, `speed reply`);
                assertEqual(speeds.length, 2, `speed updates`);
                assert(
                    speeds.every(value => Number.isFinite(value) && value > 0),
                    `positive speed`,
                );
                const
                    silent: number[] = [],
                    single = await streamReply({
                        model,
                        onReason: () => { },
                        onText: () => { },
                        onSpeed: value => silent.push(value),
                        start: async () => streamOf({
                            choices: [{ delta: { content: `one` } }],
                        }),
                        stopped: () => false,
                    });
                assertEqual(single, `one`, `single reply`);
                assertEqual(silent.length, 0, `no speed for one token`);
            },
        },
        {
            name: `prompt speed/stream`,
            run: async () => {
                const
                    model = modelOf(ChatModelId.qwen3_vl_2b),
                    exact: number[] = [],
                    estimated: number[] = [],
                    live: number[] = [];
                await streamReply({
                    model,
                    onReason: () => { },
                    onText: () => { },
                    onPromptSpeed: value => exact.push(value),
                    promptTokens: 400,
                    start: async () => streamOf({
                        timings: { prompt_per_second: 42 },
                        choices: [{ delta: { content: `ok` } }],
                    }),
                    stopped: () => false,
                });
                await streamReply({
                    model,
                    onReason: () => { },
                    onText: () => { },
                    onPromptSpeed: value => estimated.push(value),
                    promptTokens: 400,
                    start: async () => (async function* () {
                        await sleep(10);
                        yield { choices: [{ delta: { content: `ok` } }] };
                    })(),
                    stopped: () => false,
                });
                await streamReply({
                    model,
                    onReason: () => { },
                    onText: () => { },
                    onPromptSpeed: value => live.push(value),
                    promptTokens: 400,
                    start: async () => (async function* () {
                        await sleep(10);
                        yield {
                            prompt_progress: {
                                total: 200,
                                processed: 100,
                                time_ms: 1000,
                            },
                        };
                        await sleep(10);
                        yield { choices: [{ delta: { content: `ok` } }] };
                    })(),
                    stopped: () => false,
                });
                assert(exact.length > 1, `exact prompt speed updates`);
                assertEqual(exact[exact.length - 1], 42, `prompt timing forwarded`);
                assertEqual(estimated.length, 1, `estimated prompt speed`);
                assert(
                    Number.isFinite(estimated[0]) && estimated[0] > 0,
                    `positive prompt speed`,
                );
                assertEqual(live.length, 1, `live prompt speed`);
                assertEqual(live[0], 100, `progress speed read`);
            },
        },
        {
            name: `runtime/load and reuse`,
            run: async () => {
                const
                    { runtime, calls, models } = runtimeWith(),
                    progress: Array<{ percent: number, phase: LlmPhase }> = [],
                    loaded = await runtime.load({
                        model: modelOf(ChatModelId.qwen3_vl_2b),
                        limits: resolveLlmLimits(),
                        onProgress: (percent, phase) => progress.push({ percent, phase }),
                    });
                assertEqual(loaded, true, `loaded`);
                assertEqual(runtime.ready(), true, `ready`);
                assertEqual(runtime.loading(), false, `not loading`);
                assertEqual(runtime.status(), LlmStatus.ready, `ready status`);
                assertEqual(runtime.backend(), LlmBackend.cpu, `backend`);
                assertEqual(runtime.error(), undefined, `no load error`);
                assertEqual(calls.start, 1, `started once`);
                assertEqual(models[0].id, ChatModelId.qwen3_vl_2b, `loaded model`);
                assert(progress.length >= 2, `progress events`);
                assertEqual(progress[0].phase, LlmPhase.download, `download phase`);
                assertEqual(progress[progress.length - 1].phase, LlmPhase.load, `load phase`);
                assertEqual(progress[progress.length - 1].percent, 1, `full progress`);
                const reused = await runtime.load({
                    model: modelOf(ChatModelId.qwen3_vl_2b),
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                assertEqual(reused, true, `reused`);
                assertEqual(calls.start, 1, `reuse skips start`);
            },
        },
        {
            name: `runtime/gpu model`,
            run: async () => {
                const
                    { runtime, calls, models } = runtimeWith({
                        backend: LlmBackend.gpu,
                    }),
                    progress: number[] = [],
                    loaded = await runtime.load({
                        model: modelOf(ChatModelId.gemma4_e2b_web),
                        limits: resolveLlmLimits(),
                        onProgress: value => progress.push(value),
                    });
                assertEqual(loaded, true, `gpu loaded`);
                assertEqual(runtime.ready(), true, `gpu ready`);
                assertEqual(runtime.backend(), LlmBackend.gpu, `gpu backend`);
                assertEqual(calls.start, 1, `gpu started`);
                assertEqual(models[0].id, ChatModelId.gemma4_e2b_web, `gpu model`);
                assertEqual(progress[progress.length - 1], 1, `gpu progress`);
                const
                    reasoned: string[] = [],
                    text: string[] = [],
                    result = await runtime.chat({
                        messages: [userMessage(`hi`)],
                        limits: resolveLlmLimits(),
                        reasoning: false,
                        onReason: value => reasoned.push(value),
                        onText: value => text.push(value),
                    });
                assertEqual(result, `reply`, `gpu reply`);
                assertEqual(text.join(``), `reply`, `gpu text`);
            },
        },
        {
            name: `runtime/switch keeps caches`,
            run: async () => {
                const
                    cpu = createFakeEngine({ backend: LlmBackend.cpu }),
                    gpu = createFakeEngine({ backend: LlmBackend.gpu }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine, litert: gpu.engine },
                    }),
                    load = (id: ChatModelId) => runtime.load({
                        model: modelOf(id),
                        limits: resolveLlmLimits(),
                        onProgress: () => { },
                    });
                assertEqual(
                    await load(ChatModelId.qwen3_vl_2b),
                    true,
                    `cpu loaded`,
                );
                assertEqual(
                    await load(ChatModelId.gemma4_e2b_web),
                    true,
                    `gpu loaded`,
                );
                assertEqual(
                    await load(ChatModelId.qwen3_vl_2b),
                    true,
                    `cpu reloaded`,
                );
                assertEqual(cpu.calls.start, 2, `two cpu builds started`);
                assertEqual(gpu.calls.start, 1, `one gpu build started`);
                assertEqual(cpu.calls.unload, 1, `cpu released once`);
                assertEqual(gpu.calls.unload, 1, `gpu released once`);
                assertEqual(cpu.calls.purge, 0, `no cpu cache deleted`);
                assertEqual(gpu.calls.purge, 0, `no gpu cache deleted`);
                assertEqual(
                    runtime.model()?.id,
                    ChatModelId.qwen3_vl_2b,
                    `active build`,
                );
            },
        },
        {
            name: `runtime/clear purges every cache`,
            run: async () => {
                const
                    cpu = createFakeEngine({ backend: LlmBackend.cpu }),
                    gpu = createFakeEngine({ backend: LlmBackend.gpu }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine, litert: gpu.engine },
                        backend: LlmBackend.cpu,
                    });
                await runtime.load({
                    model: modelOf(ChatModelId.qwen3_vl_2b),
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                await runtime.clear();
                assertEqual(cpu.calls.unload, 1, `loaded model released`);
                assertEqual(cpu.calls.purge, 1, `cpu cache purged`);
                assertEqual(gpu.calls.purge, 1, `gpu cache purged`);
                assertEqual(runtime.status(), LlmStatus.idle, `idle status`);
                assertEqual(runtime.model(), undefined, `no active model`);
                assertEqual(runtime.ready(), false, `not ready`);
            },
        },
        {
            name: `runtime/clear stops a load`,
            run: async () => {
                const
                    gate = deferred(),
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        loadGate: gate.promise,
                    }),
                    gpu = createFakeEngine({ backend: LlmBackend.gpu }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine, litert: gpu.engine },
                        backend: LlmBackend.cpu,
                    }),
                    loading = runtime.load({
                        model: modelOf(ChatModelId.qwen3_vl_2b),
                        limits: resolveLlmLimits(),
                        onProgress: () => { },
                    });
                await waitFor(() => cpu.calls.start == 1, `load started`);
                const clearing = runtime.clear();
                gate.resolve();
                assertEqual(await loading, false, `load stopped`);
                await clearing;
                assertEqual(cpu.calls.purge, 1, `cpu cache purged`);
                assertEqual(gpu.calls.purge, 1, `gpu cache purged`);
                assertEqual(runtime.status(), LlmStatus.idle, `idle status`);
            },
        },
        {
            name: `runtime/backend selection`,
            run: async () => {
                const cpuOnly = runtimeWith({ backend: LlmBackend.cpu });
                const cpuLoaded = await cpuOnly.runtime.load({
                    model: modelOf(ChatModelId.gemma4_e2b_web),
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                assertEqual(cpuLoaded, false, `gpu model on cpu`);
                assertEqual(cpuOnly.calls.start, 0, `no cpu start`);
                const gpuOnly = runtimeWith({ backend: LlmBackend.gpu });
                const gpuLoaded = await gpuOnly.runtime.load({
                    model: modelOf(ChatModelId.qwen3_vl_2b),
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                assertEqual(gpuLoaded, false, `cpu model on gpu`);
                assertEqual(gpuOnly.calls.start, 0, `no gpu start`);
            },
        },
        {
            name: `runtime/single resident`,
            run: async () => {
                const
                    cpu = createFakeEngine({ backend: LlmBackend.cpu }),
                    gpu = createFakeEngine({ backend: LlmBackend.gpu }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine, litert: gpu.engine },
                    }),
                    cpuModel = modelOf(ChatModelId.qwen3_vl_2b),
                    gpuModel = modelOf(ChatModelId.gemma4_e2b_web),
                    load = (model: typeof cpuModel) => runtime.load({
                        model,
                        limits: resolveLlmLimits(),
                        onProgress: () => { },
                    });
                assertEqual(await load(cpuModel), true, `cpu loaded`);
                assertEqual(await load(gpuModel), true, `gpu loaded`);
                assertEqual(cpu.calls.unload, 1, `cpu released`);
                assertEqual(runtime.ready(cpuModel.id), false, `cpu gone`);
                assertEqual(runtime.ready(gpuModel.id), true, `gpu ready`);
                assertEqual(
                    runtime.model()?.id,
                    gpuModel.id,
                    `gpu active`,
                );
                assertEqual(await load(cpuModel), true, `cpu reloaded`);
                assertEqual(gpu.calls.unload, 1, `gpu released`);
                assertEqual(cpu.calls.unload, 1, `cpu stayed until reload`);
                assertEqual(runtime.ready(cpuModel.id), true, `cpu ready`);
                assertEqual(runtime.ready(gpuModel.id), false, `gpu gone`);
                await runtime.chat({
                    model: cpuModel.id,
                    messages: [userMessage(`hi`)],
                    limits: resolveLlmLimits(),
                    reasoning: false,
                    onReason: () => { },
                    onText: () => { },
                });
                assertEqual(cpu.calls.chat, 1, `cpu chat`);
                assertEqual(gpu.calls.chat, 0, `gpu untouched`);
                await runtime.unload(cpuModel.id);
                assertEqual(cpu.calls.unload, 2, `cpu released`);
                assertEqual(runtime.status(), LlmStatus.idle, `idle at last`);
            },
        },
        {
            name: `runtime/serialized backend loads`,
            run: async () => {
                const
                    gate = { cpu: deferred(), gpu: deferred() },
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        loadGate: gate.cpu.promise,
                    }),
                    gpu = createFakeEngine({
                        backend: LlmBackend.gpu,
                        loadGate: gate.gpu.promise,
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine, litert: gpu.engine },
                    }),
                    cpuModel = modelOf(ChatModelId.qwen3_vl_2b_instruct),
                    gpuModel = modelOf(ChatModelId.gemma4_e2b_web),
                    cpuLoad = runtime.load({
                        model: cpuModel,
                        limits: resolveLlmLimits(),
                        onProgress: () => { },
                    });
                await waitFor(() => cpu.calls.start == 1, `cpu load started`);
                const gpuLoad = runtime.load({
                    model: gpuModel,
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                gate.cpu.resolve();
                assertEqual(await cpuLoad, false, `cpu replaced`);
                await waitFor(() => gpu.calls.start == 1, `gpu load started`);
                gate.gpu.resolve();
                assertEqual(await gpuLoad, true, `gpu loaded`);
                assertEqual(runtime.ready(cpuModel.id), false, `cpu gone`);
                assertEqual(runtime.ready(gpuModel.id), true, `gpu ready`);
                assertEqual(
                    runtime.status(gpuModel.id),
                    LlmStatus.ready,
                    `gpu status`,
                );
                assertEqual(cpu.calls.unload, 0, `cpu never loaded`);
                assertEqual(gpu.calls.unload, 0, `gpu stays resident`);
            },
        },
        {
            name: `runtime/same backend load replaces`,
            run: async () => {
                const
                    gate = deferred(),
                    fake = createFakeEngine({
                        backend: LlmBackend.cpu,
                        loadGate: gate.promise,
                    }),
                    runtime = createRuntime({
                        engines: { cpu: fake.engine },
                        backend: LlmBackend.cpu,
                        mobile: () => false,
                    }),
                    first = modelOf(ChatModelId.qwen3_vl_2b),
                    second = modelOf(ChatModelId.qwen3_vl_2b_instruct),
                    firstLoad = runtime.load({
                        model: first,
                        limits: resolveLlmLimits(),
                        onProgress: () => { },
                    });
                await waitFor(() => fake.calls.start == 1, `first load started`);
                const secondLoad = runtime.load({
                    model: second,
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                gate.resolve();
                assertEqual(await firstLoad, false, `first replaced`);
                assertEqual(await secondLoad, true, `second loaded`);
                assertEqual(runtime.ready(first.id), false, `first not ready`);
                assertEqual(runtime.ready(second.id), true, `second ready`);
                assertEqual(
                    runtime.status(first.id),
                    LlmStatus.idle,
                    `first idle`,
                );
            },
        },
        {
            name: `runtime/backend model switch`,
            run: async () => {
                const
                    cpu = createFakeEngine({ backend: LlmBackend.cpu }),
                    gpu = createFakeEngine({ backend: LlmBackend.gpu }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine, litert: gpu.engine },
                        mobile: () => false,
                    }),
                    cpuModel = modelOf(ChatModelId.qwen3_vl_2b),
                    first = modelOf(ChatModelId.gemma4_e2b_web),
                    second = modelOf(ChatModelId.qwen3_vl_2b);
                await runtime.load({
                    model: cpuModel,
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                await runtime.load({
                    model: first,
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                await runtime.load({
                    model: second,
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                assertEqual(cpu.calls.unload, 1, `cpu released`);
                assertEqual(gpu.calls.unload, 1, `first gpu released`);
                assertEqual(runtime.ready(first.id), false, `first gone`);
                assertEqual(runtime.ready(second.id), true, `second ready`);
                assertEqual(runtime.status(first.id), LlmStatus.idle, `first idle`);
            },
        },
        {
            name: `runtime/mobile single model`,
            run: async () => {
                const
                    cpu = createFakeEngine({ backend: LlmBackend.cpu }),
                    gpu = createFakeEngine({ backend: LlmBackend.gpu }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine, litert: gpu.engine },
                        mobile: () => true,
                    }),
                    cpuModel = modelOf(ChatModelId.qwen3_vl_2b),
                    gpuModel = modelOf(ChatModelId.gemma4_e2b_web);
                await runtime.load({
                    model: cpuModel,
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                await runtime.load({
                    model: gpuModel,
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                assertEqual(cpu.calls.unload, 1, `cpu released on mobile`);
                assertEqual(runtime.ready(cpuModel.id), false, `cpu gone`);
                assertEqual(runtime.ready(gpuModel.id), true, `gpu ready`);
            },
        },
        {
            name: `runtime/chat budgets`,
            run: async () => {
                const
                    { runtime, requests } = runtimeWith({
                        chatText: `hello`,
                        thinkingText: `why`,
                    }),
                    reasoned: string[] = [],
                    text: string[] = [];
                await runtime.load({
                    model: modelOf(ChatModelId.qwen3_vl_2b),
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                const result = await runtime.chat({
                    messages: [userMessage(`hi`)],
                    limits: { ...defaultLlmLimits, maxReplyTokens: 12 },
                    reasoning: true,
                    onReason: value => reasoned.push(value),
                    onText: value => text.push(value),
                });
                assertEqual(result, `hello`, `chat result`);
                assertEqual(requests.length, 1, `one chat`);
                assertEqual(requests[0].limits.maxReplyTokens, 12, `call limits`);
                assertEqual(requests[0].reasoning, true, `call reasoning`);
                assertEqual(reasoned.join(``), `why`, `thinking stream`);
                assertEqual(text.join(``), `hello`, `reply stream`);
            },
        },
        {
            name: `runtime/join same load`,
            run: async () => {
                const
                    gate = deferred(),
                    { runtime, calls } = runtimeWith({ loadGate: gate.promise }),
                    progress: number[] = [],
                    model = modelOf(ChatModelId.qwen3_vl_2b),
                    first = runtime.load({
                        model,
                        limits: resolveLlmLimits(),
                        onProgress: value => progress.push(value),
                    }),
                    second = runtime.load({
                        model,
                        limits: resolveLlmLimits(),
                        onProgress: value => progress.push(value),
                    });
                await sleep(0);
                await waitFor(() => calls.start == 1, `load started`);
                assertEqual(calls.start, 1, `joined load`);
                gate.resolve();
                assertEqual(await first, true, `first load`);
                assertEqual(await second, true, `second load`);
                assertEqual(calls.start, 1, `still one start`);
            },
        },
        {
            name: `preload/chat joins in-flight load`,
            run: async () => {
                const
                    gate = deferred(),
                    { runtime, calls } = runtimeWith({ loadGate: gate.promise }),
                    replies: string[] = [],
                    preload = createPreloadOn(runtime)({
                        model: ChatModelId.qwen3_vl_2b,
                        onStatus: () => { },
                    });
                await waitFor(() => calls.start == 1, `preload started`);
                createChatOn(runtime)({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [userMessage(`hi`)],
                    onResponse: value => replies.push(value),
                });
                await sleep(20);
                assertEqual(calls.start, 1, `chat joins download`);
                gate.resolve();
                assertEqual(await preload, true, `preload done`);
                await waitFor(() => replies[replies.length - 1] == `reply`, `chat reply`);
                assertEqual(calls.start, 1, `one download`);
            },
        },
        {
            name: `runtime/joiner cancel keeps load`,
            run: async () => {
                const
                    gate = deferred(),
                    { runtime, calls } = runtimeWith({ loadGate: gate.promise }),
                    model = modelOf(ChatModelId.qwen3_vl_2b),
                    limits = resolveLlmLimits(),
                    controller = new AbortController(),
                    owner = runtime.load({
                        model,
                        limits,
                        onProgress: () => { },
                    }),
                    joiner = runtime.load({
                        model,
                        limits,
                        signal: controller.signal,
                        onProgress: () => { },
                    });
                await waitFor(() => calls.start == 1, `load started`);
                let left = false;
                void joiner.then(() => { left = true; });
                controller.abort();
                await sleep(20);
                assertEqual(left, true, `joiner left`);
                assertEqual(calls.start, 1, `load kept`);
                gate.resolve();
                assertEqual(await owner, true, `owner loaded`);
                assertEqual(calls.start, 1, `still one download`);
                assertEqual(runtime.ready(), true, `ready`);
            },
        },
        {
            name: `runtime/cancel load`,
            run: async () => {
                const
                    gate = deferred(),
                    { runtime } = runtimeWith({ loadGate: gate.promise }),
                    model = modelOf(ChatModelId.qwen3_vl_2b),
                    controller = new AbortController(),
                    loading = runtime.load({
                        model,
                        limits: resolveLlmLimits(),
                        signal: controller.signal,
                        onProgress: () => { },
                    });
                await sleep(0);
                controller.abort();
                gate.resolve();
                assertEqual(await loading, false, `cancelled load`);
                assertEqual(runtime.status(), LlmStatus.idle, `idle after cancel`);
            },
        },
        {
            name: `preload/signal stops load`,
            run: async () => {
                const
                    gate = deferred(),
                    { runtime } = runtimeWith({ loadGate: gate.promise }),
                    controller = new AbortController(),
                    preload = createPreloadOn(runtime)({
                        model: ChatModelId.qwen3_vl_2b,
                        signal: controller.signal,
                        onStatus: () => { },
                    });
                await sleep(0);
                controller.abort();
                gate.resolve();
                assertEqual(await preload, false, `stopped preload`);
                assertEqual(runtime.ready(), false, `no model ready`);
                assertEqual(runtime.status(), LlmStatus.idle, `idle after stop`);
            },
        },
        {
            name: `preload/chat cancel keeps download`,
            run: async () => {
                const
                    gate = deferred(),
                    { runtime, calls } = runtimeWith({ loadGate: gate.promise }),
                    preload = createPreloadOn(runtime)({
                        model: ChatModelId.qwen3_vl_2b,
                        onStatus: () => { },
                    });
                await waitFor(() => calls.start == 1, `preload started`);
                const cancel = createChatOn(runtime)({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [userMessage(`hi`)],
                    onResponse: () => { },
                });
                await sleep(10);
                cancel();
                await sleep(10);
                gate.resolve();
                assertEqual(await preload, true, `preload finished`);
                assertEqual(calls.start, 1, `one download`);
                assertEqual(runtime.ready(), true, `model ready`);
                assertEqual(calls.chat, 0, `no chat after cancel`);
            },
        },
        {
            name: `runtime/unsupported`,
            run: async () => {
                const
                    fake = createFakeEngine({ backend: LlmBackend.cpu }),
                    runtime = createRuntime({
                        engines: { cpu: fake.engine },
                        backend: LlmBackend.none,
                    }),
                    loaded = await runtime.load({
                        model: modelOf(ChatModelId.qwen3_vl_2b),
                        limits: resolveLlmLimits(),
                        onProgress: () => { },
                    });
                assertEqual(loaded, false, `unsupported load`);
                assertEqual(runtime.status(), LlmStatus.unsupported, `unsupported status`);
                assertEqual(runtime.error(), `Model is not supported on this device`,
                    `unsupported error`);
                assertEqual(runtime.ready(), false, `not ready`);
                assertEqual(fake.calls.start, 0, `no engine start`);
            },
        },
        {
            name: `runtime/start failure`,
            run: async () => {
                const { runtime, calls } = runtimeWith({ failStart: true });
                const loaded = await runtime.load({
                    model: modelOf(ChatModelId.qwen3_vl_2b),
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                assertEqual(loaded, false, `failed load`);
                assertEqual(runtime.status(), LlmStatus.error, `error status`);
                assertEqual(runtime.error(), `start failed`, `load error`);
                assertEqual(calls.purge, 0, `failure keeps the stored parts`);
            },
        },
        {
            name: `runtime/unload`,
            run: async () => {
                const { runtime, calls } = runtimeWith();
                await runtime.load({
                    model: modelOf(ChatModelId.qwen3_vl_2b),
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                await runtime.unload();
                assertEqual(runtime.status(), LlmStatus.idle, `idle after unload`);
                assertEqual(runtime.ready(), false, `not ready after unload`);
                assertEqual(calls.unload, 1, `engine unloaded`);
            },
        },
        {
            name: `runtime/serialized chat`,
            run: async () => {
                const
                    gate = deferred(),
                    { runtime, calls } = runtimeWith({ chatGate: gate.promise }),
                    limits = resolveLlmLimits();
                await runtime.load({
                    model: modelOf(ChatModelId.qwen3_vl_2b),
                    limits,
                    onProgress: () => { },
                });
                const params = {
                    messages: [userMessage(`hi`)],
                    limits,
                    reasoning: false,
                    onReason: () => { },
                    onText: () => { },
                };
                const first = runtime.chat(params);
                const second = runtime.chat(params);
                await sleep(0);
                assertEqual(calls.chat, 1, `one chat at a time`);
                gate.resolve();
                await first;
                await second;
                assertEqual(calls.chat, 2, `second chat ran`);
            },
        },
        {
            name: `preload/load and reuse`,
            run: async () => {
                const
                    { runtime, calls, limits } = runtimeWith(),
                    preload = createPreloadOn(runtime),
                    statuses: ChatStatusSnapshot[] = [],
                    loaded = await preload({
                        model: ChatModelId.qwen3_vl_2b,
                        limits: { maxThreads: 1 },
                        onStatus: value => statuses.push(value),
                    });
                assertEqual(loaded, true, `preloaded`);
                assertEqual(calls.start, 1, `started once`);
                assertEqual(limits[0].maxThreads, 1, `preload limits`);
                assertEqual(
                    statuses.some(value => value.loading),
                    true,
                    `loading emitted`,
                );
                const last = statuses[statuses.length - 1];
                assertEqual(last.ready, true, `ready end`);
                assertEqual(last.percent, 100, `percent end`);
                assertEqual(last.phase, LlmPhase.load, `load end`);
                assertEqual(last.error, undefined, `no error`);
                createChatOn(runtime)({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [userMessage(`hi`)],
                    onResponse: () => { },
                });
                await waitFor(() => calls.chat == 1, `chat after preload`);
                assertEqual(calls.start, 1, `no second load`);
                statuses.length = 0;
                const reused = await preload({
                    model: ChatModelId.qwen3_vl_2b,
                    onStatus: value => statuses.push(value),
                });
                assertEqual(reused, true, `reused preload`);
                assertEqual(calls.start, 1, `reuse skips start`);
                assertEqual(statuses.length, 1, `one ready status`);
                assertEqual(statuses[0].ready, true, `reuse ready`);
            },
        },
        {
            name: `preload/gpu model`,
            run: async () => {
                const
                    { runtime, calls } = runtimeWith({
                        backend: LlmBackend.gpu,
                    }),
                    statuses: ChatStatusSnapshot[] = [],
                    loaded = await createPreloadOn(runtime)({
                        model: ChatModelId.gemma4_e2b_web,
                        onStatus: value => statuses.push(value),
                    });
                assertEqual(loaded, true, `gpu preloaded`);
                assertEqual(calls.start, 1, `gpu start`);
                const last = statuses[statuses.length - 1];
                assertEqual(last.ready, true, `gpu ready`);
                assertEqual(last.model, ChatModelId.gemma4_e2b_web, `gpu model`);
                assertEqual(last.backend, LlmBackend.gpu, `gpu backend`);
                assertEqual(last.supportsImages, false, `gpu images`);
                assertEqual(last.supportsAudio, false, `gpu audio`);
                assertEqual(last.error, undefined, `gpu no error`);
            },
        },
        {
            name: `preload/unknown model`,
            run: async () => {
                const
                    { runtime, calls } = runtimeWith(),
                    statuses: ChatStatusSnapshot[] = [],
                    loaded = await createPreloadOn(runtime)({
                        model: `missing` as ChatModelId,
                        onStatus: value => statuses.push(value),
                    });
                assertEqual(loaded, false, `not preloaded`);
                assertEqual(calls.start, 0, `no start`);
                assertEqual(statuses[statuses.length - 1].error, `Unknown model`, `error`);
            },
        },
        {
            name: `preload/start failure`,
            run: async () => {
                const
                    { runtime, calls } = runtimeWith({ failStart: true }),
                    statuses: ChatStatusSnapshot[] = [],
                    loaded = await createPreloadOn(runtime)({
                        model: ChatModelId.qwen3_vl_2b,
                        onStatus: value => statuses.push(value),
                    });
                assertEqual(loaded, false, `failed preload`);
                assertEqual(calls.start, 1, `one start`);
                const last = statuses[statuses.length - 1];
                assertEqual(last.status, LlmStatus.error, `error status`);
                assertEqual(last.error, `start failed`, `error`);
            },
        },
        {
            name: `preload/unsupported`,
            run: async () => {
                const
                    fake = createFakeEngine({ backend: LlmBackend.cpu }),
                    runtime = createRuntime({
                        engines: { cpu: fake.engine },
                        backend: LlmBackend.none,
                    }),
                    statuses: ChatStatusSnapshot[] = [],
                    loaded = await createPreloadOn(runtime)({
                        model: ChatModelId.qwen3_vl_2b,
                        onStatus: value => statuses.push(value),
                    });
                assertEqual(loaded, false, `unsupported preload`);
                assertEqual(fake.calls.start, 0, `no start`);
                const last = statuses[statuses.length - 1];
                assertEqual(last.status, LlmStatus.unsupported, `unsupported`);
                assertEqual(last.availability, ChatStatus.offline, `offline`);
            },
        },
        {
            name: `preload/public entry`,
            run: async () => {
                const
                    statuses: ChatStatusSnapshot[] = [],
                    loaded = await preloadModel({
                        model: `missing` as ChatModelId,
                        onStatus: value => statuses.push(value),
                    });
                assertEqual(loaded, false, `public preload`);
                assertEqual(statuses.length, 1, `one status`);
                assertEqual(statuses[0].error, `Unknown model`, `error`);
            },
        },
        {
            name: `describe/image`,
            run: async () => {
                const
                    statuses: ChatStatusSnapshot[] = [],
                    streams: string[] = [],
                    speeds: number[] = [],
                    estimates: EstimateReport[] = [];
                resetEstimates();
                const
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        chatText: `A red square`,
                        onChat: params => params.onSpeed?.(42),
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    });
                const described = await createDescribeImageOn(runtime)({
                    image: `one`,
                    onText: value => streams.push(value),
                    onSpeed: value => speeds.push(value),
                    onEstimate: value => estimates.push(value),
                    onStatus: value => statuses.push(value),
                });
                assertEqual(described, `A red square`, `english description`);
                assertEqual(cpu.calls.start, 1, `describer load`);
                assertEqual(cpu.calls.chat, 1, `one chat per image`);
                assertEqual(cpu.requests[0].limits.maxReplyTokens, 128, `budget`);
                assertEqual(cpu.requests[0].temperature, 0.1, `temperature`);
                assertEqual(cpu.requests[0].repeatPenalty, 1, `penalty`);
                assertEqual(cpu.requests[0].messages.length, 2, `two turns`);
                assertEqual(
                    cpu.requests[0].messages[0].content,
                    imageSystem,
                    `default rules`,
                );
                assertEqual(
                    cpu.requests[0].messages[1].content,
                    imageNote,
                    `image note`,
                );
                assertEqual(
                    cpu.requests[0].messages[1].images?.[0],
                    `one`,
                    `one image`,
                );
                assertEqual(streams.length > 0, true, `stream reported`);
                assertEqual(speeds[0], 42, `speed forwarded`);
                assertEqual(estimates.length, 1, `one estimate`);
                assertEqual(estimates[0].breakdown.length, 2, `two stages`);
                assertEqual(
                    estimates[0].breakdown[0].operation,
                    EstimateOperation.analyze,
                    `analysis stage`,
                );
                assertEqual(
                    estimates[0].breakdown[1].operation,
                    EstimateOperation.describe,
                    `describe stage`,
                );
                assertEqual(estimates[0].totalEst, 120, `fallback total`);
                assertEqual(
                    statuses.some(value => value.requesting === true),
                    true,
                    `request reported`,
                );
            },
        },
        {
            name: `describe/image cpu only`,
            run: async () => {
                await withGpu(async () => {
                    const
                        gpu = createFakeEngine({
                            backend: LlmBackend.gpu,
                            chatText: `GPU square`,
                        }),
                        cpu = createFakeEngine({
                            backend: LlmBackend.cpu,
                            chatText: `CPU square`,
                        }),
                        runtime = createRuntime({
                            engines: { cpu: cpu.engine, litert: gpu.engine },
                        }),
                        text = await createDescribeImageOn(runtime)({
                            image: `one`,
                        });
                    assertEqual(text, `CPU square`, `cpu description`);
                    assertEqual(
                        cpu.models[0]?.id,
                        describeModelId,
                        `cpu describer model`,
                    );
                    assertEqual(gpu.calls.start, 0, `gpu untouched`);
                    assertEqual(cpu.calls.chat, 1, `cpu chat`);
                }, {});
            },
        },
        {
            name: `describe/image failure`,
            run: async () => {
                resetEstimates();
                const
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        chatImpl: async () => {
                            throw new Error(`image failed`);
                        },
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    });
                let error = ``;
                await createDescribeImageOn(runtime)({
                    image: `one`,
                }).catch(reason => {
                    error = `${(reason as Error)?.message || reason}`;
                });
                assertEqual(error, `image failed`, `failure thrown`);
                assertEqual(cpu.calls.chat, 1, `one attempt`);
            },
        },
        {
            name: `describe/image rules`,
            run: async () => {
                resetEstimates();
                const
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        chatText: `A red square`,
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    });
                await createDescribeImageOn(runtime)({
                    image: `one`,
                    systemRulesOverride: `host rules`,
                });
                assertEqual(
                    cpu.requests[0].messages[0].content,
                    `host rules`,
                    `rules override`,
                );
            },
        },
        {
            name: `describe/image empty`,
            run: async () => {
                resetEstimates();
                const
                    statuses: ChatStatusSnapshot[] = [],
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        chatText: ``,
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    }),
                    text = await createDescribeImageOn(runtime)({
                        image: `one`,
                        onStatus: value => statuses.push(value),
                    });
                assertEqual(text, ``, `empty text`);
                assertEqual(
                    statuses[statuses.length - 1].error,
                    `No description`,
                    `empty error`,
                );
            },
        },
        {
            name: `describe/enhanced`,
            run: async () => {
                resetEstimates();
                const
                    replies: string[] = [],
                    estimates: EstimateReport[] = [],
                    stages: string[] = [];
                let call = 0;
                replies.push(
                    `Ein roter Baum`,
                    `tree, sky`,
                    `1. Baum\n2. Himmel`,
                );
                const
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        chatImpl: async () => replies[call++] || ``,
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    }),
                    result = await createDescriptionEnhancedOn(runtime)({
                        descriptionEN: `A red tree`,
                        targetLanguage: `German`,
                        targetCode: `de`,
                        model: ChatModelId.qwen3_vl_2b,
                        onEstimate: value => estimates.push(value),
                        onStage: value => stages.push(value),
                    });
                assertEqual(cpu.calls.start, 1, `text model load`);
                assertEqual(cpu.calls.chat, 3, `three text calls`);
                assertEqual(result.description, `Ein roter Baum`, `translated`);
                assertEqual(result.tags.length, 2, `two tags`);
                assertEqual(result.tags[0].en, `tree`, `first tag`);
                assertEqual(result.tags[0].de, `baum`, `first tag translation`);
                assertEqual(
                    stages.join(`,`),
                    `translate,tags,translateTags`,
                    `stages`,
                );
                assertEqual(estimates.length, 1, `one estimate`);
                assertEqual(estimates[0].breakdown.length, 3, `three stages`);
                assertEqual(estimates[0].totalEst, 25, `fallback total`);
            },
        },
        {
            name: `describe/enhanced english`,
            run: async () => {
                resetEstimates();
                let call = 0;
                const
                    estimates: EstimateReport[] = [],
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        chatImpl: async () => call++ == 0 ? `tree, sky` : ``,
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    }),
                    result = await createDescriptionEnhancedOn(runtime)({
                        descriptionEN: `A red tree`,
                        targetLanguage: `English`,
                        targetCode: `en`,
                        model: ChatModelId.qwen3_vl_2b,
                        onEstimate: value => estimates.push(value),
                    });
                assertEqual(cpu.calls.chat, 1, `tags only`);
                assertEqual(result.description, `A red tree`, `english kept`);
                assertEqual(result.tags.length, 2, `two tags`);
                assertEqual(estimates[0].breakdown.length, 1, `tags stage`);
                assertEqual(
                    estimates[0].breakdown[0].operation,
                    EstimateOperation.tags,
                    `tags operation`,
                );
            },
        },
        {
            name: `describe/enhanced refusal`,
            run: async () => {
                resetEstimates();
                let call = 0;
                const
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        chatImpl: async () =>
                            call++ == 0
                                ? `"CANNOT TRANSLATE."`
                                : `tree, sky`,
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    }),
                    result = await createDescriptionEnhancedOn(runtime)({
                        descriptionEN: `A red tree`,
                        targetLanguage: `German`,
                        targetCode: `de`,
                        model: ChatModelId.qwen3_vl_2b,
                    });
                assertEqual(result.description, `A red tree`, `english kept`);
                assertEqual(result.translated, false, `not translated`);
                assertEqual(result.tags.length, 2, `tags kept`);
            },
        },
        {
            name: `describe/enhanced tag limit`,
            run: async () => {
                resetEstimates();
                const
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        chatText: `sky, tree, cloud, river`,
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    }),
                    result = await createDescriptionEnhancedOn(runtime)({
                        descriptionEN: `A red tree`,
                        targetLanguage: `English`,
                        targetCode: `en`,
                        model: ChatModelId.qwen3_vl_2b,
                    });
                assertEqual(result.tags.length, 3, `three tags`);
                assertEqual(result.tags[2].en, `cloud`, `third tag`);
            },
        },
        {
            name: `describe/enhanced empty`,
            run: async () => {
                resetEstimates();
                let estimates = 0;
                const
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        chatText: `reply`,
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    }),
                    result = await createDescriptionEnhancedOn(runtime)({
                        descriptionEN: `   `,
                        targetLanguage: `German`,
                        targetCode: `de`,
                        model: ChatModelId.qwen3_vl_2b,
                        onEstimate: () => { estimates += 1; },
                    });
                assertEqual(result.description, ``, `empty description`);
                assertEqual(result.tags.length, 0, `no tags`);
                assertEqual(cpu.calls.start, 0, `no load`);
                assertEqual(estimates, 0, `no estimate`);
            },
        },
        {
            name: `describe/enhanced no tags`,
            run: async () => {
                resetEstimates();
                const
                    estimates: EstimateReport[] = [],
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        chatText: `Ein roter Baum`,
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    }),
                    result = await createDescriptionEnhancedOn(runtime)({
                        descriptionEN: `A red tree`,
                        targetLanguage: `German`,
                        targetCode: `de`,
                        withTags: false,
                        model: ChatModelId.qwen3_vl_2b,
                        onEstimate: value => estimates.push(value),
                    });
                assertEqual(cpu.calls.chat, 1, `translation only`);
                assertEqual(result.description, `Ein roter Baum`, `translated`);
                assertEqual(result.tags.length, 0, `no tags`);
                assertEqual(estimates[0].breakdown.length, 1, `translate stage`);
                assertEqual(
                    estimates[0].breakdown[0].operation,
                    EstimateOperation.translate,
                    `translate operation`,
                );
            },
        },
        {
            name: `describe/enhanced failure`,
            run: async () => {
                resetEstimates();
                let call = 0;
                const
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        chatImpl: async () => {
                            if (call++ == 0) return `Ein roter Baum`;
                            throw new Error(`tags failed`);
                        },
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    }),
                    result = await createDescriptionEnhancedOn(runtime)({
                        descriptionEN: `A red tree`,
                        targetLanguage: `German`,
                        targetCode: `de`,
                        model: ChatModelId.qwen3_vl_2b,
                    });
                assertEqual(result.description, `Ein roter Baum`, `translation kept`);
                assertEqual(result.tags.length, 0, `tags empty`);
            },
        },
        {
            name: `describe/estimates`,
            run: () => {
                resetEstimates();
                const fallback = estimateReport([
                    EstimateOperation.analyze,
                    EstimateOperation.describe,
                    EstimateOperation.tags,
                ]);
                assertEqual(fallback.totalEst, 126, `fallback total`);
                assertEqual(fallback.breakdown[1].est, 25, `describe fallback`);
                recordEstimate({
                    operation: EstimateOperation.analyze,
                    seconds: 3,
                });
                recordEstimate({
                    operation: EstimateOperation.tags,
                    seconds: 2,
                });
                const measured = estimateReport([
                    EstimateOperation.analyze,
                    EstimateOperation.tags,
                ]);
                assertEqual(measured.totalEst, 5, `measured total`);
                recordEstimate({
                    operation: EstimateOperation.tags,
                    seconds: 0,
                });
                assertEqual(
                    estimateReport([EstimateOperation.tags]).breakdown[0].est,
                    2,
                    `zero ignored`,
                );
                assertEqual(
                    localStorage.getItem(`degreesign-chat-estimates-v1`)
                        != null,
                    true,
                    `estimate stored`,
                );
                resetEstimates();
                assertEqual(
                    estimateReport([EstimateOperation.analyze]).breakdown[0].est,
                    95,
                    `reset fallback`,
                );
                assertEqual(
                    localStorage.getItem(`degreesign-chat-estimates-v1`),
                    null,
                    `estimate cleared`,
                );
            },
        },
        {
            name: `describe/images wrapper`,
            run: async () => {
                resetEstimates();
                const
                    events: Array<[number, string?, string?, number?]> = [],
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        chatText: `A red square`,
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    }),
                    results = await createDescribeImagesOn(runtime)({
                        targetLanguage: `en`,
                        images: [`one`, `two`],
                        currentIndex: (
                            index,
                            descriptionEN,
                            description,
                            durationMs,
                        ) => events.push([
                            index,
                            descriptionEN,
                            description,
                            durationMs,
                        ]),
                    });
                assertEqual(results.length, 2, `two results`);
                assertEqual(
                    results[0].descriptionEN,
                    `A red square`,
                    `first english`,
                );
                assertEqual(
                    results[0].description,
                    `A red square`,
                    `english kept`,
                );
                assertEqual(cpu.calls.chat, 2, `one chat per image`);
                assertEqual(events.length, 6, `three events per image`);
                assertEqual(events[0][1], undefined, `first start`);
                assertEqual(events[1][1], `A red square`, `first english ready`);
                assertEqual(events[2][2], `A red square`, `first final`);
                assertEqual(events[3][0], 1, `second start`);
            },
        },
        {
            name: `describe/images gpu`,
            run: async () => {
                await withGpu(async () => {
                    const
                        cpu = createFakeEngine({
                            backend: LlmBackend.cpu,
                            chatText: `A red square`,
                        }),
                        gpu = createFakeEngine({
                            backend: LlmBackend.gpu,
                            chatText: `Ein rotes Quadrat`,
                        }),
                        runtime = createRuntime({
                            engines: {
                                cpu: cpu.engine,
                                litert: gpu.engine,
                            },
                        }),
                        results = await createDescribeImagesOn(runtime)({
                            targetLanguage: `German`,
                            images: [`one`],
                        });
                    assertEqual(
                        results[0].descriptionEN,
                        `A red square`,
                        `english description`,
                    );
                    assertEqual(
                        results[0].description,
                        `Ein rotes Quadrat`,
                        `translated description`,
                    );
                    assertEqual(cpu.calls.chat, 1, `cpu describes`);
                    assertEqual(gpu.calls.chat, 1, `gpu translates`);
                    assertEqual(
                        cpu.requests[0].limits.maxReplyTokens,
                        128,
                        `describe budget`,
                    );
                    assertEqual(
                        gpu.requests[0].limits.maxReplyTokens,
                        256,
                        `translation budget`,
                    );
                });
            },
        },
        {
            name: `describe/translated wrapper`,
            run: async () => {
                await withGpu(async () => {
                    const
                        events: Array<[number, string?, string?]> = [],
                        gpu = createFakeEngine({
                            backend: LlmBackend.gpu,
                            chatText: `Ein Baum`,
                        }),
                        runtime = createRuntime({
                            engines: { litert: gpu.engine },
                        }),
                        results = await createDescribeTranslatedOn(runtime)({
                            targetLanguage: `German`,
                            descriptions: [`A tree`],
                            currentIndex: (
                                index,
                                descriptionEN,
                                description,
                            ) => events.push([
                                index,
                                descriptionEN,
                                description,
                            ]),
                        });
                    assertEqual(results.length, 1, `one result`);
                    assertEqual(results[0], `Ein Baum`, `translated`);
                    assertEqual(events.length, 1, `one event`);
                    assertEqual(events[0][2], `Ein Baum`, `event translation`);
                });
            },
        },
        {
            name: `chat/status and stream`,
            run: async () => {
                const
                    statuses: ChatStatusSnapshot[] = [],
                    reasoned: string[] = [],
                    replies: string[] = [],
                    { chat, requests } = chatWith({
                        chatText: `hello`,
                        thinkingText: `why`,
                    });
                const cancel = chat({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [userMessage(`hi`)],
                    limits: { gpuShare: 0.35 },
                    reasoning: true,
                    onThinking: value => reasoned.push(value),
                    onResponse: value => replies.push(value),
                    onStatus: value => statuses.push(value),
                });
                assertEqual(typeof cancel, `function`, `cancel handle`);
                await sleep(20);
                assertEqual(statuses[0].requesting, false, `idle start`);
                assertEqual(statuses[0].ready, false, `not ready start`);
                assertEqual(
                    statuses[0].model,
                    ChatModelId.qwen3_vl_2b,
                    `model start`,
                );
                assertEqual(statuses[0].availability, ChatStatus.away, `away start`);
                assertEqual(
                    statuses.some(value => value.requesting),
                    true,
                    `requesting emitted`,
                );
                assertEqual(statuses[statuses.length - 1].requesting, false, `idle end`);
                assertEqual(statuses[statuses.length - 1].ready, true, `ready end`);
                assertEqual(statuses[statuses.length - 1].percent, 100, `percent end`);
                assertEqual(statuses[statuses.length - 1].error, undefined, `no error`);
                assertEqual(replies[replies.length - 1], `hello`, `accumulated reply`);
                assertEqual(reasoned[reasoned.length - 1], `why`, `accumulated thinking`);
                assertEqual(requests.length, 1, `one request`);
                assertEqual(requests[0].limits.gpuShare, 0.35, `call share`);
            },
        },
        {
            name: `chat/failure unloads`,
            run: async () => {
                const
                    { chat, calls } = chatWith({ failChat: true }),
                    statuses: ChatStatusSnapshot[] = [];
                chat({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [userMessage(`hi`)],
                    onResponse: () => { },
                    onStatus: value => statuses.push(value),
                });
                await waitFor(
                    () => statuses[statuses.length - 1]?.error == `chat failed`,
                    `chat error`,
                );
                // failed turns start cold
                assertEqual(calls.unload, 1, `failed turn unloads`);
                assertEqual(statuses[statuses.length - 1].ready, false, `cold retry`);
            },
        },
        {
            name: `speed/opt-in`,
            run: async () => {
                const
                    speeds: number[] = [],
                    prompts: number[] = [],
                    { chat } = chatWith({
                        chatImpl: async params => {
                            params.onSpeed?.(12.5);
                            params.onPromptSpeed?.(7.5);
                            params.onText(`ok`);
                            return `ok`;
                        },
                    });
                chat({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [userMessage(`hi`)],
                    onResponse: () => { },
                    onSpeed: value => speeds.push(value),
                    onPromptSpeed: value => prompts.push(value),
                });
                await waitFor(() => speeds.length == 1, `speed callback`);
                await waitFor(() => prompts.length == 1, `prompt callback`);
                assertEqual(speeds[0], 12.5, `speed forwarded`);
                assertEqual(prompts[0], 7.5, `prompt speed forwarded`);
            },
        },
        {
            name: `chat/text and images`,
            run: async () => {
                const
                    image = `data:image/png;base64,QQ==`,
                    vision = chatWith({ chatText: `seen` }),
                    visionStatuses: ChatStatusSnapshot[] = [],
                    replies: string[] = [];
                vision.chat({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [{ role: LlmRole.user, content: `what`, images: [image] }],
                    onResponse: value => replies.push(value),
                    onStatus: value => visionStatuses.push(value),
                });
                await waitFor(() => vision.requests.length == 1, `vision chat`);
                assertEqual(vision.requests.length, 1, `vision chat`);
                assertEqual(vision.requests[0].messages[0].content, `what`, `text passed`);
                assertEqual(vision.requests[0].messages[0].images?.[0], image, `image passed`);
                assertEqual(visionStatuses[0].supportsImages, true, `vision status`);
                assertEqual(visionStatuses[0].supportsAudio, false, `no audio status`);
                await waitFor(() => replies[replies.length - 1] == `seen`, `vision reply`);
                assertEqual(replies[replies.length - 1], `seen`, `vision reply`);
                assertEqual(visionStatuses[visionStatuses.length - 1].requesting, false, `done`);
                assertEqual(visionStatuses[visionStatuses.length - 1].error, undefined, `no error`);
                const only = chatWith({ chatText: `seen` });
                only.chat({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [{ role: LlmRole.user, content: ``, images: [image] }],
                    onResponse: () => { },
                });
                await waitFor(() => only.requests.length == 1, `image only chat`);
                assertEqual(only.requests.length, 1, `image only chat`);
                assertEqual(only.requests[0].messages[0].images?.length, 1, `only image passed`);
                assertEqual(only.requests[0].messages[0].content, ``, `no text kept`);
            },
        },
        {
            name: `chat/gpu model`,
            run: async () => {
                const
                    image = `data:image/png;base64,QQ==`,
                    statuses: ChatStatusSnapshot[] = [],
                    replies: string[] = [],
                    { chat, requests } = chatWith({
                        backend: LlmBackend.gpu,
                        chatText: `seen`,
                    });
                chat({
                    model: ChatModelId.gemma4_e2b_web,
                    messages: [{ role: LlmRole.user, content: `what`, images: [image] }],
                    onResponse: value => replies.push(value),
                    onStatus: value => statuses.push(value),
                });
                await waitFor(() => replies[replies.length - 1] == `seen`, `gpu reply`);
                assertEqual(requests.length, 1, `gpu chat`);
                assertEqual(requests[0].messages[0].images, undefined, `gpu image dropped`);
                const last = statuses[statuses.length - 1];
                assertEqual(statuses[0].model, ChatModelId.gemma4_e2b_web, `gpu model start`);
                assertEqual(last.backend, LlmBackend.gpu, `gpu backend`);
                assertEqual(last.supportsImages, false, `gpu supports images`);
                assertEqual(last.supportsAudio, false, `gpu supports audio`);
                assertEqual(last.error, undefined, `gpu no error`);
            },
        },
        {
            name: `chat/mobile build`,
            run: async () => {
                const
                    nav = navigator as Navigator & {
                        userAgentData?: { mobile?: boolean },
                    },
                    hadAgent = Object.prototype.hasOwnProperty.call(nav, `userAgent`),
                    agent = nav.userAgent,
                    hadHints = Object.prototype.hasOwnProperty.call(nav, `userAgentData`),
                    hints = nav.userAgentData;
                Object.defineProperty(nav, `userAgent`, {
                    configurable: true,
                    value: `Mozilla/5.0 (Linux; Android 14; Pixel 8)`,
                });
                Object.defineProperty(nav, `userAgentData`, {
                    configurable: true,
                    value: { mobile: true },
                });
                try {
                    const
                        statuses: ChatStatusSnapshot[] = [],
                        { chat, models, requests } = chatWith({
                            backend: LlmBackend.gpu,
                            chatText: `seen`,
                        });
                    chat({
                        model: ChatModelId.gemma4_e2b_web,
                        messages: [userMessage(`hi`)],
                        onResponse: () => { },
                        onStatus: value => statuses.push(value),
                    });
                    await waitFor(() => requests.length == 1, `mobile swap chat`);
                    assertEqual(
                        models[0].id,
                        ChatModelId.gemma4_e2b_web,
                        `mobile build loaded`,
                    );
                    assertEqual(
                        statuses[0].model,
                        ChatModelId.gemma4_e2b_web,
                        `mobile build start`,
                    );
                    assertEqual(
                        statuses[statuses.length - 1].model,
                        ChatModelId.gemma4_e2b_web,
                        `mobile build end`,
                    );
                    assertEqual(statuses[0].supportsImages, false, `mobile no images`);
                    assertEqual(statuses[0].supportsAudio, false, `mobile no audio`);
                } finally {
                    if (hadAgent)
                        Object.defineProperty(nav, `userAgent`, {
                            configurable: true,
                            value: agent,
                        });
                    else delete (nav as unknown as Record<string, unknown>).userAgent;
                    if (hadHints)
                        Object.defineProperty(nav, `userAgentData`, {
                            configurable: true,
                            value: hints,
                        });
                    else delete (nav as unknown as Record<string, unknown>).userAgentData;
                };
            },
        },
        {
            name: `chat/desktop web build`,
            run: async () => {
                const
                    nav = navigator as Navigator & {
                        userAgentData?: { mobile?: boolean },
                    },
                    hadAgent = Object.prototype.hasOwnProperty.call(nav, `userAgent`),
                    agent = nav.userAgent,
                    hadHints = Object.prototype.hasOwnProperty.call(nav, `userAgentData`),
                    hints = nav.userAgentData;
                Object.defineProperty(nav, `userAgent`, {
                    configurable: true,
                    value: `Mozilla/5.0 (X11; Linux x86_64)`,
                });
                Object.defineProperty(nav, `userAgentData`, {
                    configurable: true,
                    value: { mobile: false },
                });
                try {
                    const
                        statuses: ChatStatusSnapshot[] = [],
                        { chat, models, requests } = chatWith({
                            backend: LlmBackend.gpu,
                            chatText: `seen`,
                        });
                    chat({
                        model: ChatModelId.gemma4_e2b_web,
                        messages: [userMessage(`hi`)],
                        onResponse: () => { },
                        onStatus: value => statuses.push(value),
                    });
                    await waitFor(() => requests.length == 1, `web chat`);
                    assertEqual(
                        models[0].id,
                        ChatModelId.gemma4_e2b_web,
                        `desktop web loaded`,
                    );
                    assertEqual(
                        statuses[0].model,
                        ChatModelId.gemma4_e2b_web,
                        `web build start`,
                    );
                    assertEqual(
                        statuses[statuses.length - 1].model,
                        ChatModelId.gemma4_e2b_web,
                        `web build end`,
                    );
                    assertEqual(statuses[0].supportsImages, false, `web no images`);
                    assertEqual(statuses[0].supportsAudio, false, `web no audio`);
                } finally {
                    if (hadAgent)
                        Object.defineProperty(nav, `userAgent`, {
                            configurable: true,
                            value: agent,
                        });
                    else delete (nav as unknown as Record<string, unknown>).userAgent;
                    if (hadHints)
                        Object.defineProperty(nav, `userAgentData`, {
                            configurable: true,
                            value: hints,
                        });
                    else delete (nav as unknown as Record<string, unknown>).userAgentData;
                };
            },
        },
        {
            name: `chat/audio`,
            run: async () => {
                const audio = `data:audio/wav;base64,QQ==`;
                const
                    gpu = chatWith({ backend: LlmBackend.gpu, chatText: `heard` }),
                    gpuStatuses: ChatStatusSnapshot[] = [],
                    gpuReplies: string[] = [];
                gpu.chat({
                    model: ChatModelId.gemma4_e2b_web,
                    messages: [{ role: LlmRole.user, content: `listen`, audio: [audio] }],
                    onResponse: value => gpuReplies.push(value),
                    onStatus: value => gpuStatuses.push(value),
                });
                await waitFor(
                    () => gpuReplies[gpuReplies.length - 1] == `heard`,
                    `gpu audio reply`,
                );
                assertEqual(gpu.requests.length, 1, `gpu audio chat`);
                assertEqual(gpu.requests[0].messages[0].audio, undefined, `gpu audio dropped`);
                assertEqual(gpu.requests[0].messages[0].content, `listen`, `gpu audio text`);
                assertEqual(gpuStatuses[0].supportsAudio, false, `gpu audio status`);
                assertEqual(
                    gpuStatuses[gpuStatuses.length - 1].error,
                    undefined,
                    `gpu audio no error`,
                );
                const
                    only = chatWith({ backend: LlmBackend.gpu, chatText: `heard` }),
                    onlyStatuses: ChatStatusSnapshot[] = [];
                only.chat({
                    model: ChatModelId.gemma4_e2b_web,
                    messages: [{ role: LlmRole.user, content: ``, audio: [audio] }],
                    onResponse: () => { },
                    onStatus: value => onlyStatuses.push(value),
                });
                await waitFor(
                    () => onlyStatuses.some(value => !!value.error),
                    `audio only rejected`,
                );
                assertEqual(only.requests.length, 0, `no audio only chat`);
                assertEqual(
                    onlyStatuses[onlyStatuses.length - 1].error,
                    `Model does not accept audio`,
                    `audio only error`,
                );
                const
                    cpu = chatWith(),
                    cpuStatuses: ChatStatusSnapshot[] = [];
                cpu.chat({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [{ role: LlmRole.user, content: ``, audio: [audio] }],
                    onResponse: () => { },
                    onStatus: value => cpuStatuses.push(value),
                });
                await waitFor(() => cpuStatuses.some(value => !!value.error), `audio rejected`);
                assertEqual(cpu.requests.length, 0, `no cpu audio chat`);
                assertEqual(
                    cpuStatuses[cpuStatuses.length - 1].error,
                    `Model does not accept audio`,
                    `audio error`,
                );
                const
                    stripped = chatWith({ chatText: `ok` }),
                    strippedStatuses: ChatStatusSnapshot[] = [];
                stripped.chat({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [{
                        role: LlmRole.user,
                        content: `read this`,
                        audio: [audio],
                    }],
                    onResponse: () => { },
                    onStatus: value => strippedStatuses.push(value),
                });
                await waitFor(() => stripped.requests.length == 1, `stripped audio chat`);
                assertEqual(
                    stripped.requests[0].messages[0].audio,
                    undefined,
                    `audio stripped`,
                );
                assertEqual(
                    stripped.requests[0].messages[0].content,
                    `read this`,
                    `stripped text kept`,
                );
                assertEqual(
                    strippedStatuses[strippedStatuses.length - 1].error,
                    undefined,
                    `stripped no error`,
                );
            },
        },
        {
            name: `chat/real image pipeline`,
            run: async () => {
                const
                    source = paintImage(512, 256),
                    sent: EngineMessage[][] = [],
                    replies: string[] = [],
                    statuses: ChatStatusSnapshot[] = [],
                    { chat } = chatWith({
                        chatImpl: async params => await runEngineChat({
                            model: modelOf(ChatModelId.qwen3_vl_2b),
                            params,
                            start: async messages => {
                                sent.push(messages);
                                return streamOf({
                                    choices: [{
                                        delta: { content: `seen` },
                                        finish_reason: `stop`,
                                    }],
                                });
                            },
                            stopped: () => params.signal?.aborted === true,
                        }),
                    });
                chat({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [{ role: LlmRole.user, content: `what`, images: [source] }],
                    onResponse: value => replies.push(value),
                    onStatus: value => statuses.push(value),
                });
                await waitFor(() => replies[replies.length - 1] == `seen`, `reply`);
                await waitFor(
                    () => statuses[statuses.length - 1]?.requesting === false,
                    `settled`,
                );
                assertEqual(sent.length, 1, `one engine call`);
                const content = sent[0][0].content;
                if (typeof content == `string`) throw new Error(`parts expected`);
                assertEqual(content.length, 2, `text and image`);
                assertEqual(content[0].type, `text`, `text part`);
                if (content[0].type != `text`) throw new Error(`text expected`);
                assertEqual(content[0].text, `what`, `text value`);
                const image = content[1];
                if (image.type != `image`) throw new Error(`image expected`);
                assert(image.url.startsWith(`data:image/jpeg`), `resized jpeg`);
                const bitmap = await createImageBitmap(
                    await (await fetch(image.url)).blob());
                assertEqual(bitmap.width, 512, `image width`);
                assertEqual(bitmap.height, 256, `image height`);
                bitmap.close();
                assertEqual(replies[replies.length - 1], `seen`, `reply`);
                assertEqual(statuses[statuses.length - 1].error, undefined, `no error`);
            },
        },
        {
            name: `chat/unknown model`,
            run: async () => {
                const
                    { chat, calls } = chatWith(),
                    statuses: ChatStatusSnapshot[] = [];
                chat({
                    model: `missing` as ChatModelId,
                    messages: [userMessage(`hi`)],
                    onResponse: () => { },
                    onStatus: value => statuses.push(value),
                });
                await sleep(10);
                assertEqual(statuses[statuses.length - 1].error, `Unknown model`, `error`);
                assertEqual(calls.start, 0, `no start`);
            },
        },
        {
            name: `chat/empty prompt`,
            run: async () => {
                const
                    { chat, calls } = chatWith(),
                    statuses: ChatStatusSnapshot[] = [];
                chat({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [{ role: LlmRole.system, content: `only` }],
                    onResponse: () => { },
                    onStatus: value => statuses.push(value),
                });
                await sleep(10);
                assertEqual(calls.start, 0, `no start`);
                assertEqual(statuses.length >= 1, true, `status emitted`);
                assertEqual(statuses[statuses.length - 1].requesting, false, `not requesting`);
                assertEqual(statuses[statuses.length - 1].error, `No prompt`, `no prompt error`);
            },
        },
        {
            name: `chat/last call wins`,
            run: async () => {
                const
                    gate = deferred(),
                    { chat, requests } = chatWith({
                        chatText: `second`,
                        chatGate: gate.promise,
                    }),
                    firstReplies: string[] = [],
                    secondReplies: string[] = [];
                chat({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [userMessage(`first`)],
                    onResponse: value => firstReplies.push(value),
                });
                await sleep(10);
                chat({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [userMessage(`second`)],
                    onResponse: value => secondReplies.push(value),
                });
                await sleep(10);
                assertEqual(requests[0].signal?.aborted, true, `first aborted`);
                gate.resolve();
                await sleep(20);
                assertEqual(firstReplies.length, 0, `first silent`);
                assertEqual(secondReplies[secondReplies.length - 1], `second`, `second reply`);
            },
        },
        {
            name: `chat/cancel stream`,
            run: async () => {
                const
                    gate = deferred(),
                    { chat, calls, requests } = chatWith({ chatGate: gate.promise }),
                    statuses: ChatStatusSnapshot[] = [],
                    replies: string[] = [],
                    cancel = chat({
                        model: ChatModelId.qwen3_vl_2b,
                        messages: [userMessage(`hi`)],
                        onResponse: value => replies.push(value),
                        onStatus: value => statuses.push(value),
                    });
                await sleep(10);
                cancel();
                gate.resolve();
                await sleep(20);
                assertEqual(requests[0].signal?.aborted, true, `stream aborted`);
                assertEqual(calls.unload >= 1, true, `model unloaded`);
                assertEqual(statuses[statuses.length - 1].ready, false, `not ready`);
                assertEqual(statuses[statuses.length - 1].status, LlmStatus.idle, `idle`);
                assertEqual(replies.length, 0, `no reply after cancel`);
            },
        },
        {
            name: `chat/cancel before model resolves`,
            run: async () => {
                const
                    cpu = createFakeEngine({ backend: LlmBackend.cpu }),
                    gpu = createFakeEngine({ backend: LlmBackend.gpu }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine, litert: gpu.engine },
                        mobile: () => false,
                    }),
                    cpuModel = modelOf(ChatModelId.qwen3_vl_2b),
                    gpuModel = modelOf(ChatModelId.gemma4_e2b_web);
                await runtime.load({
                    model: cpuModel,
                    limits: resolveLlmLimits(),
                    onProgress: () => { },
                });
                createChatOn(runtime)({
                    model: gpuModel.id,
                    messages: [userMessage(`hi`)],
                    onResponse: () => { },
                })();
                await sleep(20);
                assertEqual(cpu.calls.unload, 0, `resident cpu kept`);
                assertEqual(runtime.ready(cpuModel.id), true, `cpu ready`);
                assertEqual(gpu.calls.start, 0, `no gpu start`);
            },
        },
        {
            name: `chat/cancel load`,
            run: async () => {
                const
                    gate = deferred(),
                    { chat, calls } = chatWith({ loadGate: gate.promise }),
                    statuses: ChatStatusSnapshot[] = [],
                    cancel = chat({
                        model: ChatModelId.qwen3_vl_2b,
                        messages: [userMessage(`hi`)],
                        onResponse: () => { },
                        onStatus: value => statuses.push(value),
                    });
                await sleep(10);
                cancel();
                gate.resolve();
                await sleep(20);
                assertEqual(calls.chat, 0, `no chat`);
                assertEqual(statuses[statuses.length - 1].status, LlmStatus.idle, `idle`);
                assertEqual(statuses[statuses.length - 1].requesting, false, `not requesting`);
            },
        },
        {
            name: `chat/cancel after reply`,
            run: async () => {
                const
                    { chat, calls } = chatWith(),
                    cancel = chat({
                        model: ChatModelId.qwen3_vl_2b,
                        messages: [userMessage(`hi`)],
                        onResponse: () => { },
                    });
                await sleep(20);
                cancel();
                await sleep(10);
                assertEqual(calls.unload >= 1, true, `model unloaded after reply`);
            },
        },
        {
            name: `chat/stale cancel`,
            run: async () => {
                const
                    { chat, calls } = chatWith(),
                    firstCancel = chat({
                        model: ChatModelId.qwen3_vl_2b,
                        messages: [userMessage(`one`)],
                        onResponse: () => { },
                    });
                await sleep(20);
                chat({
                    model: ChatModelId.qwen3_vl_2b,
                    messages: [userMessage(`two`)],
                    onResponse: () => { },
                });
                firstCancel();
                await sleep(20);
                assertEqual(calls.unload, 0, `stale cancel ignored`);
            },
        },
        {
            name: `chat/minimal input`,
            run: async () => {
                const
                    { chat, calls } = chatWith(),
                    cancel = chat({
                        model: ChatModelId.qwen3_vl_2b,
                        messages: [userMessage(`hi`)],
                        onResponse: () => { },
                    });
                await sleep(20);
                assertEqual(calls.chat, 1, `chat ran with required callbacks`);
                assertEqual(typeof cancel, `function`, `cancel handle`);
            },
        },
        {
            name: `chat/default model`,
            run: async () => {
                const
                    expected = await resolveLlmModel(),
                    cpu = createFakeEngine({ backend: LlmBackend.cpu }),
                    gpu = createFakeEngine({ backend: LlmBackend.gpu }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine, litert: gpu.engine },
                    }),
                    replies: string[] = [];
                createChatOn(runtime)({
                    messages: [userMessage(`hi`)],
                    onResponse: value => replies.push(value),
                });
                await waitFor(
                    () => replies[replies.length - 1] == `reply`,
                    `default reply`,
                );
                assertEqual(runtime.model()?.id, expected?.id, `default model`);
                assertEqual(cpu.calls.start + gpu.calls.start, 1, `one load`);
            },
        },
        {
            name: `chat/public entry`,
            run: async () => {
                const statuses: ChatStatusSnapshot[] = [];
                const cancel = createChat({
                    model: `missing` as ChatModelId,
                    messages: [userMessage(`hi`)],
                    onResponse: () => { },
                    onStatus: value => statuses.push(value),
                });
                assertEqual(typeof cancel, `function`, `cancel handle`);
                await sleep(10);
                assertEqual(statuses[statuses.length - 1].error, `Unknown model`, `error`);
                assertEqual(statuses[statuses.length - 1].requesting, false, `not requesting`);
            },
        },
        {
            name: `logging/opt-in`,
            run: async () => {
                const
                    model = modelOf(ChatModelId.qwen3_vl_2b),
                    captured: unknown[][] = [],
                    original = console.log,
                    params = {
                        messages: [userMessage(`hi`)],
                        limits: defaultLlmLimits,
                        reasoning: false,
                        onReason: () => { },
                        onText: () => { },
                    },
                    start = async () => streamOf({
                        choices: [{ delta: { content: `ok` } }],
                    });
                console.log = (...args: unknown[]) => { captured.push(args); };
                try {
                    await runEngineChat({ model, params, start, stopped: () => false });
                    assertEqual(captured.length, 0, `silent by default`);
                    await runEngineChat({
                        model,
                        params: { ...params, logging: true },
                        start,
                        stopped: () => false,
                    });
                    const names = captured.map(args => args[0]);
                    assert(names.includes(`Local chat call`), `call log`);
                    assert(names.includes(`Local chat reply`), `reply log`);
                    assert(names.includes(`Local chat finish`), `finish log`);
                    const logged = captured[0]?.[2] as Array<{ content: string }>;
                    assertEqual(logged[0].content, `****`, `censored messages`);
                    captured.length = 0;
                    await runEngineChat({
                        model,
                        params,
                        start: async () => { throw new Error(`boom`); },
                        stopped: () => false,
                    });
                    assertEqual(captured.length, 0, `failure silent`);
                    await runEngineChat({
                        model,
                        params: { ...params, logging: true },
                        start: async () => { throw new Error(`boom`); },
                        stopped: () => false,
                    });
                    assertEqual(
                        captured.some(args => args[0] == `Local chat failed`),
                        true,
                        `failure log`,
                    );
                    captured.length = 0;
                    const quiet = runtimeWith({ failStart: true });
                    await quiet.runtime.load({
                        model,
                        limits: resolveLlmLimits(),
                        onProgress: () => { },
                    });
                    assertEqual(captured.length, 0, `load failure silent`);
                    const loud = runtimeWith({ failStart: true });
                    await loud.runtime.load({
                        model,
                        limits: resolveLlmLimits(),
                        logging: true,
                        onProgress: () => { },
                    });
                    assertEqual(captured[0]?.[0], `Local model failed`, `load failure log`);
                    captured.length = 0;
                    const { chat, requests, loggings } = chatWith();
                    chat({
                        model: ChatModelId.qwen3_vl_2b,
                        messages: [userMessage(`hi`)],
                        logging: true,
                        onResponse: () => { },
                    });
                    await sleep(20);
                    assertEqual(loggings[0], true, `start logging flag`);
                    assertEqual(requests[0]?.logging, true, `chat logging flag`);
                } finally {
                    console.log = original;
                };
            },
        },
        {
            name: `threads/heuristic`,
            run: () => {
                assertEqual(heuristicThreads(0), 3, `missing cores`);
                assertEqual(heuristicThreads(1), 1, `one core`);
                assertEqual(heuristicThreads(2), 1, `two threads`);
                assertEqual(heuristicThreads(4), 3, `four threads`);
                assertEqual(heuristicThreads(6), 5, `six threads`);
                assertEqual(heuristicThreads(8), 7, `eight threads`);
                assertEqual(heuristicThreads(12), 10, `twelve threads`);
                assertEqual(heuristicThreads(16), 13, `sixteen threads`);
                assertEqual(heuristicThreads(32), 26, `thirty two threads`);
            },
        },
        {
            name: `wllama/vision limits`,
            run: () => {
                const
                    instruct = visionLimits(
                        modelOf(ChatModelId.qwen3_vl_2b_instruct)),
                    thinking = visionLimits(modelOf(ChatModelId.qwen3_vl_2b)),
                    text = visionLimits(modelOf(ChatModelId.gemma4_e2b_web));
                assertEqual(instruct.image_min_tokens, 16, `instruct min`);
                assertEqual(instruct.image_max_tokens, 128, `instruct max`);
                assertEqual(Object.keys(thinking).length, 0, `thinking unset`);
                assertEqual(Object.keys(text).length, 0, `text unset`);
            },
        },
        {
            name: `litert/download once`,
            run: async () => {
                const
                    name = `ds-chat-test-litert`,
                    url = `https://models.test/gemma.litertlm`,
                    bytes = new Uint8Array(4096).fill(7),
                    progress: number[] = [],
                    fetches: string[] = [],
                    original = globalThis.fetch;
                globalThis.fetch = (async (input: RequestInfo | URL) => {
                    fetches.push(`${input}`);
                    return new Response(new Blob([bytes]).stream(), {
                        status: 200,
                        headers: { 'content-length': `${bytes.byteLength}` },
                    });
                }) as typeof fetch;
                try {
                    const cache = await caches.open(name);
                    await Promise.all([
                        cacheModel(url, cache, undefined, value => progress.push(value)),
                        cacheModel(url, cache, undefined, () => { }),
                    ]);
                    assertEqual(fetches.length, 1, `one download`);
                    assertEqual(progress[progress.length - 1], 1, `full progress`);
                    const
                        stored = await cache.match(url),
                        size = (await stored?.arrayBuffer())?.byteLength;
                    assertEqual(size, bytes.byteLength, `stored bytes`);
                    // settled download is not cached
                    await cacheModel(url, cache, undefined, () => { });
                    assertEqual(fetches.length, 2, `fresh download after settle`);
                    await caches.delete(name);
                } finally {
                    globalThis.fetch = original;
                };
            },
        },
        {
            name: `store/resume plan`,
            run: () => {
                const
                    part = (size: number, total = 0, etag = ``) =>
                        ({ size, total, etag }),
                    status = (code: number, headers: Record<string, string>) =>
                        new Response(null, { status: code, headers }),
                    ranged = (range: string, etag = ``) => status(206, {
                        'content-range': range,
                        ...(etag ? { etag } : {}),
                    });
                const fresh = resumePlan(
                    status(200, { 'content-length': `100` }),
                    part(0),
                );
                assertEqual(fresh?.start, 0, `fresh start`);
                assertEqual(fresh?.total, 100, `fresh total`);
                assertEqual(fresh?.etag, ``, `fresh etag`);
                const full = resumePlan(
                    status(200, { 'content-length': `100` }),
                    part(40, 100),
                );
                assertEqual(full?.start, 0, `full body restarts`);
                assertEqual(full?.total, 100, `full body total`);
                const next = resumePlan(
                    ranged(`bytes 40-99/100`, `"a"`),
                    part(40, 100, `"a"`),
                );
                assertEqual(next?.start, 40, `resume start`);
                assertEqual(next?.total, 100, `resume total`);
                assertEqual(next?.etag, `"a"`, `resume etag`);
                assertEqual(
                    resumePlan(ranged(`bytes 30-99/100`), part(40, 100)),
                    undefined,
                    `offset restarts`,
                );
                assertEqual(
                    resumePlan(ranged(`bytes 40-99/200`), part(40, 100)),
                    undefined,
                    `size restarts`,
                );
                assertEqual(
                    resumePlan(ranged(`bytes 40-99/100`, `"b"`), part(40, 100, `"a"`)),
                    undefined,
                    `etag restarts`,
                );
                const hidden = resumePlan(status(206, {}), part(40, 100));
                assertEqual(hidden?.start, 40, `hidden range continues`);
                assertEqual(hidden?.total, 100, `hidden range total`);
                const zero = resumePlan(ranged(`bytes 0-99/100`), part(0));
                assertEqual(zero?.start, 0, `zero start`);
                assertEqual(zero?.total, 100, `zero total`);
            },
        },
        {
            name: `store/part chain`,
            run: () => {
                const
                    starts = (parts: Array<{ start: number, size: number }>) =>
                        chainParts(parts).map(part => part.start),
                    size = (parts: Array<{ start: number, size: number }>) =>
                        chainParts(parts).reduce((sum, part) => sum + part.size, 0);
                assertEqual(chainParts([]).length, 0, `empty chain`);
                assertEqual(starts([{ start: 0, size: 10 }]).join(), `0`, `one part`);
                assertEqual(size([{ start: 0, size: 10 }]), 10, `one part size`);
                assertEqual(
                    starts([{ start: 0, size: 10 }, { start: 10, size: 5 }]).join(),
                    `0,10`,
                    `two parts`,
                );
                assertEqual(
                    size([{ start: 0, size: 10 }, { start: 10, size: 5 }]),
                    15,
                    `two part size`,
                );
                assertEqual(
                    starts([{ start: 10, size: 5 }]).length,
                    0,
                    `gap at zero`,
                );
                assertEqual(
                    size([{ start: 0, size: 10 }, { start: 20, size: 5 }]),
                    10,
                    `later gap`,
                );
                assertEqual(
                    size([{ start: 0, size: 10 }, { start: 5, size: 5 }]),
                    10,
                    `overlap stops`,
                );
                assertEqual(
                    size([{ start: 0, size: 0 }, { start: 0, size: 10 }]),
                    10,
                    `empty part skipped`,
                );
                assertEqual(
                    starts([{ start: 10, size: 5 }, { start: 0, size: 10 }]).join(),
                    `0,10`,
                    `unsorted chain`,
                );
            },
        },
        {
            name: `store/resume download`,
            run: async () => {
                const
                    url = `https://models.test/resume.litertlm`,
                    body = new Uint8Array(3000).map((_, index) => index % 251),
                    requests: Array<Record<string, string>> = [],
                    progress: number[] = [],
                    original = globalThis.fetch;
                let dropped = false;
                globalThis.fetch = (async (
                    _input: RequestInfo | URL,
                    init?: RequestInit,
                ) => {
                    const headers = (init?.headers || {}) as Record<string, string>;
                    requests.push(headers);
                    if (!dropped) {
                        dropped = true;
                        // cut connection delivers a prefix
                        const short = new ReadableStream<Uint8Array>({
                            start(controller) {
                                controller.enqueue(body.slice(0, 1000));
                                controller.close();
                            },
                        });
                        return new Response(short, {
                            status: 200,
                            headers: { 'content-length': `3000` },
                        });
                    };
                    const start = Number(
                        /bytes=(\d+)-(\d+)/.exec(headers.Range || ``)?.[1] || 0);
                    if (headers.Range) {
                        const rest = body.slice(start);
                        return new Response(new ReadableStream<Uint8Array>({
                            start(controller) {
                                const half = Math.ceil(rest.length / 2);
                                controller.enqueue(rest.slice(0, half));
                                controller.enqueue(rest.slice(half));
                                controller.close();
                            },
                        }), {
                            status: 206,
                            headers: {
                                'content-range':
                                    `bytes ${start}-${body.length - 1}/${body.length}`,
                            },
                        });
                    };
                    return new Response(body, {
                        status: 200,
                        headers: { 'content-length': `${body.length}` },
                    });
                }) as typeof fetch;
                try {
                    await testStore.purge();
                    const saved = await testStore.download({
                        url,
                        onProgress: value => progress.push(value),
                    });
                    if (!saved) throw new Error(`store unavailable`);
                    assertEqual(saved.complete, true, `resumed complete`);
                    assertEqual(saved.size, 3000, `full size`);
                    assertEqual(requests.length, 2, `one resume`);
                    assertEqual(requests[1].Range, `bytes=1000-2999`, `range request`);
                    assertEqual(Math.round(progress[0] * 3000), 1000, `first part progress`);
                    assertEqual(Math.round(progress[2] * 3000), 2000, `resume progress`);
                    assertEqual(progress[progress.length - 1], 1, `complete progress`);
                    const bytes = new Uint8Array(await saved.file.arrayBuffer());
                    assertEqual(bytes.length, body.length, `stored length`);
                    assertEqual(bytes[1500], body[1500], `stored middle`);
                    assertEqual(bytes[2999], body[2999], `stored tail`);
                    await testStore.remove(url);
                    assertEqual(await testStore.stored(url), undefined, `removed`);
                } finally {
                    globalThis.fetch = original;
                    await testStore.purge();
                };
            },
        },
        {
            name: `store/ignored range resumes`,
            run: async () => {
                const
                    url = `https://models.test/ignored.litertlm`,
                    body = new Uint8Array(3000).map((_, index) => index % 251),
                    full = new Uint8Array(body),
                    requests: Array<Record<string, string>> = [],
                    original = globalThis.fetch;
                // full body replays wrong prefix
                full.fill(9, 0, 1000);
                let dropped = false;
                globalThis.fetch = (async (
                    _input: RequestInfo | URL,
                    init?: RequestInit,
                ) => {
                    const headers = (init?.headers || {}) as Record<string, string>;
                    requests.push(headers);
                    if (!dropped) {
                        dropped = true;
                        return new Response(new ReadableStream<Uint8Array>({
                            start(controller) {
                                controller.enqueue(body.slice(0, 1000));
                                controller.close();
                            },
                        }), {
                            status: 200,
                            headers: { 'content-length': `3000` },
                        });
                    };
                    // host ignores range, whole file
                    return new Response(full, {
                        status: 200,
                        headers: { 'content-length': `3000` },
                    });
                }) as typeof fetch;
                try {
                    await testStore.purge();
                    const saved = await testStore.download({ url, onProgress: () => { } });
                    if (!saved) throw new Error(`store unavailable`);
                    assertEqual(requests.length, 2, `one ignored range`);
                    assertEqual(requests[1].Range, `bytes=1000-2999`, `range ignored`);
                    assertEqual(saved.size, 3000, `ignored full size`);
                    const bytes = new Uint8Array(await saved.file.arrayBuffer());
                    assertEqual(bytes.length, body.length, `ignored length`);
                    assertEqual(bytes[0], body[0], `prefix kept`);
                    assertEqual(bytes[500], body[500], `prefix middle kept`);
                    assertEqual(bytes[1500], body[1500], `suffix written`);
                    assertEqual(bytes[2999], body[2999], `ignored tail`);
                } finally {
                    globalThis.fetch = original;
                    await testStore.purge();
                };
            },
        },
        {
            name: `store/resume after stop`,
            run: async () => {
                const
                    url = `https://models.test/stop.litertlm`,
                    body = new Uint8Array(3000).map((_, index) => index % 251),
                    requests: Array<Record<string, string>> = [],
                    stop = new AbortController(),
                    original = globalThis.fetch;
                let first = true;
                globalThis.fetch = (async (
                    _input: RequestInfo | URL,
                    init?: RequestInit,
                ) => {
                    const headers = (init?.headers || {}) as Record<string, string>;
                    requests.push(headers);
                    if (first) {
                        first = false;
                        // connection stays open until aborted
                        return new Response(new ReadableStream<Uint8Array>({
                            start(controller) {
                                controller.enqueue(body.slice(0, 1000));
                                init?.signal?.addEventListener(`abort`, () =>
                                    controller.error(
                                        new DOMException(`Aborted`, `AbortError`),
                                    ), { once: true });
                            },
                        }), {
                            status: 200,
                            headers: { 'content-length': `3000` },
                        });
                    };
                    const start = Number(
                        /bytes=(\d+)-/.exec(headers.Range || ``)?.[1] || 0);
                    return new Response(body.slice(start), {
                        status: 206,
                        headers: {
                            'content-range':
                                `bytes ${start}-${body.length - 1}/${body.length}`,
                        },
                    });
                }) as typeof fetch;
                try {
                    await testStore.purge();
                    const stopped = await testStore.download({
                        url,
                        signal: stop.signal,
                        onProgress: () => stop.abort(),
                    }).then(
                        () => false,
                        (error: Error) => error.message == `Cancelled`,
                    );
                    assertEqual(stopped, true, `stop ends the download`);
                    const part = await testStore.stored(url);
                    assertEqual(part?.size, 1000, `kept the stored part`);
                    assertEqual(part?.total, 3000, `kept the total`);
                    assertEqual(part?.complete, false, `part open`);
                    const saved = await testStore.download({ url, onProgress: () => { } });
                    if (!saved) throw new Error(`store unavailable`);
                    assertEqual(saved.complete, true, `resumed after stop`);
                    assertEqual(saved.size, 3000, `full size after stop`);
                    assertEqual(requests[1].Range, `bytes=1000-2999`, `range after stop`);
                    const bytes = new Uint8Array(await saved.file.arrayBuffer());
                    assertEqual(bytes.length, body.length, `stopped length`);
                    assertEqual(bytes[0], body[0], `stopped head`);
                    assertEqual(bytes[2999], body[2999], `stopped tail`);
                } finally {
                    globalThis.fetch = original;
                    await testStore.purge();
                };
            },
        },
        {
            name: `store/network error resumes`,
            run: async () => {
                const
                    url = `https://models.test/network.gguf`,
                    body = new Uint8Array(3000).map((_, index) => index % 251),
                    requests: Array<Record<string, string>> = [],
                    original = globalThis.fetch;
                let
                    dropped = false,
                    kept = 0;
                globalThis.fetch = (async (
                    _input: RequestInfo | URL,
                    init?: RequestInit,
                ) => {
                    const headers = (init?.headers || {}) as Record<string, string>;
                    requests.push(headers);
                    if (!dropped) {
                        dropped = true;
                        return new Response(new ReadableStream<Uint8Array>({
                            start(controller) {
                                controller.enqueue(body.slice(0, 1000));
                                controller.close();
                            },
                        }), {
                            status: 200,
                            headers: { 'content-length': `3000` },
                        });
                    };
                    if (requests.length == 2) {
                        kept = (await testStore.stored(url))?.size ?? 0;
                        throw new TypeError(`Failed to fetch`);
                    };
                    const start = Number(
                        /bytes=(\d+)-/.exec(headers.Range || ``)?.[1] || 0);
                    return new Response(body.slice(start), {
                        status: 206,
                        headers: {
                            'content-range':
                                `bytes ${start}-${body.length - 1}/${body.length}`,
                        },
                    });
                }) as typeof fetch;
                try {
                    await testStore.purge();
                    const saved = await testStore.download({
                        url,
                        onProgress: () => { },
                    });
                    if (!saved) throw new Error(`store unavailable`);
                    assertEqual(kept, 1000, `kept part on network error`);
                    assertEqual(saved.complete, true, `network error resumed`);
                    assertEqual(saved.size, 3000, `network error full size`);
                    assertEqual(requests.length, 3, `one network retry`);
                    assertEqual(requests[2].Range, `bytes=1000-2999`, `network range`);
                    const bytes = new Uint8Array(await saved.file.arrayBuffer());
                    assertEqual(bytes.length, body.length, `network length`);
                    assertEqual(bytes[2999], body[2999], `network tail`);
                } finally {
                    globalThis.fetch = original;
                    await testStore.purge();
                };
            },
        },
        {
            name: `store/cache fallback resumes`,
            run: async () => {
                const
                    url = `https://models.test/cache.litertlm`,
                    body = new Uint8Array(3000).map((_, index) => index % 251),
                    requests: Array<Record<string, string>> = [],
                    stop = new AbortController(),
                    cacheStore = createModelStore(`ds-chat-cache-test`),
                    storage = navigator.storage,
                    original = globalThis.fetch,
                    directory = storage.getDirectory;
                let first = true;
                // block OPFS, keep Cache Storage
                Object.defineProperty(storage, `getDirectory`, {
                    configurable: true,
                    value: () => {
                        throw new DOMException(`Blocked`, `SecurityError`);
                    },
                });
                globalThis.fetch = (async (
                    _input: RequestInfo | URL,
                    init?: RequestInit,
                ) => {
                    const headers = (init?.headers || {}) as Record<string, string>;
                    requests.push(headers);
                    if (first) {
                        first = false;
                        return new Response(new ReadableStream<Uint8Array>({
                            start(controller) {
                                controller.enqueue(body.slice(0, 1000));
                                controller.close();
                            },
                        }), {
                            status: 200,
                            headers: { 'content-length': `${body.length}` },
                        });
                    };
                    const start = Number(
                        /bytes=(\d+)-/.exec(headers.Range || ``)?.[1] || 0);
                    return new Response(body.slice(start), {
                        status: 206,
                        headers: {
                            'content-range':
                                `bytes ${start}-${body.length - 1}/${body.length}`,
                        },
                    });
                }) as typeof fetch;
                try {
                    await caches.delete(`ds-chat-cache-test-parts`);
                    const stopped = await cacheStore.download({
                        url,
                        signal: stop.signal,
                        onProgress: () => stop.abort(),
                    }).then(
                        () => false,
                        (error: Error) => error.message == `Cancelled`,
                    );
                    assertEqual(stopped, true, `cache stop ends download`);
                    const part = await cacheStore.stored(url);
                    assertEqual(part?.size, 1000, `cache kept part`);
                    assertEqual(part?.total, 3000, `cache kept total`);
                    const resumed = createModelStore(`ds-chat-cache-test`);
                    const saved = await resumed.download({
                        url,
                        onProgress: () => { },
                    });
                    if (!saved) throw new Error(`cache store unavailable`);
                    assertEqual(saved.complete, true, `cache resumed`);
                    assertEqual(saved.size, 3000, `cache full size`);
                    assertEqual(
                        requests[1].Range,
                        `bytes=1000-2999`,
                        `cache resume range`,
                    );
                    const bytes = new Uint8Array(await saved.file.arrayBuffer());
                    assertEqual(bytes.length, body.length, `cache length`);
                    assertEqual(bytes[0], body[0], `cache head`);
                    assertEqual(bytes[2999], body[2999], `cache tail`);
                    await resumed.remove(url);
                    assertEqual(
                        await resumed.stored(url),
                        undefined,
                        `cache removed`,
                    );
                } finally {
                    globalThis.fetch = original;
                    Object.defineProperty(storage, `getDirectory`, {
                        configurable: true,
                        value: directory,
                    });
                    await cacheStore.purge();
                    await caches.delete(`ds-chat-cache-test-parts`);
                };
            },
        },
        {
            name: `store/changed file restarts`,
            run: async () => {
                const
                    url = `https://models.test/changed.litertlm`,
                    first = new Uint8Array(1000).fill(1),
                    second = new Uint8Array(2000).fill(2),
                    requests: Array<Record<string, string>> = [],
                    original = globalThis.fetch;
                let step = 0;
                globalThis.fetch = (async (
                    _input: RequestInfo | URL,
                    init?: RequestInit,
                ) => {
                    const headers = (init?.headers || {}) as Record<string, string>;
                    requests.push(headers);
                    step += 1;
                    if (step == 1) {
                        // early first version keeps prefix
                        const short = new ReadableStream<Uint8Array>({
                            start(controller) {
                                controller.enqueue(first);
                                controller.close();
                            },
                        });
                        return new Response(short, {
                            status: 200,
                            headers: {
                                'content-length': `2000`,
                                etag: `"v1"`,
                            },
                        });
                    };
                    const match = /bytes=(\d+)-/.exec(headers.Range || ``);
                    if (match) {
                        const start = Number(match[1]);
                        return new Response(second.slice(start), {
                            status: 206,
                            headers: {
                                'content-range':
                                    `bytes ${start}-${second.length - 1}/${second.length}`,
                                etag: `"v2"`,
                            },
                        });
                    };
                    return new Response(second, {
                        status: 200,
                        headers: {
                            'content-length': `2000`,
                            etag: `"v2"`,
                        },
                    });
                }) as typeof fetch;
                try {
                    await testStore.purge();
                    const saved = await testStore.download({
                        url,
                        onProgress: () => { },
                    });
                    if (!saved) throw new Error(`store unavailable`);
                    assertEqual(requests[0].Range, `bytes=0-33554431`,
                        `first bounded request`);
                    assertEqual(requests[1].Range, `bytes=1000-1999`, `range tried`);
                    assertEqual(requests[2].Range, `bytes=0-33554431`,
                        `restart without stored bytes`);
                    assertEqual(saved.etag, `"v2"`, `new etag`);
                    const bytes = new Uint8Array(await saved.file.arrayBuffer());
                    assertEqual(bytes.length, 2000, `new length`);
                    assertEqual(bytes[0], 2, `new bytes`);
                    assertEqual(bytes[1999], 2, `new tail`);
                } finally {
                    globalThis.fetch = original;
                    await testStore.purge();
                };
            },
        },
        {
            name: `store/multiple parts`,
            run: async () => {
                const
                    url = `https://models.test/parts.litertlm`,
                    size = 40 * 1024 * 1024,
                    firstBytes = 36 * 1024 * 1024,
                    body = new Uint8Array(size),
                    requests: Array<Record<string, string>> = [],
                    original = globalThis.fetch;
                for (let i = 0; i < size; i++) body[i] = i & 255;
                let dropped = false;
                globalThis.fetch = (async (
                    _input: RequestInfo | URL,
                    init?: RequestInit,
                ) => {
                    const headers = (init?.headers || {}) as Record<string, string>;
                    requests.push(headers);
                    if (!dropped) {
                        dropped = true;
                        // later cut commits both parts
                        return new Response(new ReadableStream<Uint8Array>({
                            start(controller) {
                                controller.enqueue(body.slice(0, firstBytes));
                                controller.close();
                            },
                        }), {
                            status: 200,
                            headers: { 'content-length': `${size}` },
                        });
                    };
                    const match = /bytes=(\d+)-(\d+)/.exec(headers.Range || ``);
                    const
                        start = Number(match?.[1] || 0),
                        end = Number(match?.[2] || size - 1);
                    return new Response(body.slice(start, end + 1), {
                        status: 206,
                        headers: {
                            'content-range': `bytes ${start}-${end}/${size}`,
                        },
                    });
                }) as typeof fetch;
                try {
                    await testStore.purge();
                    const saved = await testStore.download({
                        url,
                        onProgress: () => { },
                    });
                    if (!saved) throw new Error(`store unavailable`);
                    assertEqual(saved.size, size, `multiple part size`);
                    assertEqual(
                        requests[1].Range,
                        `bytes=${firstBytes}-${size - 1}`,
                        `part resume range`,
                    );
                    const bytes = new Uint8Array(await saved.file.arrayBuffer());
                    assertEqual(bytes.length, size, `multiple part length`);
                    assertEqual(bytes[32 * 1024 * 1024], body[32 * 1024 * 1024],
                        `part boundary`);
                    assertEqual(bytes[firstBytes], body[firstBytes], `resume boundary`);
                    assertEqual(bytes[size - 1], body[size - 1], `multiple part tail`);
                } finally {
                    globalThis.fetch = original;
                    await testStore.purge();
                };
            },
        },
        {
            name: `store/error names`,
            run: () => {
                assertEqual(
                    isStoreError(new DOMException(``, `NotAllowedError`)),
                    true,
                    `not allowed`,
                );
                assertEqual(
                    isStoreError(new DOMException(``, `NotSupportedError`)),
                    true,
                    `not supported`,
                );
                assertEqual(
                    isStoreError(new DOMException(``, `QuotaExceededError`)),
                    false,
                    `quota is not a store error`,
                );
                assertEqual(isStoreError(new Error(`x`)), false, `plain error`);
                assertEqual(
                    isQuotaError(new DOMException(``, `QuotaExceededError`)),
                    true,
                    `quota full`,
                );
                assertEqual(
                    isQuotaError(new DOMException(``, `NotAllowedError`)),
                    false,
                    `quota only`,
                );
            },
        },
        {
            name: `store/cpu files resume`,
            run: async () => {
                const
                    model: ChatModel = {
                        id: ChatModelId.qwen3_vl_2b,
                        backend: LlmBackend.cpu,
                        reasoning: true,
                        model: { repo: `test/cpu`, file: `model.gguf` },
                        mmproj: {
                            repo: `test/projector`,
                            file: `mmproj.gguf`,
                        },
                    },
                    textOnly: ChatModel = {
                        id: ChatModelId.qwen3_vl_2b,
                        backend: LlmBackend.cpu,
                        model: { repo: `test/cpu`, file: `text.gguf` },
                    },
                    files = cpuFiles(model),
                    modelBody = new Uint8Array(3000)
                        .map((_, index) => index % 251),
                    projectorBody = new Uint8Array(2000)
                        .map((_, index) => (index + 7) % 251),
                    requests: Array<{ url: string, range: string }> = [],
                    progress: number[] = [],
                    original = globalThis.fetch;
                assertEqual(files.length, 2, `cpu file count`);
                assertEqual(files[0].url.endsWith(`/model.gguf`), true, `model url`);
                assertEqual(
                    files[1].url.endsWith(`/mmproj.gguf`),
                    true,
                    `projector url`,
                );
                assertEqual(
                    files[1].url.includes(`/test/projector/`),
                    true,
                    `projector repo override`,
                );
                assertEqual(cpuFiles(textOnly).length, 1, `text cpu file`);
                const
                    bodies = new Map([
                        [files[0].url, modelBody],
                        [files[1].url, projectorBody],
                    ]),
                    cuts = new Set([files[0].url]);
                globalThis.fetch = (async (
                    input: RequestInfo | URL,
                    init?: RequestInit,
                ) => {
                    const
                        url = `${input}`,
                        headers = (init?.headers || {}) as Record<string, string>,
                        body = bodies.get(url) || new Uint8Array(),
                        range = headers.Range || ``;
                    requests.push({ url, range });
                    if (cuts.delete(url)) {
                        // cut connection delivers a prefix
                        return new Response(new ReadableStream<Uint8Array>({
                            start(controller) {
                                controller.enqueue(body.slice(0, 1000));
                                controller.close();
                            },
                        }), {
                            status: 200,
                            headers: { 'content-length': `${body.length}` },
                        });
                    };
                    const match = /bytes=(\d+)-(\d+)/.exec(range);
                    if (match) {
                        const
                            start = Number(match[1]),
                            end = Number(match[2]);
                        return new Response(body.slice(start, end + 1), {
                            status: 206,
                            headers: {
                                'content-range':
                                    `bytes ${start}-${end}/${body.length}`,
                            },
                        });
                    };
                    return new Response(body, {
                        status: 200,
                        headers: { 'content-length': `${body.length}` },
                    });
                }) as typeof fetch;
                try {
                    await cpuStore.purge();
                    const blobs = await storedBlobs({
                        model,
                        onProgress: value => progress.push(value),
                    });
                    if (!blobs) throw new Error(`cpu store unavailable`);
                    assertEqual(blobs.length, 2, `two cpu blobs`);
                    assertEqual(blobs[0].size, modelBody.length, `model size`);
                    assertEqual(
                        blobs[1].size,
                        projectorBody.length,
                        `projector size`,
                    );
                    const
                        modelBytes = new Uint8Array(
                            await blobs[0].arrayBuffer()),
                        projectorBytes = new Uint8Array(
                            await blobs[1].arrayBuffer());
                    assertEqual(modelBytes[1500], modelBody[1500], `model middle`);
                    assertEqual(
                        projectorBytes[1999],
                        projectorBody[1999],
                        `projector tail`,
                    );
                    assertEqual(
                        requests[1].range,
                        `bytes=1000-2999`,
                        `model resumed`,
                    );
                    assertEqual(progress[progress.length - 1], 1, `cpu full progress`);
                    assertEqual(
                        progress.some(value => value > 0 && value < 1),
                        true,
                        `cpu partial progress`,
                    );
                    // second call reads store offline
                    const before = requests.length;
                    const again = await storedBlobs({ model, onProgress: () => { } });
                    assertEqual(again?.length, 2, `stored cpu blobs`);
                    assertEqual(requests.length, before, `store skips network`);
                    await cpuStore.remove(files[0].url);
                    assertEqual(
                        await cpuStore.stored(files[0].url),
                        undefined,
                        `cpu removed`,
                    );
                } finally {
                    globalThis.fetch = original;
                    await cpuStore.purge();
                };
            },
        },
        {
            name: `store/tail blob range`,
            run: async () => {
                const
                    url = `https://example.test/tail.gguf`,
                    body = new Uint8Array(5000)
                        .map((_, index) => (index * 3) % 251),
                    storedSize = 3000,
                    stored = new Blob([body.slice(0, storedSize)]),
                    ranges: string[] = [],
                    original = globalThis.fetch;
                globalThis.fetch = (async (
                    _input: RequestInfo | URL,
                    init?: RequestInit,
                ) => {
                    const match = /bytes=(\d+)-(\d+)/.exec(
                        ((init?.headers || {}) as Record<string, string>)
                            .Range || ``,
                    );
                    if (!match) throw new Error(`range missing`);
                    const
                        start = Number(match[1]),
                        end = Number(match[2]);
                    ranges.push(match[0]);
                    return new Response(body.slice(start, end + 1), {
                        status: 206,
                        headers: {
                            'content-range': `bytes ${start}-${end}/${body.length}`,
                        },
                    });
                }) as typeof fetch;
                try {
                    const blob = tailBlob({
                        url,
                        stored,
                        storedSize,
                        total: body.length,
                    });
                    assertEqual(blob.size, body.length, `tail size`);
                    const
                        head = new Uint8Array(
                            await blob.slice(0, 1000).arrayBuffer()),
                        tail = new Uint8Array(
                            await blob.slice(4000, 5000).arrayBuffer()),
                        mixed = new Uint8Array(
                            await blob.slice(2500, 3500).arrayBuffer()),
                        whole = new Uint8Array(
                            await blob.slice(0, body.length).arrayBuffer());
                    assertEqual(head[999], body[999], `tail stored bytes`);
                    assertEqual(tail[999], body[4999], `tail remote bytes`);
                    assertEqual(mixed[499], body[2999], `tail stored edge`);
                    assertEqual(mixed[500], body[3000], `tail remote edge`);
                    assertEqual(whole[4999], body[4999], `tail whole file`);
                    assertEqual(
                        `|${ranges.join(`|`)}|`,
                        `|bytes=4000-4999|bytes=3000-3499|bytes=3000-4999|`,
                        `tail ranges fetched`);
                } finally {
                    globalThis.fetch = original;
                };
            },
        },
        {
            name: `store/stream blobs`,
            run: async () => {
                const
                    model: ChatModel = {
                        id: ChatModelId.qwen3_vl_2b,
                        backend: LlmBackend.cpu,
                        reasoning: true,
                        model: { repo: `test/stream`, file: `model.gguf` },
                        mmproj: { repo: `test/stream`, file: `mmproj.gguf` },
                    },
                    files = cpuFiles(model),
                    bodies = new Map([
                        [files[0].url, new Uint8Array(1200)
                            .map((_, index) => index % 251)],
                        [files[1].url, new Uint8Array(800)
                            .map((_, index) => (index + 5) % 251)],
                    ]),
                    heads: string[] = [],
                    ranges: string[] = [],
                    original = globalThis.fetch;
                globalThis.fetch = (async (
                    input: RequestInfo | URL,
                    init?: RequestInit,
                ) => {
                    const url = `${input}`;
                    const body = bodies.get(url) || new Uint8Array();
                    if (init?.method == `HEAD`) {
                        heads.push(url);
                        return new Response(null, {
                            status: 200,
                            headers: { 'content-length': `${body.length}` },
                        });
                    };
                    const match = /bytes=(\d+)-(\d+)/.exec(
                        ((init?.headers || {}) as Record<string, string>)
                            .Range || ``,
                    );
                    if (!match) throw new Error(`range missing`);
                    const
                        start = Number(match[1]),
                        end = Number(match[2]);
                    ranges.push(`${url} ${match[0]}`);
                    return new Response(body.slice(start, end + 1), {
                        status: 206,
                        headers: {
                            'content-range': `bytes ${start}-${end}/${body.length}`,
                        },
                    });
                }) as typeof fetch;
                try {
                    await cpuStore.purge();
                    const blobs = await streamBlobs(model);
                    assertEqual(blobs.length, 2, `stream blob count`);
                    assertEqual(blobs[0].size, 1200, `stream model size`);
                    assertEqual(blobs[1].size, 800, `stream projector size`);
                    const
                        modelBytes = new Uint8Array(
                            await blobs[0].slice(0, 1200).arrayBuffer()),
                        projectorBytes = new Uint8Array(
                            await blobs[1].slice(0, 800).arrayBuffer());
                    assertEqual(modelBytes[1199], 1199 % 251, `stream model tail`);
                    assertEqual(projectorBytes[799], 804 % 251,
                        `stream projector tail`);
                    assertEqual(heads.length, 2, `stream head sizes`);
                    assertEqual(ranges.length, 2, `stream range count`);
                } finally {
                    globalThis.fetch = original;
                    await cpuStore.purge();
                };
            },
        },
        {
            name: `images/square`,
            run: async () => {
                const
                    vision = modelOf(ChatModelId.qwen3_vl_2b).vision!,
                    visionTokens = vision.context,
                    visionCell = vision.cell,
                    sizeOf = async (url: string) => {
                        const bitmap = await createImageBitmap(
                            await (await fetch(url)).blob());
                        const size = { width: bitmap.width, height: bitmap.height };
                        bitmap.close();
                        return size;
                    };
                const pixelOf = async (url: string, x: number, y: number) => {
                    const
                        bitmap = await createImageBitmap(
                            await (await fetch(url)).blob()),
                        canvas = document.createElement(`canvas`),
                        context = canvas.getContext(`2d`);
                    if (!context) throw new Error(`canvas unavailable`);
                    canvas.width = bitmap.width;
                    canvas.height = bitmap.height;
                    context.drawImage(bitmap, 0, 0);
                    bitmap.close();
                    return Array.from(context.getImageData(x, y, 1, 1).data);
                };
                const [wide, tall, small] = [
                    paintImage(512, 256),
                    paintImage(100, 300),
                    paintImage(64, 64),
                ];
                const resized = await resizeImages([{
                    role: LlmRole.user,
                    content: [
                        { type: `text`, text: `look` },
                        { type: `image`, url: wide },
                        { type: `image`, url: tall },
                        { type: `image`, url: small },
                    ],
                }], visionTokens, visionCell);
                const content = resized[0].content;
                if (typeof content == `string`) throw new Error(`parts expected`);
                const images = content.filter(part => part.type == `image`);
                assertEqual(images.length, 3, `image parts`);
                const [wideOut, tallOut, smallOut] = images;
                if (wideOut.type != `image` || tallOut.type != `image`
                    || smallOut.type != `image`) throw new Error(`image parts expected`);
                const [wideSize, tallSize, smallSize] = await Promise.all([
                    sizeOf(wideOut.url),
                    sizeOf(tallOut.url),
                    sizeOf(smallOut.url),
                ]);
                assertEqual(wideSize.width, 512, `wide width`);
                assertEqual(wideSize.height, 256, `wide height`);
                assertEqual(tallSize.width, 224, `tall width`);
                assertEqual(tallSize.height, 608, `tall height`);
                assertEqual(smallSize.width, 352, `small width`);
                assertEqual(smallSize.height, 384, `small height`);
                const tokensOf = (size: ImageSize): number =>
                    size.width / visionCell * size.height / visionCell;
                assert(tokensOf(wideSize) >= visionTokens, `wide target`);
                assert(tokensOf(wideSize) <= visionTokens + tokenSlack, `wide slack`);
                assert(tokensOf(tallSize) >= visionTokens, `tall target`);
                assert(tokensOf(tallSize) <= visionTokens + tokenSlack, `tall slack`);
                const center = await pixelOf(
                    wideOut.url,
                    wideSize.width / 2,
                    wideSize.height / 2,
                );
                assert(center[1] > center[0], `full frame kept the green middle`);
                const
                    big = visionSize(4032, 3024, visionTokens, visionCell),
                    bigTokens = big.width / visionCell * big.height / visionCell;
                assertEqual(big.width % visionCell, 0, `grid width`);
                assertEqual(big.height % visionCell, 0, `grid height`);
                assert(bigTokens >= visionTokens, `big target`);
                assert(bigTokens <= visionTokens + tokenSlack, `big slack`);
                const gpu = gpuImageSize(576, visionCell);
                assertEqual(gpu.width / visionCell, 24, `gpu cells`);
                assertEqual(gpu.height / visionCell, 24, `gpu rows`);
                assertEqual(gpu.width, 768, `gpu width`);
                const textOnly = await resizeImages([
                    { role: LlmRole.user, content: `plain` },
                ], visionTokens, visionCell);
                assertEqual(textOnly[0].content, `plain`, `text kept`);
                const bad = await resizeImageUrl(
                    `not-an-image`,
                    visionTokens,
                    visionCell,
                );
                assertEqual(bad, `not-an-image`, `bad url kept`);
            },
        },
        {
            name: `tools/calculator`,
            run: () => {
                const
                    fails = (input: string): string => {
                        try {
                            calculate(input);
                            return ``;
                        } catch (error) {
                            return (error as Error).message;
                        };
                    },
                    cases: Array<[string, number]> = [
                        [`2+3*4`, 14],
                        [`(2+3)*4`, 20],
                        [`-2^2`, -4],
                        [`2^3^2`, 512],
                        [`2^-2`, 0.25],
                        [`200*15%`, 30],
                        [`200+10%`, 200.1],
                        [`1,234+1`, 1235],
                        [`3×4÷2−1`, 5],
                        [`+7`, 7],
                        [`0.5^0.5`, 0.707106781187],
                        [`1/3`, 0.333333333333],
                        [`0.1+0.2`, 0.3],
                        [`123456789*2`, 246913578],
                        [`0.0000001*0.0000001`, 1e-14],
                        [`100000*2`, 200000],
                    ];
                for (const [expression, expected] of cases)
                    assertEqual(calculate(expression).result, expected, expression);
                assertEqual(calculate(` 2 × 3 `).expression, `2*3`, `normalized`);
                assertEqual(normalizeExpression(`1,000 ÷ 4`), `1000/4`, `normalize`);
                assertEqual(evaluateExpression(`2*(3+4)`), 14, `evaluate`);
                assertEqual(fails(``), `Expression is empty`, `empty`);
                assertEqual(fails(`   `), `Expression is empty`, `blank`);
                assertEqual(fails(`2+`), `Expected a number`, `missing operand`);
                assertEqual(fails(`(2+3`), `Unbalanced parentheses`, `unbalanced`);
                assertEqual(fails(`2(3+4)`), `Unexpected character`, `implicit product`);
                assertEqual(fails(`1/0`), `Division by zero`, `divide by zero`);
                assertEqual(fails(`9^9^9`), `Result is not a finite number`, `overflow`);
                assertEqual(fails(`2 & 3`), `Unsupported character`, `character`);
                assertEqual(fails(`1`.repeat(201)), `Expression is too long`, `length`);
                assertEqual(calculateTool.name, `calculate`, `tool name`);
                assertEqual(
                    calculateTool.parameters?.required?.[0],
                    `expression`,
                    `required`,
                );
                const output = calculateTool.execute({ expression: `6*7` });
                assertEqual((output as { result: number }).result, 42, `tool answer`);
                let missing = ``;
                try { calculateTool.execute({}); }
                catch (error) { missing = (error as Error).message; };
                assertEqual(missing, `Missing expression`, `missing argument`);
            },
        },
        {
            name: `tools/text`,
            run: () => {
                assertEqual(
                    plainText(`<b>a</b>&nbsp;&amp;&#65;&#x42;&unknown;`, 40),
                    `a &AB&unknown;`,
                    `markup and entities`,
                );
                assertEqual(plainText(`one   two\nthree`, 100), `one two three`, `spaces`);
                assertEqual(plainText(`abcdef`, 4), `abcd`, `clamp`);
                assertEqual(plainText(`  abcdef  `, 3), `abc`, `clamp after trim`);
                assertEqual(decodeEntity(`#39`), `'`, `numeric entity`);
                assertEqual(decodeEntity(`#x41`), `A`, `hex entity`);
                assertEqual(decodeEntity(`#0`), `#0`, `zero code`);
                assertEqual(decodeEntity(`#x110000`), `#x110000`, `out of range`);
                assertEqual(decodeEntity(`unknown`), `unknown`, `unknown entity`);
                assertEqual(clampNumber(undefined, 1, 20, 3), 3, `fallback`);
                assertEqual(clampNumber(50, 1, 20, 3), 20, `max`);
                assertEqual(clampNumber(-5, 1, 20, 3), 1, `min`);
                assertEqual(clampNumber(NaN, 1, 20, 3), 3, `nan`);
                assertEqual(clampNumber(Infinity, 1, 20, 3), 3, `infinity`);
            },
        },
        {
            name: `tools/search wikipedia`,
            run: async () => {
                const
                    body = {
                        pages: [
                            {
                                key: `Earth`,
                                title: `Earth`,
                                description: `Third planet`,
                                excerpt: `Earth is <span class="searchmatch">the</span>`
                                    + ` third &amp; only`,
                            },
                            {
                                key: `Mars`,
                                title: `Mars`,
                                excerpt: `&#39;Red&#39; planet`,
                            },
                            { title: `No key` },
                        ],
                    },
                    calls: string[] = [];
                await withFetch(async input => {
                    calls.push(`${input}`);
                    return jsonResponse(body);
                }, async () => {
                    const results = await wikipediaResults(
                        searchSettings({ limit: 2 }),
                        `earth & mars`,
                    );
                    assertEqual(results.length, 2, `two pages`);
                    assertEqual(
                        calls[0],
                        `https://en.wikipedia.org/w/rest.php/v1/search/page`
                            + `?q=earth%20%26%20mars&limit=2`,
                        `wikipedia url`,
                    );
                    assertEqual(results[0].title, `Earth`, `title`);
                    assertEqual(
                        results[0].url,
                        `https://en.wikipedia.org/wiki/Earth`,
                        `url`,
                    );
                    assertEqual(
                        results[0].snippet,
                        `Third planet Earth is the third & only`,
                        `snippet`,
                    );
                    assertEqual(results[1].snippet, `'Red' planet`, `entity snippet`);
                });
                assertEqual(searchSettings({ language: `de` }).language, `de`, `language`);
                assertEqual(searchSettings({ language: `pt-BR` }).language, `pt-BR`, `region`);
                assertEqual(
                    searchSettings({ language: `not a language` }).language,
                    `en`,
                    `language fallback`,
                );
                assertEqual(searchSettings().limit, 3, `default limit`);
                assertEqual(searchSettings({ limit: 100 }).limit, 20, `max limit`);
                assertEqual(searchSettings({ limit: 0 }).limit, 1, `min limit`);
                assertEqual(searchSettings().snippetLength, 400, `default snippet`);
                assertEqual(
                    searchSettings({ snippetLength: 9000 }).snippetLength,
                    4000,
                    `max snippet`,
                );
                assertEqual(searchSettings().timeout, 8000, `default timeout`);
                assertEqual(searchSettings({ timeout: 10 }).timeout, 1000, `min timeout`);
                assertEqual(
                    searchSettings({ provider: WebSearchProvider.duckduckgo }).provider,
                    WebSearchProvider.duckduckgo,
                    `provider`,
                );
                await withFetch(async () => jsonResponse(body), async () => {
                    const results = await wikipediaResults(
                        searchSettings({ snippetLength: 10 }),
                        `x`,
                    );
                    assertEqual(results[0].snippet, `Third plan`, `snippet cap`);
                });
                const tool = webSearchTool();
                assertEqual(tool.name, `websearch`, `tool name`);
                assertEqual(
                    tool.description,
                    `Search Wikipedia and return a few matching articles.`,
                    `wikipedia description`,
                );
                assertEqual(tool.parameters?.required?.[0], `query`, `required`);
            },
        },
        {
            name: `tools/search duckduckgo`,
            run: async () => {
                const
                    calls: string[] = [],
                    body = {
                        Heading: `Earth`,
                        AbstractText: `Third planet <b>from</b> the Sun`,
                        AbstractURL: `https://example.com/earth`,
                        Results: [
                            { FirstURL: `https://example.com/earth`, Text: `duplicate` },
                            { FirstURL: `https://example.com/moon`, Text: `The Moon` },
                        ],
                        RelatedTopics: [
                            { FirstURL: `https://example.com/mars`, Text: `Mars` },
                            {
                                Topics: [
                                    { FirstURL: `https://example.com/sun`, Text: `The Sun` },
                                ],
                            },
                        ],
                    },
                    settings = searchSettings({
                        provider: WebSearchProvider.duckduckgo,
                        limit: 10,
                    });
                await withFetch(async input => {
                    calls.push(`${input}`);
                    return jsonResponse(body);
                }, async () => {
                    const results = await duckDuckGoResults(settings, `planet`);
                    assertEqual(
                        calls[0],
                        `https://api.duckduckgo.com/?format=json&no_html=1`
                            + `&skip_disambig=1&q=planet`,
                        `duckduckgo url`,
                    );
                    assertEqual(results.length, 4, `deduplicated hits`);
                    assertEqual(results[0].title, `Earth`, `abstract heading`);
                    assertEqual(
                        results[0].snippet,
                        `Third planet from the Sun`,
                        `abstract text`,
                    );
                    assertEqual(results[1].url, `https://example.com/moon`, `result url`);
                    assertEqual(results[2].url, `https://example.com/mars`, `topic url`);
                    assertEqual(results[3].url, `https://example.com/sun`, `nested topic`);
                    const capped = await duckDuckGoResults(
                        searchSettings({
                            provider: WebSearchProvider.duckduckgo,
                            limit: 1,
                        }),
                        `planet`,
                    );
                    assertEqual(capped.length, 1, `limit cap`);
                });
                await withFetch(async () => jsonResponse({}), async () => {
                    const results = await duckDuckGoResults(settings, `nothing`);
                    assertEqual(results.length, 0, `empty answer`);
                });
                assertEqual(
                    webSearchTool({ provider: WebSearchProvider.duckduckgo }).description,
                    `Search DuckDuckGo for an instant answer and related topics.`,
                    `duckduckgo description`,
                );
            },
        },
        {
            name: `tools/search errors`,
            run: async () => {
                const fail = () => errorOf(
                    () => wikipediaResults(
                        searchSettings({ timeout: 1000 }),
                        `x`,
                    ),
                );
                let message = ``;
                await withFetch(
                    async () => new Response(`no`, { status: 500 }),
                    async () => { message = await fail(); },
                );
                assertEqual(message, `Search failed with 500`, `status error`);
                await withFetch(
                    (_input, init) => new Promise<Response>((_resolve, reject) => {
                        init?.signal?.addEventListener(
                            `abort`,
                            () => reject(new DOMException(`Aborted`, `AbortError`)),
                            { once: true },
                        );
                    }),
                    async () => { message = await fail(); },
                );
                assertEqual(message, `Search timed out after 1000 ms`, `timeout error`);
            },
        },
        {
            name: `tools/currency rates`,
            run: async () => {
                const
                    fetchedAt = 1760000000000,
                    feed = {
                        rates: {
                            date: fetchedAt,
                            current: {
                                USD: 1.1,
                                GBP: 0.85,
                                CHF: 0.95,
                                XAU: 0.00003,
                                XPT: 0,
                            },
                            yesterday: {
                                USD: 1.05,
                                GBP: 0.86,
                                XAU: 0.000031,
                                XPT: 0,
                            },
                        },
                        coins: {
                            BTC: { pr: 60000, yst: 58000 },
                            ETH: { pr: 2500, yst: 2600 },
                            USD: { pr: 0.9, yst: 0.91 },
                            SOL: { pr: 100 },
                        },
                        date: fetchedAt + 3600000,
                    };
                resetPrices();
                clearPriceStorage();
                await withFetch(async () => jsonResponse(feed), async () => {
                    const fiat = await convert({ from: `gbp`, amount: 100 });
                    assertEqual(fiat.from, `GBP`, `upper case`);
                    assertEqual(fiat.to, `EUR`, `default target`);
                    assertEqual(fiat.amount, 100, `amount`);
                    assertEqual(fiat.rate, 1.1764706, `fiat rate`);
                    assertEqual(fiat.previousRate, 1.1627907, `fiat previous`);
                    assertEqual(fiat.change, 0.013679891, `fiat change`);
                    assertEqual(fiat.changePercent, 1.176, `fiat percent`);
                    assertEqual(fiat.result, 117.64706, `fiat result`);
                    assertEqual(fiat.stale, false, `not stale`);
                    assertEqual(
                        fiat.updatedAt,
                        new Date(fetchedAt).toISOString(),
                        `fiat source time`,
                    );
                    const coin = await convert({ from: `USD` });
                    assertEqual(coin.rate, 0.9, `crypto wins over fiat`);
                    assertEqual(coin.changePercent, -1.099, `coin percent`);
                    const btc = await convert({ from: `BTC` });
                    assertEqual(btc.rate, 60000, `crypto price`);
                    assertEqual(btc.previousRate, 58000, `crypto previous`);
                    assertEqual(btc.change, 2000, `crypto change`);
                    assertEqual(btc.changePercent, 3.448, `crypto percent`);
                    assertEqual(
                        btc.updatedAt,
                        new Date(feed.date).toISOString(),
                        `crypto source time`,
                    );
                    const cross = await convert({ from: `BTC`, to: `USD`, amount: 0.5 });
                    assertEqual(cross.rate, 66666.667, `cross rate`);
                    assertEqual(cross.result, 33333.333, `cross result`);
                    assertEqual(
                        cross.updatedAt,
                        new Date(feed.date).toISOString(),
                        `crypto only source time`,
                    );
                    const mixed = await convert({ from: `BTC`, to: `GBP` });
                    assertEqual(
                        mixed.updatedAt,
                        new Date(fetchedAt).toISOString(),
                        `oldest source time`,
                    );
                    const metal = await convert({ from: `XAU`, amount: 2 });
                    assertEqual(metal.rate, 33333.333, `metal rate`);
                    assertEqual(metal.result, 66666.667, `metal result`);
                    const sol = await convert({ from: `SOL` });
                    assertEqual(sol.previousRate, undefined, `no coin previous`);
                    const chf = await convert({ from: `CHF` });
                    assertEqual(chf.previousRate, undefined, `no fiat previous`);
                    const same = await convert({ from: `eur`, to: `eur`, amount: 5 });
                    assertEqual(same.rate, 1, `same currency rate`);
                    assertEqual(same.change, 0, `same currency change`);
                    assertEqual(same.changePercent, 0, `same currency percent`);
                    assertEqual(same.result, 5, `same currency result`);
                });
                await withFetch(async () => jsonResponse(feed), async () => {
                    assertEqual(
                        await errorOf(() => convert({ from: `XPT` })),
                        `Unavailable quote for XPT`,
                        `unavailable metal`,
                    );
                    assertEqual(
                        await errorOf(() => convert({ from: `ZZZ` })),
                        `Unknown symbol ZZZ`,
                        `unknown symbol`,
                    );
                    assertEqual(
                        await errorOf(() => convert({ from: `GBP`, amount: `x` as never })),
                        `Invalid amount`,
                        `bad amount`,
                    );
                    assertEqual(
                        await errorOf(() => convert({})),
                        `Missing from`,
                        `missing from`,
                    );
                    assertEqual(
                        await errorOf(() => convert({ from: `GBP`, to: `` })),
                        `Missing to`,
                        `missing to`,
                    );
                });
            },
        },
        {
            name: `tools/currency cache`,
            run: async () => {
                const
                    feed = (price: number, chf: number) => ({
                        rates: {
                            date: 1760000000000,
                            current: { GBP: 0.85, CHF: chf },
                            yesterday: { GBP: 0.86, CHF: chf },
                        },
                        coins: { BTC: { pr: price, yst: price } },
                        date: 1760003600000,
                    }),
                    clock = withClock(1760000000000);
                let fetches = 0;
                const response = async () => {
                    fetches += 1;
                    return jsonResponse(fetchCount(fetches));
                };
                const fetchCount = (count: number) => count == 1
                    ? feed(60000, 0.95)
                    : feed(70000, 2);
                try {
                    resetPrices();
                    clearPriceStorage();
                    await withFetch(response, async () => {
                        const first = await convert({ from: `BTC` });
                        assertEqual(first.rate, 60000, `first price`);
                        await convert({ from: `BTC` });
                        assertEqual(fetches, 1, `one fetch inside the ttl`);
                        clock.at(clock.now() + 4 * 60_000);
                        await convert({ from: `BTC` });
                        assertEqual(fetches, 1, `crypto fresh at four minutes`);
                        clock.at(clock.now() + 2 * 60_000);
                        const next = await convert({ from: `BTC` });
                        assertEqual(fetches, 2, `crypto refetched after five minutes`);
                        assertEqual(next.rate, 70000, `new coin price`);
                        const fiat = await convert({ from: `CHF` });
                        assertEqual(fetches, 2, `fiat still fresh`);
                        assertEqual(fiat.rate, 1.0526316, `crypto refresh kept fiat`);
                        clock.at(clock.now() + 55 * 60_000);
                        const hourly = await convert({ from: `CHF` });
                        assertEqual(fetches, 3, `fiat refetched after an hour`);
                        assertEqual(hourly.rate, 0.5, `new fiat price`);
                    });
                    resetPrices();
                    clearPriceStorage();
                    fetches = 0;
                    await withFetch(response, async () => {
                        const values = await Promise.all([
                            convert({ from: `BTC` }),
                            convert({ from: `GBP` }),
                        ]);
                        assertEqual(fetches, 1, `one shared fetch`);
                        assertEqual(values[0].rate, 60000, `shared coin`);
                        assertEqual(values[1].rate, 1.1764706, `shared fiat`);
                        assertEqual(
                            JSON.stringify(sectionsFor([`USD`])),
                            `{"fiat":true,"crypto":true}`,
                            `unknown symbol needs both`,
                        );
                        assertEqual(
                            JSON.stringify(sectionsFor([`GBP`])),
                            `{"fiat":true,"crypto":false}`,
                            `fiat symbol`,
                        );
                        assertEqual(
                            JSON.stringify(sectionsFor([`BTC`])),
                            `{"fiat":false,"crypto":true}`,
                            `crypto symbol`,
                        );
                        assertEqual(
                            JSON.stringify(sectionsFor([`EUR`])),
                            `{"fiat":false,"crypto":false}`,
                            `base symbol`,
                        );
                    });
                } finally {
                    clock.done();
                };
            },
        },
        {
            name: `tools/currency failure`,
            run: async () => {
                const
                    feed = {
                        rates: {
                            date: 1760000000000,
                            current: { GBP: 0.85 },
                            yesterday: { GBP: 0.86 },
                        },
                        coins: { BTC: { pr: 60000, yst: 58000 } },
                        date: 1760003600000,
                    },
                    clock = withClock(1760000000000);
                let failed = 0;
                const failing = async () => {
                    failed += 1;
                    throw new Error(`offline`);
                };
                try {
                    resetPrices();
                    clearPriceStorage();
                    await withFetch(async () => jsonResponse(feed), async () => {
                        await convert({ from: `BTC` });
                    });
                    clock.at(clock.now() + 10 * 60_000);
                    await withFetch(failing, async () => {
                        const cached = await convert({ from: `BTC` });
                        assertEqual(cached.rate, 60000, `cached price kept`);
                        assertEqual(cached.stale, true, `stale flag`);
                        assertEqual(failed, 1, `one attempt`);
                        await convert({ from: `BTC` });
                        assertEqual(failed, 1, `backoff holds`);
                        clock.at(clock.now() + 31_000);
                        await convert({ from: `BTC` });
                        assertEqual(failed, 2, `retried after the backoff`);
                    });
                    resetPrices();
                    clearPriceStorage();
                    await withFetch(failing, async () => {
                        assertEqual(
                            await errorOf(() => convert({ from: `BTC` })),
                            `Prices unavailable offline`,
                            `no cache and no network`,
                        );
                    });
                } finally {
                    clock.done();
                };
            },
        },
        {
            name: `tools/currency offline`,
            run: async () => {
                const
                    feed = {
                        rates: {
                            date: 1760000000000,
                            current: { GBP: 0.85 },
                            yesterday: {},
                        },
                        coins: { BTC: { pr: 60000, yst: 58000 } },
                        date: 1760003600000,
                    },
                    clock = withClock(1760000000000),
                    nav = navigator as Navigator & { onLine: boolean };
                let fetches = 0;
                try {
                    resetPrices();
                    clearPriceStorage();
                    await withFetch(async () => {
                        fetches += 1;
                        return jsonResponse(feed);
                    }, async () => {
                        await convert({ from: `BTC` });
                        Object.defineProperty(nav, `onLine`, {
                            configurable: true,
                            value: false,
                        });
                        clock.at(clock.now() + 10 * 60_000);
                        const offline = await convert({ from: `BTC` });
                        assertEqual(fetches, 1, `offline skips the fetch`);
                        assertEqual(offline.rate, 60000, `offline price`);
                        assertEqual(offline.stale, false, `offline is not stale`);
                    });
                } finally {
                    delete (nav as { onLine?: boolean }).onLine;
                    clock.done();
                };
            },
        },
        {
            name: `tools/currency storage`,
            run: async () => {
                const
                    feed = {
                        rates: {
                            date: 1760000000000,
                            current: { GBP: 0.85 },
                            yesterday: { GBP: 0.86 },
                        },
                        coins: { BTC: { pr: 60000, yst: 58000 } },
                        date: 1760003600000,
                    },
                    clock = withClock(1760000000000);
                try {
                    resetPrices();
                    clearPriceStorage();
                    await withFetch(async () => jsonResponse(feed), async () => {
                        await convert({ from: `BTC` });
                    });
                    const saved = JSON.parse(
                        localStorage.getItem(priceStorageKey) ?? `{}`,
                    ) as PriceSnapshot;
                    assertEqual(saved.crypto?.prices?.BTC, 60000, `saved crypto`);
                    assertEqual(saved.fiat?.rates?.GBP, 0.85, `saved fiat`);
                    resetPrices();
                    let fetches = 0;
                    await withFetch(async () => {
                        fetches += 1;
                        throw new Error(`offline`);
                    }, async () => {
                        const hydrated = await convert({ from: `BTC` });
                        assertEqual(hydrated.rate, 60000, `hydrated price`);
                        assertEqual(hydrated.stale, false, `hydrated freshness`);
                        assertEqual(fetches, 0, `no fetch inside the ttl`);
                    });
                    resetPrices();
                    await withFetch(async () => jsonResponse(feed), async () => {
                        await convert({ from: `BTC` });
                    });
                    clock.at(clock.now() + 6 * 60_000);
                    await withFetch(
                        async () => jsonResponse({
                            ...feed,
                            date: feed.date - 60_000,
                            coins: { BTC: { pr: 1, yst: 1 } },
                        }),
                        async () => {
                            const newer = await convert({ from: `BTC` });
                            assertEqual(newer.rate, 60000, `newer source kept`);
                        },
                    );
                } finally {
                    clock.done();
                    clearPriceStorage();
                };
            },
        },
        {
            name: `tools/registry`,
            run: () => {
                assertEqual(builtinTools([]).length, 0, `no tools`);
                const
                    all = builtinTools([
                        BuiltinTool.websearch,
                        BuiltinTool.calculate,
                        BuiltinTool.currency,
                    ]),
                    names = all.map(tool => tool.name).join(`,`);
                assertEqual(names, `websearch,calculate,currency`, `registry order`);
                assertEqual(
                    builtinTools([BuiltinTool.currency, BuiltinTool.websearch])
                        .map(tool => tool.name).join(`,`),
                    `currency,websearch`,
                    `registry selection`,
                );
                assertEqual(all[1], calculateTool, `calculate kept`);
                assertEqual(all[2], currencyTool, `currency kept`);
                assertEqual(all[0].name, `websearch`, `websearch name`);
                assertEqual(webSearchTool().name, `websearch`, `search tool name`);
                assertEqual(
                    webSearchTool({
                        provider: WebSearchProvider.duckduckgo,
                    }).description,
                    `Search DuckDuckGo for an instant answer and related topics.`,
                    `search config`,
                );
                assertEqual(
                    toolNamed(`lookup`, () => 42).execute({}),
                    42,
                    `host tool runs`,
                );
            },
        },
        {
            name: `describe/logging`,
            run: async () => {
                const
                    logs: string[] = [],
                    original = console.log,
                    cpu = createFakeEngine({
                        backend: LlmBackend.cpu,
                        thinkingText: `thinking`,
                        chatText: `logged description`,
                        onChat: params => params.onSpeed?.(42),
                    }),
                    runtime = createRuntime({
                        engines: { cpu: cpu.engine },
                        backend: LlmBackend.cpu,
                    });
                console.log = (...args: unknown[]) => {
                    logs.push(args.map(value => `${value}`).join(` `));
                };
                try {
                    await createDescribeImageOn(runtime)({
                        image: `one`,
                        logging: true,
                    });
                    assert(
                        logs.some(line => line.startsWith(`Describe image start`)),
                        `describe start log`,
                    );
                    assert(
                        logs.some(line => line.includes(`Describe image done`)),
                        `describe done log`,
                    );
                    assert(
                        logs.some(line => line.includes(`logged description`)),
                        `description log`,
                    );
                    assert(
                        logs.some(line => line.includes(`Describe reason`)),
                        `reason log`,
                    );
                    assert(
                        logs.some(line => line.includes(`Describe text`)),
                        `text log`,
                    );
                    assert(
                        logs.some(line => line.includes(`Describe speed`)),
                        `speed log`,
                    );
                    logs.length = 0;
                    await createDescribeImageOn(runtime)({
                        image: `one`,
                    });
                    assertEqual(logs.length, 0, `logs stay off`);
                } finally {
                    console.log = original;
                };
            },
        },
    ];

/** Run all tests, publish report */
const main = async (): Promise<void> => {
    for (const definition of definitions)
        await test(definition.name, definition.run);
    const
        pass = outcomes.filter(outcome => outcome.ok).length,
        fail = outcomes.length - pass,
        report = { pass, fail, tests: outcomes },
        json = JSON.stringify(report).replace(`"fail":`, `"fail": `),
        results = document.getElementById(`results`);
    if (results) results.textContent = json;
    console.log(`TESTS_RESULT`, json);
};

void main();
