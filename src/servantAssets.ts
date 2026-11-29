import type { Servant, SkillDefinition } from './types';
import { standardSkills, team } from './data';
import type { AtlasServant } from './atlas';

const fallbackIcons = ['skill_00400', 'skill_00403', 'skill_00700'];

interface PrioritizedSkill {
  num: number;
  priority?: number;
}

interface PrioritizedNoblePhantasm {
  id: number;
  priority?: number;
}

function latestSkillByPriority<T extends PrioritizedSkill>(skills: T[], num: number, priority?: number): T | undefined {
  const candidates = skills.filter((skill) => skill.num === num && (priority === undefined || skill.priority === priority));
  return candidates.sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0))[0] ?? skills.find((skill) => skill.num === num);
}

export function activeSkillsForLimitCount<T extends PrioritizedSkill>(skills: T[], limitCount = 4, svtId?: number): T[] {
  if (svtId === 800100) {
    const priorities = limitCount <= 2 ? [1, 1, 1] : limitCount === 3 ? [3, 7, 8] : [7, 10, 7];
    return priorities.map((priority, index) => latestSkillByPriority(skills, index + 1, priority)).filter((skill): skill is NonNullable<typeof skill> => Boolean(skill));
  }
  if (svtId === 4000100) {
    const priority = limitCount < 3 ? 1 : 2;
    return [1, 2, 3].map((num) => latestSkillByPriority(skills, num, priority)).filter((skill): skill is NonNullable<typeof skill> => Boolean(skill));
  }
  const bySlot = new Map<number, T>();
  skills.forEach((skill) => {
    const previous = bySlot.get(skill.num);
    if (!previous || (skill.priority ?? 0) >= (previous.priority ?? 0)) bySlot.set(skill.num, skill);
  });
  return [...bySlot.values()].sort((left, right) => left.num - right.num).slice(0, 3);
}

export function activeNoblePhantasmForLimitCount<T extends PrioritizedNoblePhantasm>(
  noblePhantasms: T[],
  limitCount = 4,
  svtId?: number,
): T | undefined {
  if (svtId === 800100) {
    const npId = limitCount <= 2 ? 800104 : limitCount === 3 ? 800106 : 800197;
    return noblePhantasms.find((np) => np.id === npId) ?? noblePhantasms[0];
  }
  return [...noblePhantasms].sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0))[0];
}

export interface AssembleServantOptions {
  atlasAvailable?: boolean;
  npId?: number;
  placeholder?: boolean;
  preserveExistingSkillMetadata?: boolean;
}

export function assembleServantAssets(
  base: Servant,
  asset: AtlasServant | undefined,
  limitCount = base.limitCount ?? 4,
  options: AssembleServantOptions = {},
): Servant {
  const atlasAvailable = options.atlasAvailable ?? true;
  const svtId = base.svtId ?? asset?.id;
  const assetSkills = activeSkillsForLimitCount(asset?.skills ?? [], limitCount, svtId);
  const ascension = asset?.ascensionAssets?.[limitCount];
  const noblePhantasms = asset?.noblePhantasms ?? [];
  const npChoiceExplicit = options.npId !== undefined || base.npChoiceExplicit === true;
  const selectedNpId = options.npId ?? (npChoiceExplicit ? base.npId : undefined);
  const noblePhantasm = noblePhantasms.find((np) => np.id === selectedNpId)
    ?? activeNoblePhantasmForLimitCount(noblePhantasms, limitCount, svtId);
  const completedSkills: SkillDefinition[] = assetSkills.map((skill, index) => {
    const previous = base.skills[index] ?? standardSkills()[index];
    return {
      ...previous,
      ...(skill.id !== undefined ? { id: skill.id } : {}),
      icon: previous.icon ?? fallbackIcons[index % fallbackIcons.length],
      iconUrl: skill.icon ?? (options.preserveExistingSkillMetadata ? previous.iconUrl : undefined),
      target: skill.target ?? previous.target,
      name: skill.name,
      secondarySelection: skill.secondarySelection ?? (options.preserveExistingSkillMetadata ? previous.secondarySelection : undefined),
      plannedEffects: skill.plannedEffects,
      atlasDefinitionAvailable: true,
    };
  });

  return {
    ...base,
    limitCount,
    npId: noblePhantasm?.id ?? options.npId ?? base.npId,
    npChoiceExplicit,
    noblePhantasm: noblePhantasm ? { ...noblePhantasm, atlasDefinitionAvailable: true } : undefined,
    image: atlasAvailable ? ascension?.face ?? asset?.face ?? base.image : '',
    art: atlasAvailable ? ascension?.card ?? asset?.card ?? base.art : '',
    ceImage: atlasAvailable ? base.ceImage : '',
    placeholder: options.placeholder ?? (atlasAvailable ? (asset ? false : base.placeholder) : !base.empty),
    skills: assetSkills.length
      ? completedSkills
      : base.skills.map((skill) => ({ ...skill, plannedEffects: undefined, atlasDefinitionAvailable: false })),
  };
}

export function servantChoicesFromAtlas(assets: AtlasServant[]): Servant[] {
  if (!assets.length) {
    return team.map((member) => ({ ...member, image: '', art: '', ceImage: '', placeholder: true }));
  }
  return assets
    .filter((servant) => (servant.type === 'normal' || servant.type === 'heroine') && servant.collectionNo > 0)
    .map((servant) => assembleServantAssets({
      memberInstanceId: `catalog-${servant.id}`,
      svtId: servant.id,
      limitCount: 4,
      name: servant.name,
      role: servant.classLabel,
      image: '',
      art: '',
      level: '',
      ce: '',
      ceImage: '',
      skills: standardSkills(),
    }, servant, 4, { placeholder: false }));
}
