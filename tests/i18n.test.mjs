import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.document = { documentElement: {} };

test('Arabic locale translates text while preserving the English LTR layout', async () => {
  const i18n = await import('../renderer/js/i18n.js');
  i18n.setLanguage('ar');
  assert.equal(i18n.language(), 'ar');
  assert.equal(document.documentElement.lang, 'ar');
  assert.equal(document.documentElement.dir, 'ltr');
  assert.equal(i18n.t('Settings'), 'الإعدادات');
  assert.equal(i18n.t('System Software'), 'برنامج النظام');
  assert.equal(i18n.t('Launch {name}', { name: 'KytyPS5' }), 'تشغيل KytyPS5');
  assert.equal(i18n.t('price|Free'), 'مجاني');
  assert.equal(i18n.t('Sort by: {sort}', { sort: 'الأحدث' }), 'ترتيب حسب: الأحدث');
});

test('switching languages keeps the layout LTR', async () => {
  const i18n = await import('../renderer/js/i18n.js');
  i18n.setLanguage('en');
  assert.equal(i18n.language(), 'en');
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(document.documentElement.dir, 'ltr');
  assert.equal(i18n.t('Settings'), 'Settings');
});
