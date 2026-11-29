import assert from 'node:assert/strict';

export function plannedFrontlineEffects(item) {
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

function hasRetreat(servant) {
  return [...servant.skills ?? [], ...servant.noblePhantasms ?? []]
    .some((item) => item.plannedEffects?.some((effect) => effect.kind === 'retreat'));
}

export function assertPlannedFrontlineFixture(fixture, index, rawServants) {
  const currentById = new Map(index.servants.map((servant) => [servant.id, servant]));
  const rawById = new Map(rawServants.map((servant) => [servant.id, servant]));
  const fixtureRetreatIds = fixture.servants.filter(hasRetreat).map((servant) => servant.id).sort((left, right) => left - right);
  const currentRetreatIds = index.servants.filter(hasRetreat).map((servant) => servant.id).sort((left, right) => left - right);
  assert.deepEqual(fixtureRetreatIds, currentRetreatIds, '小夹具与完整索引的退场从者集合不一致');

  for (const fixtureServant of fixture.servants) {
    const current = currentById.get(fixtureServant.id);
    assert.ok(current, `小夹具从者 ${fixtureServant.id} 不在完整索引中`);
    assert.deepEqual(fixtureServant, current, `小夹具从者 ${fixtureServant.id} 与完整索引字段或值不一致`);
    const raw = rawById.get(fixtureServant.id);
    assert.ok(raw, `原始 Atlas 缺少小夹具从者 ${fixtureServant.id}`);
    for (const [kind, rawItems] of [['技能', raw.skills ?? []], ['宝具', raw.noblePhantasms ?? []]]) {
      const fixtureItems = kind === '技能' ? fixtureServant.skills ?? [] : fixtureServant.noblePhantasms ?? [];
      for (const item of fixtureItems.filter((candidate) => candidate.plannedEffects?.length)) {
        assert.ok(rawItems.some((candidate) => candidate.id === item.id),
          `夹具缺少从者 ${fixtureServant.id} 的${kind} ${item.id} 原始生成源`);
      }
      for (const rawItem of rawItems) {
        const item = fixtureItems.find((candidate) => candidate.id === rawItem.id);
        assert.ok(item, `小夹具缺少从者 ${fixtureServant.id} 的${kind} ${rawItem.id}`);
        assert.deepEqual(item.plannedEffects, plannedFrontlineEffects(rawItem),
          `从者 ${fixtureServant.id} 的${kind} ${item.id} 与 Atlas 生成规则漂移`);
      }
    }
  }
}
