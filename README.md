# AnyDocVisionExportMarkdown

macOS 下基于 TypeScript、JXA、Objective-C Foundation / PDFKit / Vision 与 `@firecrawl/anydoc-wasm` 的多格式文档与图像 → Markdown 工具。正式运行交付物是**独立 JXA JavaScript**，无需 Node、npm、JSC 子进程或外置 WASM 文件。

## 两种输入模式

仅接收**一个输入路径**：**一个受支持的文档或图像文件**（PDF、Word、PowerPoint、Excel、OpenDocument、RTF、EPUB、CSV、PNG/JPG/JPEG），或**一个需要递归处理的文件夹**。

### 单个文件

```bash
./dist/anydoc-wasm.osascript.js /path/to/report.pdf
```

输出位于源文件所在目录，统一去掉原扩展名生成 `.md`。已有文件不会被覆盖，自动使用第一个空闲编号：

```text
report.pdf
report.md
report-1.md
report-2.md
```

首次生成 `report.md`；再次运行生成 `report-1.md`；第三次运行生成 `report-2.md`，依此类推。扩展名大小写不敏感（如 `.PDF`、`.PNG`）。单文件或目录模式下均会自动忽略隐藏文件/目录（`.` 开头）和 Office 临时/锁文件（`~$` 开头）。

### 递归处理一个文件夹

```bash
./dist/anydoc-wasm.osascript.js /path/to/Reports
```

每次运行均在**输入目录同级**创建一个新的 Markdown 镜像目录。若目录已存在，则从 **空格 + 2** 开始依次编号：

```text
Reports/
├── a.pdf
└── nested/
    └── b.PDF
Reports_md/
├── a.md
└── nested/
    └── b.md
Reports_md 2/
├── a.md
└── nested/
    └── b.md
Reports_md 3/
├── a.md
└── nested/
    └── b.md
```

递归识别下方列出的所有 AnyDoc 支持格式与 PNG/JPG/JPEG 图像；自动忽略不支持的文件、隐藏文件/目录、Office 锁文件（`~$`）以及符号链接。**每次处理一个文件夹，不接受多个文件夹或文件路径列表。** 不覆盖已有输出文件。

## 开发与构建

要求 macOS、Node.js 22+（CI 使用 Node.js 24，仅开发、测试与构建期需要；交付后的 JXA 脚本零 Node 依赖）：

```bash
npm ci
npm run doctor
npm run typecheck
npm run build
```

Node 开发模式与 JXA 运行模式共享同一套 `src/core/` 编排与 WASM 引擎：

```bash
npx --no-install tsx src/hosts/node.ts ./tests/chunk_1.pdf
npx --no-install tsx src/hosts/node.ts ./tests
./dist/anydoc-wasm.osascript.js ./tests/chunk_1.pdf
./dist/anydoc-wasm.osascript.js ./tests
```

**注意：**上面四条命令会产生真实输出文件或目录；重复执行会创建编号后缀，而不是覆盖之前的输出。

## 架构

项目采用 **六边形架构（端口与适配器 / Ports and Adapters）**，结合 **组合根（Composition Root）** 与 **跨运行时同构打包**：

```text
src/
├── core/                  # 领域核心与业务编排（零平台依赖）
│   ├── engine.ts          # DocumentConverter 懒加载工厂与 AnyDoc WASM 封装
│   ├── needs-ocr.ts       # needsOcr 错误解析与文本/OCR 分段规划
│   ├── ocr-recovery.ts    # OCR 行/分页合并编排与 NativeOcrBackend → OcrPort 适配
│   └── processor.ts       # 单文件命名、单目录递归、防覆盖编号、任务执行
├── ports/                 # 宿主无关的抽象契约接口
│   ├── assets-port.ts     # WASM 与 Glue 资产包抽象契约（AnyDocAssets）
│   ├── file-port.ts       # 文件系统抽象契约（FilePort）
│   └── ocr-port.ts        # OCR 与混合 PDF 恢复抽象契约（OcrPort / NativeOcrBackend）
├── adapters/              # 各运行时平台适配器（仅实现端口与底层原生能力）
│   ├── cocoa-bridge.ts    # JXA Objective-C 桥接公共辅助
│   ├── cocoa-fs.ts        # JXA Foundation 文件系统适配器
│   ├── cocoa-ocr.ts       # JXA PDFKit + macOS Vision 原生原子能力适配器
│   ├── node-assets.ts     # Node 开发/构建时 WASM 与 Glue 资产加载适配器
│   ├── node-fs.ts         # Node FS 文件系统适配器
│   └── node-ocr-bridge.ts # Node 通过独立 JXA 子进程委托 Vision OCR 的适配器
├── hosts/                 # 宿主组合根入口（仅含 node.ts 与 jxa.ts）
│   ├── node.ts            # Node/tsx CLI 薄组合根入口
│   └── jxa.ts             # JXA 交付薄组合根入口
└── shared/                # 零平台、零业务语义的通用纯工具与垫片
    ├── base64.ts          # 便携 Base64 解码器
    ├── polyfills.ts       # JXA 运行时垫片与分块 WHATWG UTF-8 编解码
    └── posix-path.ts      # 宿主无关的 POSIX 路径处理
```

### 分层职责与依赖规则

依赖方向严格向内收敛，不得逆向引用：

- `shared/`：仅可引用 `shared/`，禁止引用 `node:*`、`ObjC`、`$`、`process`、`Buffer`、`require` 或业务层；适合无业务语义的通用纯工具与垫片。
- `ports/`：仅可引用 `ports/`，只定义抽象接口与数据结构，不含平台实现。
- `core/`：仅可引用 `core/`、`ports/`、`shared/`，严禁依赖 `adapters/`、`hosts/` 或任何平台 API；适合文档转换策略、命名与流程编排。
- `adapters/`：仅可引用 `ports/`、`shared/`、同平台 `adapters/`（`cocoa-*` 与 `node-*` 相互隔离）及对应原生 API，严禁反向导入 `core/` 或 `hosts/`。
- `hosts/`：仅包含 `node.ts` 与 `jxa.ts` 两个宿主组合根，负责装配适配器并注入 `core/`（`hosts/jxa.ts` 禁止引用任何 Node 专有模块；`hosts/node.ts` 禁止引用任何 Cocoa/JXA 模块）。

`tests/core-hexagonal.test.ts` 通过 TypeScript AST 对 `src/**/*.ts` 全树执行自动化依赖守卫，确保上述边界在 CI 中强制生效。

`build.js` 将 WASM 二进制和 `wasm-bindgen` Glue 内联打包进 `dist/anydoc-wasm.osascript.js` 与 `dist/anydoc-wasm.automator.js`；源文件仅在运行时读取。`createAnyDocConverter` 采用按需惰性初始化：纯图像 OCR 运行初始化次数 `wasmInitializationCount === 0`，文档及混合 PDF 转换每进程至多初始化 `1` 次。

## 测试与 GitHub Actions

```bash
npm run doctor
npm run typecheck
npm run test:unit
npm run test:probes
npm run test:formats
npm run test:directory
npm run test:ocr
npm test
```

- **纯 Node / 内存单元测试**：`npm run test:unit` 运行 `tests/unit.test.ts`、`tests/core-hexagonal.test.ts`（含全树 AST 分层守卫、`posix-path`、分块 UTF-8 polyfills、`MemoryFilePort`、`createNodeJxaOcrPort` 与 `cocoa-fs` 边界单测）、`tests/needs-ocr.test.ts` 和 `tests/vision-ocr.test.ts`；`tests/image-ocr.test.ts` 同时覆盖文件发现与真实 macOS Vision 图像 OCR 对比。
- **macOS 双轨一致性集成测试**：`tests/run-directory.ts`、`tests/run-formats.ts` 与 `tests/run-ocr.ts` 分别通过 Node/tsx、JXA `osascript` 与 Automator 独立执行，验证单文件（`.md`、`-1.md`、`-2.md`）与递归目录（`_md`、`_md 2`、`_md 3`）输出的 Markdown SHA256 完全一致，并校验每次文档运行仅初始化一次 WASM。

GitHub Actions 在 `macos-latest` 上运行完整 8 阶段双轨测试。**无论成功或失败**，均生成 `test_report.md`、上传日志 Artifact；`push` 时自动回写当前分支，并忽略报告路径以避免循环触发。测试失败仍会令 Actions job 失败。报告汇总采用纯 JavaScript `tests/summarize-ci.cjs`，不依赖 Python。

## Automator：Finder 快速操作（无需外部子进程）

`npm run build` 生成两个独立、内嵌同一 WASM 的 JXA 文件：

- `dist/anydoc-wasm.osascript.js`：保留命令行 `run(argv)`，支持 `./dist/anydoc-wasm.osascript.js ./reports`。
- `dist/anydoc-wasm.automator.js`：适配 Automator「运行 JavaScript」的 `run(input, parameters)`，用于直接粘贴。

在 Automator 新建「快速操作」，工作流程接收 Finder 中的**文件或文件夹**，添加「运行 JavaScript」，将 `anydoc-wasm.automator.js` 的**完整内容**替换默认脚本（不要粘贴进已有的 `run` 函数内），保存。Finder 右键选择快速操作时，**只选择一个受支持的文档/图像文件或一个文件夹**。成功后脚本返回原始 `input`，供后续操作继续使用；有转换失败则抛出错误。

Automator 版本不需要命令行 shebang，也不启动 `osascript` 子进程。文件较大是因为内嵌 WASM；建议在 Automator 编辑器中粘贴前确认内存和响应情况。构建和 CI 使用 Node；部署后的两个脚本均不依赖 Node。实际 Finder 对象桥接仍需在 Automator UI 中验收。

## TypeScript 模块配置

`tsconfig.json` 使用 `"module": "Preserve"` 和 `"moduleResolution": "Bundler"`，消除 TypeScript 6 的 `node10` 弃用提示；不使用 `ignoreDeprecations` 掩盖问题。类型检查与真实 macOS JXA 测试在 GitHub Actions 中验证。

### Automator 模板与 macOS CI

`dist/anydoc-wasm.automator.js` 先在**顶层**定义完整的 AnyDoc/WASM 引擎，最后才定义轻量的 `function run(input, parameters)` 适配入口，成功时 `return input;`。Automator 的「运行 JavaScript」操作需要**全选替换**默认示例，粘贴整个生成文件；不要将其放进默认 `run` 函数内部。

`tests/run-directory.ts` 在 macOS CI 中通过 `osascript -l JavaScript` 直接执行 Automator 版本，检查单 PDF、递归文件夹、第二次运行编号、SHA256 与 CLI 一致，以及缺失输入时拒绝执行；同时检查打包后的 WASM 引擎定义位于 `run(input, parameters)` 之前。**这验证 JXA 代码和转换结果，不等于在真实 Finder/Automator 图形会话中验证了 Apple Events 授权与对象桥接**，后者仍需在本机 Finder 中验收。

### Automator 对象输入的独立 CI 验证

macOS CI 除了直接以 `osascript` 执行 Automator 脚本外，还通过临时测试包装器向**同一个打包后的 `run(input, parameters)` 函数**传入 `Path(...)` 对象，模拟 Finder 风格的 JXA 文件对象。验证真实 PDF 转换成功，Markdown SHA256 与 Node/JXA CLI 基准一致。该测试不启动 Automator 图形界面，也不替代 Finder/TCC 授权验收。

## 多格式输入与 PDF / 图像 OCR

- 单文件及目录递归输入支持 AnyDoc 的全部文档格式及图像 OCR 格式：Word（`.doc`、`.docx`、`.docm`）；PowerPoint（`.ppt`、`.pps`、`.pot`、`.pptx`、`.pptm`、`.ppsx`、`.ppsm`）；Excel（`.xls`、`.xlsx`、`.xlsm`、`.xlsb`）；OpenDocument（`.odt`、`.ods`、`.odp`）；RTF（`.rtf`）；EPUB（`.epub`）；CSV（`.csv`）；PDF（`.pdf`）；图像（`.png`、`.jpg`、`.jpeg`）。扩展名大小写不敏感。
- 图像（`.png`、`.jpg`、`.jpeg`）直接通过 macOS Vision OCR 提取文本，不初始化 AnyDoc WASM（`wasmInitializationCount === 0`）。
- PDF 首先使用 AnyDoc WASM 转换；仅在返回 `needsOcr` 时，根据错误中的 `code`、`pages`、`pageCount`（也兼容 `pages 12, 17, 20-56 of 56 need OCR` 文本形式）进入恢复流程。
- JXA 通过 `cocoa-ocr.ts` 调用原生 PDFKit 将连续文本页切成子 PDF、将扫描页渲染为 PNG 并调用 macOS Vision OCR，再由 `core/ocr-recovery.ts` 按原始页码合并 Markdown 并清理临时目录。
- Node 开发模式遇到图像或混合 PDF 时，通过 `node-ocr-bridge.ts` 将 PDFKit/Vision 原生工作委托给独立 `osascript` JXA 进程；Node 自身的 AnyDoc WASM 实例仍至多初始化一次。Node 的 OCR 回退与 JXA 均需在 macOS 上运行，且回退前需先 `npm run build`。
- 若图像或全扫描 PDF 经 Vision OCR 未识别出任何文本，则计入结果的 `skipped`（`skippedCount`），不会生成空白 `.md` 文件。
- 所有支持格式统一输出源文件去掉扩展名后的 `name.md`。若同一目录存在不同扩展名但同名的文件（如 `same.doc`、`same.docx`、`same.pdf`），目录模式会按排序顺序依次分配无冲突编号（`same.md`、`same-1.md`、`same-2.md`），不会静默覆盖。文件夹输出 `folder_md`、`folder_md 2` 等镜像目录。
- `tests/chunk_1.pdf` 为纯文本 PDF 基准；`tests/origin.pdf` 为 56 页混合 OCR 基准；`tests/chunk_2.docx`、`tests/chunk_3.pptx`、`tests/chunk_4.xlsx` 为 Office 格式基准；`tests/chunk_6.png` 为图像 OCR 基准。
- CI 验证单文件及文件夹下 PDF、DOCX、PPTX、XLSX、PNG 与混合 OCR PDF 在 Node/JXA 间的 SHA256 一致性（`tests/run-ocr.ts` 在系统临时目录 `os.tmpdir()` 下隔离构建混合文件夹，不直接扫描 `tests/` 产物目录）；格式化 JSON 输出（`ProcessingResult`，`schema: 1`）保留 `ocrRecovery` 的 `code/pages/pageCount`，最终汇总写入 `test_report.md`。
