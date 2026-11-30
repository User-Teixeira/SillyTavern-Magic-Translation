export interface ContextMessage {
  mes: string;
  name?: string;
  is_user?: boolean;
  is_system?: boolean;
}

/** One snapshot/selector per message. Selection happens before awaiting any API request. */
export function createSplitContext(history: ContextMessage[], characters: number, enabled = true) {
  const limit = enabled
    ? Math.max(0, Math.min(10000, Math.trunc(Number.isFinite(characters) ? characters : 1000)))
    : 0;
  let remaining = limit;
  const bounded: ContextMessage[] = [];
  // Budget the chronological concatenation, retaining the latest text across at most two messages.
  for (const message of history.slice(-2).reverse()) {
    if (!remaining || !message.mes) continue;
    const separator = bounded.length ? 2 : 0;
    if (remaining <= separator) break;
    const mes = message.mes.slice(-(remaining - separator));
    bounded.unshift({ mes, name: message.name, is_user: message.is_user, is_system: message.is_system });
    remaining -= mes.length + separator;
  }
  const previousMessages = bounded
    .map((message) => {
      const role = message.is_system ? 'System' : message.is_user ? 'User' : 'Assistant';
      const name = message.name ? ': ' + message.name.slice(0, 80) : '';
      return '[' + role + name + ']\n' + message.mes;
    })
    .join('\n\n');
  let firstPart = true;
  return (previousSource: string) => {
    const first = firstPart;
    firstPart = false;
    return {
      previousSource: limit ? (first ? previousMessages : previousSource.slice(-limit)) : '',
      history: first && limit ? bounded : [],
    };
  };
}
