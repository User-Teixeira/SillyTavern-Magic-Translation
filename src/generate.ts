import { context } from './config.js';

export async function sendGenerateRequest(
  profileId: string,
  prompt: string,
  signal?: AbortSignal,
  preview?: (text: string) => void,
): Promise<string | null> {
  const profile = context.extensionSettings.connectionManager!.profiles.find((p: any) => p.id === profileId);
  if (!profile?.api || !profile.preset) throw new Error('Select a Connection Profile with an API and preset.');

  const request = (stream: boolean) =>
    context.ConnectionManagerRequestService.sendRequest(
      profile.id,
      [
        {
          content: prompt,
          role: 'user',
        },
      ],
      // Let the selected connection profile preset provide the token limit and
      // all other generation parameters instead of overriding them here.
      undefined as unknown as number,
      { includePreset: true, signal, ...(stream ? { stream: true } : {}) },
    );
  if (!preview) return (await request(false)).content;
  let text = '';
  try {
    const response = await request(true);
    if (typeof response !== 'function') return response.content;
    // SillyTavern yields the entire reply so far, not deltas.
    for await (const update of response()) {
      if (signal?.aborted) return null;
      if (typeof update.text !== 'string' || !update.text || update.text === text) continue;
      text = update.text;
      preview(text);
    }
    if (text.trim()) return text;
  } catch (error) {
    // Never replay a partial translation, an aborted request or an unrelated provider error.
    if (signal?.aborted) return null;
    if (
      text ||
      !/stream/i.test(String(error)) ||
      !/unsupported|not supported|does not support|unavailable|not allowed/i.test(String(error))
    )
      throw error;
  }
  if (signal?.aborted) return null;
  return (await request(false)).content;
}
