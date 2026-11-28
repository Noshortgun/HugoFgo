<script setup lang="ts">
import { ref } from 'vue';
import { deviceApi, isTauri, type DeviceInfo } from '../device';
import AppIcon from './AppIcon.vue';

const props = withDefaults(defineProps<{ modelValue?: string }>(), { modelValue: '' });
const emit = defineEmits<{
  'update:modelValue': [serial: string];
  device: [value: { serial: string; label: string; online: boolean }];
  close: [];
}>();
const devices = ref<DeviceInfo[]>([]);
const busy = ref(false);
const message = ref(isTauri ? '点击“检测设备”读取当前 ADB 设备。' : '设备检测仅在桌面版可用。');
const error = ref('');

function describe(device: DeviceInfo) {
  return device.model || device.device || device.product || device.serial;
}
async function detect() {
  if (busy.value || !isTauri) return;
  busy.value = true;
  error.value = '';
  try {
    devices.value = await deviceApi.listDevices();
    message.value = devices.value.length ? `发现 ${devices.value.length} 台设备，请选择。` : '没有发现设备，请先启动模拟器。';
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason);
  } finally {
    busy.value = false;
  }
}
function choose(device: DeviceInfo) {
  if (device.state !== 'device') return;
  emit('update:modelValue', device.serial);
  emit('device', { serial: device.serial, label: describe(device), online: true });
}
</script>

<template>
  <div class="device-quick-backdrop" @click="emit('close')">
    <section class="device-quick-panel" role="dialog" aria-label="快速选择设备" @click.stop>
      <header><div><strong>设备选择</strong><small>不会自动检测；截图与测试点击仍在准备页</small></div><button title="关闭" @click="emit('close')"><AppIcon name="close" :size="14" /></button></header>
      <button class="device-quick-detect" :disabled="busy || !isTauri" @click="detect"><AppIcon name="device" :size="15" />{{ busy ? '检测中…' : '检测设备' }}</button>
      <p v-if="message" class="device-quick-message">{{ message }}</p>
      <p v-if="error" class="device-quick-error">{{ error }}</p>
      <div v-if="devices.length" class="device-quick-list">
        <button v-for="device in devices" :key="device.serial" :class="{ selected: props.modelValue === device.serial }" :disabled="device.state !== 'device'" @click="choose(device)">
          <span class="status-dot"></span><span><strong>{{ describe(device) }}</strong><small>{{ device.serial }} · {{ device.state }}</small></span><AppIcon v-if="props.modelValue === device.serial" name="check" :size="14" />
        </button>
      </div>
    </section>
  </div>
</template>
