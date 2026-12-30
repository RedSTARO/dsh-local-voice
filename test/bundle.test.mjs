import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ACCEL_ID } from '../src/provider.js';

const read = name => readFile(new URL(`../${name}`, import.meta.url), 'utf8');

test('host-only metadata and local-only routing are self-contained without DSH version gates', async () => {
  const manifest = JSON.parse(await read('package.json'));
  assert.equal(manifest.engines?.dsh, undefined);
  assert.equal(manifest.peerDependencies, undefined);
  assert.equal(manifest.dependencies, undefined);
  assert.equal(manifest.dsh.client, undefined);
  assert.equal(manifest.exports['./client'], undefined);
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json');
  for (const lang of ['zh', 'en']) {
    const { meta } = JSON.parse(await read(`locale/${lang}.json`));
    assert.match(meta.title, /SenseVoice Vulkan/);
    assert.match(meta.description, /云端|cloud/);
  }
  const icon = await read(manifest.exports['./icon']);
  assert.match(icon, /viewBox="0 0 36 36"/);
  assert.ok(Buffer.byteLength(icon) <= 256 * 1024);
  const patch = await read(manifest.dsh.bundle.patch);
  assert.ok(patch.includes(`name: '${manifest.name}'`));
  assert.ok(patch.includes(`defaultProvider: ${ACCEL_ID}\n    autoOrder: [${ACCEL_ID}]`));
  for (const key of ['sensevoice', 'deepseek']) {
    assert.match(patch, new RegExp(`- id: speech-to-text-${key}\\n  name: [^\\n]+\\n  disabled: true`));
  }
});
