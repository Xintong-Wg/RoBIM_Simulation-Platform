# 工艺流程库与版本下发

工艺配置左侧提供“组件库 / 流程库”切换。新增流程、从仿真载入、名称与说明、分类、循环执行、保存版本、另存流程及下发统一在流程库操作；画布顶部仅显示当前分类、流程名和版本。

## 分类与版本

- 文件夹支持任意层级，可按产品线、构型、工艺类型分类。文件夹菜单支持重命名、移动、新建子文件夹和删除空文件夹。流程及文件夹也可拖入其他文件夹或根目录。
- 每个流程展开后显示已保存版本。保存新增版本，不覆盖历史快照；从历史版本编辑时，新增版本记录 `basedOnVersion`。
- 原来的 `resources/workflows/<id>.json` 继续作为最新版本入口。旧数据首次读取时将已有版本归档到 `versions/<id>/<version>.json`，不会虚构已经被覆盖的旧版本。
- 分类关系存储在 `resources/workflows/library.json`。移动分类不改历史版本；重命名流程通过保存新版本完成。
- 编辑器在当前浏览器会话内保存草稿，切换工作区后可以恢复。切换到其他流程时，提示保存、放弃或取消。草稿不等于已保存版本。

## 下发

先选流程版本，点击左侧“下发”。有未保存修改时，先保存新版本。弹窗选择仿真场景、任务和工件：

1. 默认当前场景、工艺仿真当前选中的任务，以及该任务全部工件。选中零件时使用其所属任务；没有选中项时默认第一项任务。
2. 切换场景后重新选择该场景的任务和工件；没有工件或清空选择时不能提交。
3. 使用服务端历史快照下发，替换所选工件的流程，保留其他工件流程；目标场景轨迹清空，需要重新规划。
4. 当前场景使用实时编辑快照，其他场景使用打开弹窗时获取的最新保存快照。下发结果保存到目标场景；场景时间戳冲突时拒绝覆盖，需重新打开弹窗。
5. 目标场景正在仿真、机器人绑定或 TCP 绑定失效时拒绝下发。跨场景有不同设备 ID 时，先另存流程并重新绑定。
6. 场景 `process.workflowDeployments` 保存最近 100 次下发记录；每个工件的流程副本与工序保留流程 ID 和版本。删除流程库内容不会撤销已下发副本。

## API 与后续 Skill 索引

| API | 用途 |
| --- | --- |
| `GET /api/workflow-library` | 文件夹、流程最新内容、历史版本摘要 |
| `GET /api/workflow-library/index` | 加上 `folderPath`、`indexPath`、`componentTypes`，供后续 Skill 按产品线和构型检索 |
| `POST /api/workflow-folders` | 新建文件夹：`name`、`parentId` |
| `PATCH /api/workflow-folders/{id}` | 重命名、移动文件夹 |
| `DELETE /api/workflow-folders/{id}` | 删除空文件夹 |
| `PATCH /api/workflows/{id}/location` | 移动流程分类：`folderId` |
| `GET /api/workflows/{id}/versions` | 完整版本列表 |
| `GET /api/workflows/{id}/versions/{version}` | 读取固定历史快照 |
| `POST /api/workflows` | 新建流程，支持 `folderId` |
| `PUT /api/workflows/{id}` | 追加版本，支持 `expectedVersion` 与 `basedOnVersion` |

`GET /api/workflows` 仍只返回各流程最新内容。历史快照通过具体版本 API 获取。API 存储锁适用于当前单进程服务；后续多 worker 部署需要共享事务存储。

## 验证

```powershell
.venv/Scripts/python.exe -m unittest server.test_workflow_library server.test_app
node --test src/workflowLibrary.test.js src/workflowMapping.test.js
npm run build
node scripts/check-workflow-library.mjs
```

浏览器验收脚本在临时资源库启动独立后端，通过实际界面验证分类、版本、默认目标、跨场景下发、草稿恢复及从仿真载入，不修改用户项目。截图和结果默认输出到 `resources/backups/workflow-library-qa/`；可用 `WORKFLOW_QA_OUTPUT` 指定其他目录。
