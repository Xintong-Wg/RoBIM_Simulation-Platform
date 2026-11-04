export function sceneRobotSystems(instances, assets) {
  const byAsset = new Map(assets.map(asset => [asset.id, asset]));
  return instances.flatMap(instance => {
    const asset = byAsset.get(instance.assetId);
    const systems = asset?.urdfSystems?.systems || [];
    if (systems.length) return systems.map(system => ({ ...system, instanceId: instance.id, label: `${instance.name} / ${system.name}` }));
    const joints = asset?.joints?.filter(joint => joint.type === 'revolute' || joint.type === 'continuous') || [];
    if (joints.length < 4) return [];
    return [{ id: 'default', name: instance.name, instanceId: instance.id, label: instance.name, jointNames: joints.map(joint => joint.name), externalJointNames: [], linkNames: asset.links || [], tipLink: asset.metadata?.snapPoints?.find(point => point.id === 'flange')?.link || 'flange' }];
  });
}

export function robotSystemForOperation(operation, instances, assets) {
  const systems = sceneRobotSystems(instances, assets).filter(system => system.instanceId === operation.robotId);
  return systems.find(system => system.id === operation.robotSystemId) || (!operation.robotSystemId && systems.length === 1 ? systems[0] : null);
}

export function fixedCameraTcpTools(instances, assets) {
  const systems = sceneRobotSystems(instances, assets);
  const byId = new Map(instances.map(instance => [instance.id, instance]));
  return instances.flatMap(instance => (instance.tcpTools || []).filter(tool => {
    if (tool.kind !== 'camera') return false;
    let current = instance;
    let childOnPath = null;
    const seen = new Set();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (systems.some(system => system.instanceId === current.id && system.linkNames?.includes(childOnPath?.parentLink || tool.link))) return false;
      childOnPath = current;
      current = byId.get(current.parentId);
    }
    return true;
  }).map(tool => ({ ...tool, instanceId: instance.id, instanceName: instance.name })));
}

export function operationAllowsAxis(operation, system, instanceId, jointName, instances) {
  if (instanceId === operation.robotId) return system.jointNames.includes(jointName) || Boolean(operation.useExternalAxes && system.externalJointNames?.includes(jointName));
  if (!operation.useExternalAxes) return false;
  const byId = new Map(instances.map(instance => [instance.id, instance]));
  let current = byId.get(operation.robotId);
  const visited = new Set();
  while (current?.parentId && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.parentId === instanceId) return true;
    current = byId.get(current.parentId);
  }
  return false;
}

export function preferredTcpTool(tools, operation) {
  if (operation.tcpToolId) return tools.find(tool => tool.id === operation.tcpToolId) || null;
  return tools.find(tool => tool.kind === operation.type && tool.active)
    || tools.find(tool => tool.kind === operation.type)
    || tools.find(tool => tool.active)
    || tools[0]
    || null;
}

export function defaultToolLink(system, type) {
  const links = system?.toolLinks || [];
  const pattern = type === 'handling' ? /吸附|抓|磁|搬/ : /切|割/;
  return links.find(link => pattern.test(link) && /tcp/i.test(link))
    || links.find(link => pattern.test(link))
    || (type === 'cutting' ? links.find(link => /tool0|flange/i.test(link)) : null)
    || links.find(link => /tcp/i.test(link))
    || links.find(link => /tool0|flange/i.test(link))
    || system?.tipLink;
}

export function robotFlangeLink(system) {
  const links = system?.linkNames || [];
  return links.find(link => /(?:^|[_-])flange$/i.test(link))
    || links.find(link => /(?:^|[_-])tool0$/i.test(link))
    || links.find(link => /(?:^|[_-])link[_-]?6$/i.test(link))
    || system?.tipLink;
}
