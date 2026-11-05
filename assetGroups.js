import { MARKER_ASSET_ID } from './markerZone.js';

export const assetGroups = [
  { id: 'arms', label: '机械臂' },
  { id: 'scene', label: '场景' },
  { id: 'tools', label: '系统工具' },
];

export function defaultAssetGroup(asset) {
  if (asset.id === MARKER_ASSET_ID) return 'tools';
  if (asset.urdfSystems?.systems?.length > 1) return 'scene';
  if (asset.joints?.filter(joint => joint.type === 'revolute' || joint.type === 'continuous').length >= 4) return 'arms';
  return 'scene';
}
