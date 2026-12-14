import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';

const helper = await fs.readFile(new URL('../main/native/syshelper.cs', import.meta.url), 'utf8');

test('DualSense Bluetooth full reports use the same minimum length across state and raw forwarding', () => {
  assert.match(helper, /bluetooth\s*&&\s*b\[0\]\s*==\s*0x31\s*&&\s*n\s*>=\s*64\)\s*\{\s*o\s*=\s*2;\s*full\s*=\s*true;/);
  const rawStart = helper.indexOf('static byte[] RawReport');
  const rawEnd = helper.indexOf('static short I16At', rawStart);
  assert.ok(rawStart >= 0 && rawEnd > rawStart, 'RawReport method should be present');
  const raw = helper.slice(rawStart, rawEnd);
  assert.match(raw, /bluetooth\\s*&&\\s*b\\[0\\]\\s*==\\s*0x31\\s*&&\\s*n\\s*>=\\s*64/);
  assert.match(raw, /Array\\.Copy\\(b,\\s*2,\\s*r,\\s*1,\\s*Math\\.Min\\(63,\\s*n\\s*-\\s*2\\)\\)/);
});

test('DualSense Bluetooth status reads only the bytes that contain battery and status', () => {
  assert.match(helper, /p\.Bluetooth\s*&&\s*b\[0\]\s*==\s*0x31\s*&&\s*n\s*>=\s*56\)\s*o\s*=\s*2;/);
});

test('HidHide can retry a device after the fallback blacklist operation fails', () => {
  assert.match(helper, /Hidden\s*=\s*new HashSet<string>\(StringComparer\.OrdinalIgnoreCase\)/);
  const hideStart = helper.indexOf('static void Hide(string devicePath)');
  const hideEnd = helper.indexOf('static bool sessionUnsupported', hideStart);
  assert.ok(hideStart >= 0 && hideEnd > hideStart, 'Hide method should be present');
  const hide = helper.slice(hideStart, hideEnd);
  assert.match(hide, /catch\s*\(Exception e\)[\s\S]{0,500}?Hidden\.Remove\(inst\)[\s\S]{0,250}?Notify\(\);/);
});
