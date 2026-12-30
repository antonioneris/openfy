import type { DownloadErrorCode, DownloadFailure } from './types';

export const ONLINE_ERROR_MESSAGES: Record<DownloadErrorCode, string> = {
  OFFLINE: 'Sem conexão com a internet. Reconecte-se e tente novamente.',
  NO_SPACE: 'Não há espaço suficiente no telefone. Libere espaço e tente novamente.',
  UNAVAILABLE: 'Este vídeo está indisponível ou tem restrição (removido, privado, pago, para membros, por idade ou região).',
  RATE_LIMITED: 'O YouTube limitou os pedidos. Aguarde alguns minutos e tente novamente.',
  EXTRACTOR_OUTDATED: 'O YouTube mudou e o componente de download está desatualizado. Atualize o OpenFy.',
  INTERRUPTED: 'O download foi interrompido. Tente novamente.',
  CANCELLED: 'Download cancelado.',
  INVALID_INPUT: 'Não foi possível processar este item: dados inválidos.',
  UNSUPPORTED_FORMAT: 'Não há um formato de áudio deste vídeo que o telefone consiga tocar.',
  NOT_FOUND: 'O arquivo de áudio não está mais no telefone. Baixe novamente.',
  SAVE_FAILED: 'Não foi possível salvar a música na biblioteca. Libere espaço e tente novamente.',
  UNKNOWN: 'Não foi possível concluir. Tente novamente.',
};

/** Reads a rejected plugin call (or any error) into a known code plus its facts. */
export function toFailure(error: unknown): DownloadFailure {
  const { code, data } = (error ?? {}) as Partial<DownloadFailure>;
  return code && Object.prototype.hasOwnProperty.call(ONLINE_ERROR_MESSAGES, code)
    ? { code, data }
    : { code: 'UNKNOWN', data };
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
