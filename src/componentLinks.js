import { RAIL_ASSET_ID, railParameters } from '../parametricRail.js';
import { GANTRY_ASSET_ID } from '../parametricGantry.js';
import { HANDLING_GANTRY_ASSET_ID, handlingGantryLinks } from '../parametricHandlingGantry.js';

const rgvNames = { rail_link: '地轨', carriage_link: '小车', transfer_link: '伸缩机构' };

export function componentLinks(asset, parameters) {
  if (asset?.id === HANDLING_GANTRY_ASSET_ID) return handlingGantryLinks();
  if (asset?.id === GANTRY_ASSET_ID) return [{ name: 'gantry_base', label: '龙门地轨' }, { name: 'gantry_carriage', label: '行走横梁' }, { name: 'gantry_slider', label: '横向滑台' }];
  if (asset?.id === RAIL_ASSET_ID) {
    const { baseCount } = railParameters(parameters);
    return [{ name: 'rail', label: '地轨本体' }, ...Array.from({ length: baseCount }, (_, index) => ({ name: `base_${index + 1}`, label: `底座 ${index + 1}` }))];
  }
  const names = asset?.links?.length ? asset.links : [asset?.urdf ? 'base_link' : 'body'];
  return names.map(name => ({ name, label: asset?.id === 'rgv-2-axis' ? rgvNames[name] || name : name }));
}
