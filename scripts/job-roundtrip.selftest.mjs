import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import jobSchema from '../schemas/job-v1.schema.json' with { type: 'json' };
import plannedFrontlineAtlas from './fixtures/planned-frontline-atlas-cn.json' with { type: 'json' };

const root = fileURLToPath(new URL('../', import.meta.url));
const bundle = await build({
  stdin: {
    contents: "export * from './src/job.ts'; export { emptyServant, team, mysticCodes } from './src/data.ts'; export { dedupeJobDiagnostics, inspectUnsupportedJob } from './src/jobValidation.ts'; export { frontlineEntries, normalizeServantOrder } from './src/servantOrder.ts'; export { convertChaldeaTeam } from './src/chaldea.ts'; export { PlannedFrontline, projectPlannedFrontline } from './src/plannedFrontline.ts'; export { assembleServantAssets, servantChoicesFromAtlas } from './src/servantAssets.ts';",
    resolveDir: root,
    sourcefile: 'job-roundtrip.ts',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  logLevel: 'silent',
});
globalThis.window = {};
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const jobModule = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const source = fs.readFileSync(new URL('../jobs/娄希、娄希、奥伯龙.json', import.meta.url), 'utf8');
const job = jobModule.parseJobFile(source);
assert.equal(job.name, '娄希、娄希、奥伯龙');
assert.deepEqual(jobModule.inspectUnsupportedJob(job), [], '默认作业必须通过启动前检查');
job.extraField = { preserved: true };
job.strategyByWave = { 1: job.strategy };
let nextId = 1;
const applied = jobModule.applyFormation(
  job,
  jobModule.team.map((member) => ({ ...member })),
  jobModule.team,
  () => `test-member-${nextId++}`,
);
const { snapshot } = jobModule.jobToSnapshot(job, applied.members, jobModule.mysticCodes[0]);
const secondaryKey = Object.keys(snapshot.actionsBySlot)[0];
snapshot.actionsBySlot[secondaryKey] = [{
  id: 999,
  kind: 'skill',
  title: '追加选择保存测试',
  detail: '',
  icon: 'skill_00400',
  memberInstanceId: applied.members[0].memberInstanceId,
  skill: 0,
  secondarySelection: {
    type: 'selectAddInfo', index: 1, value: 1, label: '消耗10个',
    options: [
      { value: 0, label: '不消耗', conditions: [{ cond: 'NONE' }] },
      { value: 1, label: '消耗10个', conditions: [{ cond: 'STAR_HIGHER', value: 10 }] },
    ],
  },
}];
const saved = jobModule.buildJobFile({
  members: applied.members,
  mystic: jobModule.mysticCodes[0],
  fallback: job.strategy,
  fallbackByWave: { 1: null, 2: null, 3: null },
  snapshot,
  name: job.name,
  base: job,
});

assert.deepEqual(
  saved.formation.map((member) => member.npId),
  [705001, 705001, 2800101, undefined, undefined, undefined],
  '没有 Atlas 资产时，加载后再保存也必须保留 npId',
);
assert.deepEqual(saved.extraField, { preserved: true }, '再次保存必须保留原作业的额外字段');
assert.deepEqual(saved.strategy.strategyOrder, ['servant', 'cards', 'crit'], '旧作业往返保存不得新增显式克制判据');
assert.equal(saved.strategyByWave, undefined, '清空每面策略后不得从原作业复活旧值');
const savedSecondary = saved.waves.flatMap((wave) => wave.turns).flatMap((turn) => turn.actions).find((action) => action.secondarySelection)?.secondarySelection;
assert.deepEqual(savedSecondary.options, [{ value: 0, label: '不消耗' }, { value: 1, label: '消耗10个' }], '内部按钮条件不得泄漏进 Job Schema');

const longJob = structuredClone(job);
longJob.strategyByWave = undefined;
longJob.waves = Array.from({ length: 3 }, (_, waveIndex) => ({
  turnCount: 12,
  target: waveIndex + 1,
  turns: Array.from({ length: 12 }, () => ({ actions: [] })),
}));
longJob.waves[0].turns[0].attack = { mode: 'verify', cards: [{ slot: 0, type: 'buster' }] };
let longNextId = 1;
const longApplied = jobModule.applyFormation(
  longJob,
  jobModule.team.map((member) => ({ ...member })),
  jobModule.team,
  () => `long-member-${longNextId++}`,
);
const { snapshot: longSnapshot, warnings: longWarnings } = jobModule.jobToSnapshot(longJob, longApplied.members, jobModule.mysticCodes[0]);
assert.equal(longSnapshot.waveCount, 3, '三面作业必须完整保留面数');
assert.equal(longSnapshot.attackBySlot, undefined, '旧固定卡序不得进入编辑状态');
assert.ok(longWarnings.some((warning) => warning.includes('固定卡序已移除')), '忽略旧固定卡序必须明确提示');
assert.deepEqual(longSnapshot.turnCountByWave, { 1: 12, 2: 12, 3: 12 }, '导入不得截断每面回合数');
const longSaved = jobModule.buildJobFile({
  members: longApplied.members,
  mystic: jobModule.mysticCodes[0],
  fallback: longJob.strategy,
  fallbackByWave: { 1: null, 2: null, 3: null },
  snapshot: longSnapshot,
  name: longJob.name,
  base: longJob,
});
assert.equal(longSaved.waves.length, 3, '保存必须保留三面作业');
assert.deepEqual(longSaved.waves.map((wave) => wave.turns.length), [12, 12, 12], '保存不得截断每面回合数');
assert.equal(longSaved.waves[0].turns[0].attack, undefined, '再次保存不得复活旧固定卡序');

const fourWaveJob = structuredClone(longJob);
fourWaveJob.waves.push(structuredClone(longJob.waves[0]));
assert.throws(() => jobModule.parseJobFile(JSON.stringify(fourWaveJob)), /1～3 面/, '四面作业必须拒绝导入，不能静默截断');

const duplicateDiagnostics = jobModule.dedupeJobDiagnostics([
  { path: '$.waves[0]', message: '重复', wave: 1 },
  { path: '$.waves[0]', message: '重复', wave: 2 },
  { path: '$.waves[0]', message: '不同', wave: 1 },
]);
assert.deepEqual(duplicateDiagnostics, [
  { path: '$.waves[0]', message: '重复', wave: 1 },
  { path: '$.waves[0]', message: '不同', wave: 1 },
], '远端与本地诊断按路径和消息去重，保留首次出现项');

const unsupported = structuredClone(longJob);
unsupported.waves[1].turns[2].actions = [{
  kind: 'skill',
  title: '需要二次选择的技能',
  detail: '测试',
  icon: 'skill_00400',
  memberSlot: 0,
  skill: 0,
  secondarySelection: { type: 'noblePhantasmCardType', index: 0, value: 'buster', label: '红卡' },
}];
const unsupportedDiagnostics = jobModule.inspectUnsupportedJob(unsupported);
assert.deepEqual(
  unsupportedDiagnostics.map(({ wave, turn }) => ({ wave, turn })),
  [{ wave: 2, turn: 3 }],
  '启动前检查必须定位二次选择所在的面与回合',
);
assert.deepEqual(jobSchema['x-slot-reference-rules'], {
  actionReferenceKeys: ['memberSlot', 'playerTargetSlot', 'swapOutSlot', 'swapInSlot'],
  anyServantReferenceKeys: ['playerTargetSlot', 'swapOutSlot', 'swapInSlot'],
  memberSlotRequiredActions: ['skill', 'attack'],
}, '前后端必须共用动作槽位引用、任意从者引用与 memberSlot 规则入口');

const slotRuleJob = structuredClone(job);
slotRuleJob.formation = [slotRuleJob.formation[0]];
slotRuleJob.waves[0].turns[0].actions = [
  { kind: 'skill', title: '', detail: '', icon: '', skill: 0, memberSlot: 4, playerTargetSlot: 4 },
  { kind: 'orderChange', title: '', detail: '', icon: '', swapOutSlot: 4, swapInSlot: 4 },
];
const slotRuleDiagnostics = jobModule.inspectUnsupportedJob(slotRuleJob);
assert.deepEqual(slotRuleDiagnostics.map((diagnostic) => diagnostic.path)
  .filter((path) => path.startsWith('$.waves[0].turns[0].actions')), [
  '$.waves[0].turns[0].actions[0].memberSlot',
], '前端只对固定技能/宝具的 memberSlot 报告空槽引用；换人与己方目标允许任意从者');

const missingMemberJob = structuredClone(slotRuleJob);
missingMemberJob.waves[0].turns[0].actions = [
  { kind: 'skill', title: '', detail: '', icon: '', skill: 0 },
  { kind: 'attack', title: '', detail: '', icon: '' },
];
assert.deepEqual(jobModule.inspectUnsupportedJob(missingMemberJob).map((diagnostic) => diagnostic.message)
  .filter((message) => message.endsWith('必须指定 memberSlot')), [
  '从者技能必须指定 memberSlot',
  '宝具攻击必须指定 memberSlot',
], '从者技能与宝具攻击共用 memberSlot 必填规则');

const sparseJob = structuredClone(job);
sparseJob.formation = [
  { slot: 0, name: '娄希', svtId: 705000, role: 'Berserker', support: true, ceId: 9403520 },
  { slot: 2, name: '奥伯龙', svtId: 2800100, role: 'Pretender' },
  { slot: 4, name: '   ', ce: '不应保留', ceId: 123 },
];
sparseJob.strategy.servantOrder = ['娄希', '奥伯龙', '旧空槽引用'];
sparseJob.strategy.servantOrderSlots = [0, 2, 4];
const sparseAction = {
  kind: 'skill', title: '保留空槽技能', detail: '目标也必须保留', icon: 'skill_00400',
  memberSlot: 4, skill: 0, playerTargetSlot: 4,
};
const sparseSwap = {
  kind: 'orderChange', title: '保留空槽换人', detail: '', icon: 'skill_00400',
  swapOutSlot: 0, swapInSlot: 4,
};
sparseJob.waves[0].turns[0].actions = [sparseAction, sparseSwap];
sparseJob.waves[0].turns[0].npPositions = { 4: 2 };
let sparseNextId = 100;
const sparseApplied = jobModule.applyFormation(
  sparseJob,
  jobModule.team.map((member) => ({ ...member })),
  jobModule.team,
  () => `sparse-member-${sparseNextId++}`,
);
assert.deepEqual(sparseApplied.members.map((member) => Boolean(member.empty)), [false, true, false, true, true, true],
  '省略槽位和纯空白名称必须归一为空槽，且不得继承编辑器从者');
assert.equal(sparseApplied.members[4].support, false, '普通空槽不得保留助战标记');
assert.equal(sparseApplied.members[4].ce, '', '普通空槽不得保留概念礼装');
assert.equal(sparseApplied.members[4].ceId, undefined, '普通空槽不得保留概念礼装 ID');
const sparseConverted = jobModule.jobToSnapshot(sparseJob, sparseApplied.members, jobModule.mysticCodes[0]);
const sparsePlan = sparseConverted.snapshot;
assert.equal(sparsePlan.actionsBySlot['1-1'].length, 2, '空槽动作与换人都必须保留');
assert.equal(sparsePlan.actionsBySlot['1-1'][0].playerTarget, sparseApplied.members[4].memberInstanceId,
  '空槽己方目标不得降级为无目标');
assert.equal(sparsePlan.actionsBySlot['1-1'][1].swapInMemberInstanceId, sparseApplied.members[4].memberInstanceId,
  '空槽换人引用不得删除');
assert.equal(sparsePlan.npPositionsBySlot['1-1'][sparseApplied.members[4].memberInstanceId], 2,
  '空槽宝具卡序不得过滤');
const sparseNormalized = jobModule.normalizeServantOrder(sparseJob.strategy, sparseApplied.members);
assert.deepEqual(sparseNormalized.servantOrderSlots, [0, 2, 4], '空槽从者顺序引用必须保留');
const sparseSaved = jobModule.buildJobFile({
  members: sparseApplied.members,
  mystic: jobModule.mysticCodes[0],
  fallback: sparseNormalized,
  fallbackByWave: { 1: null, 2: null, 3: null },
  snapshot: sparsePlan,
  name: sparseJob.name,
  base: sparseJob,
});
assert.deepEqual(sparseSaved.formation.map((entry) => entry.slot), [0, 1, 2, 3, 4, 5], '导出必须写全六槽');
assert.deepEqual(sparseSaved.formation.map((entry) => entry.name.trim()), ['娄希', '', '奥伯龙', '', '', '']);
assert.deepEqual(sparseSaved.formation[4], { slot: 4, name: '', role: '' },
  '普通空槽只导出空名，不携带隐形条件');
assert.deepEqual(jobModule.inspectUnsupportedJob(sparseSaved).filter((item) => item.path.startsWith('$.formation')), [],
  '单助战槽不得误报');
assert.deepEqual(sparseSaved.waves[0].turns[0].actions, [sparseAction, sparseSwap],
  '空槽动作、目标和换人必须原样往返');
assert.deepEqual(sparseSaved.waves[0].turns[0].npPositions, { 4: 2 }, '空槽宝具卡序必须原样往返');
assert.deepEqual(sparseSaved.strategy.servantOrderSlots, [0, 2, 4], '空槽从者优先级必须原样往返');
const emptyDiagnostics = jobModule.inspectUnsupportedJob(sparseSaved);
const emptyDiagnosticPaths = emptyDiagnostics.map((diagnostic) => diagnostic.path);
assert.ok(emptyDiagnosticPaths.some((path) => path.endsWith('.memberSlot')), '启动前诊断必须定位空槽固定技能');
assert.ok(!emptyDiagnosticPaths.some((path) => path.endsWith('.playerTargetSlot')), '空槽己方目标不得再报错');
assert.ok(!emptyDiagnosticPaths.some((path) => path.endsWith('.swapInSlot')), '空槽换人不得再报错');
assert.ok(emptyDiagnosticPaths.some((path) => path.includes('.npPositions')), '启动前诊断必须定位空槽宝具卡序');
assert.ok(emptyDiagnosticPaths.includes('$.strategy.servantOrderSlots[2]'), '启动前诊断必须定位空槽从者优先级');
assert.deepEqual(jobModule.inspectUnsupportedJob(sparseSaved).filter((item) => item.path.startsWith('$.formation')), [],
  '任意助战不是第二个助战槽，不得误判');
assert.equal(sparseApplied.members[0].support, true, '指定助战导入后必须仍标记助战');
assert.equal(sparseApplied.members[0].supportRequired, true, '指定助战导入后必须保持指定身份');
assert.equal(sparseApplied.members[0].name, '娄希', '指定助战导入后必须保留从者名');
const staleSpecified = jobModule.normalizeSupportMember({
  ...sparseApplied.members[0], supportRequired: false, svtId: 705000, npId: 705001, role: 'Berserker',
  name: '娄希', empty: false, ce: '午茶', ceId: 9403520, ceImage: '/ce.png',
});
assert.equal(staleSpecified.empty, true, '切换为任意助战时必须移除指定从者身份');
assert.equal(staleSpecified.svtId, undefined, '切换为任意助战时不得残留从者 ID');
assert.equal(staleSpecified.support, true, '切换为任意助战必须保留助战标记');
assert.equal(staleSpecified.supportRequired, false, '切换为任意助战必须显式标记任意');
assert.equal(staleSpecified.ceId, 9403520, '切换为任意助战必须保留独立礼装条件');
assert.deepEqual(jobModule.frontlineEntries(sparseApplied.members).map((entry) => entry.slot), [0, 2],
  '前排候选必须使用物理 0–2 槽，不得压缩后排或过滤后重排');

const clearedMember = jobModule.emptyServant();
clearedMember.ce = '不可见礼装';
clearedMember.ceId = 999;
const clearedMembers = sparseApplied.members.map((member) => ({ ...member }));
const previousEmptyId = clearedMembers[4].memberInstanceId;
clearedMembers[4] = clearedMember;
const clearedPlan = jobModule.removePlanMember(sparsePlan, previousEmptyId);
const clearedSaved = jobModule.buildJobFile({
  members: clearedMembers,
  mystic: jobModule.mysticCodes[0],
  fallback: sparseNormalized,
  fallbackByWave: { 1: null, 2: null, 3: null },
  snapshot: clearedPlan,
  name: sparseJob.name,
  base: sparseJob,
});
assert.deepEqual(clearedSaved.waves[0].turns[0].actions, [],
  '主动清空从者必须删除其技能、目标、换人等全部关联动作');
assert.deepEqual(clearedSaved.waves[0].turns[0].npPositions, undefined,
  '主动清空从者必须删除其宝具卡序');
assert.equal(clearedSaved.formation[4].support, undefined, '即使运行态残留，普通空槽导出也必须清除助战字段');
assert.equal(clearedSaved.formation[4].ceId, undefined, '即使运行态残留，普通空槽导出也必须清除礼装字段');

const staleIdentity = {
  ...jobModule.emptyServant(true),
  support: true,
  supportRequired: false,
  name: '娄希',
  svtId: 705000,
  role: 'Berserker',
  npId: 705001,
  empty: false,
  ce: '午茶',
  ceId: 9403520,
};
const anyMembers = clearedMembers.map((member) => ({ ...member }));
anyMembers[0] = { ...anyMembers[0], support: false, supportRequired: false };
anyMembers[4] = staleIdentity;
const anySaved = jobModule.buildJobFile({
  members: anyMembers,
  mystic: jobModule.mysticCodes[0],
  fallback: sparseNormalized,
  fallbackByWave: { 1: null, 2: null, 3: null },
  snapshot: clearedPlan,
  name: sparseJob.name,
  base: sparseJob,
});
assert.deepEqual(anySaved.formation[4], {
  slot: 4, name: '', support: true, supportRequired: false, ce: '午茶', ceId: 9403520,
}, '切换为任意助战必须清除旧从者身份字段，并保留独立礼装条件');
let anyNextId = 200;
const anyApplied = jobModule.applyFormation(
  anySaved,
  jobModule.team.map((member) => ({ ...member })),
  jobModule.team,
  () => `any-member-${anyNextId++}`,
);
assert.equal(anyApplied.members[4].support, true, '任意助战导入后仍必须标记助战');
assert.equal(anyApplied.members[4].supportRequired, false, '任意助战导入后不得恢复指定身份');
assert.equal(anyApplied.members[4].svtId, undefined, '任意助战导入后不得恢复实际从者 ID');
assert.equal(anyApplied.members[4].ceId, 9403520, '任意助战导入后必须保留礼装条件');
const anyReSaved = jobModule.buildJobFile({
  members: anyApplied.members,
  mystic: jobModule.mysticCodes[0],
  fallback: sparseNormalized,
  fallbackByWave: { 1: null, 2: null, 3: null },
  snapshot: clearedPlan,
  name: sparseJob.name,
  base: anySaved,
});
assert.deepEqual(anyReSaved.formation[4], anySaved.formation[4], '任意助战保存、导入、再次导出后语义不变');

const grandRoundtrip = structuredClone(job);
grandRoundtrip.formation[0] = {
  ...grandRoundtrip.formation[0],
  support: true,
  supportRequired: true,
  grandRequired: true,
  grandCe: { top: ['自由礼装一', '自由礼装二'], middle: '牵绊礼装', bottom: ['增加系礼装'] },
  grandCeIds: { top: [9403520, 9400480], middle: 9300010, bottom: [9409999] },
  grandBondEffect: 'original',
};
let grandNextId = 400;
const grandApplied = jobModule.applyFormation(grandRoundtrip, jobModule.team.map((member) => ({ ...member })), jobModule.team,
  () => `grand-member-${grandNextId++}`);
const grandSnapshot = jobModule.jobToSnapshot(grandRoundtrip, grandApplied.members, jobModule.mysticCodes[0]).snapshot;
const grandSaved = jobModule.buildJobFile({ members: grandApplied.members, mystic: jobModule.mysticCodes[0], fallback: grandRoundtrip.strategy,
  fallbackByWave: { 1: null, 2: null, 3: null }, snapshot: grandSnapshot, name: grandRoundtrip.name, base: grandRoundtrip });
assert.deepEqual(grandSaved.formation[0].grandCeIds.top, [9403520, 9400480], '冠位槽位 1 多选必须原样保存');
assert.deepEqual(grandSaved.formation[0].grandCeIds.bottom, [9409999], '冠位槽位 3 多选必须原样保存');
assert.equal(grandSaved.formation[0].grandBondEffect, 'original', '牵绊原本效果必须独立保存');
assert.equal(grandSaved.formation[0].grandCeIds.middle, 9300010, '旧牵绊礼装身份条件必须保留且不被猜测为效果模式');

const legacyGrand = structuredClone(grandRoundtrip);
delete legacyGrand.formation[0].grandBondEffect;
legacyGrand.formation[0].grandCeIds.top = 9403520;
legacyGrand.formation[0].grandCe.top = '自由礼装一';
const legacyApplied = jobModule.applyFormation(legacyGrand, jobModule.team.map((member) => ({ ...member })), jobModule.team,
  () => `legacy-grand-${grandNextId++}`);
assert.deepEqual(legacyApplied.members[0].grandCeTop.map((equip) => equip.id), [9403520], '旧单值必须归一为单元素候选集');
assert.equal(legacyApplied.members[0].grandBondEffect, undefined, '旧牵绊礼装 ID 不得被猜测为原本效果或 NP50%');

const movedSpecified = jobModule.moveSupportMarker(sparseApplied.members, 0, 2);
assert.equal(movedSpecified[0].support, false, '指定助战标记移走后，原从者必须保留并变成自有从者');
assert.equal(movedSpecified[0].ceId, undefined, '助战筛选条件必须随标记离开原槽');
assert.equal(movedSpecified[2].support, true, '目标从者必须成为助战');
assert.equal(movedSpecified[2].supportRequired, true, '指定助战移到从者卡后必须保持指定身份');
assert.equal(movedSpecified[2].name, '奥伯龙', '助战标记拖动不得交换双方从者');
assert.equal(movedSpecified[2].ceId, 9403520, '助战礼装条件必须随标记移动');
assert.equal(movedSpecified[2].memberInstanceId, sparseApplied.members[2].memberInstanceId,
  '助战标记拖动必须保留目标从者标识，使操作序列仍归属原从者');

const movedToEmpty = jobModule.moveSupportMarker(sparseApplied.members, 0, 4);
assert.equal(movedToEmpty[0].support, false, '指定助战移到空槽后原从者仍保留为自有从者');
assert.equal(movedToEmpty[4].support, true, '空槽必须接收唯一助战标记');
assert.equal(movedToEmpty[4].supportRequired, false, '指定助战移到空槽后必须变成任意助战');
assert.equal(movedToEmpty[4].ceId, 9403520, '任意助战仍保留移动过来的礼装条件');

const anySource = jobModule.emptyServant(true);
anySource.ce = '午茶';
anySource.ceId = 9403520;
const anyMoveMembers = sparseApplied.members.map((member, index) => index === 0 || index === 4
  ? (index === 4 ? anySource : { ...member, support: false, supportRequired: false })
  : { ...member });
const movedAnyToServant = jobModule.moveSupportMarker(anyMoveMembers, 4, 2);
assert.equal(movedAnyToServant[2].supportRequired, true, '任意助战移到从者卡后必须变成该从者的指定助战');
assert.equal(movedAnyToServant[4].support, false, '任意助战移到从者卡后原槽必须变成普通空槽');
assert.equal(movedAnyToServant[4].ceId, undefined, '原空槽不得残留礼装条件');
const movedAnyToEmpty = jobModule.moveSupportMarker(anyMoveMembers, 4, 5);
assert.equal(movedAnyToEmpty[5].supportRequired, false, '任意助战在空槽之间移动必须保持任意语义');
assert.equal(movedAnyToEmpty[5].ceId, 9403520, '任意助战移动必须保留礼装条件');

const multiSupportJob = structuredClone(job);
multiSupportJob.formation = [
  { slot: 0, name: '娄希', support: true, supportRequired: true },
  { slot: 1, name: '', support: true, supportRequired: false, ceId: 9403520 },
];
const multiSupportDiagnostics = jobModule.inspectUnsupportedJob(multiSupportJob)
  .filter((diagnostic) => diagnostic.path.startsWith('$.formation'));
assert.deepEqual(multiSupportDiagnostics.map((diagnostic) => diagnostic.path), ['$.formation[1].support'],
  '导入出现两个助战槽时必须启动前拒绝并指出第二个槽位');

const importTdSelection = (svtId, selected, options) => {
  const converted = jobModule.convertChaldeaTeam({
    id: 1,
    data: {
      team: { onFieldSvts: [{ svtId }], backupSvts: [] },
      actions: [{ type: 'skill', svt: 0, skill: 2 }],
      delegate: { tdTypeChanges: [selected] },
    },
  }, { [svtId]: { id: svtId, name: String(svtId), classLabel: '' } }, undefined, {
    [svtId]: { id: svtId, skills: [{ num: 3, secondarySelection: { type: 'noblePhantasmCardType', label: '宝具变体', options } }] },
  });
  return converted.waves[0].turns[0].actions[0].secondarySelection;
};
assert.deepEqual(importTdSelection(200100, 2, [{ value: 1, label: '蓝卡宝具' }, { value: 2, label: '红卡宝具' }]), {
  type: 'noblePhantasmCardType', index: 1, value: 2, label: '红卡宝具',
  options: [{ value: 1, label: '蓝卡宝具' }, { value: 2, label: '红卡宝具' }],
}, 'Chaldea 导入卫宫必须保留两项与真实画面顺序');
assert.deepEqual(importTdSelection(1100900, 1, [{ value: 3, label: '绿卡宝具' }, { value: 1, label: '蓝卡宝具' }, { value: 2, label: '红卡宝具' }]), {
  type: 'noblePhantasmCardType', index: 1, value: 1, label: '蓝卡宝具',
  options: [{ value: 3, label: '绿卡宝具' }, { value: 1, label: '蓝卡宝具' }, { value: 2, label: '红卡宝具' }],
}, 'Chaldea 导入太空伊什塔尔必须按 Q/A/B 画面顺序保存');
assert.deepEqual(importTdSelection(2300600, 2, [{ value: 1, label: '攻击类型' }, { value: 2, label: '防御类型' }]), {
  type: 'noblePhantasmCardType', index: 1, value: 2, label: '防御类型',
  options: [{ value: 1, label: '攻击类型' }, { value: 2, label: '防御类型' }],
}, 'Chaldea 导入 BB 迪拜必须保存攻击/防御语义');
assert.throws(() => jobModule.convertChaldeaTeam({
  id: 1,
  data: {
    team: { onFieldSvts: [{ svtId: 2501100 }], backupSvts: [] },
    actions: [{ type: 'skill', svt: 0, skill: 0 }],
    delegate: { skillActSelectSelections: [null] },
  },
}, { 2501100: { id: 2501100, name: '库库尔坎', classLabel: '' } }, undefined, {
  2501100: { id: 2501100, skills: [{ num: 1, secondarySelection: { type: 'selectAddInfo', label: '耗星', options: [{ value: 0, label: '不消耗' }, { value: 1, label: '消耗10个' }] } }] },
}), /缺少有效的技能追加选择/, 'Chaldea 空选择不得静默改成第 0 项');

const autoFillSource = jobModule.parseJobFile(fs.readFileSync(
  new URL('../jobs/哈贝特洛特、谜之代行者C.I.E.L、光之高扬斯卡娅.json', import.meta.url), 'utf8',
));
const toChaldeaServant = (entry) => ({
  svtId: entry.svtId,
  limitCount: entry.limitCount,
  tdId: entry.npId,
  ...(entry.support ? { supportType: 'friend' } : {}),
});
const autoFillTeam = {
  id: autoFillSource.provenance.teamId,
  questId: autoFillSource.provenance.questId,
  data: {
    team: {
      mysticCode: { mysticCodeId: 40 },
      onFieldSvts: autoFillSource.formation.slice(0, 3).map(toChaldeaServant),
      backupSvts: autoFillSource.formation.slice(3).map((entry) => entry.svtId === undefined ? null : toChaldeaServant(entry)),
    },
    actions: autoFillSource.provenance.actions,
    delegate: autoFillSource.provenance.delegate,
  },
};
const autoFillCatalog = Object.fromEntries(autoFillSource.formation.filter((entry) => entry.svtId !== undefined)
  .map((entry) => [entry.svtId, { id: entry.svtId, name: entry.name, classLabel: entry.role }]));
const autoFillConverted = jobModule.convertChaldeaTeam(autoFillTeam, autoFillCatalog, undefined, {
  404200: { id: 404200, skills: [
    { num: 1, name: '幸运的纺线 A', target: 'ally' },
    { num: 2, name: '速缝的纺线 B', target: 'self' },
    { num: 3, name: '新娘的守护者 EX', target: 'ally', plannedEffects: [{ kind: 'retreat', target: 'self', timing: 'endTurn', rate: 5000 }] },
  ] },
  500800: { id: 500800, skills: [
    { num: 1, name: '梦幻魅力 A', target: 'allAllies' },
    { num: 2, name: '幻术 A', target: 'allAllies' },
    { num: 2, name: '幻术 A+', target: 'allAllies', condQuestId: 94099421, priority: 2 },
    { num: 3, name: '英雄塑造 EX', target: 'ally' },
  ] },
});
assert.equal(autoFillConverted.strategy.allowNp, false, 'Chaldea 导入的补刀策略默认不得自动使用宝具');
const replacementSkills = autoFillConverted.waves.slice(1).flatMap((wave) => wave.turns)
  .flatMap((turn) => turn.actions).filter((action) => action.kind === 'skill' && action.memberSlot === 0);
assert.deepEqual(replacementSkills.map((action) => action.memberSlot), [], '哈贝特洛特回合结束退场后不得继续接收位置 0 的技能');
const merlinSkills = autoFillConverted.waves.slice(1).flatMap((wave) => wave.turns)
  .flatMap((turn) => turn.actions).filter((action) => action.kind === 'skill' && action.memberSlot === 3);
assert.deepEqual(merlinSkills.map((action) => ({ skill: action.skill, title: action.title })), [
  { skill: 0, title: '梅林 · 梦幻魅力 A' },
  { skill: 1, title: '梅林 · 幻术 A+' },
  { skill: 2, title: '梅林 · 英雄塑造 EX' },
], '第二面与第三面的位置 0 技能必须使用图库中梅林的真实技能名称与索引');
assert.deepEqual(merlinSkills.map((action) => action.playerTargetSlot), [undefined, undefined, 1],
  '补位后只保留单体己方技能目标；全体技能不得要求额外的目标选择');
const habeSkills = autoFillConverted.waves[0].turns[0].actions.filter((action) => action.kind === 'skill');
assert.equal(habeSkills[0].playerTargetSlot, undefined, '自身技能不得复制 Chaldea 模拟上下文中的 playerTarget');
assert.equal(habeSkills[0].detail, '目标：自身', '自身技能必须显示真实目标类型');
assert.equal(habeSkills[1].playerTargetSlot, 1, '单体己方技能必须保留并映射实际目标');
const masterTargetConverted = jobModule.convertChaldeaTeam(autoFillTeam, autoFillCatalog, undefined, {
  404200: { id: 404200, skills: [
    { num: 2, name: '速缝的纺线 B', target: 'self' },
    { num: 3, name: '新娘的守护者 EX', target: 'ally', plannedEffects: [{ kind: 'retreat', target: 'self', timing: 'endTurn', rate: 5000 }] },
  ] },
}, ['ally', 'ally', 'ally']);
const masterTarget = masterTargetConverted.waves[2].turns[0].actions.find((action) => action.kind === 'master');
assert.equal(masterTarget.playerTargetSlot, 1, '御主单体技能必须按礼装图库保留目标，不能等待不存在的自动返回');
assert.equal(masterTarget.detail, '目标：谜之代行者C.I.E.L', '御主技能目标必须映射到当前前排的 C.I.E.L');

const manualChoices = jobModule.servantChoicesFromAtlas(plannedFrontlineAtlas.servants);
const manualHabet = manualChoices.find((member) => member.svtId === 404200);
const manualArash = manualChoices.find((member) => member.svtId === 201300);
assert.ok(manualHabet?.skills[2].plannedEffects?.some((effect) => effect.kind === 'retreat' && effect.timing === 'endTurn'),
  '真实 Atlas 手动选择哈贝特洛特后必须保留三技能的回合结束退场');
assert.ok(manualArash?.noblePhantasm?.plannedEffects?.some((effect) => effect.kind === 'retreat' && effect.timing === 'immediate'),
  '真实 Atlas 手动选择阿拉什后必须装配当前宝具及其立即退场');
assert.equal(manualArash?.npId, 201302, '手动选择必须装配当前优先级最高的宝具版本');
const manualDelayed = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
manualDelayed.applyEffects(0, manualHabet.skills[2].plannedEffects, 1);
assert.deepEqual([0, 1, 2].map((position) => manualDelayed.slotAt(position)), [0, 1, 2],
  '哈贝特洛特施放三技能的当前回合必须仍显示原前排');
manualDelayed.endTurn();
assert.deepEqual([0, 1, 2].map((position) => manualDelayed.slotAt(position)), [3, 1, 2],
  '哈贝特洛特三技能必须在回合边界消费首位候补');
const manualImmediate = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
manualImmediate.applyEffects(0, manualArash.noblePhantasm.plannedEffects);
assert.deepEqual([0, 1, 2].map((position) => manualImmediate.slotAt(position)), [0, 1, 2],
  '阿拉什宝具的当前回合必须仍显示行动者，不能立即补位');
manualImmediate.endTurn();
assert.deepEqual([0, 1, 2].map((position) => manualImmediate.slotAt(position)), [3, 1, 2],
  '阿拉什立即退场必须在回合边界移除并补位');
const immediateRetreatThenGuts = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
immediateRetreatThenGuts.applyEffects(0, [{ kind: 'retreat', target: 'self', timing: 'immediate', rate: 5000 }]);
immediateRetreatThenGuts.applyEffects(0, [{ kind: 'guts', target: 'self', timing: 'immediate', turns: 3, count: 1, rate: 1000 }]);
assert.equal(immediateRetreatThenGuts.slotAt(0), 0, '立即退场后的当前回合必须仍显示行动者');
immediateRetreatThenGuts.endTurn();
assert.deepEqual([0, 1, 2].map((position) => immediateRetreatThenGuts.slotAt(position)), [3, 1, 2],
  '立即退场后才施加的毅力不得追溯取消已经确定的退场');
assert.deepEqual(immediateRetreatThenGuts.reserveSlots, [4, 5], '立即退场后施加毅力不得改变候补消费');
const gutsThenImmediateRetreat = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
gutsThenImmediateRetreat.applyEffects(0, [{ kind: 'guts', target: 'self', timing: 'immediate', turns: 3, count: 1, rate: 1000 }]);
gutsThenImmediateRetreat.applyEffects(0, [{ kind: 'retreat', target: 'self', timing: 'immediate', rate: 5000 }]);
gutsThenImmediateRetreat.endTurn();
assert.deepEqual([0, 1, 2].map((position) => gutsThenImmediateRetreat.slotAt(position)), [0, 1, 2],
  '立即退场前已有的毅力必须按动作顺序阻止退场');
assert.deepEqual(gutsThenImmediateRetreat.reserveSlots, [3, 4, 5], '已有毅力阻止立即退场时不得消费候补');
const delayedRetreatThenGuts = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
delayedRetreatThenGuts.applyEffects(0, [{ kind: 'retreat', target: 'self', timing: 'endTurn', turns: 1, rate: 5000 }]);
delayedRetreatThenGuts.applyEffects(0, [{ kind: 'guts', target: 'self', timing: 'immediate', turns: 3, count: 1, rate: 1000 }]);
delayedRetreatThenGuts.endTurn();
assert.deepEqual([0, 1, 2].map((position) => delayedRetreatThenGuts.slotAt(position)), [0, 1, 2],
  '回合结束退场必须在结算时检查之后施加的毅力');
assert.deepEqual(delayedRetreatThenGuts.reserveSlots, [3, 4, 5], '毅力阻止延迟退场时不得消费候补');

const projectedMembers = Array.from({ length: 6 }, (_, slot) => ({
  ...manualChoices.find((member) => member.svtId === 100100),
  memberInstanceId: `projected-${slot}`,
}));
projectedMembers[0] = { ...manualHabet, memberInstanceId: 'projected-0' };
const projectedHabetAction = {
  id: 1,
  kind: 'skill',
  title: '哈贝特洛特 · 新娘的守护者 EX',
  detail: '',
  icon: 'skill_00403',
  memberInstanceId: 'projected-0',
  playerTarget: 'projected-1',
  skill: 2,
};
const projectedCurrent = jobModule.projectPlannedFrontline(
  projectedMembers,
  { actionsBySlot: { '1-1': [projectedHabetAction] }, turnCountByWave: { 1: 2 }, waveCount: 1 },
  { wave: 1, turn: 1 },
);
assert.deepEqual([0, 1, 2].map((position) => projectedCurrent.slotAt(position)), [0, 1, 2],
  '操作序列当前回合必须保留哈贝特洛特与技能目标');
const projectedNext = jobModule.projectPlannedFrontline(
  projectedMembers,
  { actionsBySlot: { '1-1': [projectedHabetAction] }, turnCountByWave: { 1: 2 }, waveCount: 1 },
  { wave: 1, turn: 2 },
);
assert.deepEqual([0, 1, 2].map((position) => projectedNext.slotAt(position)), [3, 1, 2],
  '操作序列下一回合必须显示补位从者');
const projectedDeleted = jobModule.projectPlannedFrontline(
  projectedMembers,
  { actionsBySlot: { '1-1': [] }, turnCountByWave: { 1: 2 }, waveCount: 1 },
  { wave: 1, turn: 2 },
);
assert.deepEqual([0, 1, 2].map((position) => projectedDeleted.slotAt(position)), [0, 1, 2],
  '删除退场动作后必须从初始编队纯重算，不能残留旧补位');

const unavailableHabet = jobModule.assembleServantAssets(manualHabet, undefined, 4, {
  atlasAvailable: false,
  placeholder: true,
});
assert.ok(unavailableHabet.skills.every((skill) => skill.plannedEffects === undefined),
  '图库不可用后不得继续沿用旧区服或旧资源的技能退场效果');
assert.equal(unavailableHabet.noblePhantasm, undefined, '图库不可用后不得保留陈旧宝具定义');
const partiallyLoadedHabet = jobModule.assembleServantAssets(manualHabet, undefined, 4, {
  atlasAvailable: true,
  placeholder: true,
});
assert.ok(partiallyLoadedHabet.skills.every((skill) => skill.plannedEffects === undefined),
  '图库已加载但当前从者定义缺失时同样不得沿用旧计划效果');
const unavailableMembers = projectedMembers.map((member, slot) => slot === 0 ? { ...unavailableHabet, memberInstanceId: 'projected-0' } : member);
const unavailableProjection = jobModule.projectPlannedFrontline(
  unavailableMembers,
  { actionsBySlot: { '1-1': [projectedHabetAction] }, turnCountByWave: { 1: 2 }, waveCount: 1 },
  { wave: 1, turn: 2 },
);
assert.deepEqual([0, 1, 2].map((position) => unavailableProjection.slotAt(position)), [0, 1, 2],
  '图库不完整时不得按旧效果猜测退场');
assert.ok(unavailableProjection.diagnostics.some((diagnostic) => diagnostic.includes('图库') && diagnostic.includes('人工核对')),
  '图库不完整时必须给出需要人工核对的计划前排诊断');
const partiallyLoadedMembers = projectedMembers.map((member, slot) => slot === 0 ? { ...partiallyLoadedHabet, memberInstanceId: 'projected-0' } : member);
const partiallyLoadedProjection = jobModule.projectPlannedFrontline(
  partiallyLoadedMembers,
  { actionsBySlot: { '1-1': [projectedHabetAction] }, turnCountByWave: { 1: 2 }, waveCount: 1 },
  { wave: 1, turn: 2 },
);
assert.deepEqual([0, 1, 2].map((position) => partiallyLoadedProjection.slotAt(position)), [0, 1, 2],
  '图库已加载但从者定义缺失时不得猜测退场');
assert.ok(partiallyLoadedProjection.diagnostics.some((diagnostic) => diagnostic.includes('图库') && diagnostic.includes('人工核对')),
  '部分图库定义缺失时必须给出需要人工核对的计划前排诊断');
const habetAsset = plannedFrontlineAtlas.servants.find((servant) => servant.id === 404200);
const emptySkillListHabet = jobModule.assembleServantAssets(manualHabet, { ...habetAsset, skills: [] }, 4, { placeholder: true });
assert.ok(emptySkillListHabet.skills.every((skill) => skill.plannedEffects === undefined),
  'Atlas 技能列表为空时不得沿用旧技能计划效果');
const emptySkillListMembers = projectedMembers.map((member, slot) => slot === 0 ? { ...emptySkillListHabet, memberInstanceId: 'projected-0' } : member);
const emptySkillListProjection = jobModule.projectPlannedFrontline(
  emptySkillListMembers,
  { actionsBySlot: { '1-1': [projectedHabetAction] }, turnCountByWave: { 1: 2 }, waveCount: 1 },
  { wave: 1, turn: 2 },
);
assert.deepEqual([0, 1, 2].map((position) => emptySkillListProjection.slotAt(position)), [0, 1, 2],
  'Atlas 技能列表为空时不得把占位技能当作已解析定义推演退场');
assert.ok(emptySkillListProjection.diagnostics.some((diagnostic) => diagnostic.includes('图库') && diagnostic.includes('人工核对')),
  'Atlas 从者存在但技能列表为空时必须诊断技能定义未解析');
const incompleteNpArashAsset = plannedFrontlineAtlas.servants.find((servant) => servant.id === 201300);
const emptyNpListArash = jobModule.assembleServantAssets(manualArash, { ...incompleteNpArashAsset, noblePhantasms: [] }, 4, { placeholder: true });
const emptyNpListMembers = projectedMembers.map((member, slot) => slot === 0 ? { ...emptyNpListArash, memberInstanceId: 'projected-0' } : member);
const emptyNpListProjection = jobModule.projectPlannedFrontline(
  emptyNpListMembers,
  {
    actionsBySlot: { '1-1': [{ id: 1, kind: 'attack', title: '阿拉什 · 宝具', detail: '', icon: 'buster', memberInstanceId: 'projected-0' }] },
    turnCountByWave: { 1: 2 },
    waveCount: 1,
  },
  { wave: 1, turn: 2 },
);
assert.ok(emptyNpListProjection.diagnostics.some((diagnostic) => diagnostic.includes('图库') && diagnostic.includes('人工核对')),
  'Atlas 从者存在但宝具列表为空时必须诊断宝具定义未解析');

const retreatCases = [
  { id: 201300, source: 'noblePhantasm', turns: 1, expected: [3, 1, 2] },
  { id: 204100, source: 'noblePhantasm', turns: 1, expected: [3, 1, 2] },
  { id: 205300, source: 'noblePhantasm', turns: 1, expected: [3, 1, 2] },
  { id: 404200, source: 'skill', turns: 1, expected: [3, 1, 2] },
  { id: 502100, source: 'skill', turns: 1, expected: [3, 1, 2] },
  { id: 504400, source: 'noblePhantasm', turns: 1, expected: [0, 3, 2] },
  { id: 704900, source: 'noblePhantasm', turns: 1, expected: [3, 1, 2] },
  { id: 1100100, source: 'skill', turns: 5, expected: [0, 1, 2] },
  { id: 1102100, source: 'noblePhantasm', turns: 1, expected: [3, 1, 2] },
];
for (const testCase of retreatCases) {
  const member = manualChoices.find((choice) => choice.svtId === testCase.id);
  const definition = testCase.source === 'skill' ? member?.skills[2] : member?.noblePhantasm;
  assert.ok(definition?.plannedEffects?.some((effect) => effect.kind === 'retreat'),
    `${member?.name ?? testCase.id} 的当前图库定义必须包含退场效果`);
  const plan = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
  plan.applyEffects(0, definition.plannedEffects, 1);
  assert.deepEqual([0, 1, 2].map((position) => plan.slotAt(position)), [0, 1, 2],
    `${member.name} 退场动作的当前回合必须保留所有行动者与目标`);
  for (let turn = 0; turn < testCase.turns; turn++) plan.endTurn();
  assert.deepEqual([0, 1, 2].map((position) => plan.slotAt(position)), testCase.expected,
    `${member.name} 必须按当前技能或宝具效果在正确回合边界补位`);
}
const angraAsset = plannedFrontlineAtlas.servants.find((servant) => servant.id === 1100100);
const angraOriginal = jobModule.assembleServantAssets(
  manualChoices.find((member) => member.svtId === 1100100),
  { ...angraAsset, skills: angraAsset.skills.filter((skill) => (skill.priority ?? 0) === 1) },
  4,
);
const angraOriginalPlan = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
angraOriginalPlan.applyEffects(0, angraOriginal.skills[2].plannedEffects);
for (let turn = 0; turn < 5; turn++) angraOriginalPlan.endTurn();
assert.deepEqual([0, 1, 2].map((position) => angraOriginalPlan.slotAt(position)), [3, 1, 2],
  '安哥拉曼纽不带毅力选项的旧版当前定义必须在五回合后退场');
const ordinaryPlan = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
const ordinary = manualChoices.find((member) => member.svtId === 100100);
ordinaryPlan.applyEffects(0, ordinary.noblePhantasm.plannedEffects);
ordinaryPlan.endTurn();
assert.deepEqual([0, 1, 2].map((position) => ordinaryPlan.slotAt(position)), [0, 1, 2],
  '普通无退场宝具不得改变计划前排');
assert.deepEqual(ordinaryPlan.reserveSlots, [3, 4, 5], '普通从者不得消费候补');

const chenGong = manualChoices.find((member) => member.svtId === 504400);
for (const testCase of [
  { actor: 0, expected: [0, 3, 2], label: '最左侧' },
  { actor: 1, expected: [3, 1, 2], label: '中间' },
  { actor: 2, expected: [3, 1, 2], label: '最右侧' },
]) {
  const plan = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
  plan.applyEffects(testCase.actor, chenGong.noblePhantasm.plannedEffects, 2);
  plan.endTurn();
  assert.deepEqual([0, 1, 2].map((position) => plan.slotAt(position)), testCase.expected,
    `陈宫在${testCase.label}时必须献祭最左侧其他前排并留在原位置`);
  assert.deepEqual(plan.reserveSlots, [4, 5], '陈宫献祭只能消费一个首位候补');
}
const chenGongGuts = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
chenGongGuts.applyEffects(1, [{ kind: 'guts', target: 'self', timing: 'immediate', turns: 3, count: 1, rate: 1000 }]);
chenGongGuts.applyEffects(0, chenGong.noblePhantasm.plannedEffects);
chenGongGuts.endTurn();
assert.deepEqual([0, 1, 2].map((position) => chenGongGuts.slotAt(position)), [0, 1, 2],
  '陈宫献祭目标因毅力留下时不得移除目标或陈宫');
assert.deepEqual(chenGongGuts.reserveSlots, [3, 4, 5], '毅力阻止献祭时不得消费候补');
const chenGongNoTarget = new jobModule.PlannedFrontline([0], [3]);
chenGongNoTarget.applyEffects(0, chenGong.noblePhantasm.plannedEffects);
chenGongNoTarget.endTurn();
assert.equal(chenGongNoTarget.slotAt(0), 0, '没有其他可献祭对象时不得移除陈宫');
assert.deepEqual(chenGongNoTarget.reserveSlots, [3], '没有献祭对象时不得消费候补');
assert.ok(chenGongNoTarget.diagnostics.some((diagnostic) => diagnostic.includes('无法确认退场对象')),
  '没有其他可献祭对象时必须给出诊断');
const chenGongNoReserve = new jobModule.PlannedFrontline([0, 1, 2], []);
chenGongNoReserve.applyEffects(2, chenGong.noblePhantasm.plannedEffects);
chenGongNoReserve.endTurn();
assert.deepEqual([0, 1, 2].map((position) => chenGongNoReserve.slotAt(position)), [undefined, 1, 2],
  '陈宫献祭候补耗尽时保留不完整目标位置且陈宫留场');
assert.ok(chenGongNoReserve.diagnostics.some((diagnostic) => diagnostic.includes('没有可用候补')),
  '陈宫献祭候补不足必须形成诊断');

const arashAsset = plannedFrontlineAtlas.servants.find((servant) => servant.id === 201300);
const decoratedArash = {
  ...manualArash,
  level: 'Lv. 80',
  ce: '测试礼装',
  ceId: 9300010,
  ceImage: '/test-ce.png',
  support: true,
  supportRequired: true,
};
const ascendedArash = jobModule.assembleServantAssets(decoratedArash, {
  ...arashAsset,
  ascensionAssets: { 3: { face: '/stage-3-face.png', card: '/stage-3-card.png' } },
}, 3);
assert.equal(ascendedArash.image, '/stage-3-face.png', '再临切换必须使用当前再临头像');
assert.equal(ascendedArash.art, '/stage-3-card.png', '再临切换必须使用当前再临卡面');
assert.equal(ascendedArash.ce, '测试礼装', '共享装配必须保留概念礼装');
assert.equal(ascendedArash.ceId, 9300010, '共享装配必须保留概念礼装 ID');
assert.equal(ascendedArash.ceImage, '/test-ce.png', '共享装配必须保留概念礼装图像');
assert.equal(ascendedArash.level, 'Lv. 80', '共享装配必须保留等级显示');
assert.equal(ascendedArash.support, true, '共享装配必须保留助战标记');
assert.deepEqual(ascendedArash.noblePhantasm.plannedEffects, manualArash.noblePhantasm.plannedEffects,
  '再临切换后必须保留当前宝具退场效果');
const reloadedArash = jobModule.assembleServantAssets(ascendedArash, {
  ...arashAsset,
  face: '/reloaded-face.png',
  card: '/reloaded-card.png',
}, 4);
assert.equal(reloadedArash.image, '/reloaded-face.png', '资源刷新必须使用新区服或新资源头像');
assert.equal(reloadedArash.art, '/reloaded-card.png', '资源刷新必须使用新区服或新资源卡面');
assert.deepEqual(reloadedArash.skills.map((skill) => skill.plannedEffects), manualArash.skills.map((skill) => skill.plannedEffects),
  '资源刷新后技能计划效果必须与手动选择一致');
assert.deepEqual(reloadedArash.noblePhantasm, manualArash.noblePhantasm,
  '资源刷新后当前宝具必须与手动选择一致');
const updatedArashAsset = {
  ...arashAsset,
  noblePhantasms: [
    ...arashAsset.noblePhantasms,
    { id: 201399, name: '资源更新后的当前宝具', card: 'buster', priority: 1000 },
  ],
};
const refreshedDefaultArash = jobModule.assembleServantAssets(manualArash, updatedArashAsset, 4);
assert.equal(refreshedDefaultArash.npId, 201399, '未显式选择宝具时资源刷新必须采用更新后的当前默认宝具');
assert.equal(refreshedDefaultArash.noblePhantasm.id, 201399, '非显式宝具选择必须同步装配更新后的默认宝具定义');
const explicitlySelectedDefaultArash = jobModule.assembleServantAssets(manualArash, arashAsset, 4, { npId: manualArash.npId });
const refreshedExplicitArash = jobModule.assembleServantAssets(explicitlySelectedDefaultArash, updatedArashAsset, 4);
assert.equal(refreshedExplicitArash.npId, 201302, '用户显式选择的旧默认宝具必须在资源引入新默认后保留');
assert.equal(refreshedExplicitArash.noblePhantasm.id, 201302, '显式宝具选择的定义必须跨资源刷新保留');
const nonDefaultNpJob = structuredClone(job);
nonDefaultNpJob.formation = [{
  slot: 0,
  name: arashAsset.name,
  role: arashAsset.classLabel,
  svtId: arashAsset.id,
  limitCount: 4,
  npId: 201301,
}];
let nonDefaultNpImportId = 1;
const nonDefaultNpImported = jobModule.applyFormation(
  nonDefaultNpJob,
  [],
  [],
  () => `non-default-np-${nonDefaultNpImportId++}`,
  (name, role) => plannedFrontlineAtlas.servants.find((servant) => servant.name === name && servant.classLabel === role),
).members[0];
assert.equal(nonDefaultNpImported.npId, 201301, '作业导入必须装配明确选择的非默认宝具');
const nonDefaultNpReloaded = jobModule.assembleServantAssets(nonDefaultNpImported, arashAsset, 4);
assert.equal(nonDefaultNpReloaded.npId, 201301, '资源刷新不得把导入的非默认宝具静默改成最高优先级版本');
assert.equal(nonDefaultNpReloaded.noblePhantasm.id, 201301, '资源刷新必须保留非默认宝具定义');
const nonDefaultNpAscended = jobModule.assembleServantAssets(nonDefaultNpImported, arashAsset, 3);
assert.equal(nonDefaultNpAscended.npId, 201301, '再临切换不得把导入的非默认宝具静默改成最高优先级版本');
assert.equal(nonDefaultNpAscended.noblePhantasm.id, 201301, '再临切换必须保留非默认宝具定义');
const ascensionDependentAsset = {
  id: 800100,
  name: '再临宝具切换测试从者',
  classLabel: 'Lancer',
  type: 'normal',
  collectionNo: 9999,
  skills: [],
  noblePhantasms: [
    { id: 800104, priority: 1 },
    { id: 800106, priority: 2 },
    { id: 800197, priority: 3 },
  ],
};
const ascensionDependentChoice = jobModule.servantChoicesFromAtlas([ascensionDependentAsset])[0];
assert.equal(ascensionDependentChoice.npId, 800197, '手动选择必须装配第四再临的当前宝具');
const ascensionDependentThird = jobModule.assembleServantAssets(ascensionDependentChoice, ascensionDependentAsset, 3);
assert.equal(ascensionDependentThird.npId, 800106, '未显式选择非默认宝具时再临切换必须更新再临相关当前宝具');
assert.equal(ascensionDependentThird.noblePhantasm.id, 800106, '再临相关当前宝具定义必须随有效再临阶段更新');
const atlasImportJob = structuredClone(job);
atlasImportJob.formation = plannedFrontlineAtlas.servants.slice(0, 6).map((servant, slot) => ({
  slot,
  name: servant.name,
  role: servant.classLabel,
  svtId: servant.id,
  limitCount: 4,
  npId: servant.noblePhantasms?.reduce((selected, np) => (np.priority ?? 0) > (selected.priority ?? 0) ? np : selected)?.id,
}));
let atlasImportId = 1;
const atlasImported = jobModule.applyFormation(
  atlasImportJob,
  [],
  [],
  () => `atlas-import-${atlasImportId++}`,
  (name, role) => plannedFrontlineAtlas.servants.find((servant) => servant.name === name && servant.classLabel === role),
);
atlasImported.members.slice(0, 6).forEach((member, slot) => {
  const selected = manualChoices.find((choice) => choice.svtId === member.svtId);
  assert.deepEqual(member.skills.map((skill) => skill.plannedEffects), selected.skills.map((skill) => skill.plannedEffects),
    `作业导入槽位 ${slot + 1} 必须与手动选择共用技能计划效果`);
  assert.deepEqual(member.noblePhantasm, selected.noblePhantasm,
    `作业导入槽位 ${slot + 1} 必须与手动选择共用当前宝具`);
  assert.equal(member.placeholder, true, '没有内置卡目录匹配时仍需保留原有占位从者行为');
});
const importedPlaceholderAction = {
  id: 1,
  kind: 'attack',
  title: '阿拉什 · 流星一条',
  detail: '',
  icon: 'buster',
  memberInstanceId: atlasImported.members[1].memberInstanceId,
};
const importedPlaceholderProjection = jobModule.projectPlannedFrontline(
  atlasImported.members,
  { actionsBySlot: { '1-1': [importedPlaceholderAction] }, turnCountByWave: { 1: 2 }, waveCount: 1 },
  { wave: 1, turn: 2 },
);
assert.deepEqual([0, 1, 2].map((position) => importedPlaceholderProjection.slotAt(position)), [0, 3, 2],
  '占位显示的作业导入从者仍必须按已解析的真实 Atlas 宝具定义推演');
assert.ok(!importedPlaceholderProjection.diagnostics.some((diagnostic) => diagnostic.includes('图库技能或宝具定义不完整')),
  '占位显示不得让完整 Atlas 定义产生误诊断');

const plannedFrontline = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
assert.equal(plannedFrontline.orderChange(1, 3), true, '主动换人仍必须交换当前前排与候补');
plannedFrontline.retreat(0);
plannedFrontline.retreat(3);
plannedFrontline.retreat(2);
assert.deepEqual([0, 1, 2].map((position) => plannedFrontline.slotAt(position)), [1, 4, 5],
  '主动换下者占据换入者的候补位置，连续补位必须按该当前顺序消费且不得重复');
plannedFrontline.retreat(1);
assert.equal(plannedFrontline.slotAt(0), undefined, '候补耗尽后必须保留不完整前排，不得复用已退场从者');
assert.deepEqual(plannedFrontline.diagnostics, ['槽位 2 退场后没有可用候补，计划前排不完整'],
  '候补不足必须形成可诊断状态');

const arashConverted = jobModule.convertChaldeaTeam({
  id: 1,
  data: {
    team: {
      onFieldSvts: [{ svtId: 201300, tdId: 201301 }, { svtId: 900001 }, { svtId: 900002 }],
      backupSvts: [{ svtId: 900003 }],
    },
    actions: [
      { type: 'attack', attacks: [{ svt: 0, card: -1, cardType: 2, isTD: true }] },
      { type: 'skill', svt: 0, skill: 0, options: { playerTarget: 0 } },
    ],
  },
}, {
  201300: { id: 201300, name: '阿拉什', classLabel: 'Archer' },
  900001: { id: 900001, name: '前排二', classLabel: '' },
  900002: { id: 900002, name: '前排三', classLabel: '' },
  900003: { id: 900003, name: '候补一', classLabel: '' },
}, undefined, {
  201300: { id: 201300, skills: [], noblePhantasms: [{
    id: 201301, plannedEffects: [{ kind: 'retreat', target: 'self', timing: 'immediate', rate: 5000 }],
  }] },
  900003: { id: 900003, skills: [{ num: 1, name: '候补技能' }] },
});
const arashSuccessor = arashConverted.waves[1].turns[0].actions[0];
assert.equal(arashSuccessor.memberSlot, 3, '阿拉什宝具的自我即死必须立即触发通用自动补位');
assert.equal(arashSuccessor.playerTargetSlot, 3, '自我退场后指向原位置 0 的目标也必须映射到补位从者');
assert.equal(arashSuccessor.title, '候补一 · 候补技能');

const arashActiveNpConverted = jobModule.convertChaldeaTeam({
  id: 11,
  data: {
    team: {
      onFieldSvts: [{ svtId: 201300 }, { svtId: 900001 }, { svtId: 900002 }],
      backupSvts: [{ svtId: 900003 }],
    },
    actions: [
      { type: 'attack', attacks: [{ svt: 0, card: -1, cardType: 2, isTD: true }] },
      { type: 'skill', svt: 0, skill: 0, options: { playerTarget: 0 } },
    ],
  },
}, {
  201300: { id: 201300, name: '阿拉什', classLabel: 'Archer' },
  900001: { id: 900001, name: '前排二', classLabel: '' },
  900002: { id: 900002, name: '前排三', classLabel: '' },
  900003: { id: 900003, name: '候补一', classLabel: '' },
}, undefined, {
  201300: plannedFrontlineAtlas.servants.find((servant) => servant.id === 201300),
  900003: { id: 900003, skills: [{ num: 1, name: '候补技能' }] },
});
assert.equal(arashActiveNpConverted.waves[1].turns[0].actions[0].memberSlot, 3,
  'Chaldea 未显式保存 tdId 时也必须按共享当前宝具定义推演退场');

const chenGongConverted = jobModule.convertChaldeaTeam({
  id: 2,
  data: {
    team: {
      onFieldSvts: [{ svtId: 504400, tdId: 504401 }, { svtId: 900001 }, { svtId: 900002 }],
      backupSvts: [{ svtId: 900003 }],
    },
    actions: [
      { type: 'attack', attacks: [{ svt: 0, card: -1, cardType: 1, isTD: true }] },
      { type: 'skill', svt: 1, skill: 0, options: { playerTarget: 1 } },
    ],
  },
}, {
  504400: { id: 504400, name: '陈宫', classLabel: 'Caster' },
  900001: { id: 900001, name: '牺牲目标', classLabel: '' },
  900002: { id: 900002, name: '前排三', classLabel: '' },
  900003: { id: 900003, name: '候补一', classLabel: '' },
}, undefined, {
  504400: { id: 504400, skills: [], noblePhantasms: [{
    id: 504401, plannedEffects: [{ kind: 'retreat', target: 'firstOtherAlly', timing: 'immediate', rate: 5000 }],
  }] },
  900003: { id: 900003, skills: [{ num: 1, name: '候补技能' }] },
});
assert.equal(chenGongConverted.waves[1].turns[0].actions[0].memberSlot, 3,
  '陈宫宝具必须按实际作用对象移除首位其他前排，而不是移除陈宫或按从者 ID 特判');
assert.equal(chenGongConverted.waves[0].turns[0].actions[0].memberSlot, 0, '使他人退场时行动者必须留在前排');

const gutsSource = {
  id: 3,
  data: {
    team: {
      onFieldSvts: [{ svtId: 504400, tdId: 504401 }, { svtId: 900001 }, { svtId: 900002 }],
      backupSvts: [{ svtId: 900003 }],
    },
    actions: [
      { type: 'skill', svt: 1, skill: 0, options: { playerTarget: 1 } },
      { type: 'attack', attacks: [{ svt: 0, card: -1, cardType: 1, isTD: true }] },
      { type: 'skill', svt: 1, skill: 0, options: { playerTarget: 1 } },
    ],
  },
};
const gutsCatalog = {
  504400: { id: 504400, name: '陈宫', classLabel: 'Caster' },
  900001: { id: 900001, name: '毅力目标', classLabel: '' },
  900002: { id: 900002, name: '前排三', classLabel: '' },
  900003: { id: 900003, name: '候补一', classLabel: '' },
};
const gutsConverted = jobModule.convertChaldeaTeam(gutsSource, gutsCatalog, undefined, {
  504400: { id: 504400, skills: [], noblePhantasms: [{
    id: 504401, plannedEffects: [{ kind: 'retreat', target: 'firstOtherAlly', timing: 'immediate', rate: 5000 }],
  }] },
  900001: { id: 900001, skills: [{ num: 1, name: '毅力', plannedEffects: [{ kind: 'guts', target: 'self', timing: 'immediate', rate: 1000, turns: 3, count: 1 }] }] },
  900003: { id: 900003, skills: [{ num: 1, name: '候补技能' }] },
});
assert.equal(gutsConverted.waves[1].turns[0].actions[0].memberSlot, 1, '目标仍有毅力时不得推演退场与自动补位');

const conditionalSource = { ...gutsSource, data: { ...gutsSource.data, actions: gutsSource.data.actions.slice(1) } };
const conditionalConverted = jobModule.convertChaldeaTeam(conditionalSource, gutsCatalog, undefined, {
  504400: { id: 504400, skills: [], noblePhantasms: [{
    id: 504401, plannedEffects: [{ kind: 'retreat', target: 'firstOtherAlly', timing: 'immediate', rate: 5000, conditional: true }],
  }] },
  900001: { id: 900001, skills: [{ num: 1, name: '毅力', plannedEffects: [{ kind: 'guts', target: 'self', timing: 'immediate', rate: 1000, turns: 3, count: 1 }] }] },
  900003: { id: 900003, skills: [{ num: 1, name: '候补技能' }] },
});
assert.equal(conditionalConverted.waves[1].turns[0].actions[0].memberSlot, 1,
  '退场效果条件无法确认时不得推进计划前排');
assert.ok(conditionalConverted.warnings?.some((warning) => warning.includes('无法确认退场')),
  '源数据无法确认退场时必须保留作业并给出导入诊断');

const specialSwap = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
specialSwap.moveToBack(0);
assert.deepEqual([0, 1, 2].map((position) => specialSwap.slotAt(position)), [3, 1, 2],
  '特殊换位必须让首位候补继承行动者位置，并把行动者放到候补队尾');
specialSwap.orderChange(3, 0);
assert.deepEqual([0, 1, 2].map((position) => specialSwap.slotAt(position)), [0, 1, 2],
  '特殊换位后的主动换人必须使用最新前后排位置');

const craneConverted = jobModule.convertChaldeaTeam({
  id: 4,
  data: {
    team: {
      onFieldSvts: [{ svtId: 504600, tdId: 504601 }, { svtId: 900001 }, { svtId: 900002 }],
      backupSvts: [{ svtId: 900003 }],
    },
    actions: [
      { type: 'attack', attacks: [{ svt: 0, card: -1, cardType: 1, isTD: true }] },
      { type: 'skill', svt: 0, skill: 0, options: { playerTarget: 0 } },
    ],
  },
}, {
  504600: { id: 504600, name: '克莱恩小姐', classLabel: 'Caster' },
  900001: { id: 900001, name: '前排二', classLabel: '' },
  900002: { id: 900002, name: '前排三', classLabel: '' },
  900003: { id: 900003, name: '候补一', classLabel: '' },
}, undefined, {
  504600: { id: 504600, skills: [], noblePhantasms: [{
    id: 504601, plannedEffects: [{ kind: 'moveToBack', target: 'self', timing: 'immediate', rate: 1000 }],
  }] },
  900003: { id: 900003, skills: [{ num: 1, name: '候补技能' }] },
});
assert.equal(craneConverted.waves[1].turns[0].actions[0].memberSlot, 3,
  '克莱恩小姐宝具的特殊换位必须复用同一套前后排推演');

const multiRetreatConverted = jobModule.convertChaldeaTeam({
  id: 5,
  data: {
    team: {
      onFieldSvts: [{ svtId: 900000, tdId: 900009 }, { svtId: 900001 }, { svtId: 900002 }],
      backupSvts: [{ svtId: 900003 }, { svtId: 900004 }],
    },
    actions: [
      { type: 'attack', attacks: [{ svt: 0, card: -1, cardType: 1, isTD: true }] },
      { type: 'skill', svt: 1, skill: 0 },
      { type: 'skill', svt: 2, skill: 0 },
    ],
  },
}, Object.fromEntries([900000, 900001, 900002, 900003, 900004].map((id) => [id, { id, name: `从者${id}`, classLabel: '' }])), undefined, {
  900000: { id: 900000, skills: [], noblePhantasms: [{
    id: 900009, plannedEffects: [{ kind: 'retreat', target: 'otherAllies', timing: 'immediate', rate: 5000 }],
  }] },
  900003: { id: 900003, skills: [{ num: 1, name: '第一候补技能' }] },
  900004: { id: 900004, skills: [{ num: 1, name: '第二候补技能' }] },
});
assert.deepEqual(multiRetreatConverted.waves[1].turns[0].actions.map((action) => action.memberSlot), [3, 4],
  '多个退场对象必须按实际前排位置依次消费候补，且不得重复消费');

const delayedRetreat = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
delayedRetreat.applyEffects(0, [{ kind: 'retreat', target: 'self', timing: 'endTurn', turns: 2, rate: 1000 }]);
delayedRetreat.endTurn();
assert.equal(delayedRetreat.slotAt(0), 0, '两回合后退场不得在第一回合提前补位');
delayedRetreat.endTurn();
assert.equal(delayedRetreat.slotAt(0), 3, '延迟回合耗尽后必须补位');

const unknownRetreat = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
unknownRetreat.applyEffects(0, [{ kind: 'retreat', target: 'ally', timing: 'immediate', rate: 5000 }]);
assert.equal(unknownRetreat.slotAt(0), 0, '无法确认退场对象时不得擅自移除行动者');
assert.ok(unknownRetreat.diagnostics.some((diagnostic) => diagnostic.includes('无法确认退场对象')),
  '无法确认退场对象必须形成诊断');

const conditionalGuts = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
conditionalGuts.applyEffects(0, [
  { kind: 'guts', target: 'self', timing: 'immediate', turns: 1, count: 1, conditional: true },
  { kind: 'retreat', target: 'self', timing: 'immediate', rate: 5000 },
]);
conditionalGuts.endTurn();
assert.equal(conditionalGuts.slotAt(0), 0, '目标可能带有条件毅力时不得擅自推演退场');
assert.ok(conditionalGuts.diagnostics.some((diagnostic) => diagnostic.includes('毅力') && diagnostic.includes('人工核对')),
  '条件毅力阻止退场时必须给出人工核对诊断');

const probabilisticGuts = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
probabilisticGuts.applyEffects(0, [
  { kind: 'guts', target: 'self', timing: 'immediate', turns: 1, count: 1, rate: 500 },
  { kind: 'retreat', target: 'self', timing: 'immediate', rate: 5000 },
]);
probabilisticGuts.endTurn();
assert.equal(probabilisticGuts.slotAt(0), 0, '概率毅力仍必须按可能触发保留目标，不得擅自推演退场');
assert.deepEqual(probabilisticGuts.reserveSlots, [3, 4, 5], '概率毅力阻止退场时不得消费候补');
assert.ok(probabilisticGuts.diagnostics.some((diagnostic) => diagnostic.includes('毅力') && diagnostic.includes('人工核对')),
  '概率毅力阻止退场时必须给出人工核对诊断');

const unlimitedGuts = new jobModule.PlannedFrontline([0, 1, 2], [3, 4, 5]);
unlimitedGuts.applyEffects(0, [
  { kind: 'guts', target: 'self', timing: 'immediate', turns: 3, count: -1 },
  { kind: 'retreat', target: 'self', timing: 'immediate', rate: 5000 },
]);
unlimitedGuts.endTurn();
assert.equal(unlimitedGuts.slotAt(0), 0, 'Atlas Count=-1 的不限次数毅力必须持续阻止退场推演');

const missingEffectTarget = jobModule.convertChaldeaTeam({
  id: 6,
  data: {
    team: { onFieldSvts: [{ svtId: 900000 }, { svtId: 900001 }, { svtId: 900002 }], backupSvts: [{ svtId: 900003 }] },
    actions: [
      { type: 'skill', svt: 0, skill: 0 },
      { type: 'attack', attacks: [] },
      { type: 'skill', svt: 0, skill: 1 },
    ],
  },
}, Object.fromEntries([900000, 900001, 900002, 900003].map((id) => [id, { id, name: `从者${id}`, classLabel: '' }])), undefined, {
  900000: { id: 900000, skills: [
    { num: 1, plannedEffects: [{ kind: 'retreat', target: 'ally', timing: 'immediate', rate: 5000 }] },
    { num: 2 },
  ] },
});
assert.equal(missingEffectTarget.waves[1].turns[0].actions[0].memberSlot, 0,
  '指定他人退场缺少明确目标时不得把默认显示目标误当成实际退场对象');
assert.ok(missingEffectTarget.warnings?.some((warning) => warning.includes('无法确认退场对象')));

const exhaustedNp = jobModule.convertChaldeaTeam({
  id: 7,
  data: {
    team: { onFieldSvts: [{ svtId: 201300, tdId: 201301 }, { svtId: 900001 }, { svtId: 900002 }], backupSvts: [] },
    actions: [
      { type: 'attack', attacks: [{ svt: 0, card: -1, cardType: 2, isTD: true }] },
      { type: 'attack', attacks: [{ svt: 0, card: -1, cardType: 2, isTD: true }] },
    ],
  },
}, {
  201300: { id: 201300, name: '阿拉什', classLabel: 'Archer' },
  900001: { id: 900001, name: '前排二', classLabel: '' },
  900002: { id: 900002, name: '前排三', classLabel: '' },
}, undefined, {
  201300: { id: 201300, skills: [], noblePhantasms: [{ id: 201301, plannedEffects: [{ kind: 'retreat', target: 'self', timing: 'immediate', rate: 5000 }] }] },
});
assert.equal(exhaustedNp.waves[1].turns[0].actions[0].memberSlot, undefined,
  '候补耗尽后不得把后续宝具重新归给已退场从者');
assert.ok(exhaustedNp.warnings?.some((warning) => warning.includes('没有可用候补')));

console.log('作业加载与保存往返自检通过（含空槽归一、非法引用保留、六槽导出与 Chaldea 自动补位）');
