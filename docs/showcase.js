let
    bundlePromise = null,
    chatModule = null,
    cancel = null,
    busy = false,
    resuming = false,
    resumeCall = null,
    rememberedPercent = -1,
    finished = true,
    sawRequesting = false,
    assistantBubble = null,
    userBubble = null,
    lastPrompt = ``,
    reply = ``,
    runId = 0,
    resumedModel = null,
    activeLink = null;

const
    /** Pinned demo bundle version */
    VERSION = `2.0.4`,
    CDN_ROOT = `https://cdn.jsdelivr.net/npm/`,
    CDN = `${CDN_ROOT}@degreesign/chat@${VERSION}/dist/browser/chat.min.mjs`,
    RESUME_KEY = `ds_chat_demo_download`,
    logging = new URLSearchParams(window.location.search)
        .get(`logging`) === `1`,
    BACKENDS = { gpu: `WebGPU`, cpu: `CPU` },
    MODELS = {
        [`qwen3-vl-2b`]: `Qwen3-VL 2B`,
        [`qwen3-vl-2b-instruct`]: `Qwen3-VL 2B Instruct`,
        [`qwen3-vl-2b-instruct-q3`]: `Qwen3-VL 2B Instruct Q3`,
        [`gemma4-e2b-limited`]: `Gemma 4 E2B`,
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
    resumeRecord = () => {
        try {
            const
                stored = localStorage.getItem(RESUME_KEY) || `null`,
                value = JSON.parse(stored);
            if (value?.version === VERSION && value.model) return value;
            if (value) localStorage.removeItem(RESUME_KEY);
            return null;
        } catch {
            return null;
        }
    },
    rememberDownload = (snapshot) => {
        if (!snapshot.model) return;
        const percent = Math.round(snapshot.percent);
        if (percent === rememberedPercent) return;
        rememberedPercent = percent;
        try {
            localStorage.setItem(RESUME_KEY, JSON.stringify({
                version: VERSION,
                model: snapshot.model,
                percent,
                at: Date.now(),
            }));
        } catch { };
    },
    forgetDownload = () => {
        rememberedPercent = -1;
        try {
            localStorage.removeItem(RESUME_KEY);
        } catch { };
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
        badge.innerText = `${label} / ${backend}`;
        modelEl.innerText = label;
        engineEl.innerText = backend;
    },
    setBusy = (value) => {
        busy = value;
        send.disabled = value;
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
            model = modelLabel(snapshot.model),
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
        const { LlmStatus } = chatModule;
        if (snapshot.status === LlmStatus.unsupported) {
            forgetDownload();
            fail(unsupportedMessage);
            return;
        }
        if (snapshot.status === LlmStatus.error) {
            fail(snapshot.error || `The model failed to load or answer.`);
            return;
        }
        if (snapshot.requesting) sawRequesting = true;
        setModel(snapshot);
        if (snapshot.status === LlmStatus.downloading || snapshot.loading) {
            rememberDownload(snapshot);
            setDownloadStatus({ snapshot, verb: `Downloading` });
            return;
        }
        progress.hidden = true;
        if (snapshot.status === LlmStatus.ready) {
            forgetDownload();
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
        const { LlmStatus } = chatModule;
        if (snapshot.status === LlmStatus.unsupported) {
            forgetDownload();
            endResume();
            progress.hidden = true;
            badge.innerText = `no engine`;
            setStatus({ text: unsupportedMessage, kind: `error` });
            return;
        }
        if (snapshot.status === LlmStatus.error) {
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
            setDownloadStatus({ snapshot, verb: `Resuming` });
            return;
        }
        if (snapshot.status === LlmStatus.ready) {
            forgetDownload();
            endResume();
            progress.hidden = true;
            setStatus({
                text: [
                    `Download finished.`,
                    `${modelLabel(snapshot.model)} ready`,
                    `on ${backendLabel(snapshot.backend)}.`,
                ].join(` `),
            });
        }
    },
    resumeDownload = async () => {
        const saved = resumeRecord();
        if (!saved) return;
        const call = new AbortController();
        resumeCall = call;
        resuming = true;
        setBusy(true);
        progress.hidden = false;
        progress.removeAttribute(`value`);
        setStatus({ text: `Resuming ${modelLabel(saved.model)} download...` });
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
        // resume the saved model
        resumedModel = saved.model;
        const loaded = await chatModule.preloadModel({
            model: saved.model,
            signal: call.signal,
            limits: { maxReplyTokens: 1024, gpuShare: 1 },
            logging,
            onStatus: resumeStatus,
        });
        if (!loaded && resuming) {
            forgetDownload();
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
                model: resumedModel || undefined,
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
            forgetDownload();
            endResume();
            progress.hidden = true;
            setStatus({ text: `Download stopped. Send a message to continue.` });
            return;
        }
        forgetDownload();
        runId += 1;
        const call = cancel;
        cancel = null;
        finish(`Stopped. The model unloaded.`);
        call?.();
    },
    resetDemo = () => {
        endResume();
        forgetDownload();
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
        resumedModel = null;
        thread.replaceChildren(empty);
        empty.hidden = false;
        setBusy(false);
        progress.hidden = true;
        progress.value = 0;
        speedEl.innerText = `-`;
        badge.innerText = `nothing loaded`;
        modelEl.innerText = `auto`;
        engineEl.innerText = `auto`;
        setStatus({ text: `Idle. No model loaded.` });
        call?.();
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