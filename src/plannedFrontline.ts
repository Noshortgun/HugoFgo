import type { PlanSnapshot, Servant } from './types';

export type PlannedFrontlineSlot = number | null;
export type PlannedEffectTarget = 'self' | 'ally' | 'firstOtherAlly' | 'otherAllies' | 'allAllies';

export interface PlannedFrontlineEffect {
  kind: 'retreat' | 'guts' | 'moveToBack';
  target: PlannedEffectTarget;
  timing: 'immediate' | 'endTurn';
  rate?: number;
  turns?: number;
  count?: number;
  conditional?: boolean;
}

export class PlannedFrontline {
  private readonly frontline: PlannedFrontlineSlot[];
  private readonly reserve: number[];
  private pendingEffects: { slot: number; effect: PlannedFrontlineEffect }[] = [];
  private readonly gutsBySlot = new Map<number, { turns: number; count: number; conditional?: boolean }>();
  readonly diagnostics: string[] = [];

  constructor(frontline: number[], reserve: number[]) {
    this.frontline = [...frontline];
    this.reserve = [...reserve];
  }

  slotAt(position: number): number | undefined {
    return this.frontline[position] ?? undefined;
  }

  get reserveSlots(): number[] {
    return [...this.reserve];
  }

  orderChange(outSlot: number, inSlot: number): boolean {
    const outPosition = this.frontline.indexOf(outSlot);
    const inPosition = this.reserve.indexOf(inSlot);
    if (outPosition < 0 || inPosition < 0) return false;
    this.frontline[outPosition] = inSlot;
    this.reserve[inPosition] = outSlot;
    return true;
  }

  moveToBack(slot: number): boolean {
    const position = this.frontline.indexOf(slot);
    const replacement = this.reserve[0];
    if (position < 0 || replacement === undefined) {
      if (position >= 0) this.diagnostics.push(`槽位 ${slot + 1} 特殊换位时没有可用候补，计划前排保持不变`);
      return false;
    }
    this.reserve.shift();
    this.frontline[position] = replacement;
    this.reserve.push(slot);
    return true;
  }

  retreat(slot: number): boolean {
    const position = this.frontline.indexOf(slot);
    if (position < 0) return false;
    const replacement = this.reserve.shift();
    this.frontline[position] = replacement ?? null;
    if (replacement === undefined) this.diagnostics.push(`槽位 ${slot + 1} 退场后没有可用候补，计划前排不完整`);
    return true;
  }

  applyEffects(actorSlot: number, effects: PlannedFrontlineEffect[] | undefined, targetSlot?: number, definitionAvailable = true) {
    if (!definitionAvailable) {
      this.diagnostics.push(`槽位 ${actorSlot + 1} 的图库技能或宝具定义不完整，计划前排需要人工核对`);
      return;
    }
    effects?.forEach((effect) => {
      if ((effect.conditional || (effect.rate ?? 1000) < 1000) && effect.kind !== 'guts') {
        this.diagnostics.push('无法确认退场或换位效果的条件，计划前排保持不变');
        return;
      }
      const targets = this.effectTargets(effect.target, actorSlot, targetSlot);
      if (!targets.length && effect.kind === 'retreat') this.diagnostics.push('无法确认退场对象，计划前排保持不变');
      if (effect.kind === 'moveToBack' && effect.target === 'self' && effect.timing === 'immediate') {
        this.moveToBack(actorSlot);
        return;
      }
      targets.forEach((slot) => {
        if (effect.kind === 'guts' && effect.timing === 'immediate') {
          this.gutsBySlot.set(slot, {
            turns: effect.turns ?? 1,
            count: effect.count ?? 1,
            conditional: effect.conditional || (effect.rate ?? 1000) < 1000,
          });
        }
        if (effect.kind === 'moveToBack' && effect.timing === 'endTurn') this.pendingEffects.push({ slot, effect });
        if (effect.kind !== 'retreat') return;
        if (effect.timing === 'immediate' && this.gutsPreventsRetreat(slot)) return;
        this.pendingEffects.push({ slot, effect });
      });
    });
  }

  endTurn() {
    const pending = this.pendingEffects.splice(0);
    pending.forEach((pendingEffect) => {
      pendingEffect.effect = { ...pendingEffect.effect, turns: (pendingEffect.effect.turns ?? 1) - 1 };
      if ((pendingEffect.effect.turns ?? 0) > 0) {
        this.pendingEffects.push(pendingEffect);
        return;
      }
      if (pendingEffect.effect.kind === 'moveToBack') this.moveToBack(pendingEffect.slot);
      if (pendingEffect.effect.kind === 'retreat') {
        if (pendingEffect.effect.timing === 'immediate') this.retreat(pendingEffect.slot);
        else this.retreatWithGuts(pendingEffect.slot);
      }
    });
    this.gutsBySlot.forEach((guts, slot) => {
      if (guts.turns < 0) return;
      guts.turns -= 1;
      if (guts.turns === 0) this.gutsBySlot.delete(slot);
    });
  }

  private effectTargets(target: PlannedEffectTarget, actorSlot: number, targetSlot?: number): number[] {
    const frontline = this.frontline.filter((slot): slot is number => slot !== null);
    if (target === 'self') return frontline.includes(actorSlot) ? [actorSlot] : [];
    if (target === 'ally') return targetSlot !== undefined && frontline.includes(targetSlot) ? [targetSlot] : [];
    if (target === 'firstOtherAlly') {
      const target = frontline.find((slot) => slot !== actorSlot);
      return target === undefined ? [] : [target];
    }
    if (target === 'otherAllies') return frontline.filter((slot) => slot !== actorSlot);
    return frontline;
  }

  private retreatWithGuts(slot: number) {
    if (!this.gutsPreventsRetreat(slot)) this.retreat(slot);
  }

  private gutsPreventsRetreat(slot: number): boolean {
    const guts = this.gutsBySlot.get(slot);
    if (!guts || guts.turns === 0 || guts.count === 0) return false;
    if (guts.conditional) this.diagnostics.push(`槽位 ${slot + 1} 的毅力条件无法确认，计划前排按可能触发毅力保留，需要人工核对`);
    if (guts.count > 0) guts.count -= 1;
    if (guts.count === 0) this.gutsBySlot.delete(slot);
    return true;
  }
}

export function projectPlannedFrontline(
  members: Servant[],
  planState: Pick<PlanSnapshot, 'actionsBySlot' | 'turnCountByWave'> & { waveCount: number },
  position: { wave: number; turn: number },
): PlannedFrontline {
  const { actionsBySlot, turnCountByWave, waveCount } = planState;
  const { wave, turn } = position;
  const plan = new PlannedFrontline([0, 1, 2], [3, 4, 5]);
  const memberSlot = (id?: string) => members.findIndex((member) => member.memberInstanceId === id);
  for (let waveNumber = 1; waveNumber <= wave && waveNumber <= waveCount; waveNumber++) {
    const turnCount = turnCountByWave[waveNumber] ?? 1;
    for (let turnNumber = 1; turnNumber <= turnCount; turnNumber++) {
      if (waveNumber === wave && turnNumber > turn) break;
      const key = `${waveNumber}-${turnNumber}`;
      const list = [...(actionsBySlot[key] ?? [])].sort((left, right) => left.id - right.id);
      list.forEach((action) => {
        if (action.kind === 'orderChange') {
          plan.orderChange(memberSlot(action.swapOutMemberInstanceId), memberSlot(action.swapInMemberInstanceId));
          return;
        }
        if (action.kind !== 'skill' && action.kind !== 'attack') return;
        const slot = memberSlot(action.memberInstanceId);
        const member = members[slot];
        if (slot < 0 || !member) return;
        const definition = action.kind === 'skill' ? member.skills[action.skill ?? -1] : member.noblePhantasm;
        plan.applyEffects(slot, definition?.plannedEffects, memberSlot(action.playerTarget), definition?.atlasDefinitionAvailable === true);
      });
      if (waveNumber < wave || turnNumber < turn) plan.endTurn();
    }
  }
  return plan;
}
