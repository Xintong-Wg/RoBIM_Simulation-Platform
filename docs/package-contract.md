# RoBIM 资源与工艺包契约（v1）

本契约定义母板（Platform Master）、工艺包（Process Package）、设备资源（Device Asset）、场景资源（Scene Package）和项目交付包（Project Bundle）的分离与插拔规范。目标是：**母板迭代不破坏已生成或已交付的包；用户之间可以通过目录或 `.zip` 交换工艺包与资源包。**

## 1. 统一清单 `robim-package.json`

每个可交换单元根目录必须包含 `robim-package.json`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schemaVersion` | `1` | 清单结构版本，当前固定为 `1` |
| `kind` | `string` | `platform-master` / `process-package` / `device-asset` / `scene-package` / `project-bundle` |
| `id` | `string` | 全局唯一标识，匹配 `^[a-z0-9][a-z0-9._-]{1,79}$`（建议 `团队.名称`） |
| `name` | `string` | 中文显示名 |
| `version` | `string` | 语义化版本 `MAJOR.MINOR.PATCH`；包内算法或参数变更必须升版本 |
| `contractVersion` | `int` | 依赖的平台契约主版本，当前母板为 `1` |
| `requiredCapabilities` | `string[]` | 所需平台能力，如 `process-strategy-registry`、`full-pose-ik`、`dynamic-esm-plugins` |
| `entry` | `string` | 工艺包入口（默认 `path.mjs`），必须为纯 ESM |
| `runtimeType` | `string` | 工艺包工序类型标识（匹配 `^[a-z][a-z0-9_-]{0,31}$`，不可占用内置类型） |
| `defaults` / `poseConstraints` / `parameters` | `object` / `array` | 工艺包默认速度/区域、位姿约束与表单参数 schema |
| `asset` | `object` | 设备资源包中的 `assets.json` 条目（含 `urdf`、`files`、`unit`、`joints` 等） |
| `dependencies` | `array` | `[{ id, kind, version, sha256?, path? }]`，声明依赖的工艺包或设备包精确版本 |
| `files` | `array` | `[{ path, sha256 }]`，列出包内全部文件（不含清单自身），用于防篡改与完整性校验 |
| `createdAt` / `author` / `description` | `string` | 元数据 |

## 2. 兼容与复现规则

1. **母板能力集**：平台启动时声明 `PLATFORM_CONTRACT_VERSION = 1` 与能力集（`process-strategy-registry`、`full-pose-ik`、`workflow-library-v1`、`urdf-joints-v1`、`single-axis-motion`、`dynamic-esm-plugins`）。
2. **向后兼容**：`contractVersion <= 母板契约版本` 且所需能力全部存在时，包状态为 `compatible`；否则标记为 `incompatible` / `missing-capability`，平台拒绝加载该包但**不影响母板与其他包运行**。
3. **不可变安装**：包安装到 `resources/packages/<kind>/<id>/`。安装时逐文件校验 SHA256；同 ID 重复安装需显式 `overwrite`，母板升级不会修改已安装包。
4. **依赖锁定**：项目交付包（`project-bundle`）记录生成时母版版本及全部工艺包、设备包的 `id + version + sha256`。在新母板或他人机器上导入时，按锁定版本安装依赖即可复现，不依赖母板内置的默认版本。
5. **流程版本绑定**：流程库中的节点除 `runtimeType` 外，可记录 `packageId` 与 `packageVersion`；历史流程版本不可变，重新下发时使用当时绑定的工艺包版本。

## 3. 工艺包插拔接口（免编译）

工艺包目录结构：

```text
robim.grinding/
├── robim-package.json   # kind: process-package, runtimeType: grinding, entry: path.mjs
├── path.mjs             # 纯 ESM，禁止 import 裸模块或访问 DOM/网络
└── path.test.mjs        # 可选：纯几何与逆解测试
```

`path.mjs` 导出唯一入口：

```js
export function register({ registerProcessStrategy, THREE }) {
  registerProcessStrategy({
    type: 'grinding',
    label: '曲面打磨',
    defaults: { zone: '打磨区', pointSpeedMmS: 60, tcpToleranceDeg: 5, flangeTiltLimitDeg: 30 },
    poseConstraints: { workingAxis: '+Z', referenceFrame: 'surface-normal', lockRoll: true },
    parameters: [/* 表单字段 */],
    generate: (operation, workpiece) => { /* 返回路径点数组，position 单位为米 */ },
  });
}
```

- 平台通过 `GET /api/packages/process-package/<id>/module` 提供入口文件，前端 `pluginLoader.js` 使用原生 `import()` 动态加载并注入 `THREE`。
- 因此新增工艺包**无需修改 `src/`、无需重新构建母板**，安装后刷新页面即可在工艺配置和仿真中使用。
- `generate` 必须是纯函数；输出 `{ kind, position: [x,y,z], tcpQuaternion?, freeRoll? }[]`。

## 4. 设备、场景与项目包

- **设备资源包（`device-asset`）**：包含 `asset`（平台资产目录条目）与网格/URDF 文件；可动结构必须带 link/joint/axis 的 URDF 或参数化定义。通过 `contribute_asset.py` 导出，通过 `/api/packages/install` 安装。
- **场景资源包（`scene-package`）**：包含 `scene.json`（去除凭证）、引用的 `dependencies`（设备包 + 工艺包）及流程模板快照。
- **项目交付包（`project-bundle`）**：包含客户场景、锁定版本的依赖包、`delivery/requirements.json`、`delivery/verification.json` 和方案文档。解包后可在匹配契约版本的任意母板中复现。
