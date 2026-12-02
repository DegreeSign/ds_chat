// Qwen2-VL only WebGPU description check.
// NSFW fixture, no CPU fallback.
import {
    describeGpuModelId,
    gpuAdapter,
    imageReplyTokens,
    preloadModel,
} from '../src/index';
import { runtime } from '../src/chat/service';
import { imageNote, imageSystem } from '../src/describe/prompts';
import { resolveLlmLimits } from '../src/engines/engine';
import { ChatModelId, LlmBackend, LlmRole } from '../src/types/enums';
import type { ChatStatusSnapshot } from '../src/types';

interface Step {
    name: string,
    ok: boolean,
    detail?: unknown,
}

const
    /** Attempts to get one reply */
    maxAttempts = 1,
    results = document.getElementById(`results`)!,
    steps: Step[] = [],
    record = (name: string, ok: boolean, detail?: unknown) => {
        steps.push({ name, ok, detail });
        console.log(`STEP ${name} ${ok ? `ok` : `FAIL`} ${
            detail === undefined ? `` : JSON.stringify(detail)}`);
        results.textContent = JSON.stringify({ done: false, steps });
    },
    publish = () => {
        const failed = steps.filter(step => !step.ok).length;
        results.textContent = JSON.stringify({
            done: true,
            pass: steps.length - failed,
            fail: failed,
            steps,
        });
    },
    /** Read blob as data URL */
    dataUrl = (blob: Blob): Promise<string> =>
        new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(`${reader.result}`);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
        }),
    /** Describe with Qwen2 only */
    describeQwen2 = async (image: string, index: number): Promise<string> => {
        const reply = await runtime.chat({
            model: describeGpuModelId,
            messages: [{
                role: LlmRole.system,
                content: imageSystem,
            }, {
                role: LlmRole.user,
                content: imageNote,
                images: [image],
            }],
            limits: resolveLlmLimits({ maxReplyTokens: imageReplyTokens }),
            reasoning: false,
            repeatPenalty: 1,
            temperature: 0.1,
            logging: true,
            onReason: value => console.log(`QWEN2_REASON ${index} ${value}`),
            onText: value => console.log(`QWEN2_TEXT ${index} ${value}`),
        });
        const description = (reply || ``).trim();
        console.log(`QWEN2_DESCRIPTION ${index} ${JSON.stringify(description)}`);
        return description;
    };

const run = async () => {
    const gpu = await gpuAdapter();
    record(`webgpu adapter`, gpu);
    record(
        `describer is qwen2`,
        describeGpuModelId == ChatModelId.qwen2_vl_2b_web,
        describeGpuModelId,
    );
    const statuses: ChatStatusSnapshot[] = [];
    const loaded = await preloadModel({
        model: describeGpuModelId,
        logging: true,
        onStatus: snapshot => statuses.push(snapshot),
    });
    const ready = statuses[statuses.length - 1];
    record(`qwen2 loads`, loaded && ready?.backend == LlmBackend.gpu, {
        loaded,
        status: ready,
    });
    if (!loaded) return;

    const
        response = await fetch(`/test/nsfw/nsfw_img.jpeg`),
        image = await dataUrl(await response.blob()),
        descriptions: string[] = [];
    for (let index = 1; index <= maxAttempts; index++)
        descriptions.push(await describeQwen2(image, index));
    record(
        `qwen2 description returned`,
        descriptions.some(description => description.length > 0),
        descriptions,
    );
};

run().catch(error => {
    console.error(`FAILED ${error?.stack || error}`);
    record(`fatal`, false, String(error?.stack || error));
}).finally(publish);
