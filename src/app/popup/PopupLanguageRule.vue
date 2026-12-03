<!--
 * @file src/app/popup/PopupLanguageRule.vue
 * 文件职责：在语言选择器的标题栏提供语言偏好入口，识别到可翻译语言后显示该语言的快捷开关。
 * 主要内容：语言名称与设置页共用目录，当前语言、配置或视图变化时使旧的开关回调失效。
 * 模块边界：只发出管理和修改意图；设置页导航、标签页校验及持久化由父级处理。
-->
<template>
  <div class="popup-language-rule">
    <span class="language-pair-heading">{{ t('popup.translationLanguages') }}</span>
    <button v-if="languageName" type="button" class="language-rule-toggle" role="switch"
      data-setting="always-translate-language" :aria-checked="enabled" :disabled="busy || !active" :onClick="toggle">
      <span>{{ t('settings.pageLanguage.always', {language: languageName}) }}</span>
      <i class="language-rule-track" aria-hidden="true" />
    </button>
    <button type="button" class="language-rule-settings" data-setting="manage-auto-translate-languages"
      :aria-label="t('settings.pageLanguage.title')" :title="t('settings.pageLanguage.title')"
      :disabled="!active" @click="emit('manage')">
      <span v-if="!languageName">{{ t('settings.pageLanguage.title') }}</span>
      <Setting aria-hidden="true" />
    </button>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {Setting} from '@element-plus/icons-vue';
import {getMultilingualTargetLanguageLabel, options} from '@/src/core/config/catalog';
import {useSettingsActionContext} from '@/src/features/settings/model/useSettingsActionContext';
import {useUiI18n} from '@/src/ui/i18n';

const props = defineProps<{active: boolean; context: number; language?: string; enabled: boolean; busy: boolean}>();
const emit = defineEmits<{manage: []; 'set-language': [language: string, enabled: boolean]}>();
const {t, language: uiLanguage} = useUiI18n();
/** 按界面语言取目录名称，缺少有效名称时只显示管理入口。 */
const languageName = computed(() => {
  const option = options.to.find(item => item.value === props.language);
  if (!option) return '';
  const names = getMultilingualTargetLanguageLabel(option.value, option.label, uiLanguage.value).split(' / ');
  return uiLanguage.value === 'zh-CN' && !option.value.startsWith('zh-') ? names.at(-1) : names[0];
});
const {capture} = useSettingsActionContext(() => props.active && !props.busy,
  () => [props.context, props.language, props.enabled]);
/** 将切换绑定到此刻的页面语言和开关状态，避免迟到的点击修改其他语言。 */
const toggle = computed(() => {
  const current = capture(), language = props.language, enabled = !props.enabled;
  return () => {if (language && current()) emit('set-language', language, enabled)};
});
</script>
