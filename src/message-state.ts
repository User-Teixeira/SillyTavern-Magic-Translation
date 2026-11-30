/** Translation belongs to the active swipe, never to every alternative. */
export function syncTranslationToSwipe(message: any): void {
  const id = message?.swipe_id;
  if (!Number.isInteger(id) || !Array.isArray(message.swipe_info) || !message.swipe_info[id]) return;
  message.swipe_info[id].extra = structuredClone(message.extra ?? {});
}

export function chatIdentity(context: any): string {
  return JSON.stringify([
    context.characterId ?? null,
    context.groupId ?? null,
    context.getCurrentChatId?.() ?? context.chatId ?? null,
  ]);
}
