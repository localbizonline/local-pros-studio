// Run locally: node --env-file=.env.local scripts/elevenlabs-tts.mjs request.json output.mp3
// Each run generates one paid take. Keep request files and audio outside the public site.
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { createWriteStream } from 'node:fs';
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

async function main() {
  const [requestPath, output] = process.argv.slice(2);
  if (!requestPath || !output?.endsWith('.mp3')) {
    throw new Error('Provide a request JSON file and a new output.mp3 path.');
  }
  if (!process.env.ELEVENLABS_API_KEY) throw new Error('Load .env.local with --env-file.');
  for (const path of [output, `${output}.partial`, `${output}.json`]) {
    try {
      await access(path);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    throw new Error(`Output already exists: ${path}`);
  }
  const { voiceId, ...request } = JSON.parse(await readFile(requestPath, 'utf8'));
  if (!voiceId || !request.text || !request.modelId) throw new Error('Incomplete speech request.');
  const client = new ElevenLabsClient();
  const voice = await client.voices.get(voiceId, { maxRetries: 0 });
  console.log(JSON.stringify({ voiceId, name: voice.name, category: voice.category }));

  // Verify the serialized request before a paid call, and retain only safe response metadata.
  const originalFetch = globalThis.fetch;
  let sentRequest;
  let responseMetadata;
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    const settings = body.voice_settings;
    // The current SDK omits cloneStrength; the v4 API accepts clone_strength.
    // Preserve the explicit value instead of silently using the API default.
    if (settings && settings.clone_strength === undefined && request.voiceSettings.cloneStrength !== undefined) {
      settings.clone_strength = request.voiceSettings.cloneStrength;
      options = { ...options, body: JSON.stringify(body) };
    }
    if (settings?.stability !== request.voiceSettings.stability ||
        settings?.similarity_boost !== request.voiceSettings.similarityBoost ||
        settings?.clone_strength !== request.voiceSettings.cloneStrength) {
      throw new Error('The SDK did not preserve the requested voice settings. No generation sent.');
    }
    sentRequest = body;
    const response = await originalFetch(url, options);
    responseMetadata = {
      status: response.status,
      requestId: response.headers.get('request-id'),
      characterCount: response.headers.get('x-character-count'),
      contentType: response.headers.get('content-type'),
    };
    return response;
  };
  await mkdir(dirname(output), { recursive: true });
  try {
    const audio = await client.textToSpeech.convert(voiceId, request, {
      maxRetries: 0,
      timeoutInSeconds: 180,
    });
    await pipeline(Readable.fromWeb(audio), createWriteStream(`${output}.partial`, { flags: 'wx' }));
    await rename(`${output}.partial`, output);
    await writeFile(`${output}.json`, JSON.stringify({
      createdAt: new Date().toISOString(), voiceId, voiceName: voice.name,
      outputFormat: request.outputFormat, sentRequest, responseMetadata,
    }, null, 2), { flag: 'wx' });
    console.log(JSON.stringify({ output, ...responseMetadata }));
  } finally {
    globalThis.fetch = originalFetch;
  }
}

main().catch((error) => {
  const message = String(error.message).replaceAll(process.env.ELEVENLABS_API_KEY || '\0', '[redacted]');
  console.error(message);
  process.exitCode = 1;
});
