# ds_chat

Standalone TypeScript package for headless on-device AI chat, published as
`@degreesign/chat`. The package owns the model lifecycle and one streaming
generation; the host app passes messages and UI callbacks. This folder is self
contained and does not follow any host repository rules.

# Skill
Load `coding` skill of `@degreesign/skills` (probably already installed)
Load `npm` skill of `@degreesign/skills` on start (probably already installed)

## Rules

- Use `yarn` for package management.
- `@mlc-ai/web-llm` and `@wllama/wllama` are build-time dependencies. Webpack
  bundles them into `dist` as dynamic chunks; the consumer resolves no engine.
- The package imports no DOM at module load. `createChat` runs in Node and
  React; inference reports `LlmStatus.unsupported` without a browser.
- Put every interface and type in `src/types/index.ts`, and every enum in
  `src/types/enums.ts`.
- Pass an object parameter when a function takes more than one input.
- Keep lines short, at most 100 columns.
- Chain a run of adjacent `const` or `let` declarations into one statement: the
  keyword on its own line, each definition indented below it, separated by
  commas, with the last one terminated by a semicolon.
- Keep no pass-through middle function. A helper with one caller that only
  forwards a call, reshapes a few fields or renames a parameter belongs inline
  in that caller. Collapse a two-hop chain (`a -> wrapper -> b` becomes
  `a -> b`). Keep a helper only when it is shared by two or more callers,
  exported, a real processing stage, or a required API method.
- Audit the code for duplicated logic and consolidate it.
- Keep every comment at five words or fewer and start a plain comment with
  `//`. Use a `/** */` block only to document a specific defined variable or
  function. Leave license, copyright and directive comments unchanged.
- Check every added or changed comment against the five-word limit before
  finishing a change.
- Indent every file with four spaces per level and end it with a single newline.
- Never use an em dash in a file of this repository.
- Never import the host app. Every input arrives through `ChatInput`; the
  package performs no app side effects.
- The host owns messages, markup, styles and copy. The package exposes callbacks
  only and renders no UI.
- wllama assets ship under `dist/assets/wllama` and resolve beside the bundle.
  Never hardcode a host asset path; use `ChatInput.wllama` for overrides.
- Record `ChangeLog.md` only for public API changes: an added, removed or
  changed export, type, field or enum member. Document features, fixes,
  performance work and internal work in `README.md` instead.
- Write one bullet per added or changed item in `ChangeLog.md`, one line each,
  never wrapped, at most 100 columns. Explain each item in three to seven words.
- Keep `docs/architecture.html` current with every change. Update the file line
  counts, node line numbers, added or removed helpers, edges and the send flow
  in the same change, so the map never drifts from the source. The map carries
  no version, so a version bump alone needs no architecture edit.
- Bump `package.json` and the pinned `VERSION` in `docs/showcase.js` together;
  never point the demo at `@latest`, which jsDelivr caches for 12 hours.
- Model weights are never stored in the repository. The engines own their
  caches.
- `describeImages` describes with `qwen3-vl-2b-instruct`, its Q4_K_M build.
  Never suggest or swap in a larger model.
- Never leave `dist/` in the worktree and never add it to a change. The owner
  generates and adds the build output after validating the source. If a test
  needs the bundles, build, run the check, then delete `dist/`.
- Never delete the `build/` directory, ever. Leave the harness output in place
  between runs.
- Use `build/` for temporary downloads and checks; never write scratch files
  to `/tmp` or another directory.
- Keep the model weights used for manual testing in `build/models`. They stay
  there between runs, are never committed and are never deleted.
- Image tests read the full frames kept in `build/test`; never substitute
  another image, a screenshot, or a crop. The fixtures validate
  `describeImages` in `src/describe/describe.ts`.
- Verify with `yarn typecheck`, capped at 60 seconds per run.
- Never run release, publish or deploy commands.
- Node >= 24. The source is TypeScript built with webpack and `tsc`, imports
  have no file extension, and every bundle builds from `src/index.ts`.

## Verification

Run the package checks, then the headless browser suite.

Package checks, each capped at 60 seconds:

1. `yarn typecheck`.
2. `npx tsc -p tsconfig.test.json` to typecheck the suite.
3. When a bundle check is needed: `yarn build`, then
   `node -e "require('./dist/node/chat.node.min.js')"`, then
   `node test/node.cjs`, then `rm -rf dist`.

Headless browser suite, for any runtime change:

1. Keep the harness in `test/harness.ts`, importing the modules from
   `../src/...` and asserting every exported function of the entry.
2. Bundle it: `npx webpack --config test/webpack.config.cjs`.
3. Run it: `node test/drive.cjs "$PWD/build"`.
4. The driver exits 0 only on `"fail": 0`.
5. Leave `build/` in place. Never commit build output.

Manual instruct server, for the live and image suites only:

- `yarn test:instruct` runs `llama serve` with the Qwen3-VL 2B Instruct Q4_K_M
  build on `http://127.0.0.1:8080`, on CPU with a 160k context and 4 threads.
  The fake-engine harness never needs it, and no test may start it.
- llama.cpp runs about 10x faster than wllama, so prefer the live server
  whenever a test needs real inference. Keep fake engines for state
  transitions only.
- Keep it in its own terminal while the suite runs. llama.cpp downloads and
  caches the weights outside the repository; never commit them.

Harness rules:

- Put the JSON report in the existing `#results` element and log
  `TESTS_RESULT`. Never append a second element with that id.
- Defer every top level test into a function. A `const` builder placed below a
  test sits in the temporal dead zone at module load.
- A failing test records its error and the suite keeps running.
- Use the fake engines in `test/fixtures.js`. Never download model
  weights and never let a test reach the network.

Coverage rules:

- Cover both entries and every public export.
- Exercise the pure helpers for exact values, and the runtime for load, chat,
  unload and cancel state transitions.
- Cover last-call-wins, cancel precedence and accumulated callback text.
- Cover `createChat` through `createChatOn` with fake engines. Never start a real
  engine in tests.

Chromium notes:

- Snap Chromium cannot write a profile in `~` or `~/.cache`. Use
  `~/snap/chromium/common/ds_chat_chrome`.
- Every headless browser test deletes its Chromium profile directory when it
  finishes, whether it passes or fails. The next run starts with no profile.
- Chromium blocks many ports below 10000 with `ERR_UNSAFE_PORT`. Use a high
  port such as `17544`.
- Launch with `--headless=new --no-sandbox --disable-gpu`.
- Read targets from `http://127.0.0.1:<port>/json/list` and speak CDP over the
  page `webSocketDebuggerUrl` with the Node global `WebSocket`.
