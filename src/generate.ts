import { context } from './config.js';

export async function sendGenerateRequest(
  profileId: string,
  prompt: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const profile = context.extensionSettings.connectionManager!.profiles.find((p: any) => p.id === profileId);
  if (!profile?.api || !profile.preset) throw new Error('Select a Connection Profile with an API and preset.');

  const response = await context.ConnectionManagerRequestService.sendRequest(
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
    { includePreset: true, signal },
  );
  return response.content;
}
