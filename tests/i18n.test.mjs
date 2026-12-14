import assert from 'node:assert/strict';
import test from 'node:test';
import ar from '../renderer/js/locales/ar.js';

globalThis.document = { documentElement: {} };

test('Arabic locale translates text while preserving the English LTR interface layout', async () => {
  const i18n = await import('../renderer/js/i18n.js');
  i18n.setLanguage('ar');
  assert.equal(i18n.language(), 'ar');
  assert.equal(document.documentElement.lang, 'ar');
  assert.equal(document.documentElement.dir, 'ltr');
  assert.equal(i18n.t('Settings'), 'الإعدادات');
  assert.equal(i18n.t('Game Store'), 'متجر الألعاب');
  assert.equal(i18n.t('Read-only source'), 'مصدر للعرض فقط');
  assert.equal(i18n.t('Reload'), 'إعادة التحميل');
  assert.equal(i18n.t('SuperPSX is now inside Store. Open Store and choose the SuperPSX tab. The embedded source is read-only; downloads and external redirects are blocked.'), 'أصبح SuperPSX داخل المتجر. افتح المتجر واختر تبويب SuperPSX. المصدر مخصص للتصفح فقط؛ التنزيلات والانتقال إلى نطاقات خارجية محظوران.');
  assert.equal(i18n.t('System Software'), 'برنامج النظام');
  assert.equal(i18n.t('Launch {name}', { name: 'KytyPS5' }), 'تشغيل KytyPS5');
  assert.equal(i18n.t('price|Free'), 'مجاني');
  assert.equal(i18n.t('Sort by: {sort}', { sort: 'الأحدث' }), 'ترتيب حسب: الأحدث');
  assert.equal(i18n.t('Games found in\n{folder}\nwill be removed from the library.', { folder: 'C:\\Games' }), 'ستُزال الألعاب الموجودة في المجلد التالي من المكتبة:\nC:\\Games');
});

test('switching between Arabic and English never changes layout direction', async () => {
  const i18n = await import('../renderer/js/i18n.js');
  i18n.setLanguage('en');
  assert.equal(i18n.language(), 'en');
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(document.documentElement.dir, 'ltr');
  assert.equal(i18n.t('Settings'), 'Settings');

  i18n.setLanguage('ar');
  assert.equal(i18n.language(), 'ar');
  assert.equal(document.documentElement.lang, 'ar');
  assert.equal(document.documentElement.dir, 'ltr');
  assert.equal(i18n.t('Settings'), 'الإعدادات');
});

test('Arabic translations preserve every interpolation placeholder', () => {
  for (const [source, translated] of Object.entries(ar)) {
    const sourceVars = (source.match(/\{\w+\}/g) || []).sort();
    const translatedVars = (translated.match(/\{\w+\}/g) || []).sort();
    assert.deepEqual(translatedVars, sourceVars, 'placeholder mismatch for: ' + source);
  }
});
