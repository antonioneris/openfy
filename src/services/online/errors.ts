import type { DownloadErrorCode, DownloadFailure } from './types';

export const ONLINE_ERROR_MESSAGES: Record<DownloadErrorCode, string> = {
  OFFLINE: 'Sem conexão com a internet. Reconecte-se e tente novamente.',
  NO_SPACE: 'Não há espaço suficiente no telefone. Libere espaço e tente novamente.',
  UNAVAILABLE: 'Esta música está indisponível ou tem restrição (removida, privada, paga, por idade ou região).',
  RATE_LIMITED: 'O serviço limitou os pedidos. Aguarde alguns minutos e tente novamente.',
  EXTRACTOR_OUTDATED: 'O serviço mudou e o plugin não conseguiu ler a resposta. Procure uma versão nova do plugin.',
  INTERRUPTED: 'O download foi interrompido. Tente novamente.',
  CANCELLED: 'Download cancelado.',
  INVALID_INPUT: 'Não foi possível processar este item: dados inválidos.',
  UNSUPPORTED_FORMAT: 'Não há um formato de áudio desta música que o aparelho consiga tocar.',
  NOT_FOUND: 'O arquivo de áudio não está mais no telefone. Baixe novamente.',
  NO_PLUGIN: 'Nenhum plugin ligado faz isso. Veja Configurações → Plugins.',
  SAVE_FAILED: 'Não foi possível salvar a música na biblioteca. Libere espaço e tente novamente.',
  UNKNOWN: 'Não foi possível concluir. Tente novamente.',
};

const isKnown = (code: unknown): code is DownloadErrorCode =>
  typeof code === 'string' && Object.prototype.hasOwnProperty.call(ONLINE_ERROR_MESSAGES, code);

/** Reads a rejected plugin call (or any error) into a known code plus its facts. */
export function toFailure(error: unknown): DownloadFailure {
  const { code, data, message } = (error ?? {}) as Partial<DownloadFailure> & { message?: unknown };
  if (isKnown(code)) return { code, data };
  // Errors from the desktop download keep only their message, with the code inside it.
  const tagged = typeof message === 'string' ? /\[([A-Z_]+)\]/.exec(message)?.[1] : undefined;
  return { code: isKnown(tagged) ? tagged : 'UNKNOWN', data };
}

/** The plugin that was running this was swapped, updated or turned off: not a failure of the song. */
export function pluginChanged(error: unknown): boolean {
  const { code, data } = toFailure(error);
  const { message } = (error ?? {}) as { message?: unknown };
  return code === 'NO_PLUGIN' && `${data?.detail ?? ''} ${String(message ?? '')}`.includes('plugin changed');
}

export const errorMessage = (error: unknown): string => ONLINE_ERROR_MESSAGES[toFailure(error).code];

/** Lines shown under "detalhes", so a failure can be reported. */
export function errorDetails({ code, data }: DownloadFailure): string[] {
  const rows: [string, unknown][] = [
    ['código', code],
    ['HTTP', data?.httpStatus],
    ['bytes', data?.bytes],
    ['total', data?.totalBytes],
    ['itag', data?.itag],
    ['tentativas', data?.attempts],
    ['detalhe', data?.detail],
  ];
  return rows.filter(([, value]) => value !== undefined && value !== null).map(([name, value]) => `${name}: ${value}`);
}
