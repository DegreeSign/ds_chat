import {
    findLlmModel,
    resolveLlmModel,
    supportsAudio,
    supportsImages,
} from '../core/models';
import { runtime } from './service';
import { resolveLlmLimits } from '../engines/engine';
import {
    ChatModelId,
    ChatStatus,
    LlmBackend,
    LlmPhase,
    LlmRole,
    LlmStatus,
} from '../types/enums';
import type {
    ActiveCall,
    CancelChat,
    ChatInput,
    ChatPreloadInput,
    ChatState,
    ChatStatusSnapshot,
    Runtime,
} from '../types';

const
    /** Build one status snapshot */
    statusSnapshot = (
        service: Runtime,
        model: ChatModelId | undefined,
        state: ChatState,
    ): ChatStatusSnapshot => {
        const
            status = service.status(model),
            catalog = findLlmModel(model),
            availability = status == LlmStatus.ready
                ? ChatStatus.online
                : status == LlmStatus.error || status == LlmStatus.unsupported
                    ? ChatStatus.offline
                    : ChatStatus.away;
        return {
            ...(model ? { model } : {}),
            availability,
            status,
            backend: service.backend(model),
            supportsImages: catalog ? supportsImages(catalog) : false,
            supportsAudio: catalog ? supportsAudio(catalog) : false,
            ready: service.ready(model),
            loading: service.loading(model),
            requesting: state.requesting,
            phase: state.phase,
            percent: state.percent,
            ...(state.error ? { error: state.error } : {}),
        };
    },
    /** Build chat over one runtime */
    createChatOn = (service: Runtime): ((input: ChatInput) => CancelChat) => {
        let
            token = 0,
            active: ActiveCall | undefined;

        const
            /** Report model and request state */
            emitStatus = (call: ActiveCall) =>
                call.input.onStatus?.(
                    statusSnapshot(service, call.model ?? call.input.model, call)),
            /** Load model, then stream reply */
            run = async (call: ActiveCall): Promise<void> => {
                const
                    { input } = call,
                    logging = input.logging === true,
                    model = await resolveLlmModel(input.model);
                call.model = model?.id;
                // newer call owns runtime
                if (call.token != token) return;
                const
                    hasText = input.messages.some(message =>
                        message.role != LlmRole.system
                        && typeof message.content == `string`
                        && !!message.content.trim()),
                    hasImages = input.messages.some(message =>
                        message.role == LlmRole.user
                        && !!message.images?.some(url =>
                            typeof url == `string` && !!url)),
                    hasAudio = input.messages.some(message =>
                        message.role == LlmRole.user
                        && !!message.audio?.some(url =>
                            typeof url == `string` && !!url)),
                    prompt = hasText || hasImages || hasAudio;
                if (!model) {
                    call.error = `Unknown model`;
                    emitStatus(call);
                    return;
                };
                if (!prompt) {
                    call.error = `No prompt`;
                    emitStatus(call);
                    return;
                };
                const
                    acceptsImages = supportsImages(model),
                    acceptsAudio = supportsAudio(model),
                    keepsImages = hasImages && acceptsImages,
                    keepsAudio = hasAudio && acceptsAudio;
                // reject media-only prompts before loading
                if (!hasText && !keepsImages && !keepsAudio) {
                    if (hasAudio && !acceptsAudio)
                        call.error = `Model does not accept audio`;
                    else if (hasImages && !acceptsImages)
                        call.error = `Model does not accept images`;
                    emitStatus(call);
                    return;
                };
                const
                    limits = resolveLlmLimits(
                        input.limits,
                        model.backend == LlmBackend.gpu,
                    ),
                    loaded = await service.load({
                        model,
                        limits,
                        logging,
                        signal: call.controller.signal,
                        onProgress: (value, phase) => {
                            if (call.token != token) return;
                            call.percent = Math.round(value * 100);
                            call.phase = phase;
                            emitStatus(call);
                        },
                    }).catch(error => {
                        if (call.token == token)
                            call.error = `${(error as Error)?.message || `${error}`}`;
                        return false;
                    });
                if (call.token != token) return;
                // cancelled call reports runtime state
                if (call.cancelled) {
                    emitStatus(call);
                    return;
                };
                if (!loaded) {
                    if (!call.error)
                        call.error = service.error(model.id) || `Model not ready`;
                    emitStatus(call);
                    return;
                };
                const
                    messages = (hasImages && !acceptsImages)
                        || (hasAudio && !acceptsAudio)
                        ? input.messages.map(({ images, audio, ...message }) => ({
                            ...message,
                            ...(images && acceptsImages ? { images } : {}),
                            ...(audio && acceptsAudio ? { audio } : {}),
                        }))
                        : input.messages;
                call.requesting = true;
                call.error = undefined;
                call.percent = 100;
                call.phase = LlmPhase.load;
                emitStatus(call);
                let
                    thinking = ``,
                    reply = ``,
                    result: string | undefined;
                try {
                    result = await service.chat({
                        model: model.id,
                        messages,
                        limits,
                        reasoning: input.reasoning === true,
                        logging,
                        onReason: delta => {
                            if (call.token != token || call.cancelled) return;
                            thinking += delta;
                            input.onThinking?.(thinking);
                        },
                        onText: delta => {
                            if (call.token != token || call.cancelled) return;
                            reply += delta;
                            input.onResponse?.(reply);
                        },
                        onSpeed: speed => {
                            if (call.token != token || call.cancelled) return;
                            input.onSpeed?.(speed);
                        },
                        onPromptSpeed: speed => {
                            if (call.token != token || call.cancelled) return;
                            input.onPromptSpeed?.(speed);
                        },
                        signal: call.controller.signal,
                    });
                } catch (error) {
                    if (call.token != token) return;
                    call.requesting = false;
                    call.error = `${(error as Error)?.message || `${error}`}`;
                    // fresh context on retry
                    if (!call.cancelled)
                        await service.unload(model.id).catch(() => undefined);
                    emitStatus(call);
                    return;
                };
                if (call.token != token) return;
                call.requesting = false;
                if (!result && !call.cancelled) {
                    call.error = `No reply`;
                    // fresh context on retry
                    await service.unload(model.id).catch(() => undefined);
                };
                emitStatus(call);
            },
            /** Stop call, load or model */
            cancel = (call: ActiveCall) => {
                if (call.token != token) return;
                call.cancelled = true;
                call.controller.abort();
                if (call.model && service.status(call.model) == LlmStatus.ready) {
                    void service.unload(call.model).then(() => emitStatus(call));
                    return;
                };
                // shared load keeps running
                queueMicrotask(() => emitStatus(call));
            };

        return input => {
            active?.controller.abort();
            const
                ready = service.ready(input.model),
                call: ActiveCall = {
                    token: ++token,
                    input,
                    controller: new AbortController(),
                    percent: ready ? 100 : 0,
                    phase: ready ? LlmPhase.load : LlmPhase.download,
                    requesting: false,
                    cancelled: false,
                };
            active = call;
            emitStatus(call);
            void run(call);
            return () => cancel(call);
        };
    },
    /** Build preload over one runtime */
    createPreloadOn = (service: Runtime) => async (
        input: ChatPreloadInput = {},
    ): Promise<boolean> => {
        const
            model = await resolveLlmModel(input.model),
            report = (state: ChatState) =>
                input.onStatus?.(statusSnapshot(service, model?.id, state));
        if (!model) {
            report({
                requesting: false,
                phase: LlmPhase.download,
                percent: 0,
                error: `Unknown model`,
            });
            return false;
        };
        let
            error: string | undefined,
            percent = 0,
            phase = LlmPhase.download;
        const
            wasReady = service.ready(model.id),
            loaded = await service.load({
                model,
                signal: input.signal,
                limits: resolveLlmLimits(
                    input.limits,
                    model.backend == LlmBackend.gpu,
                ),
                logging: input.logging === true,
                onProgress: (value, next) => {
                    percent = Math.round(value * 100);
                    phase = next;
                    report({ requesting: false, phase, percent });
                },
            }).catch(reason => {
                error = `${(reason as Error)?.message || `${reason}`}`;
                return false;
            });
        if (loaded) {
            // reuse reported no progress
            if (wasReady)
                report({ requesting: false, phase: LlmPhase.load, percent: 100 });
            return true;
        };
        report({
            requesting: false,
            phase,
            percent,
            error: error || service.error(model.id) || `Model not ready`,
        });
        return false;
    },
    createChat = createChatOn(runtime),
    preloadModel = createPreloadOn(runtime),
    /** Delete every cached model file */
    clearModelCache = async (): Promise<void> => {
        await runtime.clear();
    };

export {
    clearModelCache,
    createChat,
    createChatOn,
    createPreloadOn,
    preloadModel,
    statusSnapshot,
};
