/** Author of a chat message */
declare enum LlmRole {
    system = "system",
    user = "user",
    assistant = "assistant"
}
/** Assistant availability from engine */
declare enum ChatStatus {
    online = 0,
    away = 1,
    offline = 2
}
/** On-device engine availability */
declare enum LlmStatus {
    idle = 0,
    downloading = 1,
    ready = 2,
    error = 3,
    unsupported = 4
}
/** Engine running the model */
declare enum LlmBackend {
    cpu = "cpu",
    gpu = "gpu",
    none = "none"
}
/** Download or load phase */
declare enum LlmPhase {
    download = "download",
    load = "load"
}
/** Operation an estimate covers */
declare enum EstimateOperation {
    analyze = "analyze",
    describe = "describe",
    translate = "translate",
    tags = "tags",
    translateTags = "translateTags"
}
/** Stage of an enhanced description */
declare enum DescriptionEnhancedStage {
    translate = "translate",
    tags = "tags",
    translateTags = "translateTags"
}
/** Fields of a preload request */
declare enum ChatPreloadField {
    model = "model",
    limits = "limits",
    logging = "logging",
    onStatus = "onStatus"
}
/** File system failure names */
declare enum StoreFault {
    quota = "QuotaExceededError",
    notAllowed = "NotAllowedError",
    notSupported = "NotSupportedError",
    invalidState = "InvalidStateError",
    typeMismatch = "TypeMismatchError",
    security = "SecurityError"
}
/** Catalog ids of on-device models */
declare enum ChatModelId {
    /** Qwen3-VL 2B, slow */
    qwen3_vl_2b = "qwen3-vl-2b",
    /** Qwen3-VL 2B Instruct, steady */
    qwen3_vl_2b_instruct = "qwen3-vl-2b-instruct",
    /** Qwen2-VL 2B web, steady */
    qwen2_vl_2b_web = "qwen2-vl-2b-web",
    /** Gemma 4 E2B QAT, slow */
    gemma4_e2b_qat = "gemma4-e2b-qat",
    /** Gemma 4 E2B web, fast */
    gemma4_e2b_web = "gemma4-e2b-web",
    /** MiniCPM5 2B, fast */
    minicpm5_2b = "minicpm5-2b",
    /** Qwen3.5 2B, steady */
    qwen3_5_2b = "qwen3.5-2b",
    /** @deprecated to be removed after June 2027 */
    qwen3_vl_2b_instruct_q3 = "qwen3-vl-2b-instruct-q3",
    /** @deprecated to be removed after June 2027 */
    gemma4_e2b_limited = "gemma4-e2b-limited",
    /** @deprecated to be removed after June 2027 */
    qwen3_5_4b = "qwen3.5-4b",
    /** @deprecated to be removed after June 2027 */
    internvl3_5_2b = "internvl3.5-2b"
}
/** Built-in tools the package ships */
declare enum BuiltinTool {
    websearch = "websearch",
    calculate = "calculate",
    currency = "currency"
}
/** Provider behind the websearch tool */
declare enum WebSearchProvider {
    wikipedia = "wikipedia",
    duckduckgo = "duckduckgo"
}
export { LlmRole, ChatStatus, LlmStatus, LlmBackend, LlmPhase, EstimateOperation, DescriptionEnhancedStage, ChatPreloadField, StoreFault, ChatModelId, BuiltinTool, WebSearchProvider, };
