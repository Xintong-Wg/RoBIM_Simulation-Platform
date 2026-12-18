# 工艺平台母版与 Skill

流程库管理提交为 `e8c37a1`，支持左侧层级分类、文件夹、不可变流程版本和指定场景 / 任务 / 工件下发。

Skill 源码位于 `skills/robim-process-platform`，入口为 `SKILL.md`。支持 Kimi Code、WorkBuddy、Trae（豆包 MarsCode）、Codex、Claude Code 等标准 Agent Skills 宿主，通过 `python skills/robim-process-platform/scripts/install_skill.py --agent <kimi|agents|workbuddy|trae|codex|claude>` 安装到用户级或项目级技能目录（详见 Skill 内 `references/agent-setup.md`）。这项能力由 Skill 调用平台副本实现，无须在平台中配置 AI 服务。

业务范式统一为“搬运上下料（可选）+ 工艺过程”：

- **拓扑骨架**：`init_project.py --template <fixed-station-process|gantry-handling-process|external-axis-process>` 可从 `assets/scene-templates/` 实例化标准流程、分类和示例工件。
- **可插拔包契约（v1）**：平台新增 `server/packages.py`、`src/pluginLoader.js` 与 `docs/package-contract.md`。母板、工艺包、设备资源、场景资源和项目交付包统一使用带版本、能力集与 SHA256 的 `robim-package.json`。在客户项目中执行 `python tools/new_process_package.py --type <type> --label <label>` 即可在 `resources/packages/` 生成免编译纯 ESM 工艺包（运行时注入 `THREE`），安装后刷新页面即用，母板升级不影响已安装包；团队可用 `install_package.py` 交换目录或 `.zip` 包。
- **可复现交付**：`package_project.py` 会把场景引用的工艺包一并打入交付 ZIP，并在根级 `robim-package.json`（`kind: project-bundle`）中锁定母版版本与所有依赖包的版本/哈希，保证在新母板或其他机器上按原版本复现。
- **资产回流**：项目中验收后的设备可通过 `contribute_asset.py --project <目录> --asset-id <ID>` 回流母版资源库，自动维护 `asset-spec.json`、压缩包哈希与 `library-index.json`。

## 母版包含什么

- `assets/platform-template.zip`：当前工作树的平台源码、生产前端、本地切割工艺库及必要文档。
- `assets/resource-library.zip`：设备模型、原有流程及版本、供内部复用的样例场景。
- `assets/platform-manifest.json`：Git 基线、工作树状态、归档哈希和源码哈希。母版包含当前尚未提交的应用改动，不等同于仅检出该 Git 提交。
- `assets/library-index.json`：设备、样例场景和流程分类 / 版本索引，按需求检索复用。
- `assets/python-requirements.lock`：本次隔离验收的 Python 依赖。使用 Python 3.13+ 和支持 Vite 6 的 Node.js；首次安装需要网络。

二进制母版和生成索引不进入 Git，实际文件在本机 Skill 目录中。转交 Skill 时复制完整文件夹，包括 `assets` 的两个 ZIP 和两个索引。只有 Git 中的说明和脚本不足以在另一台机器复现当前资源母版。

## 实际执行方式

1. 从索引选已有构型与流程；新工艺先确认工艺定义、验收标准、TCP 朝向、可动结构 URDF 化、机器人选型和末端工具截取，记录依据。
2. `python scripts/init_project.py --destination <新目录> --name <项目名>`。可传 `--scene-id` 复用样例，或多次传 `--asset-id`。空白项目只带无需网格的参数化组件。
3. 在生成目录执行 `python tools/setup_platform.py`。需要 STEP 转换时加 `--cad`；这是独立可选环境，未纳入本次基础环境验收。
4. 在副本中扩展真实工艺组件、配置设备与 TCP、组合流程，执行浏览器中的规划和回放。追加模型可用 `scripts/import_resources.py`。
5. 在 `delivery/requirements.json` 和 `delivery/verification.json` 记录确认信息、实际验证结果与证据。
6. `python scripts/validate_project.py --project <目录>` 检查结构。初始空项目可加 `--allow-empty`，其结果不能作为完成交付。
7. `python scripts/make_proposal.py --project <目录>` 生成 Markdown / HTML 方案，再用 `scripts/package_project.py --project <目录> --output <新ZIP>` 打包。只交付部分场景时，两条命令都传相同的 `--scene-id`。
8. 解包并启动 `启动平台.cmd` 或 `node tools/launch_platform.mjs` 验收。

机器人、机械臂、地轨、龙门、上下料桁架和外部轴必须生成或复用带 link/joint/axis 的 URDF/参数化轴关系资源；工作台、夹具、料框和环境才作为静态网格。机器人要明确品牌型号或按需求匹配；打磨头、切割头等末端工具从机械臂法兰安装面截取，设置 TCP 后截图确认，再进入规划和方案。

生成方案保留未验证、失败和估算状态。通过结论必须有项目内实际证据文件。打包检查需求确认与方案输入是否过期，并裁剪无关场景、设备、流程和分类；源码、所选流程的历史版本、方案及运行入口一起交付。环境、缓存和开发备份不进入交付包。

当前交付为带安装入口的源码平台，不是内含全部运行环境的零安装 EXE。STEP 转网格不能直接证明轴拓扑、零位、限位、TCP 或真实工艺质量正确；这些由 Skill 按输入资料实现、询证并验证。

## 本次验收

2026-12-08 在全新临时目录从母版生成平台，实际安装依赖并完成生产构建：

- Node 测试：233 通过、1 跳过。完整测试所需 RGV 和桁架网格从 Skill 资源库追加导入。
- Python 测试：40 通过。
- Skill 交付脚本测试：14 通过，覆盖母版篡改、路径越界、覆盖保护、证据缺失、依赖错误、方案过期、资源裁剪、历史保留与重新打包，以及工艺包脚手架、拓扑模板实例化、多 Agent 安装和资产回流。
- 流程库浏览器验收：分类、版本、下发默认值、跨场景下发、历史编辑和草稿保护均通过，无运行异常。
- 真实平台代码的样例交付：参数化桁架 + 等待工艺，启动成功，方案生成、裁剪打包及解包结构检查通过。样例仅验证平台交付链路，运动与干涉检查仍明确标为未运行。

流程库截图在本项目 `resources/backups/workflow-library-qa`。Skill 交付样例及解包内容在 `resources/backups/skill-delivery-qa`；它是验收样例，不是客户生产方案。

## 更新与测试

仅在确认更新母版时执行：

```text
python skills/robim-process-platform/scripts/snapshot_platform.py --source .
python -m unittest discover -s skills/robim-process-platform/tests -v
```

快照不覆盖客户项目。验收完整安装与打包链路时，在新目录生成项目，命名为 `Skill母版隔离验收`，完成安装后运行 `tests/smoke_mother.py --project <目录> --output <新输出目录/platform-demo.zip>`。该脚本只允许改写明确命名的验收副本。
