// Headless WebGPU vision driver.
// Build with webpack vision config.
// Usage: node test/vision.cjs
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");

const
    BROWSER = process.env.CHROME_BIN || "chromium",
    ROOT = path.resolve(__dirname, ".."),
    BUNDLE_DIR = path.join(ROOT, "build/vision"),
    MODEL_DIR = process.env.LIVE_MODELS || path.join(ROOT, "build/models"),
    TEST_DIR = path.join(ROOT, "build/test"),
    PORT = Number(process.argv[2] || 17547),
    DEBUG_PORT = Number(process.argv[3] || 9337),
    PROFILE = process.env.VISION_PROFILE
        || `${os.homedir()}/snap/chromium/common/ds_chat_vision_chrome`,
    TIMEOUT_MS = Number(process.env.VISION_TIMEOUT_MS || 1800000),
    MIME = {
        ".html": "text/html",
        ".mjs": "text/javascript",
        ".js": "text/javascript",
        ".wasm": "application/wasm",
        ".jpeg": "image/jpeg",
        ".jpg": "image/jpeg",
        ".png": "image/png",
        ".litertlm": "application/octet-stream",
    },
    PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>vision</title></head>
<body>
<pre id="results">running</pre>
<script>
const realFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input?.url ?? "";
    const match = /^https:\\/\\/huggingface\\.co\\/[^/]+\\/[^/]+\\/resolve\\/[^/]+\\/(.+)$/
        .exec(url);
    const target = match ? "/models/" + match[1] : input;
    const response = realFetch(target, init);
    console.info("FETCH " + (match ? match[1] : url));
    return response;
};
if (navigator.gpu) {
    const adapter = navigator.gpu.requestAdapter.bind(navigator.gpu);
    window.__gpu = { adapters: 0, devices: 0, lost: [] };
    navigator.gpu.requestAdapter = async (...args) => {
        const found = await adapter(...args);
        window.__gpu.adapters += 1;
        let info = "none";
        if (found) {
            try {
                info = JSON.stringify({
                    vendor: found.info?.vendor,
                    architecture: found.info?.architecture,
                    device: found.info?.device,
                    description: found.info?.description,
                    fallback: found.isFallbackAdapter,
                });
            } catch (error) { info = "info error " + error; }
        }
        console.info("ADAPTER " + window.__gpu.adapters + " " + info);
        if (found) {
            const request = found.requestDevice.bind(found);
            found.requestDevice = async (...rest) => {
                const device = await request(...rest);
                window.__gpu.devices += 1;
                device.lost.then(info => {
                    window.__gpu.lost.push(info.reason + ":" + info.message);
                });
                console.info("DEVICE " + window.__gpu.devices);
                return device;
            };
        }
        return found;
    };
}
window.addEventListener("error", event => {
    console.log("PAGE_ERROR", event.error?.stack || event.message);
});
window.addEventListener("unhandledrejection", event => {
    console.log("PAGE_REJECTION", event.reason?.stack || String(event.reason));
});
</script>
<script type="module">
import "/vision.mjs";
</script>
</body>
</html>
`;

const rangeOf = (req, size) => {
    const header = req.headers.range;
    if (!header) return undefined;
    const match = /^bytes=(\d+)-(\d*)$/.exec(header.trim());
    if (!match) return undefined;
    const
        start = Number(match[1]),
        end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start > end || start >= size) return { invalid: true };
    return { start, end };
};

const fileFor = url => {
    const relative = url.replace(/^\/+/, "");
    if (relative.startsWith("models/"))
        return path.join(MODEL_DIR, relative.replace(/^models\//, ""));
    if (relative.startsWith("test/"))
        return path.join(TEST_DIR, relative.replace(/^test\//, ""));
    return path.join(BUNDLE_DIR, relative);
};

const serve = () => new Promise(resolve => {
    const server = http.createServer((req, res) => {
        const url = decodeURIComponent((req.url || "/").split("?")[0]);
        if (url == "/" || url == "/index.html") {
            res.writeHead(200, {
                "content-type": "text/html",
                "cross-origin-opener-policy": "same-origin",
                "cross-origin-embedder-policy": "require-corp",
                "cache-control": "no-store",
            });
            res.end(PAGE);
            return;
        }
        const file = fileFor(url);
        if (!file.startsWith(ROOT) || !fs.existsSync(file)
            || fs.statSync(file).isDirectory()) {
            res.writeHead(404);
            res.end("not found");
            return;
        }
        const
            size = fs.statSync(file).size,
            range = rangeOf(req, size),
            headers = {
                "content-type": MIME[path.extname(file)] || "application/octet-stream",
                "accept-ranges": "bytes",
                "cross-origin-opener-policy": "same-origin",
                "cross-origin-embedder-policy": "require-corp",
                "cache-control": "no-store",
            };
        if (range?.invalid) {
            res.writeHead(416, { "content-range": `bytes */${size}` });
            res.end();
            return;
        }
        if (range) {
            res.writeHead(206, {
                ...headers,
                "content-range": `bytes ${range.start}-${range.end}/${size}`,
                "content-length": `${range.end - range.start + 1}`,
            });
            fs.createReadStream(file, { start: range.start, end: range.end }).pipe(res);
            return;
        }
        res.writeHead(200, { ...headers, "content-length": `${size}` });
        fs.createReadStream(file).pipe(res);
    });
    server.listen(PORT, "127.0.0.1", () => resolve(server));
    server.on("error", error => {
        console.error("server error", error.message);
        process.exit(4);
    });
});

const
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    getJson = url => new Promise((resolve, reject) => {
        http.get(url, res => {
            let data = "";
            res.on("data", chunk => (data += chunk));
            res.on("end", () => {
                try { resolve(JSON.parse(data)); } catch (error) { reject(error); }
            });
        }).on("error", reject);
    });

const main = async () => {
    if (!fs.existsSync(path.join(BUNDLE_DIR, "vision.mjs"))) {
        console.error("missing bundle, run the vision webpack config first");
        process.exit(5);
    }
    if (!fs.existsSync(path.join(MODEL_DIR, "Qwen2-VL-2B.litertlm"))) {
        console.error("missing Qwen2-VL model in", MODEL_DIR);
        process.exit(5);
    }
    if (!fs.existsSync(path.join(TEST_DIR, "nsfw/nsfw_img.jpeg"))) {
        console.error("missing NSFW fixture in", TEST_DIR);
        process.exit(5);
    }
    const server = await serve();
    fs.mkdirSync(PROFILE, { recursive: true });
    const
        chrome = spawn(BROWSER, [
            "--headless=new",
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--enable-unsafe-webgpu",
            "--enable-features=Vulkan,WebGPU",
            "--use-angle=vulkan",
            `--remote-debugging-port=${DEBUG_PORT}`,
            `--user-data-dir=${PROFILE}`,
            "about:blank",
        ], { stdio: ["ignore", "ignore", "ignore"], detached: true }),
        /** Kill browser process tree */
        killChrome = () => {
            try { process.kill(-chrome.pid, "SIGKILL"); } catch { }
            try { chrome.kill("SIGKILL"); } catch { }
        };

    let target;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && !target) {
        try {
            const list = await getJson(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
            target = list.find(entry => entry.type === "page");
        } catch { }
        if (!target) await sleep(300);
    }
    if (!target) {
        console.error("chromium did not expose a page target");
        killChrome();
        server.close();
        process.exit(2);
    }

    const
        ws = new WebSocket(target.webSocketDebuggerUrl),
        pending = new Map(),
        send = (method, params = {}) => new Promise(resolve => {
            const id = ++send.id;
            pending.set(id, resolve);
            ws.send(JSON.stringify({ id, method, params }));
        });
    send.id = 0;

    const opened = new Promise((resolve, reject) => {
        ws.addEventListener("open", resolve);
        ws.addEventListener("error", reject);
    });
    ws.addEventListener("message", event => {
        const message = JSON.parse(event.data);
        if (message.id && pending.has(message.id)) {
            pending.get(message.id)(message.result);
            pending.delete(message.id);
            return;
        }
        if (message.method === "Runtime.consoleAPICalled") {
            const text = (message.params.args || [])
                .map(arg => arg.value ?? arg.description ?? "").join(" ");
            console.log(text);
        }
        if (message.method === "Runtime.exceptionThrown") {
            console.error("EXCEPTION " + (message.params.exceptionDetails
                .exception?.description || ""));
        }
    });
    await opened;
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/` });

    const started = Date.now();
    let report;
    while (Date.now() - started < TIMEOUT_MS) {
        const result = await send("Runtime.evaluate", {
            expression: `document.getElementById("results")?.textContent || ""`,
            returnByValue: true,
        });
        const text = result?.result?.value || "";
        if (text.startsWith("{") && text.endsWith("}")) {
            try {
                const parsed = JSON.parse(text);
                if (parsed.done) { report = parsed; break; }
            } catch { }
        }
        await sleep(2000);
    }

    killChrome();
    server.close();
    if (!report) {
        console.error(`no report within ${TIMEOUT_MS} ms`);
        process.exit(3);
    }
    console.log(JSON.stringify(report, null, 2));
    console.log(report.fail ? `FAIL ${report.fail}` : "PASS");
    process.exit(report.fail ? 1 : 0);
};

main().catch(error => {
    console.error(error?.stack || error);
    process.exit(1);
});
