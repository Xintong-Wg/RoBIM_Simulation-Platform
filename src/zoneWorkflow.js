import { markerZones, nextDestination } from '../markerZone.js';
import { availableTcpTools, defaultCuttingPoseLimits, defaultHandlingFlangeTiltDeg, processSettings } from './processSimulation.js';
import { preferredTcpTool, sceneRobotSystems } from './robotSystems.js';

export function createZoneWorkflow(scene, process, workpiece, taskId, assets, centerFor) {
  if (!['loading', 'placement', 'unloading'].every(type => markerZones(scene, type).length)) return [];
  const robots = sceneRobotSystems(scene.instances, assets);
  const operations = [];
  const add = (type, name, pickup, place, destination) => {
    const matching = robots.map(system => ({ system, tool: preferredTcpTool(availableTcpTools(scene.instances, system.instanceId, system), { type }) })).find(item => item.tool?.kind === type);
    const chosen = matching?.system || (robots.length === 1 ? robots[0] : null);
    const operation = {
      id: crypto.randomUUID().slice(0, 8), taskId, workpieceId: workpiece.id, type, name,
      robotId: chosen?.instanceId || '', robotSystemId: chosen?.id || '', tcpToolId: matching?.tool?.id || '',
      zone: '', dependsOn: operations.at(-1)?.id || '', safeHeightMm: 100, bevelAngleDeg: 45,
      ...(type === 'cutting' ? defaultCuttingPoseLimits : { flangeTiltLimitDeg: defaultHandlingFlangeTiltDeg }),
      pointSpeedMmS: type === 'cutting' ? 30 : 200, travelSpeedMmS: type === 'cutting' ? 150 : 400,
      ...processSettings(process, type), pointSpeeds: {},
      ...(pickup && place ? { pickup: [...pickup], place: [...place] } : {}),
      ...(destination ? { destinationType: destination.type, destinationZoneId: destination.zoneId } : {}),
    };
    operations.push(operation);
    return operation;
  };
  const placement = nextDestination(scene, process, workpiece, 'placement', centerFor);
  add('handling', '上料搬运', workpiece.position, placement.position, { type: 'placement', zoneId: placement.zoneId });
  add('cutting', '切割');
  const unloading = nextDestination(scene, { ...process, operations: [...process.operations, ...operations] }, workpiece, 'unloading', centerFor);
  add('handling', '下料搬运', placement.position, unloading.position, { type: 'unloading', zoneId: unloading.zoneId });
  return operations;
}
