# AGY Tokens — Antigravity MCP App Plugin

一个零运行时依赖的 Antigravity MCP App 插件，用于统计本地 Token 消耗、Prompt 缓存命中率、逐 Step Cache Miss 诊断与费用/缓存节省估算。

> A zero-runtime-dependency Antigravity MCP App plugin for tracking token consumption, prompt cache hit rate, per-step cache misses, and estimated cost savings across Desktop App, CLI, and IDE.

## 功能特性

- **原生多入口 UI**：支持左侧导航栏全局视图（`global`）、右侧辅助面板 `+` 菜单（`aux_pane`）及对话内联渲染。
- **多端聚合与子线程归并**：自动扫描 `~/.gemini/antigravity/brain`、`~/.gemini/antigravity-cli/brain`、`~/.gemini/antigravity-ide/brain`，并将 Subagent 与 `/btw` 子线程自动归并到父会话统计。
- **增量缓存索引**：在 `${PLUGIN_DATA}/index-v1.json` 中按文件偏移增量解析 `transcript.jsonl`，刷新极快。
- **侧边栏标题自动同步**：内置无界面轻量 Sidecar（`sidecars/title-sync`），每 30 秒静默同步 Antigravity 侧边栏标题与父子会话关联至 `${PLUGIN_DATA}/titles.json`。
- **12 个月活动热力图与趋势图**：展示滚动 12 个月每日 Token 活跃度，以及每日缓存命中率与 Token 构成趋势。
- **精准缓存公式**：`cache_hit_rate = cache_read_tokens / (input_tokens + cache_read_tokens)`。
- **按轮次分组的 Step 诊断**：按 Turn 聚合查看每一步模型调用的间隔时间、命中率、工具调用与 Cache Miss 原因，并支持在底部原地展开关联子线程的 Step 明细。
- **可编辑模型单价表**：内置 Antigravity 主力模型参考单价（Gemini 4 Carbon / Hydrogen / Neon、Claude Opus 5.5 / Sonnet 5.5、Fallback），可在 UI 中随时修改或重置，持久化至 `${PLUGIN_DATA}/pricing.json`。

## 分享与安装（开箱即用，无需 `npm install`）

仓库已包含预构建的零依赖产物 `dist/server.mjs` 与 `dist/app.html`（仅需本机安装 Node.js >= 18）：

### macOS / Linux

```bash
git clone https://github.com/yihen18/agy-tokens.git ~/.gemini/config/plugins/agy-tokens
```

### Windows PowerShell

```powershell
git clone https://github.com/yihen18/agy-tokens.git "$HOME\.gemini\config\plugins\agy-tokens"
```

## 更新

进入插件安装目录后拉取最新代码即可。仓库内已包含构建产物，更新后无需执行 `npm install` 或 `npm run build`：

### macOS / Linux

```bash
cd ~/.gemini/config/plugins/agy-tokens
git pull --ff-only
```

### Windows PowerShell

```powershell
Set-Location "$HOME\.gemini\config\plugins\agy-tokens"
git pull --ff-only
```

更新完成后重启 Antigravity Desktop / CLI / IDE，让插件 server 和 Sidecar 加载新版本。

## 卸载

先退出 Antigravity Desktop / CLI / IDE，确保插件 server 和标题同步 Sidecar 已停止，然后删除插件安装目录：

### macOS / Linux

```bash
rm -rf ~/.gemini/config/plugins/agy-tokens
```

### Windows PowerShell

```powershell
Remove-Item -Recurse -Force "$HOME\.gemini\config\plugins\agy-tokens"
```

插件运行数据（增量索引、会话标题缓存和自定义单价）存放在 `${PLUGIN_DATA}` 中，其中默认路径通常是：

| Platform | Default data path |
| --- | --- |
| macOS / Linux | `~/.gemini/config/plugins/agy-tokens/.data` |
| Windows | `%USERPROFILE%\.gemini\config\plugins\agy-tokens\.data` |

如需彻底清理本地数据，可以额外执行：

#### macOS / Linux

```bash
rm -rf ~/.gemini/config/plugins/agy-tokens/.data
```

#### Windows PowerShell

```powershell
Remove-Item -Recurse -Force "$HOME\.gemini\config\plugins\agy-tokens\.data"
```

> 注意：删除 `.data` 会同时清除你在 UI 中自定义过的模型单价表。

## 本地开发

```bash
npm install
npm run typecheck
npm run build
npm test
```

## 构建产物说明

`dist/server.mjs` 和 `dist/app.html` 是构建产物，但当前仓库会保留它们，以保证通过 `git clone` 安装插件时可以开箱即用。开发时修改源码后重新执行 `npm run build` 即可同步更新产物。
