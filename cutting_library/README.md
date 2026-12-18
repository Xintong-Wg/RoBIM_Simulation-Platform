# Cutting Library / 平台调用包

封装原 `bevel_cutting` 的 DXF 标注解析、成品坡口实体和工艺刀路。平台只适配单位、工件位姿、机器人逆解及空程 RRT；不再使用固定坡口角度。原独立查看器仍可直接运行。

## 1.0.2 起收弧及安全点修正（2026-11-27）

- 反坡钝阳角下沉路径按真实侧面与坡口面的交线取点，超过 60mm 延伸限制的低点直接舍弃，起弧改到最深的有效过渡点；不得横向挪点后跳回交线。`dunjiao/30*1520*1842/1/A` 第一刀恢复原第一个起弧过渡点位置。
- 收弧沿同一规则生成的出口交线反向下沉，保留短倒角交点深度及有效范围限制。
- 安全近点2与起弧点、安全出点1与收弧点之间分别保留 200mm TCP 轴向直线段。进刀沿 TCP +Z，退刀沿 TCP −Z，姿态保持一致；外层安全高度转移另行保留。工件旋转后轴向随 TCP 一起旋转。
- 工艺轨迹版本升级为 25，旧机器人轨迹需重新规划。

## 1.0.1 工艺修正（2026-11-27）

- 反坡钝阳角统一按轮廓材料侧内角 α 选择起弧：90°＜α＜130°切线起弧，130°≤α＜180°下沉起弧；火焰和等离子一致。130°归入下沉，不再由坡口宽度或侧边间距改变分界。
- 该区间的切线起弧若按正常切高超过轴向15mm，则降低起弧高度，并在移动调姿时恢复正常切高。过低姿态和实际干涉仍需校验。
- 短直倒角被坡口跨过时，下沉起弧以有限倒角与坡口面的交点为低点；反坡深度为倒角端点的内侧投影距离/tan(坡口角)，最多到坡口高度，避免将倒角无限外推到板底。侧面收弧使用相同交点。
- 已导入或保存的刀路需要重新导入原DXF才能重算策略及交点。

## 构建与安装

在平台根目录运行：

```powershell
npm install
npm run build:cutting
npm run pack:cutting
.venv\Scripts\python.exe -m pip install -r server/requirements.txt
.venv\Scripts\python.exe -m pip wheel ./cutting_library --no-deps --wheel-dir ./cutting_library/dist
```

构建产物位于 `cutting_library/dist/`：

- `robim-cutting-library-1.0.2.tgz`：浏览器 / Node ESM 包 `@robim/cutting-library`，包含原工艺姿态规划和实体算法。
- `robim_cutting_library-1.0.2-py3-none-any.whl`：后端 Python 包 `robim_cutting`，包含 DXF 解析及坡口几何算法。

交付其他平台时分别执行 `npm install <tgz路径>` 和 `python -m pip install <whl路径>`。JS 包需要宿主提供 `three` 和 `dxf-parser`；Python 包安装时自动安装 `ezdxf`。本平台使用本地 npm 依赖及 Python 源码回退，无需把算法复制到平台。`npm run dev/build/test/server` 会先重建 JS 算法模块。

## 接口

```python
from robim_cutting import read_drawing_bytes
drawing = read_drawing_bytes(data, 'drawing.dxf', default_thickness=10, process='火焰')
```

```js
import { workpiecesFromDrawing, cuttingPoints, workpieceSolid, cuttingSegmentMode } from '@robim/cutting-library';
const parts = workpiecesFromDrawing(drawing, 'drawing.dxf');
const points = cuttingPoints({ safeHeightMm: 100, cutHeightMm: 10 }, parts[0]);
const bevelOnly = cuttingPoints({ includeContourDemo: false }, parts[0]); // 仅图纸坡口刀路及安全进出点
const { plate, bevel } = workpieceSolid(parts[0]); // 三角网格，米
```

平台上传接口：`POST /api/cutting/import-dxf`，multipart 字段 `file`、`thicknessMm`（无标题板厚时使用）和 `process`（火焰 / 等离子）。支持一张带独立图框的图纸返回多个零件；有标题时优先采用标题板厚。校验失败返回具体解析错误，缺少依赖返回 503。

`meta.thickness_source` 为 `drawing` 时，板厚取自图框标题，无需用户填写；为 `input` 时使用传入板厚。平台先预览解析结果，修改板厚需重新解析并更新预览，确认后才导入任务。`includeContourDemo` 默认开启，关闭后不补齐未标注轮廓边；没有坡口的图纸返回空路径，零件建模不受此开关影响。

原图数据 `cuttingSource` 保持毫米、上表面 Z=0、底面 Z=−板厚；`cuttingOriginMm` 记录 XY 居中偏移。适配后局部底面 Z=0、上表面 Z=板厚，位置单位米，四元数 XYZW。工件 ABC 按 ZYX 组合；搬运预测只改变工件世界位姿，算法源数据不重复平移。

`workpieceSolid` 直接调用原 `buildBevelSolid`，保留正反坡、局部标注、钝边、圆弧和内孔。`cuttingPoints` 调用原 `ProcessPlanning.prepare`，保留完整姿态、起收弧、引入、切断、转角和角速度约束。未标注区间由包补齐直壁切割，内孔优先。旧项目只有轮廓时也按直壁解释；旧固定角度字段不再影响刀路。要恢复旧图纸的标注，需重新导入 DXF。

`cuttingSegmentMode(previous, point)` 定义平台规划边界：HOME/上一刀安全出点到下一刀安全进点可调用 RRT；进刀、引入、切割、熄弧及退刀沿库路径连续逆解，禁止抬升绕行或偏移端点。平台工艺段按 2 mm 位移、2° 姿态采样并校验碰撞、姿态与路径偏差。安全进出点也使用 2 mm 逆解精度。单点跳过会破坏起收弧顺序，旧逐点跳过设置须清除后规划。

库给出的 `cut.error/planning_error` 会阻止规划并显示诊断。库中的异常射线刀路仍携带 `abnormal/diagnostic`，沿用原库的显示复核语义。自带图纸样例 `121-000-C12` 有原生带火原地调姿错误，会被拒绝规划。

原库 `validate_process.py`（真实 DXF：11 件零件、17 条标注）、`validate_solid.js`、`validate_diagnostics.js` 和 `validate_import_coordinates.py` 校验通过。原库 `validate_motion.js` 在 `102-FR05B-P1` 的“过程点 X 沿轮廓切向”断言失败：当前原算法优先保证坡向 Y 轴，产生了与切向反向的 X 轴。本次封装保持原姿态算法及其四元数输出，该历史校验问题尚未修改。平台与包的回归测试不能视为原库全部运动规则校验通过。

工艺路径不经过 RRT 改写。RRT、逆解与碰撞检查仍由仿真平台提供；采样验证和原平台包围盒碰撞的局限仍存在。
