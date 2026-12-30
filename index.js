import { homedir } from 'node:os';
import { authorized } from './src/authorization.js';
import { localRecognizer } from './src/provider.js';

// The built-in speech registry owns admission and cancels pending transcriptions
// on unload. No browser module, RPC, microphone capture or profile edits here.
export const inject = ['speechToText'];

export async function apply(ctx) {
  const speech = ctx.speechToText;
  if (typeof speech?.register !== 'function') throw new Error('Local voice requires speechToText.register');
  const home = homedir();
  const digest = process.platform === 'linux' && process.getuid()
    ? await authorized(home, null, options => options.sha256) : undefined;
  if (!digest) {
    // Keep the routing guards installed, without advertising a ready provider.
    ctx.logger.warn('Local voice unavailable: check Linux user and offline SenseVoice Vulkan authorization. CPU and cloud fallback are disabled.');
    return;
  }
  if (ctx.fiber.signal?.aborted) return;
  ctx.effect(() => {
    const engine = localRecognizer(home, digest);
    const unregister = speech.register(engine.provider);
    return async () => {
      try { await unregister(); } finally { await engine.dispose(); }
    };
  });
}
