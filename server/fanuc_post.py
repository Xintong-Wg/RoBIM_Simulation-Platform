import math
import sys
from pathlib import Path

from fastapi import HTTPException


VENDOR_ROOT = Path(__file__).resolve().parent / 'vendor' / 'robodk_postprocessors'
sys.path.insert(0, str(VENDOR_ROOT))
try:
    from Fanuc_R30iA import RobotPost
    from robodk import Mat, Pose_2_Fanuc, xyzrpw_2_pose
finally:
    sys.path.pop(0)


def numeric_vector(values, length, label):
    if not isinstance(values, list) or len(values) != length or any(isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) for value in values):
        raise HTTPException(400, f'{label}数据不完整或含无效数值')
    return values


def world_pose(values):
    values = numeric_vector(values, 16, '仿真坐标矩阵')
    if any(abs(values[index] - expected) > 1e-6 for index, expected in ((3, 0), (7, 0), (11, 0), (15, 1))):
        raise HTTPException(400, '仿真坐标矩阵不是有效的刚体变换')
    axes = [values[index:index + 3] for index in (0, 4, 8)]
    for first in range(3):
        for second in range(3):
            if abs(sum(a * b for a, b in zip(axes[first], axes[second])) - (1 if first == second else 0)) > 1e-5:
                raise HTTPException(400, '机器人基座或路径含缩放，无法映射控制器坐标')
    determinant = sum(axes[0][index] * (axes[1][(index + 1) % 3] * axes[2][(index + 2) % 3] - axes[1][(index + 2) % 3] * axes[2][(index + 1) % 3]) for index in range(3))
    if abs(determinant - 1) > 1e-5:
        raise HTTPException(400, '机器人坐标矩阵包含镜像变换')
    rows = [[values[row + 4 * column] for column in range(4)] for row in range(4)]
    for row in range(3):
        rows[row][3] *= 1000
    return Mat(rows)


def controller_pose(values, label):
    return xyzrpw_2_pose(numeric_vector(values, 6, label))


class MappedFanucPost(RobotPost):
    def __init__(self, **kwargs):
        super().__init__('Fanuc_R30iA', 'Fanuc', 6, **kwargs)
        for attribute in ('PROG_FILES', 'PROG_NAMES', 'PROG_LIST', 'PROG_NAMES_MAIN', 'PROG_TARGETS', 'AXES_TRACK', 'AXES_TURNTABLE'):
            setattr(self, attribute, [])

    def MoveJ(self, pose, joints, conf_RLF=None):
        if pose is None:
            raise HTTPException(400, '缺少映射后的笛卡尔目标，不能生成关节目标替代坐标映射')
        self.page_size_control()
        target_id = self.add_target_cartesian(pose, joints, conf_RLF)
        self.addline('P[%i] %s %s ;' % (target_id, self.JOINT_SPEED, self.CNT_VALUE), 'J')
        self.LAST_POSE = pose
