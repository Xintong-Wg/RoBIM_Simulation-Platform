import path from 'node:path';
import fs from 'node:fs';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import * as THREE from 'three';
import { RAIL_ASSET_ID, railUrdf } from '../parametricRail.js';
import { GANTRY_ASSET_ID, gantryUrdf } from '../parametricGantry.js';
import { HANDLING_GANTRY_ASSET_ID, handlingGantryUrdf } from '../parametricHandlingGantry.js';
import { MARKER_ASSET_ID, markerHeight, markerKind, markerSize } from '../markerZone.js';

const parser = new DOMParser({ onError: (level, message) => { if (level !== 'warning') throw new Error(message); } });
const serializer = new XMLSerializer();

export const normalizeUrdfSource = source => source.replace(/^\uFEFF/, '');
const parseUrdf = source => parser.parseFromString(normalizeUrdfSource(source), 'text/xml');

export function safeName(value) {
  return String(value || '').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '') || 'file';
}

export function readJoints(source) {
  const robot = parseUrdf(source).documentElement;
  if (robot.tagName !== 'robot') throw new Error('文件不是有效的 URDF robot');
  return Array.from(robot.getElementsByTagName('joint')).flatMap(joint => {
    const type = joint.getAttribute('type');
    if (!['prismatic', 'revolute', 'continuous'].includes(type) || joint.getElementsByTagName('mimic').length) return [];
    const limit = joint.getElementsByTagName('limit')[0];
    const lowerText = type === 'continuous' ? null : limit?.getAttribute('lower');
    const upperText = type === 'continuous' ? null : limit?.getAttribute('upper');
    const lower = lowerText === null || lowerText === undefined ? null : Number(lowerText);
    const upper = upperText === null || upperText === undefined ? null : Number(upperText);
    return [{ name: joint.getAttribute('name'), type, lower: Number.isFinite(lower) ? lower : null, upper: Number.isFinite(upper) ? upper : null }];
  });
}

export function readLinks(source) {
  const robot = parseUrdf(source).documentElement;
  if (robot.tagName !== 'robot') throw new Error('文件不是有效的 URDF robot');
  return Array.from(robot.getElementsByTagName('link'), link => link.getAttribute('name')).filter(Boolean);
}

export function readUrdfSystems(source) {
  const robot = parseUrdf(source).documentElement;
  if (robot.tagName !== 'robot') throw new Error('文件不是有效的 URDF robot');
  const links = new Set(Array.from(robot.getElementsByTagName('link'), link => link.getAttribute('name')).filter(Boolean));
  const joints = Array.from(robot.getElementsByTagName('joint'), joint => ({
    name: joint.getAttribute('name'), type: joint.getAttribute('type'),
    parent: joint.getElementsByTagName('parent')[0]?.getAttribute('link'),
    child: joint.getElementsByTagName('child')[0]?.getAttribute('link'),
    mimic: Boolean(joint.getElementsByTagName('mimic').length),
  }));
  const children = new Map();
  const parentJoint = new Map();
  for (const joint of joints) {
    if (!links.has(joint.parent) || !links.has(joint.child)) continue;
    if (parentJoint.has(joint.child)) throw new Error(`URDF 部件存在多个父关节：${joint.child}`);
    parentJoint.set(joint.child, joint);
    children.set(joint.parent, [...(children.get(joint.parent) || []), joint]);
  }
  const roots = [...links].filter(link => !parentJoint.has(link));
  const visited = new Set();
  const paths = [];
  const walk = (link, path, active) => {
    if (active.has(link)) throw new Error(`URDF 关节层级存在循环：${link}`);
    if (visited.has(link)) return;
    visited.add(link);
    const nextActive = new Set(active).add(link);
    const outgoing = children.get(link) || [];
    if (!outgoing.length) paths.push({ link, joints: path });
    for (const joint of outgoing) walk(joint.child, [...path, joint], nextActive);
  };
  for (const root of roots) walk(root, [], new Set());
  if (visited.size !== links.size) throw new Error('URDF 关节层级无法完整解析');
  const candidates = new Map();
  for (const path of paths) {
    const rotary = path.joints.filter(joint => !joint.mimic && ['revolute', 'continuous'].includes(joint.type));
    if (rotary.length < 4) continue;
    const jointFamily = name => name.replace(/(?:[_-]?(?:joint|axis)[_-]?\d+|\d+)$/i, '').replace(/[_-]+$/, '');
    const terminalFamily = jointFamily(rotary.at(-1).name);
    const familyStart = rotary.findIndex((joint, index) => rotary.slice(index).every(item => jointFamily(item.name) === terminalFamily));
    const arm = rotary.length - familyStart >= 4 ? rotary.slice(familyStart) : rotary;
    const key = arm.map(joint => joint.name).join('\u0000');
    const existing = candidates.get(key);
    const score = link => /(?:tool0|tcp|flange|割|切|抓|搬|磁)/i.test(link) ? 10 : 0;
    if (!existing || score(path.link) > score(existing.tipLink) || score(path.link) === score(existing.tipLink) && path.joints.length > existing.path.length) {
      candidates.set(key, { path: path.joints, tipLink: path.link, arm });
    }
  }
  const systems = [...candidates.values()].map(({ path, tipLink, arm }) => {
    const first = arm[0];
    const last = arm.at(-1);
    const branchLinks = new Set();
    const collect = link => {
      branchLinks.add(link);
      for (const joint of children.get(link) || []) if (joint.type === 'fixed' || joint.mimic) collect(joint.child);
    };
    for (const joint of path.slice(path.indexOf(first))) collect(joint.child);
    const toolDescendants = new Set();
    const collectTools = link => {
      toolDescendants.add(link);
      for (const joint of children.get(link) || []) if (joint.type === 'fixed') collectTools(joint.child);
    };
    collectTools(last.child);
    const prefix = first.name.replace(/(?:[_-]?(?:joint|axis)[_-]?\d+|\d+)$/i, '').replace(/[_-]+$/, '');
    const name = prefix || first.parent;
    return {
      id: first.name, name, baseLink: first.parent, tipLink,
      jointNames: arm.map(joint => joint.name),
      externalJointNames: path.slice(0, path.indexOf(first)).filter(joint => !joint.mimic && joint.type !== 'fixed').map(joint => joint.name),
      linkNames: [...branchLinks],
      toolLinks: [...branchLinks].filter(link => /(?:tool0|tcp|flange|割|切|抓|搬|磁)/i.test(link)),
      toolAttachments: joints.filter(joint => joint.type === 'fixed' && toolDescendants.has(joint.child)).map(joint => ({ name: joint.child, parentLink: joint.parent, jointName: joint.name })),
    };
  });
  const robotJoints = new Set(systems.flatMap(system => system.jointNames));
  const externalAxes = joints.filter(joint => !joint.mimic && !robotJoints.has(joint.name) && ['prismatic', 'revolute', 'continuous'].includes(joint.type))
    .map(joint => ({ name: joint.name, type: joint.type, parentLink: joint.parent, childLink: joint.child, robotSystemIds: systems.filter(system => system.externalJointNames.includes(joint.name)).map(system => system.id) }));
  const robotLinks = new Set(systems.flatMap(system => system.linkNames));
  const fixedAttachments = joints.filter(joint => joint.type === 'fixed' && !robotLinks.has(joint.child) && links.has(joint.parent) && links.has(joint.child))
    .map(joint => ({ name: joint.child, parentLink: joint.parent, jointName: joint.name }));
  return { version: 1, systems, externalAxes, fixedAttachments };
}

export function ensureRobotBaseSnap(asset) {
  if (!asset.joints?.some(joint => ['revolute', 'continuous'].includes(joint.type))) return false;
  asset.metadata ||= {};
  if (!Array.isArray(asset.metadata.snapPoints)) asset.metadata.snapPoints = [];
  if (asset.metadata.snapPoints.some(point => point.id === 'base-mount' || /底座|base/i.test(point.name || ''))) return false;
  asset.metadata.snapPoints.unshift({ id: 'base-mount', name: '底座中心', position: [0, 0, 0], rotation: [0, 0, 0] });
  return true;
}

export function resolveMesh(asset, uri) {
  const normalized = decodeURIComponent(uri).replace(/\\/g, '/');
  const candidate = normalized.replace(/^package:\/\/[^/]+\//, '').replace(/^file:\/\//, '').replace(/^\/+/, '');
  const exact = asset.files.find(file => file === candidate || file.endsWith(`/${candidate}`));
  if (exact) return exact;
  const basename = path.posix.basename(candidate).toLowerCase();
  const matches = asset.files.filter(file => path.posix.basename(file).toLowerCase() === basename);
  if (matches.length === 1) return matches[0];
  throw new Error(`无法在资源「${asset.name}」中唯一定位网格：${uri}`);
}

export function replaceStepReferences(source, replacements) {
  const document = parseUrdf(source);
  if (document.documentElement.tagName !== 'robot') throw new Error('文件不是有效的 URDF robot');
  for (const mesh of Array.from(document.getElementsByTagName('mesh'))) {
    const uri = mesh.getAttribute('filename') || '';
    if (!/\.(step|stp)$/i.test(uri)) continue;
    const base = path.posix.basename(uri.replace(/\\/g, '/')).toLowerCase();
    const replacement = replacements.get(base);
    if (!replacement) throw new Error(`URDF 引用的 STEP 文件未导入：${uri}`);
    mesh.setAttribute('filename', replacement);
    if (!mesh.hasAttribute('scale')) mesh.setAttribute('scale', '0.001 0.001 0.001');
  }
  return serializer.serializeToString(document);
}

export function exportScene(scene, assets, resourceRoot, exportRoot) {
  const document = parser.parseFromString('<robot name="scene_export"><link name="world"/></robot>', 'text/xml');
  const robot = document.documentElement;
  const copiedMeshes = new Map();
  const assetById = new Map(assets.map(asset => [asset.id, asset]));
  const instanceById = new Map(scene.instances.map(instance => [instance.id, instance]));
  const roots = new Map();
  const initialJointStates = {};

  for (const instance of scene.instances) {
    const visited = new Set([instance.id]);
    let parentId = instance.parentId;
    while (parentId) {
      if (visited.has(parentId)) throw new Error(`场景存在循环父子关系：${instance.name}`);
      visited.add(parentId);
      const parent = instanceById.get(parentId);
      if (!parent) throw new Error(`父零件不存在：${parentId}`);
      parentId = parent.parentId;
    }
  }

  for (const instance of scene.instances) {
    const asset = assetById.get(instance.assetId);
    if (!asset) throw new Error(`资源不存在：${instance.assetId}`);
    const prefix = `n_${safeName(instance.id)}_`;
    const source = asset.id === MARKER_ASSET_ID
      ? parser.parseFromString(`<robot name="marker"><link name="body"><visual>${instance.markerType === 'interference' ? `<origin xyz="0 0 ${markerHeight(instance) / 2}" rpy="0 0 0"/>` : ''}<geometry><box size="${markerSize(instance.markerSize).join(' ')} ${markerHeight(instance)}"/></geometry><material name="marker"><color rgba="${new THREE.Color(markerKind(instance.markerType).color).toArray().join(' ')} 0.35"/></material></visual></link></robot>`, 'text/xml')
      : asset.id === RAIL_ASSET_ID
      ? parser.parseFromString(railUrdf(instance.parameters), 'text/xml')
      : asset.id === GANTRY_ASSET_ID
      ? parser.parseFromString(gantryUrdf(instance.parameters), 'text/xml')
      : asset.id === HANDLING_GANTRY_ASSET_ID
      ? parser.parseFromString(handlingGantryUrdf(instance.parameters), 'text/xml')
      : asset.urdf
      ? parseUrdf(fs.readFileSync(path.join(resourceRoot, 'assets', asset.id, asset.urdf), 'utf8'))
      : parser.parseFromString(`<robot name="mesh"><link name="body"><visual><geometry><mesh filename="${asset.files.find(file => /\.stl$/i.test(file))}" scale="${asset.unit === 'mm' ? '0.001 0.001 0.001' : '1 1 1'}"/></geometry></visual></link></robot>`, 'text/xml');
    const sourceRobot = source.documentElement;
    if (sourceRobot.tagName !== 'robot') throw new Error(`无效 URDF：${asset.name}`);
    const linkElements = Array.from(sourceRobot.getElementsByTagName('link'));
    const jointElements = Array.from(sourceRobot.getElementsByTagName('joint'));
    if (!linkElements.length) throw new Error(`URDF 没有 link：${asset.name}`);
    const removedLinks = new Set(instance.removedLinks || []);
    if (removedLinks.size) {
      let changed = true;
      while (changed) {
        changed = false;
        for (const joint of jointElements) {
          const parent = joint.getElementsByTagName('parent')[0]?.getAttribute('link');
          const child = joint.getElementsByTagName('child')[0]?.getAttribute('link');
          if (removedLinks.has(parent) && !removedLinks.has(child)) { removedLinks.add(child); changed = true; }
        }
      }
    }
    const remainingLinks = linkElements.filter(link => !removedLinks.has(link.getAttribute('name')));
    const remainingJoints = jointElements.filter(joint => !removedLinks.has(joint.getElementsByTagName('child')[0]?.getAttribute('link')) && !removedLinks.has(joint.getElementsByTagName('parent')[0]?.getAttribute('link')));
    const childNames = new Set(remainingJoints.map(joint => joint.getElementsByTagName('child')[0]?.getAttribute('link')));
    const rootLinks = remainingLinks.map(link => link.getAttribute('name')).filter(name => !childNames.has(name));
    if (rootLinks.length !== 1) throw new Error(`URDF 必须有唯一根 link：${asset.name}`);
    roots.set(instance.id, `${prefix}${rootLinks[0]}`);

    for (const link of remainingLinks) {
      const clone = document.importNode(link, true);
      clone.setAttribute('name', `${prefix}${link.getAttribute('name')}`);
      const offset = instance.meshOffsets?.[link.getAttribute('name')];
      const rotation = instance.meshRotations?.[link.getAttribute('name')];
      if (offset?.length === 3 && offset.some(value => Number(value) !== 0) || rotation?.length === 3 && rotation.some(value => Number(value) !== 0)) {
        for (const tag of ['visual', 'collision']) {
          for (const geometry of Array.from(clone.getElementsByTagName(tag))) {
            let origin = Array.from(geometry.childNodes).find(node => node.nodeType === 1 && node.tagName === 'origin');
            if (!origin) {
              origin = document.createElement('origin');
              geometry.insertBefore(origin, geometry.firstChild);
            }
            if (offset?.length === 3) {
              const xyz = (origin.getAttribute('xyz') || '0 0 0').trim().split(/\s+/).map(Number);
              origin.setAttribute('xyz', xyz.map((value, index) => value + Number(offset[index])).join(' '));
            }
            if (rotation?.length === 3) {
              const rpy = (origin.getAttribute('rpy') || '0 0 0').trim().split(/\s+/).map(Number);
              const base = new THREE.Quaternion().setFromEuler(new THREE.Euler(...rpy, 'ZYX'));
              const extra = new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation, 'ZYX'));
              const combined = new THREE.Euler().setFromQuaternion(base.multiply(extra), 'ZYX');
              origin.setAttribute('rpy', [combined.x, combined.y, combined.z].join(' '));
            }
          }
        }
      }
      const meshes = Array.from(clone.getElementsByTagName('mesh'));
      for (const mesh of meshes) {
        const relative = resolveMesh(asset, mesh.getAttribute('filename'));
        const sourcePath = path.join(resourceRoot, 'assets', asset.id, relative);
        const exportName = `${safeName(asset.id)}_${asset.files.indexOf(relative)}_${safeName(path.posix.basename(relative))}`;
        if (!copiedMeshes.has(exportName)) {
          fs.copyFileSync(sourcePath, path.join(exportRoot, 'meshes', exportName));
          copiedMeshes.set(exportName, true);
        }
        mesh.setAttribute('filename', `package://scene_export/meshes/${exportName}`);
      }
      robot.appendChild(clone);
    }
    for (const joint of remainingJoints) {
      const clone = document.importNode(joint, true);
      clone.setAttribute('name', `${prefix}${joint.getAttribute('name')}`);
      const childLink = joint.getElementsByTagName('child')[0]?.getAttribute('link');
      const linkOffset = instance.linkOffsets?.[childLink];
      const linkRotation = instance.linkRotations?.[childLink];
      if (linkOffset?.some(value => Number(value) !== 0) || linkRotation?.some(value => Number(value) !== 0)) {
        let origin = Array.from(clone.childNodes).find(node => node.nodeType === 1 && node.tagName === 'origin');
        if (!origin) { origin = document.createElement('origin'); clone.appendChild(origin); }
        if (linkOffset?.length === 3) {
          const xyz = (origin.getAttribute('xyz') || '0 0 0').trim().split(/\s+/).map(Number);
          origin.setAttribute('xyz', xyz.map((value, index) => value + Number(linkOffset[index])).join(' '));
        }
        if (linkRotation?.length === 3) {
          const rpy = (origin.getAttribute('rpy') || '0 0 0').trim().split(/\s+/).map(Number);
          const base = new THREE.Quaternion().setFromEuler(new THREE.Euler(...rpy, 'ZYX'));
          const extra = new THREE.Quaternion().setFromEuler(new THREE.Euler(...linkRotation, 'ZYX'));
          const combined = new THREE.Euler().setFromQuaternion(base.multiply(extra), 'ZYX');
          origin.setAttribute('rpy', [combined.x, combined.y, combined.z].join(' '));
        }
      }
      if (['prismatic', 'revolute', 'continuous'].includes(joint.getAttribute('type')) && !joint.getElementsByTagName('mimic').length) {
        initialJointStates[clone.getAttribute('name')] = Number(instance.jointValues?.[joint.getAttribute('name')] || 0);
      }
      for (const tag of ['parent', 'child']) {
        const endpoint = clone.getElementsByTagName(tag)[0];
        if (endpoint) endpoint.setAttribute('link', `${prefix}${endpoint.getAttribute('link')}`);
      }
      robot.appendChild(clone);
    }
  }

  for (const instance of scene.instances) {
    if (instance.parentId && !instanceById.has(instance.parentId)) throw new Error(`父零件不存在：${instance.parentId}`);
    if (instance.parentLink && instanceById.get(instance.parentId)?.removedLinks?.includes(instance.parentLink)) throw new Error(`挂载部件已删除：${instance.parentLink}`);
    const joint = document.createElement('joint');
    joint.setAttribute('name', `place_${safeName(instance.id)}`);
    joint.setAttribute('type', 'fixed');
    const parent = document.createElement('parent');
    parent.setAttribute('link', instance.parentId ? (instance.parentLink ? `n_${safeName(instance.parentId)}_${instance.parentLink}` : roots.get(instance.parentId)) : 'world');
    const child = document.createElement('child');
    child.setAttribute('link', roots.get(instance.id));
    const origin = document.createElement('origin');
    origin.setAttribute('xyz', instance.position.join(' '));
    origin.setAttribute('rpy', instance.rotation.join(' '));
    joint.appendChild(parent);
    joint.appendChild(child);
    joint.appendChild(origin);
    robot.appendChild(joint);
  }
  fs.writeFileSync(path.join(exportRoot, 'urdf', 'scene.urdf'), `${serializer.serializeToString(document)}\n`);
  fs.writeFileSync(path.join(exportRoot, 'initial_joint_states.json'), JSON.stringify(initialJointStates, null, 2));
  fs.writeFileSync(path.join(exportRoot, 'package.xml'), '<?xml version="1.0"?><package format="3"><name>scene_export</name><version>0.1.0</version><description>Exported scene</description><maintainer email="maintainer@example.com">Scene builder</maintainer><license>TODO</license><buildtool_depend>ament_cmake</buildtool_depend><export><build_type>ament_cmake</build_type></export></package>\n');
  fs.writeFileSync(path.join(exportRoot, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.8)\nproject(scene_export)\nfind_package(ament_cmake REQUIRED)\ninstall(DIRECTORY meshes urdf DESTINATION share/${PROJECT_NAME})\nament_package()\n');
}
