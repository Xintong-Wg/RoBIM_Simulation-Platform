import { Pause, Play, Square } from 'lucide-react';
import { ProcessButton } from './ProcessUi.jsx';
import { playbackTimeLabel } from './processPlayback.js';

export function ProcessPlaybackBar({ timeline, time, state, speed, disabled, onToggle, onSeek, onStop, onSpeed }) {
  const ready = Boolean(timeline && !timeline.blocked && timeline.duration > 0);
  const duration = timeline?.duration || 0;
  const timeLabel = `${playbackTimeLabel(time)} / ${playbackTimeLabel(duration)}`;
  return <div className="process-playback-bar" role="group" aria-label="工艺仿真播放控制">
    <div className="process-playback-actions">
      <ProcessButton variant="primary" disabled={disabled || !ready} onClick={onToggle} aria-label={state === 'running' ? '暂停仿真' : '播放仿真'}>{state === 'running' ? <Pause size={16} /> : <Play size={16} />}{state === 'running' ? '暂停' : state === 'paused' ? '继续' : state === 'complete' ? '重播' : '播放'}</ProcessButton>
      <ProcessButton disabled={disabled || !ready || state === 'idle'} onClick={onStop} title="取消播放并回到起点，保留规划轨迹"><Square size={14} />取消播放</ProcessButton>
    </div>
    <div className="process-playback-timeline">
      <div className="process-playback-progress">
        <input type="range" min="0" max={duration || 1} step="0.05" style={{ '--playback-progress': `${duration ? time / duration * 100 : 0}%` }} value={Math.min(time, duration)} disabled={disabled || !ready} onChange={event => onSeek(Number(event.target.value))} aria-label="仿真播放进度" aria-valuetext={timeLabel} />
        <output className="process-playback-time">{timeLabel}</output>
      </div>
      {!ready && <span className="process-playback-hint">{timeline?.blocked ? timeline.reason || '工序调度受阻，请检查依赖及资源配置' : '规划成功后可播放'}</span>}
    </div>
    <label>速度<select aria-label="仿真速度" disabled={disabled} value={speed} onChange={event => onSpeed(Number(event.target.value))}>{[0.25, 0.5, 1, 2, 4, 6, 8, 10].map(value => <option key={value} value={value}>{value}×</option>)}</select></label>
  </div>;
}
