#!/usr/bin/env node
/**
 * 下载从者卡面、头像、指令卡原图与技能图标（Atlas Academy CN 静态资源）。
 * 输出到 data/assets/atlas/，并生成 index.json 供 GUI 使用。
 * 已存在的文件会跳过，可重复运行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASCENSION_CARD_IDS, servantAssetJobs } from './asset-jobs.mjs';
import { resourcePaths } from './resource-paths.mjs';
import { loadRemoteUnavailable, metadataSource } from './resource-utils.mjs';
import { servantSkillTarget } from './skill-target.mjs';
import { buildSecondarySelection, secondarySelectionAssetJobs } from './secondary-selection.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const paths = resourcePaths(root);
const { region } = paths;
const raw = JSON.parse(fs.readFileSync(paths.absolute(`data/${region}/atlas-nice-cn.json`), 'utf8'));
const basic = JSON.parse(fs.readFileSync(paths.absolute(`data/${region}/atlas-basic-cn.json`), 'utf8'));
const labelsPath = metadataSource(root, region, 'servants.json');
const legacyLabels = new Map(fs.existsSync(labelsPath) ? JSON.parse(fs.readFileSync(labelsPath, 'utf8')).map((info) => [info.id, info.classLabel]) : []);
const standardLabels = { saber: 'Saber', archer: 'Archer', lancer: 'Lancer', rider: 'Rider', caster: 'Caster', assassin: 'Assassin', berserker: 'Berserker', ruler: 'Ruler', avenger: 'Avenger', moonCancer: 'Moon Cancer', alterEgo: 'Alter Ego', foreigner: 'Foreigner', pretender: 'Pretender', shielder: 'Shielder' };
const slim = Object.fromEntries(basic.map((info) => [info.id, { ...info, classLabel: /beast/i.test(info.className) ? 'Beast' : legacyLabels.get(info.id) ?? standardLabels[info.className] ?? info.className }]));
fs.writeFileSync(paths.absolute(`data/${region}/servants-by-id.json`), JSON.stringify(slim));
// 锁卡技能按 Atlas 技能效果识别：donotSelectCommandcard + cardReset，不按从者名称或技能编号硬编码。
const lockCards = {};
for (const servant of raw) {
  const entries = (servant.skills ?? []).flatMap((skill) => {
    const functions = skill.functions ?? [];
    const lockFunction = functions.find((fn) => (fn.buffs ?? []).some((buff) => buff.type === 'donotSelectCommandcard'));
    if (!lockFunction || !functions.some((fn) => fn.funcType === 'cardReset')) return [];
    const turns = (lockFunction.svals ?? []).map((sval) => sval.Turn)
      .filter((turn) => typeof turn === 'number' && turn > 0);
    return [{ num: skill.num, turns: turns.length ? Math.min(...turns) : 1 }];
  });
  if (entries.length) lockCards[servant.id] = { lockCards: entries };
}
fs.writeFileSync(paths.absolute(`data/${region}/skill-effects-by-svt.json`), JSON.stringify(lockCards));
const overridesPath = metadataSource(root, region, 'name-overrides.json');
const overrides = fs.existsSync(overridesPath)
  ? JSON.parse(fs.readFileSync(overridesPath, 'utf8'))
  : {};
const outRoot = paths.regionFile('assets/atlas');
for (const dir of ['faces', 'cards', 'skills']) fs.mkdirSync(path.join(outRoot, dir), { recursive: true });

const concurrency = 8;
const jobs = [];

for (const servant of raw) {
  const info = slim[servant.id];
  if (!info) continue;
  for (const job of servantAssetJobs(servant)) {
    jobs.push({ ...job, file: paths.absolute(job.file) });
  }
  for (const skill of servant.skills ?? []) {
    for (const job of secondarySelectionAssetJobs(skill, region)) {
      jobs.push({ ...job, file: paths.absolute(job.file) });
    }
  }
}

const remoteUnavailable = loadRemoteUnavailable(root, region);
async function download(job, attempt = 1) {
  const relative = path.relative(root, job.file).split(path.sep).join('/');
  if (remoteUnavailable.has(relative)) return 'remote-unavailable';
  if (fs.existsSync(job.file) && fs.statSync(job.file).size > 0) return 'skip';
  try {
    const res = await fetch(job.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buffer = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(path.dirname(job.file), { recursive: true });
    fs.writeFileSync(job.file, buffer);
    return 'ok';
  } catch (error) {
    if (attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
      return download(job, attempt + 1);
    }
    return `fail:${error.message}`;
  }
}

let next = 0;
let done = 0;
const failures = [];
await Promise.all(Array.from({ length: concurrency }, async () => {
  while (next < jobs.length) {
    const job = jobs[next++];
    const result = await download(job);
    if (result.startsWith('fail')) failures.push(`${path.basename(job.file)} ${result}`);
    if (++done % 50 === 0) console.log(`${done}/${jobs.length}`);
  }
}));

function skillSecondarySelection(skill, noblePhantasms) {
  const selection = buildSecondarySelection(skill, noblePhantasms);
  if (!selection) return undefined;
  const options = selection.options.map((option) => {
    if (!option.imageUrl) return option;
    const name = path.basename(new URL(option.imageUrl).pathname);
    const local = paths.absolute(`data/${region}/assets/atlas/secondary/${name}`);
    return fs.existsSync(local)
      ? { ...option, imageUrl: paths.webPath(`assets/atlas/secondary/${name}`) }
      : option;
  });
  return {
    ...selection,
    options,
    followUpTarget: servantSkillTarget(skill) === 'ally' ? 'ally' : null,
  };
}

function plannedFrontlineEffects(item) {
  const targets = {
    self: 'self',
    ptOne: 'ally',
    ptSelfAnotherFirst: 'firstOtherAlly',
    ptOther: 'otherAllies',
    ptAll: 'allAllies',
  };
  const delayedRetreatBuffs = new Set([232, 948, 3631, 3686]);
  const delayedMoveBuffs = new Set([5447]);
  const effects = [];
  for (const fn of item.functions ?? []) {
    const sval = fn.svals?.[0] ?? {};
    const target = targets[fn.funcTargetType];
    if (!target) continue;
    const conditional = Boolean(
      fn.functvals?.length || fn.funcquestTvals?.length
      || Object.keys(fn.script ?? {}).some((key) => key !== 'funcIndividuality')
      || Object.keys(sval).some((key) => key.startsWith('Check') || key === 'ActSelectIndex'),
    );
    const common = { target, rate: sval.Rate ?? 1000, ...(conditional ? { conditional: true } : {}) };
    if (fn.funcType === 'forceInstantDeath') {
      effects.push({ ...common, kind: 'retreat', timing: 'immediate' });
    }
    if (fn.funcType === 'moveToLastSubmember' && target === 'self') {
      effects.push({ ...common, kind: 'moveToBack', timing: 'immediate' });
    }
    for (const buff of fn.buffs ?? []) {
      if (buff.type === 'guts') {
        effects.push({ ...common, kind: 'guts', timing: 'immediate', turns: sval.Turn ?? 1, count: sval.Count ?? 1 });
      }
      if (buff.type !== 'delayFunction') continue;
      const delay = sval.Turn ?? 1;
      if (delayedRetreatBuffs.has(buff.id)) {
        effects.push({ ...common, kind: 'retreat', timing: 'endTurn', turns: delay });
      }
      if (delayedMoveBuffs.has(buff.id) && target === 'self') {
        effects.push({ ...common, kind: 'moveToBack', timing: 'endTurn', turns: delay });
      }
    }
  }
  return effects.length ? effects : undefined;
}

const index = raw.map((servant) => {
  const info = slim[servant.id];
  if (!info) return null;
  const faceUrl = servant.extraAssets?.faces?.ascension?.['1'] ?? servant.extraAssets?.faces?.ascension?.['0'];
  const cardUrl = servant.extraAssets?.charaGraph?.ascension?.['1'] ?? servant.extraAssets?.charaGraph?.ascension?.['0'];
  const faceFile = paths.webPath(`assets/atlas/faces/${servant.id}.png`);
  const cardFile = paths.webPath(`assets/atlas/cards/${servant.id}.png`);
  const ascensionAssets = ASCENSION_CARD_IDS.has(servant.id) ? Object.fromEntries([1, 2, 3, 4].map((stage) => [stage, {
    face: fs.existsSync(path.join(outRoot, 'faces', `${servant.id}-${stage}.png`)) ? paths.webPath(`assets/atlas/faces/${servant.id}-${stage}.png`) : null,
    card: fs.existsSync(path.join(outRoot, 'cards', `${servant.id}-${stage}.png`)) ? paths.webPath(`assets/atlas/cards/${servant.id}-${stage}.png`) : null,
  }])) : undefined;
  if (servant.id === 800100) {
    ascensionAssets[4] = {
      face: fs.existsSync(path.join(outRoot, 'faces', '800100-paladin.png')) ? paths.webPath('assets/atlas/faces/800100-paladin.png') : ascensionAssets[4].face,
      card: fs.existsSync(path.join(outRoot, 'cards', '800100-paladin.png')) ? paths.webPath('assets/atlas/cards/800100-paladin.png') : ascensionAssets[4].card,
    };
    ascensionAssets[3] = {
      face: fs.existsSync(path.join(outRoot, 'faces', '800100-ortenaus.png')) ? paths.webPath('assets/atlas/faces/800100-ortenaus.png') : ascensionAssets[3].face,
      card: fs.existsSync(path.join(outRoot, 'cards', '800100-ortenaus.png')) ? paths.webPath('assets/atlas/cards/800100-ortenaus.png') : ascensionAssets[3].card,
    };
  }
  return {
    id: servant.id,
    name: overrides[servant.id] ?? servant.name,
    classLabel: info.classLabel,
    type: servant.type,
    collectionNo: servant.collectionNo,
    ...(ascensionAssets ? { ascensionAssets } : {}),
    face: faceUrl && fs.existsSync(path.join(outRoot, 'faces', `${servant.id}.png`)) ? faceFile : null,
    card: cardUrl && fs.existsSync(path.join(outRoot, 'cards', `${servant.id}.png`)) ? cardFile : null,
    noblePhantasms: (servant.noblePhantasms ?? []).map((np) => ({ id: np.id, name: np.name, card: np.card, priority: np.priority, condLimitCount: np.condLimitCount, plannedEffects: plannedFrontlineEffects(np) })),
    skills: (servant.skills ?? []).map((skill) => ({
      id: skill.id,
      num: skill.num,
      name: skill.name,
      icon: skill.icon ? paths.webPath(`assets/atlas/skills/${path.basename(new URL(skill.icon).pathname)}`) : null,
      target: servantSkillTarget(skill),
      secondarySelection: skillSecondarySelection(skill, servant.noblePhantasms),
      plannedEffects: plannedFrontlineEffects(skill),
      condLimitCount: skill.condLimitCount,
      condQuestId: skill.condQuestId,
      condQuestPhase: skill.condQuestPhase,
      priority: skill.priority,
    })),
  };
}).filter(Boolean);

fs.writeFileSync(path.join(outRoot, 'index.json'), JSON.stringify({ servants: index }));
const totalMB = (JSON.stringify(index).length / 1024 / 1024).toFixed(1);
console.log(`完成：${jobs.length} 个资源，失败 ${failures.length} 个`);
if (failures.length) console.log(failures.slice(0, 10).join('\n'));
console.log(`index.json 覆盖 ${index.length} 名从者（约 ${totalMB} MB 元数据）`);
