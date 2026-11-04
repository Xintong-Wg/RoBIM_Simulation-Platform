import { ScanLine } from 'lucide-react';
import { operationPlaybackStage, operationPointSteps, operationPoints } from './processSimulation.js';

const pointNames = { approach: '安全接近', pierce: '刺穿', cut: '切割', retract: '退刀', 'approach-pick': '接近抓取', pick: '抓取', lift: '抬升', transfer: '转运', place: '放置', retreat: '撤离', capture: '拍照定位' };

export function ProcessMonitor({ process, operations, onViewPointCloud }) {
  const items = operations.map(operation => {
    try {
      const trajectory = process.trajectories?.[operation.id];
      const points = operationPoints(operation, process);
      if (!points.length) throw new Error('没有工艺点位');
      const stage = operationPlaybackStage(operation, process, trajectory, process.station.elapsed?.[operation.id] || 0);
      const completed = process.station.completed?.includes(operation.id);
      const active = process.station.active?.includes(operation.id);
      const progress = completed ? 1 : active ? Math.min(1, (process.station.elapsed?.[operation.id] || 0) / stage.totalTicks) : 0;
      const point = points[stage.index];
      const stageLabel = operation.type === 'camera' && stage.index === points.length ? '拍照中' : operation.type === 'camera' && stage.index === points.length + 1 ? `点云计算中 · ${trajectory?.cameraResult?.pointCount ?? 0} 点` : stage.index >= points.length ? '返回 HOME' : `${pointNames[point.kind] || point.kind} · ${stage.index + 1}/${points.length}`;
      return { operation, completed, active, progress, label: completed ? '已完成' : active ? stageLabel : '等待启动', duration: operationPointSteps(operation, process, trajectory).reduce((sum, count) => sum + count, 0) * 0.5 };
    } catch {
      return { operation, completed: false, active: false, progress: 0, label: '点位配置待完善', duration: 0 };
    }
  });
  const total = items.reduce((sum, item) => sum + item.duration, 0);
  const done = items.reduce((sum, item) => sum + item.duration * item.progress, 0);
  return <div className="process-monitor">
    <div className="process-monitor-summary"><span>任务进度</span><strong>{total ? Math.round(done / total * 100) : 0}%</strong></div>
    <progress max="100" value={total ? done / total * 100 : 0} aria-label="任务进度" />
    {items.length ? items.map(item => <div className="process-monitor-item" key={item.operation.id}><div><strong>{item.operation.name}</strong><span>{item.label}</span></div><progress max="100" value={item.progress * 100} aria-label={`${item.operation.name}进度`} /><small>{Math.round(item.progress * 100)}%</small>{item.operation.type === 'camera' && process.trajectories?.[item.operation.id]?.cameraResult?.pose && <button className="process-point-cloud-button" onClick={() => onViewPointCloud(item.operation.id)}><ScanLine size={14} /> 查看 3D 点云 · {process.trajectories[item.operation.id].cameraResult.pointCount} 点</button>}</div>) : <p className="process-help">该任务尚无工序。</p>}
  </div>;
}
