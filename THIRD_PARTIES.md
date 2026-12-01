# Third Parties

`@degreesign/chat` is an independent TypeScript controller for on-device AI
chat. The package bundles each inference engine into its browser and Node
builds as a dynamic chunk. The model weights remain external and download at
runtime.

The runtime code in this repository is licensed under the
MIT License. See [LICENSE](LICENSE).

## Engines

### wllama

- License: MIT
- Source: https://github.com/ngxson/wllama
- Contents: the CPU llama.cpp wasm engine and its compat worker.

### LiteRT-LM

- License: Apache License 2.0
- Source: https://github.com/google-ai-edge/LiteRT-LM
- Contents: the WebGPU JavaScript API, its wasm glue and wasm binary.
- Note: the shipped glue,
  `dist/assets/litert/litertlm_wasm_internal.js`, is modified by DegreeSign. A
  console filter drops the two benign encoder-hint loader warnings when a host
  runs the module without sinks.

## Model weights

The weights download at runtime.
Every model used by the package is to be also kept
in the [`models`](models) directory for reference.

### Qwen3-VL 2B Thinking

- License: Apache License 2.0
- Source: https://huggingface.co/Qwen/Qwen3-VL-2B-Thinking-GGUF
- Contents: the Qwen3-VL thinking checkpoint in Q4_K_M GGUF form and its Q8
  vision projector.

### Qwen3-VL 2B Instruct

- License: Apache License 2.0
- Source: https://huggingface.co/unsloth/Qwen3-VL-2B-Instruct-GGUF
- Contents: the Unsloth Qwen3-VL Instruct checkpoint in Q3_K_M and Q4_K_M GGUF
  form, and its F16 vision projector.

### Gemma 4 E2B

- License: Apache License 2.0
- Source: https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm
- Contents: the Gemma 4 E2B multimodal checkpoint in `.litertlm` form.

### Gemma 4 E2B QAT

- License: Apache License 2.0
- Source: https://huggingface.co/unsloth/gemma-4-E2B-it-qat-GGUF
- Contents: the Gemma 4 E2B QAT checkpoint in UD-Q4_K_XL GGUF form.

### Qwen3.5 2B

- License: Apache License 2.0
- Source: https://huggingface.co/litert-community/Qwen3.5-2B
- Contents: the Qwen3.5 2B text decoder in `.litertlm` form.

### Qwen3.5 4B

- License: Apache License 2.0
- Source: https://huggingface.co/litert-community/Qwen3.5-4B
- Contents: the Qwen3.5 4B text decoder in mixed INT4 `.litertlm` form.

### MiniCPM5 2B

- License: Apache License 2.0
- Source: https://huggingface.co/litert-community/MiniCPM5-2B
- Contents: the MiniCPM5 2B text decoder in INT4 `.litertlm` form.

### InternVL3.5 2B

- License: Apache License 2.0
- Source: https://huggingface.co/litert-community/InternVL3_5-2B
- Contents: the InternVL3.5 2B vision-language checkpoint in `.litertlm` form.

## Attribution

Each engine and weight set remains the property of its authors and is governed
by the license listed above. The licenses are granted by the original authors,
not by DegreeSign, and no affiliation with or endorsement by those authors is
implied.
