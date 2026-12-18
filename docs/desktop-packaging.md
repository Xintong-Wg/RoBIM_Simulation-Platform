# RoBIM Simulation Platform 桌面封装方案

## 推荐发布形态

当前平台是 React/Vite/Three.js 前端 + FastAPI/Python 后端，并且需要保持工艺包、设备资源、场景和 AI Skill 的可编辑性。推荐采用 **Electron 壳 + 本地 FastAPI sidecar + 隔离用户数据目录**，同时输出两种 Windows 产物：

- `NSIS 安装包`：给方案/工艺人员安装，创建桌面和开始菜单快捷方式；
- `Portable 便携版`：给现场演示或临时电脑使用，不改系统安装目录。

不建议把平台改成纯 PyInstaller 单文件：Three.js/动态 ESM 工艺包/浏览器真实回放仍需要普通文件路径，单文件解包和动态导入会增加故障面；也不建议把 Python 依赖压进 Electron asar。

## 为什么不会破坏 AI Skill

1. `skills/robim-process-platform/` 在安装包的 `resources/platform/skills/` 中保持为普通目录，包含 `SKILL.md`、references、scripts 和 agents 配置，未放进 asar。
2. 工艺包仍按现有契约安装到 `resources/packages/process-package/<id>/`，运行时仍由 API + 原生 `import()` 加载，不需要改 `src/` 或重新构建母板。
3. 场景、工艺包、工作流、导出和上传内容不写入安装目录，而写入 `%LOCALAPPDATA%/RoBIM Simulation Platform/data`（Windows；开发模式仍使用仓库 `resources/`）。升级程序不会覆盖客户数据。
4. 安装包同时保留 Python Skill 脚本需要的 `tools/`、`scripts/`、`cutting_library/` 和 Skill 资源。AI 可以继续用 `init_project.py`、`new_process_package.py`、`install_package.py`、`package_project.py` 创建工艺包和场景。
5. Electron 只负责窗口和进程生命周期；浏览器页面与原有 FastAPI API 共用同源 `http://127.0.0.1:4174`，不改变前端工艺规划、回放或动态包加载逻辑。

## 构建命令

开发机要求 Node.js、Python 3.13+ 和可用的本地 `.venv`。本仓库已经提供依赖锁定与启动器：

```powershell
npm ci
npm run desktop:dir       # 先验证 unpacked 目录启动
npm run desktop:package   # 生成 NSIS + Portable Windows 产物
```

`desktop:stage` 会把运行时代码、`dist`、切割库、Skill、脚本和当前 `resources` 种子复制到 `packaging/platform-runtime/`。本地 `.venv` 存在且能导入 FastAPI、Uvicorn、ezdxf、robim_cutting 时，会一起打进离线安装包；没有 `.venv` 时桌面包仍可构建，但运行时需要系统 Python。

使用平台左上角的 `public/brand/robim-simulation-logo.png` 生成 `desktop/robim-simulation-logo.ico`，同一个资源用于窗口图标、安装包图标和页面 favicon。

## Skill 安装

桌面包安装完成后，AI 宿主不要修改 `resources/platform` 下的只读母版。将 Skill 安装到对应宿主的个人目录，或使用 Skill 自带脚本：

```powershell
python resources/platform/skills/robim-process-platform/scripts/install_skill.py `
  --agent codex `
  --target-dir "$env:USERPROFILE/.codex/skills"
```

如果需要让 AI 修改平台源码，应让 AI 在工作目录中用 Skill 的 `init_project.py` 创建客户项目；不要直接向 Program Files 写入。这样桌面应用升级与 AI 生成项目互不覆盖。

## 发布前门禁

- 在干净机器验证安装、首次启动、重新启动和卸载；
- 验证 `GET /api/health`、资源库加载、工艺包安装/刷新、场景保存、路径规划和浏览器回放；
- 用 Skill 新建一个最小工艺包，完成纯几何测试、逆解/回放验证，再从安装包目录启动；
- 确认 `%LOCALAPPDATA%/RoBIM Simulation Platform/data` 中的场景、工艺包和工作流在升级后仍保留；
- 生产发布必须接入 Windows 代码签名证书；无签名的 NSIS/Portable 只适合内部测试，会触发 SmartScreen 警告；
- GitHub 仓库不提交 `resources/`、`.venv/`、安装产物或 500 MB 级别的资源库 ZIP。大资源通过内部制品库或 Release 附件分发，避免源码仓库膨胀。

## 当前发布级别与后续硬化

当前脚本可以生成可运行的 Windows x64 内部试用包：运行时代码、前端构建、Skill 母版和资源种子被放入安装包，用户数据放到本机 LocalAppData，已经完成本机 sidecar 启动与 `/api/health`、`/api/bootstrap` 验证。它适合内部试用和现场演示，不应直接当作面向公众的最终安装器。

正式发布前建议把随包 `.venv` 替换为 **PyInstaller one-folder sidecar 或官方可重定位的 embedded Python runtime**，并锁定 Python/Node/Electron/前端依赖的 SBOM 与 SHA256；再接入 Windows Authenticode 代码签名、病毒扫描、干净机器安装/升级/卸载回归和 GitHub Release 校验。这样可以避免把开发机虚拟环境路径和解释器状态带入客户电脑，同时不改变 Skill 的普通目录结构，也不影响 AI 继续调用 `init_project.py`、`new_process_package.py`、`install_package.py` 和 `package_project.py`。

## 已知边界

桌面安装包是 Windows x64 首发方案。平台仍然是本地服务架构，不会联网调用模型，也不会连接或驱动真实机器人；Skill 是外部 AI 宿主调用的文件协议，不会被 Electron 进程接管。后续若要做自动更新，可在代码签名完成后再接入 electron-builder 的发布通道，不建议在第一版发布中引入更新器变量。
