import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import jobSchema from '../schemas/job-v1.schema.json' with { type: 'json' };

const root = fileURLToPath(new URL('../', import.meta.url));
const bundle = await build({
  stdin: {
    contents: "export * from './src/job.ts'; export { emptyServant, team, mysticCodes } from './src/data.ts'; export { dedupeJobDiagnostics, inspectUnsupportedJob } from './src/jobValidation.ts'; export { frontlineEntries, normalizeServantOrder } from './src/servantOrder.ts'; export { convertChaldeaTeam } from './src/chaldea.ts';",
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

console.log('作业加载与保存往返自检通过（含空槽归一、非法引用保留、六槽导出与既有格式回归）');
