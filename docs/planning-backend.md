# 仿真规划后端调研

## 当前实现

`src/scene.js` 在浏览器的 Three.js 场景中求 TCP 逆解、筛选候选姿态、检查网格碰撞并规划过渡段；`src/workflowPlanning.js` 处理工序依赖，`src/App.jsx` 汇总报告和轨迹。FastAPI 目前只管理资源、项目、流程模板与 URDF 导出。当前轨迹格式包含关节轴、每个工艺点的轴值、段内关节样本、TCP 位姿和返回 HOME 轨迹。

## 可复用方案

| 方案 | 可复用部分 | 当前项目的限制 |
| --- | --- | --- |
| MoveIt 2 + OMPL | URDF/SRDF 运动学、规划场景碰撞检查、RRTConnect、轨迹约束和规划请求接口 | 需要 Linux/ROS 2 部署；必须为每个独立机器人系统配置 planning group，并映射附加轴、TCP 和工件 |
| TRAC-IK | 多起点逆解、关节限位处理、距离选解 | 需要 ROS/C++ 依赖；只负责逆解，不检查网格碰撞或整段路径 |
| Robotics Toolbox Python | Windows/Python 3.13 可安装的运动学与数值逆解 | 需要自己实现与当前场景等价的碰撞环境、工件附着和路径规划；Windows 上没有其可直接使用的完整碰撞后端 |
| IKPy + SciPy | Python 数值逆解 | 同样缺完整碰撞与路径规划，且现有多机器人、附加轴和工具挂载需大量适配 |

推荐采用 MoveIt 2 作为独立 Linux 规划服务，FastAPI 负责提交任务、查询状态和转发结果。直接把浏览器规划函数搬入 FastAPI 无法复用 Three.js 场景内的关节节点、网格和 TCP 坐标系，也不能保证碰撞结果一致。

## 迁移接口与验收

1. FastAPI 接收当前未保存项目快照和规划请求，不依赖磁盘上的旧场景；为任务生成 ID，提供状态、进度、结果和取消接口。
2. 后端由项目快照生成 URDF 规划场景，并加入当前工件、障碍物、工具 TCP、已移除部件和场景中的位置及关节偏移。独立机器人系统与共用外部轴分别映射到规划组。
3. 逐点搜索满足位置、姿态、轴限位和碰撞约束的多个逆解；按关节连续性、限位余量、路径长度和间隙评分，再用 OMPL 检查段内运动及返回 HOME。
4. 输出与现有前端回放兼容的轨迹结构，并带规划器版本、场景快照哈希及逐点失败原因。前端只负责展示、回放和报告。

规划请求还需传递搬运、切割和回 HOME 组件参数中的法兰/TCP 世界 −Z 目标夹角及允许偏差。路径约束只限制极角，方位角自由；必须覆盖工艺点、过渡和返回 HOME 的整段轨迹，不能只验证末端目标位姿。
5. 用现有保存场景回归：相同输入结果稳定、目标点误差符合 2/30 mm 阈值、无碰撞段、附加轴与多机器人互锁正确、失败不覆盖旧轨迹。

部署环境确认前，当前版本仍使用浏览器规划器；加载动画只改善反馈，不代表规划已迁至后端。

参考：[MoveIt 2 运动规划](https://moveit.picknik.ai/main/doc/concepts/motion_planning.html)、[MoveIt 2 逆解配置](https://moveit.picknik.ai/main/doc/examples/kinematics_configuration/kinematics_configuration_tutorial.html)、[TRAC-IK](https://github.com/HIRO-group/trac_ik)。
