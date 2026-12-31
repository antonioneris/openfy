package com.openfy.player.online

import java.io.IOException
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.CancellationException

/** Same names as NativeErrorCode in src/services/online/nativePlugin.ts. */
enum class ErrorCode(val message: String) {
    OFFLINE("Sem conexão com a internet. Verifique a rede e tente novamente."),
    NO_SPACE("Não há espaço suficiente no aparelho para baixar a música."),
    UNAVAILABLE("Esta música não está disponível (removida, privada, paga ou restrita por idade ou região)."),
    RATE_LIMITED("O serviço limitou os pedidos desta conexão. Aguarde um tempo antes de tentar novamente."),
    EXTRACTOR_OUTDATED("O serviço mudou e o plugin não conseguiu ler a resposta. Procure uma versão nova do plugin."),
    INTERRUPTED("A conexão caiu durante a operação. Tente novamente."),
    CANCELLED("A operação foi cancelada."),
    INVALID_INPUT("Pedido inválido."),
    UNSUPPORTED_FORMAT("Não há um formato de áudio desta música que o aparelho consiga tocar."),
    NOT_FOUND("O arquivo de áudio não está mais no aparelho."),
    NO_PLUGIN("Nenhum plugin ligado faz isso. Veja Configurações → Plugins."),
    UNKNOWN("Não foi possível concluir a operação.")
}

/** Facts about a failure. Never holds URLs, IP addresses or tokens. */
data class ErrorData(
    val detail: String? = null,
    val httpStatus: Int? = null,
    val itag: Int? = null,
    val bytes: Long? = null,
    val totalBytes: Long? = null,
    val attempts: Int? = null
)

class OnlineException(
    val code: ErrorCode,
    val data: ErrorData = ErrorData(),
    cause: Throwable? = null
) : Exception(code.message, cause)

object Errors {
    private val URLS = Regex("""[a-z][a-z0-9+.-]*://\S+""", RegexOption.IGNORE_CASE)
    private val HOSTS = Regex("""\b[\w-]+(\.[\w-]+)*\.(com|net|org|io|tv|me|app|dev|br|co|be)\b\S*""", RegexOption.IGNORE_CASE)
    private val IPV4 = Regex("""\b(\d{1,3}\.){3}\d{1,3}\b""")
    private val IPV6 = Regex("""(?<![\w:])([0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])""", RegexOption.IGNORE_CASE)
    private val SECRETS = Regex("""\b(ip|sig|signature|lsig|pot|visitorData|cpn|token|key|secret)=[^\s&]+""", RegexOption.IGNORE_CASE)

    fun redact(text: String): String = text
        .replace(URLS, "<url>")
        .replace(HOSTS, "<host>")
        .replace(SECRETS, "$1=<omitido>")
        .replace(IPV4, "<ip>")
        .replace(IPV6, "<ip>")
        .take(300)

    /** Exception types and messages down the cause chain, safe to show to the owner. */
    fun describe(error: Throwable): String = redact(
        chain(error).joinToString(" <- ") { "${it.javaClass.simpleName}: ${it.message ?: "-"}" }
    )

    internal fun chain(error: Throwable): List<Throwable> =
        generateSequence(error) { it.cause }.take(8).toList()

    fun isNoSpace(error: Throwable): Boolean = chain(error).any {
        val message = it.message.orEmpty()
        message.contains("ENOSPC") || message.contains("No space left")
    }

    private fun isNoNetwork(error: IOException): Boolean =
        error is UnknownHostException ||
            error is ConnectException ||
            error is NoRouteToHostException ||
            (error is SocketException && error.message.orEmpty().contains("unreachable", ignoreCase = true))

    private fun codeFor(error: Throwable, bytesReceived: Long): ErrorCode {
        val causes = chain(error)
        if (causes.any { it is CancellationException || it is InterruptedException }) return ErrorCode.CANCELLED
        if (isNoSpace(error)) return ErrorCode.NO_SPACE
        val io = causes.filterIsInstance<IOException>().firstOrNull()
        if (io != null) {
            return when {
                io is InterruptedIOException && io !is SocketTimeoutException -> ErrorCode.CANCELLED
                bytesReceived == 0L && isNoNetwork(io) -> ErrorCode.OFFLINE
                else -> ErrorCode.INTERRUPTED
            }
        }
        return ErrorCode.UNKNOWN
    }

    fun map(error: Throwable, data: ErrorData = ErrorData()): OnlineException {
        if (error is OnlineException) return error
        val code = codeFor(error, data.bytes ?: 0L)
        return OnlineException(code, data.copy(detail = data.detail ?: describe(error)), error)
    }
}
