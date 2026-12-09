import type { EngineContentPart, EngineMessage, ImageSize } from '../types';

const
    /** Tokens allowed above the target */
    tokenSlack = 8,
    /** Square size for WebGPU encoding */
    gpuImageSize = (tokens: number, cell: number): ImageSize => {
        const cells = Math.round(Math.sqrt(tokens));
        return {
            width: cells * cell,
            height: cells * cell,
        };
    },
    /** Read blob as data URL */
    blobToDataUrl = (blob: Blob): Promise<string> =>
        new Promise(resolve => {
            if (typeof FileReader == `undefined`) {
                resolve(``);
                return;
            }
            const reader = new FileReader();
            reader.onerror = () => resolve(``);
            reader.onload = () => resolve(`${reader.result}`);
            reader.readAsDataURL(blob);
        }),
    /** Canvas on main or worker */
    createCanvas = (
        width: number,
        height: number,
    ): OffscreenCanvas | HTMLCanvasElement | undefined => {
        if (typeof OffscreenCanvas != `undefined`)
            return new OffscreenCanvas(width, height);
        if (typeof document == `undefined`) return undefined;
        const canvas = document.createElement(`canvas`);
        canvas.width = width;
        canvas.height = height;
        return canvas;
    },
    /** Whether a canvas encodes itself */
    isOffscreen = (
        canvas: OffscreenCanvas | HTMLCanvasElement,
    ): canvas is OffscreenCanvas =>
        typeof OffscreenCanvas != `undefined` && canvas instanceof OffscreenCanvas,
    /** Decode URL into engine bytes */
    contentBuffer = async (url: string): Promise<ArrayBuffer> => {
        if (!url.startsWith(`data:`))
            return await (await fetch(url)).arrayBuffer();
        const
            comma = url.indexOf(`,`),
            head = comma >= 0 ? url.slice(0, comma) : ``;
        if (comma < 0) throw new Error(`Invalid image data`);
        if (!head.includes(`;base64`))
            return await (await fetch(url)).arrayBuffer();
        const
            binary = atob(url.slice(comma + 1)),
            bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes.buffer;
    },
    /** Full-frame size near token target */
    visionSize = (
        width: number,
        height: number,
        tokens: number,
        cell: number,
    ): ImageSize => {
        let
            bestWidth = cell,
            bestHeight = cell,
            bestError = Infinity,
            bestTokens = Infinity;
        const aspect = width / Math.max(1, height);
        for (let rows = 1; rows <= tokens; rows++) {
            const
                firstCols = Math.ceil(tokens / rows),
                lastCols = Math.floor((tokens + tokenSlack) / rows);
            for (let cols = firstCols; cols <= lastCols; cols++) {
                const
                    tokens = cols * rows,
                    error = Math.abs(cols / rows - aspect);
                if (error < bestError - 1e-9
                    || (Math.abs(error - bestError) <= 1e-9 && tokens < bestTokens)) {
                    bestWidth = cols * cell;
                    bestHeight = rows * cell;
                    bestError = error;
                    bestTokens = tokens;
                }
            }
        }
        return { width: bestWidth, height: bestHeight };
    },
    /** Fit image to token grid */
    resizeImageUrl = async (
        url: string,
        tokens: number,
        cell?: number,
        size?: ImageSize,
    ): Promise<string> => {
        if (!url || !tokens || !cell || typeof fetch != `function`
            || typeof createImageBitmap != `function`)
            return url;
        try {
            const
                response = await fetch(url),
                bitmap = await createImageBitmap(await response.blob()),
                target = size ?? visionSize(
                    bitmap.width,
                    bitmap.height,
                    tokens,
                    cell,
                ),
                sourceAspect = bitmap.width / Math.max(1, bitmap.height),
                targetAspect = target.width / target.height,
                sourceWidth = Math.min(
                    bitmap.width,
                    sourceAspect > targetAspect
                        ? bitmap.height * targetAspect
                        : bitmap.width,
                ),
                sourceHeight = Math.min(
                    bitmap.height,
                    sourceAspect > targetAspect
                        ? bitmap.height
                        : bitmap.width / targetAspect,
                ),
                sourceX = (bitmap.width - sourceWidth) / 2,
                sourceY = (bitmap.height - sourceHeight) / 2,
                canvas = createCanvas(target.width, target.height),
                context = canvas
                    ? canvas.getContext(`2d`) as
                        | CanvasRenderingContext2D
                        | OffscreenCanvasRenderingContext2D
                        | null
                    : null;
            if (!canvas || !context || bitmap.width < 1 || bitmap.height < 1) {
                bitmap.close();
                return url;
            }
            context.drawImage(
                bitmap,
                sourceX, sourceY, sourceWidth, sourceHeight,
                0, 0, target.width, target.height,
            );
            bitmap.close();
            if (isOffscreen(canvas)) {
                const blob = await canvas.convertToBlob({
                    type: `image/jpeg`,
                    quality: 0.85,
                });
                return await blobToDataUrl(blob) || url;
            }
            return canvas.toDataURL(`image/jpeg`, 0.85);
        } catch { return url; }
    },
    /** Fit image parts before engine */
    resizeImages = async (
        messages: EngineMessage[],
        tokens: number,
        cell?: number,
        size?: ImageSize,
    ): Promise<EngineMessage[]> => {
        const resized: EngineMessage[] = [];
        for (const message of messages) {
            if (typeof message.content == `string`) {
                resized.push(message);
                continue;
            }
            const parts: EngineContentPart[] = [];
            for (const part of message.content)
                parts.push(part.type == `image`
                    ? {
                        type: `image`,
                        url: await resizeImageUrl(part.url, tokens, cell, size),
                    }
                    : part);
            resized.push({ role: `user`, content: parts });
        }
        return resized;
    };

export {
    gpuImageSize,
    tokenSlack,
    visionSize,
    contentBuffer,
    resizeImageUrl,
    resizeImages,
};
