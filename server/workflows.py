import copy
import importlib.util
import re
from pathlib import Path

from fastapi import HTTPException


BUILTIN_SKILLS = [
    {'type': 'handling', 'label': '搬运', 'description': '抓取、转运与放置', 'parameters': [
        {'key': 'handlingType', 'label': '搬运类型', 'type': 'select', 'options': [{'value': 'loading', 'label': '上料'}, {'value': 'unloading', 'label': '下料'}], 'default': 'loading'},
        {'key': 'destinationMode', 'label': '搬运终点', 'type': 'select', 'options': [{'value': 'auto', 'label': '自动轮询标记点'}, {'value': 'specified', 'label': '指定标记点'}], 'default': 'auto'},
        {'key': 'safeHeightMm', 'label': '安全高度', 'unit': 'mm', 'default': 100, 'min': 1},
        {'key': 'pointSpeedMmS', 'label': '工艺速度', 'unit': 'mm/s', 'default': 200, 'min': .1},
        {'key': 'travelSpeedMmS', 'label': '过渡速度', 'unit': 'mm/s', 'default': 400, 'min': .1},
        {'key': 'flangeReferenceAngleDeg', 'label': '法兰 +Z 与世界 −Z 的目标夹角', 'unit': '°', 'default': 0, 'min': 0, 'max': 180},
        {'key': 'flangeTiltLimitDeg', 'label': '法兰目标夹角允许偏差', 'unit': '°', 'default': 20, 'min': 0, 'max': 360},
        {'key': 'tcpReferenceAngleDeg', 'label': 'TCP +Z 与世界 −Z 的目标夹角', 'unit': '°', 'default': 0, 'min': 0, 'max': 180},
        {'key': 'tcpTiltLimitDeg', 'label': 'TCP 目标夹角允许偏差', 'unit': '°', 'default': 10, 'min': 0, 'max': 360},
        {'key': 'useExternalAxes', 'label': '启用外部轴', 'unit': '', 'default': False}]},
    {'type': 'cutting', 'label': '切割', 'description': '按图纸坡口工艺刀路切割', 'parameters': [
        {'key': 'includeContourDemo', 'label': '走轮廓边演示路径', 'type': 'checkbox', 'default': True},
        {'key': 'safeHeightMm', 'label': '安全高度', 'unit': 'mm', 'default': 100, 'min': 1},
        {'key': 'pointSpeedMmS', 'label': '切割速度', 'unit': 'mm/s', 'default': 30, 'min': .1},
        {'key': 'travelSpeedMmS', 'label': '过渡速度', 'unit': 'mm/s', 'default': 150, 'min': .1},
        {'key': 'cutHeightMm', 'label': '切割高度', 'unit': 'mm', 'default': 10, 'min': .1, 'max': 100},
        {'key': 'transitionLengthMm', 'label': '转角过渡距离', 'unit': 'mm', 'default': 20, 'min': .1},
        {'key': 'maxAngularSpeedDegS', 'label': '工艺调姿速度上限', 'unit': '°/s', 'default': 20, 'min': .1},
        {'key': 'tcpToleranceDeg', 'label': 'TCP 工艺目标姿态允许误差', 'unit': '°', 'default': 20, 'min': 1, 'max': 90},
        {'key': 'flangeReferenceAngleDeg', 'label': '法兰 +Z 与世界 −Z 的目标夹角', 'unit': '°', 'default': 0, 'min': 0, 'max': 180},
        {'key': 'flangeTiltLimitDeg', 'label': '法兰目标夹角允许偏差', 'unit': '°', 'default': 70, 'min': 0, 'max': 360},
        {'key': 'tcpReferenceAngleDeg', 'label': 'TCP +Z 与世界 −Z 的目标夹角', 'unit': '°', 'default': 0, 'min': 0, 'max': 180},
        {'key': 'tcpTiltLimitDeg', 'label': 'TCP 目标夹角允许偏差', 'unit': '°', 'default': 20, 'min': 0, 'max': 360},
        {'key': 'useExternalAxes', 'label': '启用外部轴', 'unit': '', 'default': False}]},
    {'type': 'camera', 'label': '虚拟相机', 'description': '拍照与点云采集', 'parameters': [
        {'key': 'pointSpeedMmS', 'label': '移动速度', 'unit': 'mm/s', 'default': 200, 'min': .1},
        {'key': 'photoMs', 'label': '拍照时间', 'unit': 'ms', 'default': 500, 'min': 1},
        {'key': 'computeMs', 'label': '计算等待', 'unit': 'ms', 'default': 1000, 'min': 1},
        {'key': 'tcpToleranceDeg', 'label': '成像方向允许误差', 'unit': '°', 'default': 45, 'min': 0, 'max': 180},
        {'key': 'flangeReferenceAngleDeg', 'label': '法兰 +Z 与世界 −Z 的目标夹角', 'unit': '°', 'default': 0, 'min': 0, 'max': 180},
        {'key': 'flangeTiltLimitDeg', 'label': '法兰目标夹角允许偏差', 'unit': '°', 'default': 360, 'min': 0, 'max': 360},
        {'key': 'tcpReferenceAngleDeg', 'label': 'TCP +Z 与世界 −Z 的目标夹角', 'unit': '°', 'default': 0, 'min': 0, 'max': 180},
        {'key': 'tcpTiltLimitDeg', 'label': 'TCP 目标夹角允许偏差', 'unit': '°', 'default': 45, 'min': 0, 'max': 360}]},
    {'type': 'fixture_flip', 'label': '夹持翻转', 'description': '驱动已绑定的翻面夹具关节', 'parameters': [
        {'key': 'flipAngleDeg', 'label': '目标翻转角', 'unit': '°', 'default': 180, 'min': -360, 'max': 360},
        {'key': 'flipSeconds', 'label': '翻转时长', 'unit': 's', 'default': 5, 'min': .1}]},
    {'type': 'waiting', 'label': '等待点', 'description': 'TCP 抬升至等待位置并可偏移外部轴', 'parameters': [
        {'key': 'useExternalAxes', 'label': '启用外部轴', 'unit': '', 'default': True},
        {'key': 'tcpOffsetMm', 'label': 'TCP 偏移 XYZ', 'unit': 'mm', 'default': [0, 0, 800]},
        {'key': 'externalAxisOffsets', 'label': '外部轴偏移', 'unit': '', 'default': {}}]},
    {'type': 'home', 'label': '回 HOME', 'description': '机器人沿避障轨迹返回场景 HOME 轴值', 'parameters': [
        {'key': 'useExternalAxes', 'label': '外部轴一起回 HOME', 'unit': '', 'default': False},
        {'key': 'travelSpeedMmS', 'label': '回位速度', 'unit': 'mm/s', 'default': 400, 'min': .1},
        {'key': 'flangeReferenceAngleDeg', 'label': '法兰 +Z 与世界 −Z 的目标夹角', 'unit': '°', 'default': 0, 'min': 0, 'max': 180},
        {'key': 'flangeTiltLimitDeg', 'label': '法兰目标夹角允许偏差', 'unit': '°', 'default': 20, 'min': 0, 'max': 360},
        {'key': 'tcpReferenceAngleDeg', 'label': 'TCP +Z 与世界 −Z 的目标夹角', 'unit': '°', 'default': 0, 'min': 0, 'max': 180},
        {'key': 'tcpTiltLimitDeg', 'label': 'TCP 目标夹角允许偏差', 'unit': '°', 'default': 10, 'min': 0, 'max': 360}]},
]


RUNTIME_TYPE_PATTERN = re.compile(r'^[a-z][a-z0-9_-]{0,31}$')


def skills(plugin_root=None, extra=None):
    result = copy.deepcopy(BUILTIN_SKILLS)
    known_types = {item['type'] for item in result}
    for definition in extra or []:
        if definition.get('type') and definition['type'] not in known_types:
            result.append(copy.deepcopy(definition))
            known_types.add(definition['type'])
    if plugin_root:
        for path in Path(plugin_root).glob('*.py'):
            spec = importlib.util.spec_from_file_location(f'workflow_skill_{path.stem}', path)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            definition = getattr(module, 'SKILL', None)
            if not definition:
                continue
            skill_type = definition.get('type')
            runtime_type = definition.get('runtimeType') or skill_type
            if skill_type and skill_type not in known_types and runtime_type != 'decision' and RUNTIME_TYPE_PATTERN.match(str(runtime_type)):
                normalized = {**definition, 'runtimeType': runtime_type}
                result.append(normalized)
                known_types.add(skill_type)
    return result


def validate_workflow(workflow, available_skills):
    if not isinstance(workflow, dict) or not isinstance(workflow.get('nodes'), list) or not isinstance(workflow.get('edges'), list):
        raise ValueError('流程需要 nodes 和 edges 数组')
    if len(workflow['nodes']) > 100 or len(workflow['edges']) > 200:
        raise ValueError('流程节点或连线过多')
    by_id = {}
    types = {item['type'] for item in available_skills} | {'decision'}
    for node in workflow['nodes']:
        if not isinstance(node, dict) or not node.get('id') or node['id'] in by_id:
            raise ValueError('流程节点 ID 重复或缺失')
        skill_type = (node.get('data') or {}).get('type')
        if skill_type not in types:
            raise ValueError(f'未知工艺组件：{skill_type}')
        by_id[node['id']] = node
        if skill_type == 'decision' and not any(item.get('id') == node['data'].get('sourceId') and (item.get('data') or {}).get('type') == 'camera' for item in workflow['nodes']):
            raise ValueError('条件节点必须引用相机节点')
    incoming = {key: [] for key in by_id}
    outgoing = {key: [] for key in by_id}
    for edge in workflow['edges']:
        source, target = edge.get('source'), edge.get('target')
        if source not in by_id or target not in by_id or source == target:
            raise ValueError('流程连线指向无效节点')
        incoming[target].append(source)
        outgoing[source].append(target)
        if by_id[source]['data']['type'] == 'decision' and edge.get('branch') not in ('yes', 'no'):
            raise ValueError('条件节点的连线必须标记“是”或“否”')
    pending = {key: len(value) for key, value in incoming.items()}
    ready = [key for key, count in pending.items() if count == 0]
    visited = []
    while ready:
        key = ready.pop(0)
        visited.append(key)
        for target in outgoing[key]:
            pending[target] -= 1
            if pending[target] == 0:
                ready.append(target)
    if len(visited) != len(by_id):
        raise ValueError('流程不能形成循环')
    if by_id and len(visited) != len(by_id):
        raise ValueError('流程存在不可达节点')
    return {'valid': True, 'nodeCount': len(by_id), 'order': visited}


def template_path(root, template_id):
    if not template_id or any(character not in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-' for character in template_id):
        raise HTTPException(404, '流程模板不存在')
    return Path(root) / f'{template_id}.json'
