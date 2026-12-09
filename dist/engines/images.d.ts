import type { EngineMessage, ImageSize } from '../types';
declare const 
/** Tokens allowed above the target */
tokenSlack = 8, 
/** Square size for WebGPU encoding */
gpuImageSize: (tokens: number, cell: number) => ImageSize, 
/** Decode URL into engine bytes */
contentBuffer: (url: string) => Promise<ArrayBuffer>, 
/** Full-frame size near token target */
visionSize: (width: number, height: number, tokens: number, cell: number) => ImageSize, 
/** Fit image to token grid */
resizeImageUrl: (url: string, tokens: number, cell?: number, size?: ImageSize) => Promise<string>, 
/** Fit image parts before engine */
resizeImages: (messages: EngineMessage[], tokens: number, cell?: number, size?: ImageSize) => Promise<EngineMessage[]>;
export { gpuImageSize, tokenSlack, visionSize, contentBuffer, resizeImageUrl, resizeImages, };
