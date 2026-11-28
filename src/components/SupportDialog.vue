<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import type { GrandBondEffect, GrandCeSelection, Servant } from '../types';
import type { EquipInfo } from '../equips';
import AppIcon from './AppIcon.vue';
import EquipPicker from './EquipPicker.vue';

const props = defineProps<{ member: Servant; slot: number; equips: EquipInfo[]; members: Servant[] }>();
const emit = defineEmits<{ close: []; save: [index: number, member: Servant]; relocate: [] }>();
const canRelocate = computed(() => props.members.some((member, index) => index !== props.slot && !member.empty));
const canSpecify = computed(() => !props.member.empty && Boolean(props.member.name.trim()));
const supportDraft = reactive<Servant>(JSON.parse(JSON.stringify(props.member)) as Servant);
supportDraft.grandCeTop = [...(props.member.grandCeTop ?? [])];
supportDraft.grandCeBottom = [...(props.member.grandCeBottom ?? [])];
const ceEnabled = ref(Boolean(props.member.ceImage || props.member.ceId || props.member.ce));
const picking = ref<'ce' | 'grandCeTop' | 'grandCeBottom' | null>(null);
const pickerTitle = computed(() => ({
  ce: '选择助战概念礼装',
  grandCeTop: '选择槽位 1 自由礼装（可多选）',
  grandCeBottom: '选择槽位 3 增加系礼装（可多选）',
}[picking.value ?? 'ce']));
const grandRows = [
  { key: 'grandCeTop' as const, title: '槽位 1 · 自由礼装', detail: '多选后，实际礼装属于任一候选项即可' },
  { key: 'grandCeBottom' as const, title: '槽位 3 · 增加系礼装', detail: '多选后，实际礼装属于任一候选项即可' },
];
const selectedIds = computed(() => {
  if (picking.value !== 'grandCeTop' && picking.value !== 'grandCeBottom') return [];
  return (supportDraft[picking.value] ?? []).flatMap((equip) => equip.id !== undefined ? [equip.id] : []);
});

function toggleSpecify() {
  if (canSpecify.value) supportDraft.supportRequired = !supportDraft.supportRequired;
}
function toggleGrand() {
  supportDraft.grandRequired = !supportDraft.grandRequired;
  if (!supportDraft.grandRequired) {
    supportDraft.grandCeTop = [];
    supportDraft.grandCeMiddle = null;
    supportDraft.grandCeBottom = [];
    supportDraft.grandBondEffect = undefined;
  }
}
function chooseEquip(equip: EquipInfo) {
  const target = picking.value;
  const selection = { name: equip.name, image: equip.icon ?? '', id: equip.id };
  if (target === 'ce') {
    supportDraft.ceId = equip.id;
    supportDraft.ce = equip.name;
    supportDraft.ceImage = equip.icon ?? '';
    picking.value = null;
  } else if (target) {
    const current = supportDraft[target] ?? [];
    const exists = current.some((item) => item.id === equip.id);
    supportDraft[target] = exists ? current.filter((item) => item.id !== equip.id) : [...current, selection];
  }
}
function clearEquip() {
  const target = picking.value;
  if (target === 'ce') {
    supportDraft.ceId = undefined;
    supportDraft.ce = '';
    supportDraft.ceImage = '';
    ceEnabled.value = false;
    picking.value = null;
  } else if (target) {
    supportDraft[target] = [];
  }
}
function selectionsLabel(selections: GrandCeSelection[] | undefined) {
  if (!selections?.length) return '不限';
  return selections.length === 1 ? selections[0].name : `已选 ${selections.length} 张：${selections.map((item) => item.name).join('、')}`;
}
function setBondEffect(value: '' | GrandBondEffect) {
  supportDraft.grandBondEffect = value || undefined;
}
</script>

<template>
  <div class="support-backdrop" @click.self="emit('close')">
    <section class="support-dialog">
      <header><div><span class="picker-kicker">SUPPORT RULES</span><h2>助战与礼装要求</h2></div><button title="关闭" @click="emit('close')"><AppIcon name="close" /></button></header>
      <div class="support-dialog-content">
        <div class="support-toggle-row"><div><strong>指定助战从者</strong><p>{{ canSpecify ? '关闭后不指定名称，系统选择任意可用助战。' : '当前为任意助战：从者身份不限，只保留概念礼装条件。先选择从者才能指定身份。' }}</p></div><button class="switch-control" :class="{ active: supportDraft.supportRequired && canSpecify }" :disabled="!canSpecify" @click="toggleSpecify"><i></i><span>{{ supportDraft.supportRequired && canSpecify ? '指定' : '任意' }}</span></button></div>
        <div class="support-toggle-row grand-toggle"><div><strong>必须为冠位助战</strong><p>关闭后普通与冠位助战都可选择，并清除三槽和牵绊效果条件。</p></div><button class="switch-control" :class="{ active: supportDraft.grandRequired }" @click="toggleGrand"><i></i><span>{{ supportDraft.grandRequired ? '冠位' : '不强制' }}</span></button></div>

        <div v-if="!supportDraft.grandRequired" class="ordinary-support-ce"><div class="support-section-heading"><div><strong>概念礼装</strong><p>普通助战核对普通礼装，冠位助战核对槽位 1；其他冠位槽位不影响筛选。</p></div><button class="switch-control" :class="{ active: ceEnabled }" @click="ceEnabled = !ceEnabled; if (!ceEnabled) { supportDraft.ce = ''; supportDraft.ceImage = ''; supportDraft.ceId = undefined; }"><i></i><span>{{ ceEnabled ? '指定' : '不限' }}</span></button></div><button v-if="ceEnabled" class="support-ce-choice" @click="picking = 'ce'"><img v-if="supportDraft.ceImage" :src="supportDraft.ceImage" :alt="supportDraft.ce" /><span><strong>{{ supportDraft.ce || '选择概念礼装' }}</strong><small>点击选择礼装</small></span><AppIcon name="chevron" :size="15" /></button></div>

        <div v-else class="grand-support-ce">
          <div class="support-section-heading"><div><strong>冠位助战 · 三个礼装槽位</strong><p>空候选集表示该槽位不限；不同槽位的条件必须全部满足。</p></div></div>
          <div v-for="row in grandRows" :key="row.key" class="grand-support-row"><div class="grand-rule-label"><strong>{{ row.title }}</strong><small>{{ row.detail }}</small></div><button class="grand-ce-choice" @click="picking = row.key"><span><strong>{{ selectionsLabel(supportDraft[row.key]) }}</strong><small>点击多选 / 再点已选项取消</small></span></button><button class="clear-grand-ce" :disabled="!supportDraft[row.key]?.length" @click="supportDraft[row.key] = []">不限</button></div>
          <div class="grand-support-row grand-bond-row"><div class="grand-rule-label"><strong>槽位 2 · 牵绊礼装</strong><small>NP50% 是同一牵绊礼装的替换效果</small></div><div class="grand-bond-options"><button :class="{ active: !supportDraft.grandBondEffect }" @click="setBondEffect('')">不限</button><button :class="{ active: supportDraft.grandBondEffect === 'original' }" @click="setBondEffect('original')">原本效果</button><button :class="{ active: supportDraft.grandBondEffect === 'np50' }" @click="setBondEffect('np50')">NP50%</button></div></div>
          <p v-if="supportDraft.grandCeMiddle" class="grand-legacy-bond">旧作业另有限定牵绊礼装「{{ supportDraft.grandCeMiddle.name }}」；未指定效果时原本效果与 NP50% 均可。</p>
        </div>
      </div>
      <footer><button v-if="canRelocate" class="button-secondary support-relocate" @click="emit('relocate')"><AppIcon name="swap" :size="15" /> 更换助战位置</button><button class="button-secondary" @click="emit('close')">取消</button><button class="button-primary" @click="emit('save', props.slot, supportDraft)"><AppIcon name="check" :size="15" /> 保存助战要求</button></footer>
    </section>
    <EquipPicker v-if="picking" :equips="props.equips" :title="pickerTitle" :allow-clear="true" :multiple="picking !== 'ce'" :selected-ids="selectedIds" @close="picking = null" @select="chooseEquip" @clear="clearEquip" />
  </div>
</template>
