let
    bundlePromise = null,
    chatModule = null,
    cancel = null,
    busy = false,
    resuming = false,
    resumeCall = null,
    finished = true,
    sawRequesting = false,
    assistantBubble = null,
    userBubble = null,
    lastPrompt = ``,
    reply = ``,
    runId = 0,
    modelStates = {},
    selectedModel = null,
    liveModel = null,
    activeLink = null,
    pickerOpen = false,
    pickerIndex = 0;

const
    /** Pinned demo bundle version */
    VERSION = `2.5.0`,
    CDN_ROOT = `https://cdn.jsdelivr.net/npm/`,
    CDN = `${CDN_ROOT}@degreesign/chat@${VERSION}/dist/browser/chat.min.mjs`,
    MODEL_KEY = `ds_chat_demo_models`,
    SELECT_KEY = `ds_chat_demo_model`,
    logging = new URLSearchParams(window.location.search)
        .get(`logging`) === `1`,
    BACKENDS = { gpu: `WebGPU`, cpu: `CPU` },
    MODELS = {
        auto: `Auto (recommended)`,
        [`qwen3.5-2b`]: `Qwen3.5 2B`,
        [`minicpm5-2b`]: `MiniCPM5 2B`,
        [`gemma4-e2b-web`]: `Gemma 4 E2B web`,
        [`gemma4-e2b-qat`]: `Gemma 4 E2B QAT`,
        [`qwen2-vl-2b-web`]: `Qwen2-VL 2B web`,
        [`qwen3-vl-2b`]: `Qwen3-VL 2B`,
        [`qwen3-vl-2b-instruct`]: `Qwen3-VL 2B Instruct`,
    },
    MODEL_IDS = [
        `qwen3.5-2b`,
        `minicpm5-2b`,
        `gemma4-e2b-web`,
        `qwen2-vl-2b-web`,
        `qwen3-vl-2b`,
        `qwen3-vl-2b-instruct`,
        `gemma4-e2b-qat`,
    ],
    optionIds = [`auto`, ...MODEL_IDS],
    SPEED_LABELS = {
        [`qwen3.5-2b`]: `steady`,
        [`minicpm5-2b`]: `fast`,
        [`gemma4-e2b-web`]: `fast`,
        [`gemma4-e2b-qat`]: `slow`,
        [`qwen2-vl-2b-web`]: `steady`,
        [`qwen3-vl-2b`]: `slow`,
        [`qwen3-vl-2b-instruct`]: `steady`,
    },
    ENGINE_LABELS = {
        [`qwen3.5-2b`]: `GPU`,
        [`minicpm5-2b`]: `GPU`,
        [`gemma4-e2b-web`]: `GPU`,
        [`gemma4-e2b-qat`]: `CPU`,
        [`qwen2-vl-2b-web`]: `GPU`,
        [`qwen3-vl-2b`]: `CPU`,
        [`qwen3-vl-2b-instruct`]: `CPU`,
    },
    card = document.getElementById(`demo-card`),
    thread = document.getElementById(`demo-thread`),
    empty = document.getElementById(`demo-empty`),
    statusEl = document.getElementById(`demo-status`),
    speedEl = document.getElementById(`demo-speed`),
    badge = document.getElementById(`demo-badge`),
    modelEl = document.getElementById(`demo-model`),
    engineEl = document.getElementById(`demo-engine`),
    progress = document.getElementById(`demo-progress`),
    picker = document.getElementById(`demo-model-picker`),
    pickerTrigger = document.getElementById(`demo-model-trigger`),
    pickerValueEl = document.getElementById(`demo-model-value`),
    pickerMenu = document.getElementById(`demo-model-menu`),
    optionEls = new Map(),
    systemEl = document.getElementById(`demo-system`),
    form = document.getElementById(`demo-form`),
    prompt = document.getElementById(`demo-prompt`),
    send = document.getElementById(`demo-send`),
    stop = document.getElementById(`demo-stop`),
    reset = document.getElementById(`demo-reset`),
    copy = document.getElementById(`copy-install`),
    revealItems = document.querySelectorAll(`.reveal`),
    history = [],
    modelLabel = (id) => MODELS[id] || `the model`,
    backendLabel = (backend) => BACKENDS[backend] || `none`,
    unsupportedMessage = [
        `This browser cannot run the model.`,
        `A supported engine and WebAssembly are required.`,
    ].join(` `),
    loadStates = () => {
        try {
            const value = JSON.parse(
                localStorage.getItem(MODEL_KEY) || `null`,
            );
            if (value?.version !== VERSION || !value.states) return {};
            const states = {};
            for (const [id, state] of Object.entries(value.states)) {
                if (!MODELS[id] || !state) continue;
                states[id] = {
                    ...state,
                    status: state.status == `ready` ? `cached` : state.status,
                };
            }
            return states;
        } catch {
            return {};
        }
    },
    saveStates = () => {
        try {
            localStorage.setItem(MODEL_KEY, JSON.stringify({
                version: VERSION,
                states: modelStates,
            }));
        } catch { };
    },
    loadSelection = () => {
        try {
            const id = localStorage.getItem(SELECT_KEY);
            return id && id != `auto` && MODELS[id] ? id : null;
        } catch {
            return null;
        }
    },
    saveSelection = () => {
        try {
            if (selectedModel) localStorage.setItem(SELECT_KEY, selectedModel);
            else localStorage.removeItem(SELECT_KEY);
        } catch { };
    },
    makePill = (text, kind) => {
        const pill = document.createElement(`span`);
        pill.className = `model-pill ${kind}`;
        pill.textContent = text;
        return pill;
    },
    optionStatus = (id) => {
        const state = modelStates[id];
        if (!state) return null;
        const percent = Math.round(state.percent || 0);
        if (state.status == `downloading`)
            return percent > 0 && percent < 100
                ? { text: `${percent}%`, kind: `status-download` }
                : { text: `downloading`, kind: `status-download` };
        if (state.status == `loading`)
            return { text: `loading`, kind: `status-download` };
        if (state.status == `ready`)
            return { text: `ready`, kind: `status-ready` };
        if (state.status == `cached`)
            return { text: `cached`, kind: `status-ready` };
        if (state.status == `error`)
            return { text: `error`, kind: `status-error` };
        return percent > 0 && percent < 100
            ? { text: `${percent}%`, kind: `status-download` }
            : null;
    },
    fillModelValue = (id, target) => {
        target.replaceChildren();
        const name = document.createElement(`span`);
        name.className = `model-option-name`;
        name.textContent = MODELS[id];
        target.append(name);
        if (id == `auto`) return;
        const engine = ENGINE_LABELS[id];
        if (engine)
            target.append(makePill(engine, `engine-${engine.toLowerCase()}`));
        const speed = SPEED_LABELS[id];
        if (speed) target.append(makePill(speed, `speed-${speed}`));
        const status = optionStatus(id);
        if (status) target.append(makePill(status.text, status.kind));
    },
    setPickerValue = (id) => {
        const value = MODELS[id] ? id : `auto`;
        fillModelValue(value, pickerValueEl);
        for (const [optionId, option] of optionEls)
            option.setAttribute(`aria-selected`, String(optionId == value));
    },
    updateOption = (id) => {
        const option = optionEls.get(id);
        if (option) fillModelValue(id, option);
        if ((selectedModel || `auto`) == id) fillModelValue(id, pickerValueEl);
    },
    setModelState = (id, patch) => {
        if (!id || !MODELS[id]) return;
        modelStates[id] = {
            ...(modelStates[id] || {}),
            ...patch,
            at: Date.now(),
        };
        saveStates();
        updateOption(id);
    },
    markCached = (id) => {
        if (!id) return;
        const state = modelStates[id];
        if (state?.status == `ready`)
            setModelState(id, { status: `cached`, percent: 100 });
    },
    resumeTarget = () => {
        const incomplete = (id) => {
            const state = modelStates[id];
            return !!state
                && state.status != `error`
                && state.status != `ready`
                && state.status != `cached`
                && (state.percent > 0 || state.status == `downloading`);
        };
        if (selectedModel) return incomplete(selectedModel) ? selectedModel : null;
        let target = null;
        for (const id of Object.keys(modelStates)) {
            if (!incomplete(id)) continue;
            const at = modelStates[id].at || 0;
            if (!target || at > (target.at || 0)) target = { id, at };
        }
        return target?.id || null;
    },
    buildOptions = () => {
        pickerMenu.replaceChildren();
        optionEls.clear();
        for (const [index, id] of optionIds.entries()) {
            const option = document.createElement(`div`);
            option.className = `model-option`;
            option.id = `demo-model-option-${index}`;
            option.dataset.id = id;
            option.setAttribute(`role`, `option`);
            option.tabIndex = -1;
            fillModelValue(id, option);
            pickerMenu.append(option);
            optionEls.set(id, option);
        }
        setPickerValue(selectedModel || `auto`);
    },
    setActiveOption = (index) => {
        pickerIndex = (index + optionIds.length) % optionIds.length;
        for (const [id, option] of optionEls)
            option.classList.toggle(
                `is-active`,
                id == optionIds[pickerIndex],
            );
        pickerTrigger.setAttribute(
            `aria-activedescendant`,
            `demo-model-option-${pickerIndex}`,
        );
        optionEls.get(optionIds[pickerIndex])?.scrollIntoView({
            block: `nearest`,
        });
    },
    openPicker = () => {
        if (pickerTrigger.disabled || pickerOpen) return;
        pickerOpen = true;
        picker.classList.add(`is-open`);
        pickerTrigger.setAttribute(`aria-expanded`, `true`);
        pickerMenu.hidden = false;
        setActiveOption(optionIds.indexOf(selectedModel || `auto`));
    },
    closePicker = () => {
        if (!pickerOpen) return;
        pickerOpen = false;
        picker.classList.remove(`is-open`);
        pickerTrigger.setAttribute(`aria-expanded`, `false`);
        pickerTrigger.removeAttribute(`aria-activedescendant`);
        pickerMenu.hidden = true;
        for (const option of optionEls.values())
            option.classList.remove(`is-active`);
    },
    chooseOption = (id) => {
        chooseModel(id);
        closePicker();
        pickerTrigger.focus();
    },
    togglePicker = () => {
        if (pickerOpen) {
            closePicker();
            pickerTrigger.focus();
        } else openPicker();
    },
    pickerKeydown = (event) => {
        if (event.key == `ArrowDown`) {
            event.preventDefault();
            if (pickerOpen) setActiveOption(pickerIndex + 1);
            else openPicker();
        } else if (event.key == `ArrowUp`) {
            event.preventDefault();
            if (pickerOpen) setActiveOption(pickerIndex - 1);
            else {
                openPicker();
                setActiveOption(optionIds.length - 1);
            }
        } else if (event.key == `Home` && pickerOpen) {
            event.preventDefault();
            setActiveOption(0);
        } else if (event.key == `End` && pickerOpen) {
            event.preventDefault();
            setActiveOption(optionIds.length - 1);
        } else if (event.key == `Enter` || event.key == ` `) {
            event.preventDefault();
            if (pickerOpen) chooseOption(optionIds[pickerIndex]);
            else openPicker();
        } else if (event.key == `Escape` && pickerOpen) {
            event.preventDefault();
            closePicker();
            pickerTrigger.focus();
        } else if (event.key == `Tab`) {
            closePicker();
        }
    },
    pickerClick = (event) => {
        const option = event.target.closest(`.model-option`);
        if (option) chooseOption(option.dataset.id);
    },
    pickerOutside = (event) => {
        if (!picker.contains(event.target)) closePicker();
    },
    escapeHtml = (value) => value
        .replace(/&/g, `&amp;`)
        .replace(/</g, `&lt;`)
        .replace(/>/g, `&gt;`)
        .replace(/"/g, `&quot;`),
    inlineMarkdown = (value) => {
        const
            pieces = [],
            code = /`([^`]+)`/g;
        let
            last = 0,
            match;
        while ((match = code.exec(value))) {
            pieces.push({ text: value.slice(last, match.index), code: false });
            pieces.push({ text: match[1], code: true });
            last = match.index + match[0].length;
        }
        pieces.push({ text: value.slice(last), code: false });
        return pieces.map((piece) => {
            const text = escapeHtml(piece.text);
            if (piece.code) return `<code>${text}</code>`;
            return text
                .replace(/\*\*([^*]+)\*\*/g, `<strong>$1</strong>`)
                .replace(/(^|[^*])\*([^*]+)\*/g, `$1<em>$2</em>`)
                .replace(
                    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
                    `<a href="$2" target="_blank" rel="noreferrer">$1</a>`,
                );
        }).join(``);
    },
    renderMarkdown = (value) => {
        let
            paragraph = [],
            list = null,
            listTag = ``,
            fence = null,
            codeLines = [];
        const
            lines = value.replace(/\r\n/g, `\n`).split(`\n`),
            html = [],
            flushParagraph = () => {
                if (!paragraph.length) return;
                html.push(`<p>${inlineMarkdown(paragraph.join(` `))}</p>`);
                paragraph = [];
            },
            flushList = () => {
                if (!list) return;
                html.push(`<${listTag}>${list.join(``)}</${listTag}>`);
                list = null;
                listTag = ``;
            },
            flushCode = () => {
                if (fence === null) return;
                const code = escapeHtml(codeLines.join(`\n`));
                html.push(`<pre><code>${code}</code></pre>`);
                fence = null;
                codeLines = [];
            };

        for (const line of lines) {
            const fenceLine = line.match(/^```(.*)$/);
            if (fenceLine) {
                if (fence === null) {
                    flushParagraph();
                    flushList();
                    fence = fenceLine[1];
                } else {
                    flushCode();
                }
                continue;
            }
            if (fence !== null) {
                codeLines.push(line);
                continue;
            }
            if (!line.trim()) {
                flushParagraph();
                flushList();
                continue;
            }
            const heading = line.match(/^(#{1,6})\s+(.*)$/);
            if (heading) {
                flushParagraph();
                flushList();
                const
                    level = heading[1].length,
                    title = inlineMarkdown(heading[2]);
                html.push(`<h${level}>${title}</h${level}>`);
                continue;
            }
            if (/^\s*[-*+]\s+/.test(line)) {
                flushParagraph();
                if (listTag !== `ul`) {
                    flushList();
                    listTag = `ul`;
                    list = [];
                }
                const item = line.replace(/^\s*[-*+]\s+/, ``);
                list.push(`<li>${inlineMarkdown(item)}</li>`);
                continue;
            }
            if (/^\s*\d+\.\s+/.test(line)) {
                flushParagraph();
                if (listTag !== `ol`) {
                    flushList();
                    listTag = `ol`;
                    list = [];
                }
                const item = line.replace(/^\s*\d+\.\s+/, ``);
                list.push(`<li>${inlineMarkdown(item)}</li>`);
                continue;
            }
            if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
                flushParagraph();
                flushList();
                html.push(`<hr>`);
                continue;
            }
            if (list) {
                const
                    index = list.length - 1,
                    tail = inlineMarkdown(line.trim());
                list[index] = list[index].replace(
                    /<\/li>$/,
                    ` ${tail}</li>`,
                );
                continue;
            }
            paragraph.push(line.trim());
        }
        flushParagraph();
        flushList();
        flushCode();
        if (!html.length) html.push(`<p></p>`);
        return html.join(``);
    },
    setStatus = ({ text, kind = `` }) => {
        statusEl.innerText = text;
        statusEl.dataset.kind = kind;
    },
    setModel = (snapshot) => {
        if (!snapshot.model) return;
        const
            label = modelLabel(snapshot.model),
            backend = backendLabel(snapshot.backend);
        liveModel = snapshot.model;
        badge.innerText = `${label} / ${backend}`;
        modelEl.innerText = label;
        engineEl.innerText = backend;
    },
    setBusy = (value) => {
        busy = value;
        send.disabled = value;
        pickerTrigger.disabled = value;
        if (value) closePicker();
        stop.hidden = !value;
        card.setAttribute(`aria-busy`, String(value));
    },
    loadBundle = () => {
        if (!bundlePromise) bundlePromise = import(CDN);
        return bundlePromise;
    },
    setProgress = (snapshot) => {
        const downloading = snapshot.phase === chatModule?.LlmPhase.download;
        progress.hidden = false;
        // load has no real percent
        if (downloading) progress.value = snapshot.percent;
        else progress.removeAttribute(`value`);
        return downloading;
    },
    setDownloadStatus = ({ snapshot, verb }) => {
        const
            model = modelLabel(snapshot.model || selectedModel),
            percent = Math.round(snapshot.percent),
            downloading = setProgress(snapshot);
        setStatus({
            text: downloading
                ? `${verb} ${model} / ${percent}%`
                : `Loading ${model}`,
        });
    },
    addBubble = ({ role, text }) => {
        const
            node = document.createElement(`div`),
            body = document.createElement(`div`);
        node.className = `bubble ${role}`;
        body.className = `bubble-body`;
        body.innerText = text;
        node.append(body);
        thread.append(node);
        empty.hidden = true;
        thread.scrollTop = thread.scrollHeight;
        return node;
    },
    abortReply = (text) => {
        assistantBubble?.remove();
        userBubble?.remove();
        assistantBubble = null;
        userBubble = null;
        prompt.value = text;
        if (!thread.querySelector(`.bubble`)) empty.hidden = false;
        finished = true;
        setBusy(false);
    },
    finish = (message) => {
        if (finished) return;
        finished = true;
        sawRequesting = false;
        cancel = null;
        setBusy(false);
        progress.hidden = true;
        progress.value = 0;
        assistantBubble?.classList.remove(`streaming`);
        const text = reply.trim();
        if (text && chatModule) {
            history.push({ role: chatModule.LlmRole.assistant, content: text });
        } else {
            assistantBubble?.remove();
            userBubble?.remove();
            if (history.at(-1)?.role === chatModule?.LlmRole.user) {
                history.pop();
            }
            if (!prompt.value.trim()) prompt.value = lastPrompt;
            if (!thread.querySelector(`.bubble`)) empty.hidden = false;
        }
        assistantBubble = null;
        userBubble = null;
        if (message) setStatus({ text: message });
    },
    fail = (message) => {
        if (finished) return;
        finish();
        setStatus({ text: message, kind: `error` });
        badge.innerText = `error`;
    },
    onStatus = (snapshot) => {
        if (finished || !chatModule) return;
        const
            { LlmStatus, LlmPhase } = chatModule,
            model = snapshot.model || selectedModel,
            downloading = snapshot.phase === LlmPhase.download;
        if (snapshot.status === LlmStatus.unsupported) {
            setModelState(model, { status: `error`, percent: 0 });
            fail(unsupportedMessage);
            return;
        }
        if (snapshot.status === LlmStatus.error) {
            setModelState(model, {
                status: `error`,
                percent: Math.round(snapshot.percent),
            });
            fail(snapshot.error || `The model failed to load or answer.`);
            return;
        }
        if (snapshot.requesting) sawRequesting = true;
        setModel(snapshot);
        if (snapshot.status === LlmStatus.downloading || snapshot.loading) {
            setModelState(model, {
                status: downloading ? `downloading` : `loading`,
                percent: Math.round(snapshot.percent),
            });
            setDownloadStatus({ snapshot, verb: `Downloading` });
            return;
        }
        progress.hidden = true;
        if (snapshot.status === LlmStatus.ready) {
            setModelState(model, { status: `ready`, percent: 100 });
            if (snapshot.requesting) {
                setStatus({ text: `Generating on ${backendLabel(snapshot.backend)}` });
            } else if (sawRequesting) {
                finish(`Reply finished. The model stays in memory.`);
            } else {
                setStatus({ text: `Model ready on ${backendLabel(snapshot.backend)}.` });
            }
            return;
        }
        if (snapshot.status === LlmStatus.idle && !snapshot.requesting) {
            markCached(model);
            setStatus({ text: `Idle. No model loaded.` });
        }
    },
    endResume = () => {
        const call = resumeCall;
        resuming = false;
        resumeCall = null;
        call?.abort();
        setBusy(false);
    },
    resumeStatus = (snapshot) => {
        if (!resuming || !chatModule) return;
        const
            { LlmStatus, LlmPhase } = chatModule,
            model = snapshot.model || selectedModel,
            downloading = snapshot.phase === LlmPhase.download;
        if (snapshot.status === LlmStatus.unsupported) {
            setModelState(model, { status: `error`, percent: 0 });
            endResume();
            progress.hidden = true;
            badge.innerText = `no engine`;
            setStatus({ text: unsupportedMessage, kind: `error` });
            return;
        }
        if (snapshot.status === LlmStatus.error) {
            setModelState(model, {
                status: `error`,
                percent: Math.round(snapshot.percent),
            });
            endResume();
            progress.hidden = true;
            badge.innerText = `error`;
            setStatus({
                text: snapshot.error || `The model failed to download.`,
                kind: `error`,
            });
            return;
        }
        setModel(snapshot);
        if (snapshot.status === LlmStatus.downloading || snapshot.loading) {
            setModelState(model, {
                status: downloading ? `downloading` : `loading`,
                percent: Math.round(snapshot.percent),
            });
            setDownloadStatus({ snapshot, verb: `Resuming` });
            return;
        }
        if (snapshot.status === LlmStatus.ready) {
            setModelState(model, { status: `ready`, percent: 100 });
            endResume();
            progress.hidden = true;
            setStatus({
                text: [
                    `Download finished.`,
                    `${modelLabel(model)} ready`,
                    `on ${backendLabel(snapshot.backend)}.`,
                ].join(` `),
            });
        }
    },
    resumeDownload = async () => {
        const id = resumeTarget();
        if (!id) return;
        selectedModel = id;
        saveSelection();
        setPickerValue(id);
        const call = new AbortController();
        resumeCall = call;
        resuming = true;
        setBusy(true);
        progress.hidden = false;
        progress.removeAttribute(`value`);
        setStatus({ text: `Resuming ${modelLabel(id)} download...` });
        try {
            chatModule = await loadBundle();
        } catch {
            bundlePromise = null;
            endResume();
            progress.hidden = true;
            setStatus({
                text: [
                    `Could not load the demo bundle from jsDelivr.`,
                    `Reload to resume the download.`,
                ].join(` `),
                kind: `error`,
            });
            return;
        }
        if (!resuming) return;
        const loaded = await chatModule.preloadModel({
            model: id,
            signal: call.signal,
            limits: { maxReplyTokens: 1024, gpuShare: 1 },
            logging,
            onStatus: resumeStatus,
        });
        if (!loaded && resuming) {
            endResume();
            progress.hidden = true;
            badge.innerText = `error`;
            setStatus({
                text: `Could not resume the download. Send a message to retry.`,
                kind: `error`,
            });
        }
    },
    submit = async (event) => {
        event.preventDefault();
        const text = prompt.value.trim();
        if (!text || busy) return;
        const id = ++runId;
        finished = false;
        sawRequesting = false;
        reply = ``;
        lastPrompt = text;
        setBusy(true);
        prompt.value = ``;
        setStatus({ text: `Loading the package bundle...` });
        progress.hidden = true;
        speedEl.innerText = `-`;
        userBubble = addBubble({ role: `user`, text });
        assistantBubble = addBubble({ role: `assistant`, text: `` });
        assistantBubble.classList.add(`streaming`);

        try {
            chatModule = await loadBundle();
        } catch {
            bundlePromise = null;
            abortReply(text);
            setStatus({
                text: [
                    `Could not load the demo bundle from jsDelivr.`,
                    `Check your connection and try again.`,
                ].join(` `),
                kind: `error`,
            });
            return;
        }

        if (id !== runId || finished) return;
        history.push({ role: chatModule.LlmRole.user, content: text });
        const
            system = systemEl.value.trim(),
            messages = system
                ? [{ role: chatModule.LlmRole.system, content: system }, ...history]
                : [...history];
        setStatus({ text: `Starting the runtime...` });
        send.innerText = `Send`;
        try {
            const call = chatModule.createChat({
                messages,
                model: selectedModel || undefined,
                limits: { maxReplyTokens: 1024, gpuShare: 1 },
                logging,
                onResponse: (value) => {
                    reply = value;
                    const body = assistantBubble?.firstElementChild;
                    if (!body) return;
                    body.innerHTML = renderMarkdown(value);
                    thread.scrollTop = thread.scrollHeight;
                },
                onSpeed: (value) => {
                    speedEl.innerText = `${Math.round(value)} tok/s`;
                },
                onStatus,
            });
            if (!finished) cancel = call;
        } catch (error) {
            history.pop();
            abortReply(text);
            setStatus({
                text: `Could not start the runtime: ${error.message}`,
                kind: `error`,
            });
        }
    },
    stopReply = () => {
        if (resuming) {
            endResume();
            progress.hidden = true;
            setStatus({ text: `Download stopped. Send a message to continue.` });
            return;
        }
        runId += 1;
        const call = cancel;
        cancel = null;
        finish(`Stopped. The model unloaded.`);
        call?.();
    },
    resetDemo = () => {
        endResume();
        runId += 1;
        const call = cancel;
        cancel = null;
        finished = true;
        sawRequesting = false;
        busy = false;
        reply = ``;
        assistantBubble = null;
        userBubble = null;
        lastPrompt = ``;
        history.length = 0;
        markCached(liveModel);
        liveModel = null;
        thread.replaceChildren(empty);
        empty.hidden = false;
        setBusy(false);
        progress.hidden = true;
        progress.value = 0;
        speedEl.innerText = `-`;
        badge.innerText = `nothing loaded`;
        modelEl.innerText = selectedModel ? modelLabel(selectedModel) : `auto`;
        engineEl.innerText = `auto`;
        setStatus({ text: `Idle. No model loaded.` });
        call?.();
    },
    chooseModel = (id) => {
        selectedModel = id == `auto` ? null : id;
        setPickerValue(id);
        saveSelection();
        if (resuming) {
            endResume();
            progress.hidden = true;
        };
        modelEl.innerText = selectedModel ? modelLabel(selectedModel) : `auto`;
        engineEl.innerText = `auto`;
        if (!selectedModel) {
            setStatus({ text: `Auto selected. The device picks the model.` });
            return;
        };
        const
            state = modelStates[selectedModel],
            cached = state?.status == `ready` || state?.status == `cached`;
        setStatus({
            text: cached
                ? `${modelLabel(selectedModel)} is cached. Send a message to load it.`
                : `${modelLabel(selectedModel)} selected. Send a message to download it.`,
        });
    },
    menuLinks = [...document.querySelectorAll(`.float-button`)],
    menu = document.querySelector(`.floating-menu`),
    reduceMotion = window.matchMedia(
        `(prefers-reduced-motion: reduce)`,
    ).matches,
    centerMenu = (link) => {
        if (!menu || !link) return;
        const
            menuRect = menu.getBoundingClientRect(),
            linkRect = link.getBoundingClientRect();
        menu.scrollTo({
            left: linkRect.left - menuRect.left + menu.scrollLeft -
                (menuRect.width - linkRect.width) / 2,
            behavior: reduceMotion ? `auto` : `smooth`,
        });
    },
    setActive = (target) => {
        const link = menuLinks.find(
            (item) => item.dataset.target === target,
        );
        if (!link || link === activeLink) return;
        activeLink = link;
        for (const item of menuLinks) {
            const active = item === link;
            item.classList.toggle(`is-selected`, active);
            if (active) item.setAttribute(`aria-current`, `page`);
            else item.removeAttribute(`aria-current`);
        }
        centerMenu(link);
    },
    sections = menuLinks
        .map((link) => document.querySelector(link.dataset.target))
        .filter((node) => node && node.id !== `top`),
    onScroll = () => {
        const mark = window.scrollY + window.innerHeight * 0.45;
        let active = `#top`;
        for (const section of sections) {
            if (section.offsetTop <= mark) active = `#${section.id}`;
        }
        setActive(active);
    };

systemEl.value = `You are a human-like assistant to user answer anything they want as a human.
You are operating inside a demo page for npm package @degreesign/chat.
You answer briefly in markdown.`;

form.onsubmit = submit;
stop.onclick = stopReply;
reset.onclick = resetDemo;

modelStates = loadStates();
selectedModel = loadSelection();
buildOptions();
modelEl.innerText = selectedModel ? modelLabel(selectedModel) : `auto`;
pickerTrigger.onclick = togglePicker;
pickerTrigger.onkeydown = pickerKeydown;
pickerMenu.onclick = pickerClick;
document.addEventListener(`pointerdown`, pickerOutside);

void resumeDownload();

copy.onclick = async () => {
    const command = `npm install @degreesign/chat`;
    let copied = false;
    try {
        await navigator.clipboard.writeText(command);
        copied = true;
    } catch {
        const area = document.createElement(`textarea`);
        area.value = command;
        area.setAttribute(`readonly`, ``);
        area.style.position = `fixed`;
        area.style.opacity = `0`;
        document.body.append(area);
        area.select();
        copied = document.execCommand(`copy`);
        area.remove();
    }
    copy.innerText = copied ? `Copied` : `Copy failed`;
    setTimeout(() => {
        copy.innerText = `Copy`;
    }, 1600);
};

window.onscroll = onScroll;
window.onresize = () => centerMenu(activeLink);
for (const link of menuLinks) {
    link.onclick = () => setActive(link.dataset.target);
};

onScroll();

if (`IntersectionObserver` in window) {
    const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            entry.target.classList.add(`in`);
            observer.unobserve(entry.target);
        }
    }, { rootMargin: `0px 0px -8% 0px`, threshold: 0.08 });
    for (const item of revealItems) observer.observe(item);
} else {
    for (const item of revealItems) item.classList.add(`in`);
};