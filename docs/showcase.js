const CDN = `https://cdn.jsdelivr.net/npm/` +
    `@degreesign/chat@latest/dist/browser/chat.min.mjs` +
    `?v=${(Date.now() / 1e4).toFixed(0)}`;
const RESUME_KEY = `ds_chat_demo_download`;
const logging = new URLSearchParams(location.search)
    .get(`logging`) == `1`;
const MODELS = {
    "qwen3-vl-2b": "Qwen3-VL 2B",
    "qwen3-vl-2b-instruct": "Qwen3-VL 2B Instruct",
    "qwen3-vl-2b-instruct-q3": "Qwen3-VL 2B Instruct Q3",
    "gemma4-e2b-limited": "Gemma 4 E2B",
};

const card = document.getElementById("demo-card");
const thread = document.getElementById("demo-thread");
const empty = document.getElementById("demo-empty");
const statusEl = document.getElementById("demo-status");
const speedEl = document.getElementById("demo-speed");
const badge = document.getElementById("demo-badge");
const modelEl = document.getElementById("demo-model");
const engineEl = document.getElementById("demo-engine");
const progress = document.getElementById("demo-progress");
const systemEl = document.getElementById("demo-system");
const form = document.getElementById("demo-form");
const prompt = document.getElementById("demo-prompt");
const send = document.getElementById("demo-send");
const stop = document.getElementById("demo-stop");
const reset = document.getElementById("demo-reset");
const copy = document.getElementById("copy-install");

let bundlePromise = null;
let chatModule = null;
let cancel = null;
let busy = false;
let resuming = false;
let resumeCall = null;
let rememberedPercent = -1;
let finished = true;
let sawRequesting = false;
let assistantBubble = null;
let userBubble = null;
let lastPrompt = ``;
let reply = ``;
let runId = 0;
const history = [];

systemEl.value =
    `You are a human-like assistant to user answer anything they want ` +
    `as a human.\n` +
    `You are operating inside a demo page for npm package ` +
    `@degreesign/chat.\n` +
    `You answer briefly in markdown.`;

const modelLabel = (id) => MODELS[id] || `the model`;
const backendLabel = (backend) => {
    if (backend === `gpu`) return `WebGPU`;
    if (backend === `cpu`) return `CPU`;
    return `none`;
};

const resumeRecord = () => {
    try {
        const value = JSON.parse(
            localStorage.getItem(RESUME_KEY) || `null`,
        );
        return value && value.model ? value : null;
    } catch {
        return null;
    }
};

const rememberDownload = (snapshot) => {
    if (!snapshot.model) return;
    const percent = Math.round(snapshot.percent);
    if (percent === rememberedPercent) return;
    rememberedPercent = percent;
    try {
        localStorage.setItem(RESUME_KEY, JSON.stringify({
            model: snapshot.model,
            percent,
            at: Date.now(),
        }));
    } catch { };
};

const forgetDownload = () => {
    rememberedPercent = -1;
    try {
        localStorage.removeItem(RESUME_KEY);
    } catch { };
};

const escapeHtml = (value) => value
    .replace(/&/g, `&amp;`)
    .replace(/</g, `&lt;`)
    .replace(/>/g, `&gt;`)
    .replace(/"/g, `&quot;`);

const inlineMarkdown = (value) => {
    const pieces = [];
    const code = /`([^`]+)`/g;
    let last = 0;
    let match;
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
};

const renderMarkdown = (value) => {
    const lines = value.replace(/\r\n/g, `\n`).split(`\n`);
    const html = [];
    let paragraph = [];
    let list = null;
    let listTag = ``;
    let fence = null;
    let codeLines = [];

    const flushParagraph = () => {
        if (!paragraph.length) return;
        html.push(`<p>${inlineMarkdown(paragraph.join(` `))}</p>`);
        paragraph = [];
    };
    const flushList = () => {
        if (!list) return;
        html.push(`<${listTag}>${list.join(``)}</${listTag}>`);
        list = null;
        listTag = ``;
    };
    const flushCode = () => {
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
            const level = heading[1].length;
            const title = inlineMarkdown(heading[2]);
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
            const index = list.length - 1;
            const tail = inlineMarkdown(line.trim());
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
};

const setStatus = (text, kind = ``) => {
    statusEl.textContent = text;
    statusEl.dataset.kind = kind;
};

const setModel = (snapshot) => {
    if (!snapshot.model) return;
    const label = modelLabel(snapshot.model);
    const backend = backendLabel(snapshot.backend);
    badge.textContent = `${label} / ${backend}`;
    modelEl.textContent = label;
    engineEl.textContent = backend;
};

const setBusy = (value) => {
    busy = value;
    send.disabled = value;
    stop.hidden = !value;
    card.setAttribute(`aria-busy`, String(value));
};

const loadBundle = () => {
    if (!bundlePromise) bundlePromise = import(CDN);
    return bundlePromise;
};

const addBubble = (role, text) => {
    const node = document.createElement(`div`);
    const body = document.createElement(`div`);
    node.className = `bubble ${role}`;
    body.className = `bubble-body`;
    body.textContent = text;
    node.append(body);
    thread.append(node);
    empty.hidden = true;
    thread.scrollTop = thread.scrollHeight;
    return node;
};

const finish = (message) => {
    if (finished) return;
    finished = true;
    sawRequesting = false;
    cancel = null;
    setBusy(false);
    progress.hidden = true;
    progress.value = 0;
    if (assistantBubble) {
        assistantBubble.classList.remove(`streaming`);
    }
    const text = reply.trim();
    if (text && chatModule) {
        history.push({ role: chatModule.LlmRole.assistant, content: text });
    } else {
        if (assistantBubble) assistantBubble.remove();
        if (userBubble) userBubble.remove();
        if (chatModule && history.at(-1)?.role === chatModule.LlmRole.user) {
            history.pop();
        }
        if (!prompt.value.trim()) prompt.value = lastPrompt;
        if (!thread.querySelector(`.bubble`)) empty.hidden = false;
    }
    assistantBubble = null;
    userBubble = null;
    if (message) setStatus(message);
};

const fail = (message) => {
    if (finished) return;
    finish();
    setStatus(message, `error`);
    badge.textContent = `error`;
};

const onStatus = (snapshot) => {
    if (finished || !chatModule) return;
    const { LlmStatus, LlmPhase } = chatModule;
    if (snapshot.status === LlmStatus.unsupported) {
        forgetDownload();
        fail(
            `This browser cannot run the model. A supported engine ` +
            `and WebAssembly are required.`,
        );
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
        const
            model = modelLabel(snapshot.model),
            percent = Math.round(snapshot.percent),
            downloading = snapshot.phase === LlmPhase.download;
        progress.hidden = false;
        // load has no real percent
        if (downloading) progress.value = snapshot.percent;
        else progress.removeAttribute(`value`);
        setStatus(downloading
            ? `Downloading ${model} / ${percent}%`
            : `Loading ${model}`);
        return;
    }
    progress.hidden = true;
    if (snapshot.status === LlmStatus.ready) {
        forgetDownload();
        if (snapshot.requesting) {
            setStatus(`Generating on ${backendLabel(snapshot.backend)}`);
        } else if (sawRequesting) {
            finish(`Reply finished. The model stays in memory.`);
        } else {
            setStatus(`Model ready on ${backendLabel(snapshot.backend)}.`);
        }
        return;
    }
    if (snapshot.status === LlmStatus.idle && !snapshot.requesting) {
        setStatus(`Idle. No model loaded.`);
    }
};

const endResume = () => {
    const call = resumeCall;
    resuming = false;
    resumeCall = null;
    call?.abort();
    setBusy(false);
};

const resumeStatus = (snapshot) => {
    if (!resuming || !chatModule) return;
    const { LlmStatus, LlmPhase } = chatModule;
    if (snapshot.status === LlmStatus.unsupported) {
        forgetDownload();
        endResume();
        progress.hidden = true;
        badge.textContent = `no engine`;
        setStatus(
            `This browser cannot run the model. A supported engine ` +
            `and WebAssembly are required.`,
            `error`,
        );
        return;
    }
    if (snapshot.status === LlmStatus.error) {
        endResume();
        progress.hidden = true;
        badge.textContent = `error`;
        setStatus(
            snapshot.error || `The model failed to download.`,
            `error`,
        );
        return;
    }
    setModel(snapshot);
    if (snapshot.status === LlmStatus.downloading || snapshot.loading) {
        const
            model = modelLabel(snapshot.model),
            percent = Math.round(snapshot.percent),
            downloading = snapshot.phase === LlmPhase.download;
        progress.hidden = false;
        if (downloading) progress.value = snapshot.percent;
        else progress.removeAttribute(`value`);
        setStatus(downloading
            ? `Resuming ${model} / ${percent}%`
            : `Loading ${model}`);
        return;
    }
    if (snapshot.status === LlmStatus.ready) {
        forgetDownload();
        endResume();
        progress.hidden = true;
        setStatus(
            `Download finished. ${modelLabel(snapshot.model)} ready ` +
            `on ${backendLabel(snapshot.backend)}.`,
        );
    }
};

const resumeDownload = async () => {
    const saved = resumeRecord();
    if (!saved) return;
    const call = new AbortController();
    resumeCall = call;
    resuming = true;
    setBusy(true);
    progress.hidden = false;
    progress.removeAttribute(`value`);
    setStatus(`Resuming ${modelLabel(saved.model)} download...`);
    let mod;
    try {
        mod = await loadBundle();
        chatModule = mod;
    } catch {
        bundlePromise = null;
        endResume();
        progress.hidden = true;
        setStatus(
            `Could not load the demo bundle from jsDelivr. ` +
            `Reload to resume the download.`,
            `error`,
        );
        return;
    }
    if (!resuming) return;
    const
        gpu = await mod.gpuAdapter(),
        current = gpu
            ? mod.ChatModelId.gemma4_e2b_limited
            : mod.ChatModelId.qwen3_vl_2b;
    // stale parts free the quota
    if (saved.model != current) {
        await mod.clearModelCache();
        forgetDownload();
        endResume();
        progress.hidden = true;
        setStatus(
            `Cleared ${modelLabel(saved.model)}. Send a message ` +
            `to download ${modelLabel(current)}.`,
        );
        return;
    };
    const loaded = await mod.preloadModel({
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
        badge.textContent = `error`;
        setStatus(
            `Could not resume the download. Send a message to retry.`,
            `error`,
        );
    }
};

const submit = async (event) => {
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
    setStatus(`Loading the package bundle...`);
    progress.hidden = true;
    speedEl.textContent = `-`;
    userBubble = addBubble(`user`, text);
    assistantBubble = addBubble(`assistant`, ``);
    assistantBubble.classList.add(`streaming`);

    let mod;
    try {
        mod = await loadBundle();
        chatModule = mod;
    } catch {
        bundlePromise = null;
        assistantBubble.remove();
        assistantBubble = null;
        userBubble.remove();
        userBubble = null;
        prompt.value = text;
        if (!thread.querySelector(`.bubble`)) empty.hidden = false;
        finished = true;
        setBusy(false);
        setStatus(
            `Could not load the demo bundle from jsDelivr. ` +
            `Check your connection and try again.`,
            `error`,
        );
        return;
    }

    if (id !== runId || finished) return;
    history.push({ role: mod.LlmRole.user, content: text });
    const system = systemEl.value.trim();
    const messages = system
        ? [{ role: mod.LlmRole.system, content: system }, ...history]
        : [...history];
    setStatus(`Starting the runtime...`);
    send.textContent = `Send`;
    try {
        const call = mod.createChat({
            messages,
            limits: { maxReplyTokens: 1024, gpuShare: 1 },
            logging,
            onResponse: (value) => {
                reply = value;
                if (assistantBubble) {
                    const body = assistantBubble.firstElementChild;
                    body.innerHTML = renderMarkdown(value);
                    thread.scrollTop = thread.scrollHeight;
                }
            },
            onSpeed: (value) => {
                speedEl.textContent = `${Math.round(value)} tok/s`;
            },
            onStatus,
        });
        if (!finished) cancel = call;
    } catch (error) {
        history.pop();
        assistantBubble?.remove();
        assistantBubble = null;
        userBubble?.remove();
        userBubble = null;
        prompt.value = text;
        if (!thread.querySelector(`.bubble`)) empty.hidden = false;
        finished = true;
        setBusy(false);
        setStatus(`Could not start the runtime: ${error.message}`, `error`);
    }
};

const stopReply = () => {
    if (resuming) {
        forgetDownload();
        endResume();
        progress.hidden = true;
        setStatus(`Download stopped. Send a message to continue.`);
        return;
    }
    forgetDownload();
    runId += 1;
    const call = cancel;
    cancel = null;
    finish(`Stopped. The model unloaded.`);
    if (call) call();
};

const resetDemo = () => {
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
    thread.replaceChildren(empty);
    empty.hidden = false;
    setBusy(false);
    progress.hidden = true;
    progress.value = 0;
    speedEl.textContent = `-`;
    badge.textContent = `nothing loaded`;
    modelEl.textContent = `auto`;
    engineEl.textContent = `auto`;
    setStatus(`Idle. No model loaded.`);
    if (call) call();
};

form.addEventListener(`submit`, submit);
stop.addEventListener(`click`, stopReply);
reset.addEventListener(`click`, resetDemo);

void resumeDownload();

copy.addEventListener(`click`, async () => {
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
    copy.textContent = copied ? `Copied` : `Copy failed`;
    setTimeout(() => {
        copy.textContent = `Copy`;
    }, 1600);
});

const menuLinks = [...document.querySelectorAll(`.float-button`)];
const menu = document.querySelector(`.floating-menu`);
const reduceMotion = window.matchMedia(
    `(prefers-reduced-motion: reduce)`,
).matches;
let activeLink = null;
const centerMenu = (link) => {
    if (!menu || !link) return;
    const menuRect = menu.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    menu.scrollTo({
        left: linkRect.left - menuRect.left + menu.scrollLeft -
            (menuRect.width - linkRect.width) / 2,
        behavior: reduceMotion ? `auto` : `smooth`,
    });
};
const setActive = (target) => {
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
};
const sections = menuLinks
    .map((link) => document.querySelector(link.dataset.target))
    .filter((node) => node && node.id !== `top`);
const onScroll = () => {
    const mark = window.scrollY + window.innerHeight * 0.45;
    let active = `#top`;
    for (const section of sections) {
        if (section.offsetTop <= mark) active = `#${section.id}`;
    }
    setActive(active);
};
window.addEventListener(`scroll`, onScroll, { passive: true });
window.addEventListener(`resize`, () => centerMenu(activeLink));
for (const link of menuLinks) {
    link.addEventListener(`click`, () => {
        setActive(link.dataset.target);
    });
}
onScroll();

const revealItems = document.querySelectorAll(`.reveal`);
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
}
        
