import { LlmPhase, StoreFault } from '../types/enums';
import { contentLength } from './engine';
import type {
    ModelStore,
    PartBackend,
    PartWriter,
    ResumePlan,
    StartLlmParams,
    StoredFilePart,
    StoredModel,
    StoredModelMeta,
    StoredPart,
    StoreDownloadParams,
} from '../types';

/** Tagged file system failure */
class StoreWriteError extends Error {
    constructor(cause: unknown) {
        super(`Model store failed`, { cause });
        this.name = `StoreWriteError`;
    }
}

let
    /** Whether no writable file system */
    unsupported = false;
const
    /** Bytes per request range */
    rangeBytes = 32 * 1024 * 1024,
    /** Bytes per committed part */
    partBytes = 8 * 1024 * 1024,
    /** Attempts with no new bytes */
    maxStalls = 8,
    /** Longest retry wait, ms */
    retryCapMs = 5_000,
    /** Idle milliseconds before request restarts */
    idleTimeout = 30000,
    /** Failures of the file system */
    storeFaults: ReadonlySet<StoreFault> = new Set([
        StoreFault.quota,
        StoreFault.notAllowed,
        StoreFault.notSupported,
        StoreFault.invalidState,
        StoreFault.typeMismatch,
        StoreFault.security,
    ]),
    /** Whether tagged store failure */
    isStoreWriteError = (error: unknown): boolean =>
        error instanceof StoreWriteError,
    /** Tag file system failures */
    storeWrite = async <T>(task: () => Promise<T>): Promise<T> => {
        try {
            return await task();
        } catch (error) {
            // keep known store faults
            if (isStoreWriteError(error)
                || (error instanceof DOMException
                    && storeFaults.has(error.name as StoreFault)))
                throw error;
            throw new StoreWriteError(error);
        };
    },
    /** Shared downloads in flight */
    downloads = new Map<string, Promise<StoredModel | undefined>>(),
    /** URLs whose storage filled */
    quotaFaults = new Set<string>(),
    /** Synthetic part cache origin */
    cacheOrigin = `https://ds-chat-cache.local`,
    /** Directory name of model URL */
    storeName = (url: string): string => {
        let hash = 0;
        const file = (url.split(`/`).pop() || `model`)
            .replace(/[^\w.-]+/g, `_`);
        for (let i = 0; i < url.length; i++)
            hash = (hash * 31 + url.charCodeAt(i)) >>> 0;
        return `${hash.toString(16)}-${file}`;
    },
    /** Synthetic cache key base */
    cacheBase = (url: string): string => `${cacheOrigin}/${storeName(url)}/`,
    /** Part file name and offset */
    partName = (start: number): string => `part-${start}`,
    /** Part offset, -1 for others */
    partOffset = (name: string): number => {
        const match = /^part-(\d+)$/.exec(name);
        return match ? Number(match[1]) : -1;
    },
    /** Contiguous parts until first gap */
    chainParts = (parts: StoredFilePart[]): StoredFilePart[] => {
        let size = 0;
        const chain: StoredFilePart[] = [];
        for (const part of [...parts].sort((a, b) => a.start - b.start)) {
            if (!part.size) continue;
            if (part.start != size) break;
            chain.push(part);
            size += part.size;
        };
        return chain;
    },
    /** Open private file system root */
    storeRoot = async (): Promise<FileSystemDirectoryHandle | undefined> => {
        if (unsupported) return undefined;
        if (typeof navigator == `undefined` || !navigator.storage?.getDirectory) {
            unsupported = true;
            return undefined;
        };
        try {
            return await navigator.storage.getDirectory();
        } catch { return undefined; };
    },
    /** Open one part cache */
    openCache = async (name: string): Promise<Cache | undefined> => {
        try {
            if (typeof caches == `undefined`) return undefined;
            return await caches.open(name);
        } catch { return undefined; };
    },
    /** Open model directory if present */
    modelDir = async (
        dir: FileSystemDirectoryHandle,
        name: string,
    ): Promise<FileSystemDirectoryHandle | undefined> => {
        try {
            return await dir.getDirectoryHandle(name);
        } catch { return undefined; };
    },
    /** Parse metadata in one file */
    parseMeta = async (
        handle: FileSystemFileHandle | undefined,
    ): Promise<StoredModelMeta | undefined> => {
        if (!handle) return undefined;
        try {
            const
                file = await handle.getFile(),
                meta = JSON.parse(await file.text()) as StoredModelMeta;
            return {
                total: Number(meta.total) || 0,
                etag: `${meta.etag || ``}`,
                complete: meta.complete === true,
            };
        } catch { return undefined; };
    },
    /** Read metadata beside parts */
    readMeta = async (
        dir: FileSystemDirectoryHandle,
    ): Promise<StoredModelMeta | undefined> =>
        await parseMeta(await dir.getFileHandle(`meta.json`).catch(() => undefined)),
    /** Write metadata beside parts */
    writeMeta = async (
        dir: FileSystemDirectoryHandle,
        meta: StoredModelMeta,
    ): Promise<void> => {
        try {
            const
                handle = await dir.getFileHandle(`meta.json`, { create: true }),
                writable = await handle.createWritable();
            await writable.write(JSON.stringify(meta));
            await writable.close();
        } catch { };
    },
    /** Every directory entry, browser order */
    storeEntries = async function* (
        dir: FileSystemDirectoryHandle,
    ): AsyncGenerator<[string, FileSystemHandle]> {
        for await (const entry of dir as unknown as
            AsyncIterable<[string, FileSystemHandle]>)
            yield entry;
    },
    /** Delete parts, keep metadata */
    removeParts = async (dir: FileSystemDirectoryHandle): Promise<void> => {
        try {
            for await (const [name, handle] of storeEntries(dir))
                if (handle.kind == `file` && partOffset(name) >= 0)
                    await dir.removeEntry(name).catch(() => { });
        } catch { };
    },
    /** Read parts into contiguous prefix */
    readParts = async (
        dir: FileSystemDirectoryHandle,
    ): Promise<{ file: Blob, size: number } | undefined> => {
        const entries: Array<{ part: StoredFilePart, file: File }> = [];
        try {
            for await (const [name, handle] of storeEntries(dir)) {
                const start = partOffset(name);
                if (handle.kind != `file` || start < 0) continue;
                const file = await (handle as FileSystemFileHandle).getFile();
                entries.push({ part: { start, size: file.size }, file });
            };
        } catch { return undefined; };
        const
            chain = chainParts(entries.map(entry => entry.part)),
            starts = new Set(chain.map(part => part.start)),
            files = entries
                .filter(entry => starts.has(entry.part.start))
                .sort((a, b) => a.part.start - b.part.start)
                .map(entry => entry.file);
        if (!files.length) return undefined;
        return {
            file: files.length == 1 ? files[0] : new Blob(files),
            size: chain.reduce((sum, part) => sum + part.size, 0),
        };
    },
    /** Read legacy single-file model */
    readLegacy = async (
        dir: FileSystemDirectoryHandle,
        name: string,
    ): Promise<StoredModel | undefined> => {
        try {
            const
                file = await (await dir.getFileHandle(name)).getFile(),
                meta = await parseMeta(
                    await dir.getFileHandle(`${name}.json`).catch(() => undefined));
            if (!meta) return undefined;
            return {
                file,
                size: file.size,
                total: meta.total,
                etag: meta.etag,
                complete: meta.total
                    ? file.size >= meta.total
                    : meta.complete === true,
            };
        } catch { return undefined; };
    },
    /** Delete model directory and metadata */
    removeFrom = async (
        dir: FileSystemDirectoryHandle,
        name: string,
    ): Promise<void> => {
        await dir.removeEntry(name, { recursive: true }).catch(() => { });
        await dir.removeEntry(`${name}.json`).catch(() => { });
    },
    /** Stored bytes and metadata */
    readStored = async (
        dir: FileSystemDirectoryHandle,
        name: string,
    ): Promise<StoredModel | undefined> => {
        const sub = await modelDir(dir, name);
        if (sub) {
            const
                meta = await readMeta(sub),
                parts = await readParts(sub),
                total = meta?.total || 0,
                size = parts?.size ?? 0,
                file = parts?.file ?? new Blob();
            return {
                file: total && size > total ? file.slice(0, total) : file,
                size,
                total,
                etag: meta?.etag || ``,
                complete: total ? size >= total : meta?.complete === true,
            };
        };
        return await readLegacy(dir, name);
    },
    /** Read cached parts */
    cacheStored = async (
        cache: Cache,
        url: string,
    ): Promise<StoredModel | undefined> => {
        try {
            const
                base = `${cacheBase(url)}part-`,
                entries: Array<{ start: number, file: Blob }> = [];
            for (const request of await cache.keys()) {
                if (!request.url.startsWith(base)) continue;
                const
                    start = Number(request.url.slice(base.length)),
                    response = await cache.match(request);
                if (!Number.isFinite(start) || !response) continue;
                const file = await response.blob();
                if (file.size) entries.push({ start, file });
            };
            const
                chain = chainParts(entries.map(entry => ({
                    start: entry.start,
                    size: entry.file.size,
                }))),
                starts = new Set(chain.map(part => part.start)),
                files = entries
                    .filter(entry => starts.has(entry.start))
                    .sort((a, b) => a.start - b.start)
                    .map(entry => entry.file),
                metaResponse = await cache.match(`${cacheBase(url)}meta`),
                meta = metaResponse
                    ? await metaResponse.json()
                        .then(value => value as StoredModelMeta)
                        .catch(() => undefined)
                    : undefined,
                total = Number(meta?.total) || 0,
                size = chain.reduce((sum, part) => sum + part.size, 0);
            if (!files.length) return undefined;
            return {
                file: new Blob(files),
                size,
                total,
                etag: `${meta?.etag || ``}`,
                complete: total ? size >= total : meta?.complete === true,
            };
        } catch { return undefined; };
    },
    /** Delete cached parts */
    cacheRemove = async (cache: Cache, url: string): Promise<void> => {
        try {
            const base = cacheBase(url);
            for (const request of await cache.keys())
                if (request.url.startsWith(base))
                    await cache.delete(request);
        } catch { };
    },
    /** OPFS part backend */
    opfsBackend = (
        root: FileSystemDirectoryHandle,
        name: string,
    ): PartBackend => {
        let dir: Promise<FileSystemDirectoryHandle> | undefined;
        const
            /** Open the model directory */
            model = async (): Promise<FileSystemDirectoryHandle> => {
                if (!dir) dir = (async () => {
                    const existing = await modelDir(root, name);
                    if (existing) return existing;
                    // legacy file cannot hold parts
                    await root.removeEntry(name).catch(() => { });
                    await root.removeEntry(`${name}.json`).catch(() => { });
                    return await root.getDirectoryHandle(name, { create: true });
                })();
                return await dir;
            };
        return {
            read: async () => await readStored(root, name),
            openPart: async (start): Promise<PartWriter> =>
                await storeWrite(async () => {
                    const
                        handle = await (await model())
                            .getFileHandle(partName(start), { create: true }),
                        writable = await handle.createWritable?.();
                    if (!writable)
                        throw new DOMException(
                            `No writable`,
                            StoreFault.notSupported,
                        );
                    return {
                        write: async bytes => {
                            await storeWrite(async () => {
                                await writable.write(
                                    bytes as Uint8Array<ArrayBuffer>,
                                );
                            });
                        },
                        close: async () => {
                            await storeWrite(async () => {
                                await writable.close();
                            });
                        },
                    };
                }),
            clean: async () => {
                const handle = await model().catch(() => undefined);
                if (!handle) return;
                for await (const [name, entry] of storeEntries(handle))
                    if (entry.kind == `file` && name.endsWith(`.crswap`))
                        await handle.removeEntry(name).catch(() => { });
            },
            writeMeta: async meta => {
                await writeMeta(await model(), meta);
            },
            remove: async () => {
                dir = undefined;
                await removeFrom(root, name);
            },
        };
    },
    /** Cache part backend */
    cacheBackend = (
        cache: Cache,
        url: string,
    ): PartBackend => ({
        read: async () => await cacheStored(cache, url),
        openPart: async (start): Promise<PartWriter> => {
            const chunks: BlobPart[] = [];
            return {
                write: async bytes => { chunks.push(bytes.slice()); },
                close: async () => {
                    await storeWrite(async () => {
                        await cache.put(
                            `${cacheBase(url)}part-${start}`,
                            new Response(new Blob(chunks), {
                                headers: {
                                    'content-type': `application/octet-stream`,
                                },
                            }),
                        );
                    });
                },
            };
        },
        clean: async () => { },
        writeMeta: async meta => {
            await storeWrite(async () => {
                await cache.put(
                    `${cacheBase(url)}meta`,
                    new Response(JSON.stringify(meta)),
                );
            });
        },
        remove: async () => { await cacheRemove(cache, url); },
    }),
    /** Where response continues parts */
    resumePlan = (
        response: Response,
        part: StoredPart,
    ): ResumePlan | undefined => {
        const
            range = response.headers.get(`content-range`),
            start = /bytes (\d+)-/.exec(range || ``),
            total = /\/(\d+)\s*$/.exec(range || ``),
            etag = response.headers.get(`etag`) || ``;
        if (response.status == 206) {
            const
                // hidden range still continues parts
                offset = start ? Number(start[1]) : part.size,
                length = total ? Number(total[1]) : part.total;
            // body continues where part ends
            if (offset != part.size) return undefined;
            if (part.total && length && part.total != length) return undefined;
            if (part.etag && etag && part.etag != etag) return undefined;
            return { start: offset, total: length || part.total, etag: etag || part.etag };
        };
        // full body restarts partial file
        if (part.etag && etag && part.etag != etag) return undefined;
        return {
            start: 0,
            total: contentLength(response) || part.total,
            etag: etag || part.etag,
        };
    },
    /** Write response body into parts */
    readBody = async ({
        start,
        skip,
        total,
        body,
        onProgress,
        onChunk,
        openPart,
    }: {
        start: number,
        skip: number,
        total: number,
        body: ReadableStream<Uint8Array>,
        onProgress: StartLlmParams[`onProgress`],
        onChunk: () => void,
        openPart: PartBackend[`openPart`],
    }): Promise<number> => {
        let
            written = start,
            inPart = 0,
            left = skip,
            writer: PartWriter | undefined,
            reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        const
            /** Open the part in flight */
            open = async (partStart: number) => {
                writer = await openPart(partStart);
                inPart = 0;
            },
            /** Commit the part in flight */
            commit = async () => {
                const current = writer;
                writer = undefined;
                inPart = 0;
                if (current) await current.close();
            };
        try {
            const stream = body.getReader();
            reader = stream;
            while (true) {
                const { done, value } = await stream.read();
                if (done) break;
                onChunk();
                let offset = 0;
                // full body replays stored prefix
                if (left) {
                    offset = Math.min(left, value.byteLength);
                    left -= offset;
                };
                while (offset < value.byteLength) {
                    if (!writer) await open(written);
                    const size = Math.min(
                        partBytes - inPart,
                        value.byteLength - offset,
                    );
                    const chunk = value.subarray(offset, offset + size);
                    offset += size;
                    inPart += size;
                    written += size;
                    await writer!.write(chunk);
                    if (inPart == partBytes) await commit();
                };
                if (written > start)
                    onProgress(total ? written / total : 0, LlmPhase.download);
            };
            await commit();
        } catch (error) {
            // keep complete parts and tail
            await commit().catch(() => { });
            await reader?.cancel().catch(() => { });
            throw error;
        };
        return written;
    },
    /** Download model file as parts */
    downloadParts = async (
        backend: PartBackend,
        sourceUrl: string,
        signal: AbortSignal | undefined,
        onProgress: StartLlmParams[`onProgress`],
    ): Promise<StoredModel> => {
        let
            high = 0,
            stalls = 0;
        while (true) {
            if (signal?.aborted) throw new Error(`Cancelled`);
            const stored = await backend.read();
            if (stored?.complete) return stored;
            const
                size = stored?.size ?? 0,
                total = stored?.total || 0,
                etag = stored?.etag || ``;
            // bytes past high water mark
            if (size > high) {
                high = size;
                stalls = 0;
            } else if (++stalls > maxStalls) {
                throw new Error(`Model download failed`);
            };
            // show stored prefix on resume
            if (size && total) onProgress(size / total, LlmPhase.download);
            const
                end = total
                    ? Math.min(size + rangeBytes, total) - 1
                    : size + rangeBytes - 1,
                request = new AbortController(),
                leave = () => request.abort(),
                part = { size, total, etag };
            let
                idle = setTimeout(leave, idleTimeout),
                response: Response;
            signal?.addEventListener(`abort`, leave, { once: true });
            try {
                response = await fetch(sourceUrl, {
                    signal: request.signal,
                    headers: { Range: `bytes=${size}-${end}` },
                });
                if (response.status == 416) {
                    await response.body?.cancel().catch(() => { });
                    // stored bytes reach remote end
                    if (total && size >= total) {
                        await backend.writeMeta({ total, etag, complete: true });
                        continue;
                    };
                    await backend.remove();
                    await backend.writeMeta({
                        total: 0,
                        etag: ``,
                        complete: false,
                    });
                    continue;
                };
                if (!response.ok || !response.body) {
                    await response.body?.cancel().catch(() => { });
                    throw new Error(`Model download failed`);
                };
                const plan = resumePlan(response, part);
                if (!plan) {
                    // changed file restarts from zero
                    await response.body.cancel().catch(() => { });
                    await backend.remove();
                    await backend.writeMeta({
                        total: 0,
                        etag: ``,
                        complete: false,
                    });
                    continue;
                };
                await backend.writeMeta({
                    total: plan.total,
                    etag: plan.etag,
                    complete: false,
                });
                const
                    // full body replays stored prefix
                    skip = plan.start == 0 ? size : 0,
                    start = plan.start + skip;
                const written = await readBody({
                    start,
                    skip,
                    total: plan.total,
                    body: response.body,
                    onProgress,
                    onChunk: () => {
                        clearTimeout(idle);
                        idle = setTimeout(leave, idleTimeout);
                    },
                    openPart: backend.openPart,
                });
                if (!plan.total) {
                    await backend.writeMeta({
                        total: written,
                        etag: plan.etag,
                        complete: true,
                    });
                    const done = await backend.read();
                    if (done) return done;
                };
            } catch (error) {
                if (signal?.aborted) throw new Error(`Cancelled`);
                // store failure keeps parts
                if (isStoreWriteError(error)) throw error;
                if (error instanceof DOMException
                    && storeFaults.has(error.name as StoreFault))
                    throw error;
                // next loop resumes committed parts
                await new Promise(resolve =>
                    setTimeout(
                        resolve,
                        Math.min(retryCapMs, 250 * 2 ** stalls),
                    ));
            } finally {
                clearTimeout(idle);
                signal?.removeEventListener(`abort`, leave);
            };
        };
    },
    /** Whether store failure disables storage */
    isStoreError = (error: unknown): boolean =>
        error instanceof DOMException
        && storeFaults.has(error.name as StoreFault)
        && error.name != StoreFault.quota,
    /** Whether storage quota is full */
    isQuotaError = (error: unknown): boolean =>
        (error as DOMException)?.name == StoreFault.quota,
    /** Create engine resumable file store */
    createModelStore = (dirName: string): ModelStore => {
        const cacheName = `${dirName}-parts`;
        /** Open this engine's store directory */
        const dir = async (): Promise<FileSystemDirectoryHandle | undefined> => {
            const root = await storeRoot();
            if (!root) return undefined;
            try {
                return await root.getDirectoryHandle(dirName, { create: true });
            } catch { return undefined; };
        };
        /** Pick the part backend of one model */
        const backendFor = async (url: string): Promise<{
            backend: PartBackend | undefined,
            stored: StoredModel | undefined,
        }> => {
            const
                root = await dir(),
                opfs = root ? opfsBackend(root, storeName(url)) : undefined,
                saved = opfs ? await opfs.read() : undefined;
            if (saved?.size) return { backend: opfs, stored: saved };
            const
                cache = await openCache(cacheName),
                cached = cache ? cacheBackend(cache, url) : undefined,
                cachedStored = cached ? await cached.read() : undefined;
            if (cachedStored?.size)
                return { backend: cached, stored: cachedStored };
            return { backend: opfs ?? cached, stored: saved ?? cachedStored };
        };
        return {
            /** Stored bytes and metadata */
            stored: async (url: string): Promise<StoredModel | undefined> =>
                (await backendFor(url)).stored,
            /** Download file, resuming stored parts */
            download: async ({
                url,
                sourceUrl,
                signal,
                onProgress,
            }: StoreDownloadParams): Promise<StoredModel | undefined> => {
                // full storage streams now
                if (quotaFaults.has(url))
                    throw new DOMException(`Storage is full`, StoreFault.quota);
                const
                    key = `${dirName}|${url}`,
                    running = downloads.get(key);
                if (running) return await running;
                const backend = (await backendFor(url)).backend;
                if (!backend) return undefined;
                // drop abandoned swap files
                await backend.clean().catch(() => { });
                const pending = downloadParts(
                    backend,
                    sourceUrl || url,
                    signal,
                    onProgress,
                )
                    .catch(async error => {
                        if (isQuotaError(error)) {
                            quotaFaults.add(url);
                            throw error;
                        };
                        // store failures fall back
                        if (isStoreError(error) || isStoreWriteError(error)) {
                            const cache = await openCache(cacheName);
                            if (cache) {
                                const root = await dir();
                                if (root) await removeFrom(root, storeName(url));
                                return await downloadParts(
                                    cacheBackend(cache, url),
                                    sourceUrl || url,
                                    signal,
                                    onProgress,
                                );
                            };
                        };
                        throw error;
                    })
                    .finally(() => {
                        downloads.delete(key);
                    });
                downloads.set(key, pending);
                return await pending;
            },
            /** Delete stored file and metadata */
            remove: async (url: string): Promise<void> => {
                quotaFaults.delete(url);
                const
                    root = await dir(),
                    cache = await openCache(cacheName);
                if (root) await removeFrom(root, storeName(url));
                if (cache) await cacheRemove(cache, url);
            },
            /** Delete whole store directory */
            purge: async (): Promise<void> => {
                quotaFaults.clear();
                const root = await storeRoot();
                if (root)
                    await root.removeEntry(dirName, { recursive: true })
                        .catch(() => { });
                try {
                    if (typeof caches != `undefined`)
                        await caches.delete(cacheName);
                } catch { };
            },
        };
    };

export {
    chainParts,
    createModelStore,
    isQuotaError,
    isStoreError,
    resumePlan,
};
