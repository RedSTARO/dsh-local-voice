import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import * as plugin from '../index.js';
import { authorized } from '../src/authorization.js';
import { ACCEL_ID, ACCEL_NAME, localRecognizer } from '../src/provider.js';

const languages = ['auto', 'zh', 'en', 'yue', 'ja', 'ko'];
const local = { id: 'sensevoice-local', location: 'host-local', name: 'SenseVoiceSmall (INT8)', languages };
const fast = { ...local, id: ACCEL_ID, name: ACCEL_NAME, preparation: { phase: 'ready' } };
const failure = { message: 'Local SenseVoice GPU unavailable' };
const signal = () => new AbortController().signal;
const linux = { skip: process.platform !== 'linux' };

function wav(seconds = 0.5) {
  const pcm = Math.round(seconds * 16000) * 2;
  const result = Buffer.alloc(44 + pcm);
  result.write('RIFF'); result.writeUInt32LE(pcm + 36, 4); result.write('WAVEfmt ', 8);
  result.writeUInt32LE(16, 16); result.writeUInt16LE(1, 20); result.writeUInt16LE(1, 22);
  result.writeUInt32LE(16000, 24); result.writeUInt32LE(32000, 28); result.writeUInt16LE(2, 32);
  result.writeUInt16LE(16, 34); result.write('data', 36); result.writeUInt32LE(pcm, 40);
  return result;
}

// A throwaway executable in a private fixture directory. No sample is ever
// written to disk or forwarded in an environment variable or command argument.
async function install(t, behavior, options = {}, memory = () => 2 ** 31) {
  const prefix = fileURLToPath(new URL('.gpu-test-', import.meta.url));
  const home = await mkdtemp(prefix);
  t.after(async () => {
    assert.ok(home.startsWith(prefix) && home.length === prefix.length + 6);
    assert.equal(await realpath(home), home);
    await rm(home, { recursive: true });
  });
  const dir = join(home, '.local/share/dsh-local-ai/voice');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const script = `#!${process.execPath}
import('node:readline').then(({createInterface}) => {
  let n=0;
  createInterface({ input:process.stdin }).on('line', line => {
    const {audio,language}=JSON.parse(line);
    if(process.argv.length !== 2 || process.env.DSH_INSTALL_DIR || !Buffer.from(audio,'base64').toString('ascii',0,4).startsWith('RIFF')) process.exit(2);
    const ok = text => process.stdout.write(JSON.stringify({text,backend:'vulkan'})+'\\n');
    n++; ${behavior}
  });
});
`;
  const sha256 = createHash('sha256').update(script).digest('hex');
  const config = join(dir, 'acceleration.json'), command = join(dir, 'recognize');
  const save = extra => writeFile(config, JSON.stringify({ enabled: true, sha256, ...options, ...extra }), { mode: 0o600 });
  await writeFile(command, script, { mode: 0o700 });
  await save();
  const engine = localRecognizer(home, sha256, memory);
  t.after(() => engine.dispose());
  return {
    home, dir, command, config, sha256, save, engine,
    run: (language = 'zh', audio = wav(), caller = signal()) => engine.provider.transcribe({ language, audio }, caller),
  };
}

test('a missing DSH speech registry fails the capability check, not a version check', async () => {
  await assert.rejects(plugin.apply({ speechToText: {} }), /speechToText\.register/);
});

test('a private non-symlink launcher requires explicit, pinned and bounded opt-in', linux, async t => {
  const f = await install(t, 'ok(language);');
  const check = () => authorized(f.home, null, () => true);
  assert.equal(await check(), true);
  for (const bad of [{ enabled: false }, { enabled: 1 }, { sha256: 'b'.repeat(64) },
    { timeoutMs: 60001 }, { timeoutMs: 0 }, { idleMs: -1 }]) {
    await f.save(bad); assert.equal(await check(), undefined);
  }
  await f.save();
  assert.equal(await authorized(f.home, '0'.repeat(64), () => true), undefined);
  await chmod(f.config, 0o644); assert.equal(await check(), undefined); await chmod(f.config, 0o600);
  await chmod(f.dir, 0o755); assert.equal(await check(), undefined); await chmod(f.dir, 0o700);
  await chmod(f.command, 0o600); assert.equal(await check(), undefined);
  assert.equal(await realpath(f.command), join(f.dir, 'recognize'));
  await rm(f.command); await symlink(process.execPath, f.command); assert.equal(await check(), undefined);
  await assert.rejects(f.run(), failure);
});

test('GPU stdout supports split UTF-8, empty transcripts, reuse, idle release and no local output files', linux, async t => {
  const f = await install(t, `
    if (language==='auto') {ok(''); return;}
    const reply=Buffer.from(JSON.stringify({text:'好'+language+n,backend:'vulkan'})+'\\n');
    const split=reply.indexOf('好')+1;
    process.stdout.write(reply.subarray(0,split)); setTimeout(()=>process.stdout.write(reply.subarray(split)),5);`, { idleMs: 1000 });
  const first = await f.run();
  assert.equal(first.text, '好zh1'); assert.equal(first.audioSeconds, 0.5); assert.ok(first.inferenceSeconds > 0);
  assert.equal((await f.run('en')).text, '好en2');
  assert.equal((await f.run('auto')).text, '');
  await delay(1100);
  assert.equal((await f.run('ja')).text, '好ja1');
  assert.deepEqual((await readdir(f.dir)).sort(), ['acceleration.json', 'recognize']);
});

test('an empty transcript is returned once even with nonzero samples', linux, async t => {
  const f = await install(t, "ok(language==='en'?'next'+n:'');");
  const fragment = wav(0.1), speech = wav(2);
  fragment.writeInt16LE(2000, 48);
  speech.writeInt16LE(2000, speech.length - 4);
  assert.equal((await f.run('zh', fragment)).text, '');
  assert.equal((await f.run('zh', wav(2))).text, '');
  assert.equal((await f.run('zh', speech)).text, '');
  assert.equal((await f.run('en', speech)).text, 'next4');
});

test('all durations share one GPU worker, even with stale length settings; revocation fails closed', linux, async t => {
  const f = await install(t, `ok(n+':'+Buffer.from(audio,'base64').length);`, { minSeconds: 1, maxSeconds: 10 });
  let calls = 0;
  for (const seconds of [0.1, 10, 10.1, 32, 120]) {
    const audio = wav(seconds);
    const result = await f.run('zh', audio);
    assert.equal(result.audioSeconds, seconds);
    assert.equal(result.text, `${++calls}:${audio.length}`);
  }
  await f.save({ enabled: false });
  await assert.rejects(f.run(), failure);
  await f.save(); await writeFile(f.command, '#!/bin/false\n');
  await assert.rejects(f.run(), failure);
});

test('insufficient memory refuses requests and releases the worker without fallback', linux, async t => {
  let available = 800;
  const f = await install(t, 'ok(language+n);', {}, () => available * 1024 * 1024);
  await assert.rejects(f.run(), failure);
  available = 1500;
  assert.equal((await f.run()).text, 'zh1');
  available = 750;
  assert.equal((await f.run()).text, 'zh2');
  available = 300;
  await assert.rejects(f.run(), failure);
  available = 1500;
  assert.equal((await f.run()).text, 'zh1');
});

test('invalid input is rejected before dispatching to the GPU', linux, async t => {
  const f = await install(t, 'ok(language+n);');
  await assert.rejects(f.run('fr'));
  const broken = wav(); broken.writeUInt16LE(2, 22);
  for (const audio of [new Uint8Array(), broken, wav(132), wav().subarray(1)]) await assert.rejects(f.run('en', audio));
  assert.equal((await f.run('en')).text, 'en1');
});

test('unexpected, CPU-labelled, oversized, partial and failed replies never fall back or expose details', linux, async t => {
  for (const behavior of ["process.stdout.write('invalid\\n');", "process.stdout.write('x'.repeat(131073));",
    "process.stdout.write('{}\\n{}\\n');",
    "process.stdout.write(JSON.stringify({text:'x',backend:'other'})+'\\n');",
    "process.stdout.write(JSON.stringify({text:'x',backend:'cpu'})+'\\n');",
    "process.stdout.write(JSON.stringify({error:'private'})+'\\n');", "process.exit(1);"]) {
    const f = await install(t, behavior);
    await assert.rejects(f.run(), failure);
  }
  const f = await install(t, "process.stdout.write('{private');", { timeoutMs: 1000 });
  await assert.rejects(f.run(), failure);
});

test('serialize requests, release cancelled queue slots and kill after cancellation without fallback', linux, async t => {
  const f = await install(t, "if(language!=='zh') ok(language);");
  const first = new AbortController(), queued = new AbortController();
  const active = f.run('zh', wav(), first.signal);
  const waiting = f.run('ko', wav(), queued.signal);
  const a = f.run('ja'), b = f.run('en');
  await assert.rejects(f.run());
  queued.abort(); await assert.rejects(waiting);
  const c = f.run('yue');
  await delay(150); first.abort(); await assert.rejects(active);
  assert.deepEqual((await Promise.all([a, b, c])).map(result => result.text), ['ja', 'en', 'yue']);
  const draining = Promise.allSettled([f.run(), f.run('en')]);
  await delay(50); await f.engine.dispose();
  assert.ok((await draining).every(result => result.status === 'rejected'));
  await assert.rejects(f.run());
});

test('the official voice bundle and this host alone pin the GPU, reject cloud and CPU, and release the provider',
  { skip: !process.env.DSH_INSTALL_DIR || process.platform !== 'linux' || !process.getuid() }, async t => {
    const f = await install(t, 'ok(language);');
    const require = createRequire(`${process.env.DSH_INSTALL_DIR}/package.json`);
    const { Context } = require('@deepseek-ai/cordis');
    const { composeEntries, loadOverlayPatches } = require('@deepseek-ai/dsh-app-boot');
    const base = require.resolve('@deepseek-ai/dsh-experimental-voice-input-bundle/cordis.patch.yml');
    const patch = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url));
    const rows = composeEntries([loadOverlayPatches('dsh', base), loadOverlayPatches('dsh', patch)]);
    const row = id => rows.find(item => item.id === id);
    assert.equal(row('local-voice').name, '@local/dsh-local-voice');
    assert.equal(row('speech-to-text-sensevoice').disabled, true);
    assert.equal(row('speech-to-text-deepseek').disabled, true);
    assert.deepEqual(row('speech-to-text').config.autoOrder, [ACCEL_ID]);
    assert.equal(row('speech-to-text').config.defaultProvider, ACCEL_ID);
    assert.ok(!row('ui-voice-input').disabled && !row('api-speech-to-text').disabled);
    const Speech = require(row('speech-to-text').name).default;
    const ctx = new Context();
    const mount = (ctx.use ?? ctx.plugin).bind(ctx);
    const home = process.env.HOME;
    try {
      process.env.HOME = f.home;
      for (const defaultProvider of [ACCEL_ID, 'auto']) {
        const registry = await mount(Speech, { ...row('speech-to-text').config, defaultProvider });
        const speech = ctx.speechToText;
        await f.save({ enabled: false });
        const missing = await mount(plugin);
        assert.deepEqual(speech.listProviders(), []);
        assert.throws(() => speech.resolve({ audio: wav() }));
        await missing.dispose();
        await f.save();
        const fiber = await mount(plugin);
        const snapshot = speech.snapshot();
        assert.equal(snapshot.selection.providerId, ACCEL_ID);
        assert.deepEqual(snapshot.providers, [fast]);
        const caller = AbortSignal.timeout(5000);
        const spec = speech.resolve({ audio: wav(), language: 'en' });
        for (const providerId of [local.id, 'deepseek-asr']) {
          assert.throws(() => speech.resolve({ audio: wav(), providerId }));
        }
        assert.equal((await speech.transcribe(spec, caller)).text, 'en');
        await f.save({ enabled: false });
        await assert.rejects(speech.transcribe(spec, caller), failure);
        await fiber.dispose();
        await assert.rejects(speech.transcribe(spec, caller));
        assert.throws(() => speech.resolve({ audio: wav() }));
        assert.deepEqual(speech.listProviders(), []);
        await registry.dispose();
      }
    } finally {
      if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
      await ctx.fiber.dispose();
    }
  });
