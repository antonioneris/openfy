package com.openfy.player.online

import java.net.HttpURLConnection
import java.net.URL
import org.schabi.newpipe.extractor.downloader.Downloader
import org.schabi.newpipe.extractor.downloader.Request
import org.schabi.newpipe.extractor.downloader.Response
import org.schabi.newpipe.extractor.exceptions.ReCaptchaException

/** HTTP for NewPipeExtractor. A bot check is reported as an error and never solved. */
class OpenFyDownloader(
    private val connect: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection }
) : Downloader() {

    override fun execute(request: Request): Response {
        val connection = connect(URL(request.url()))
        try {
            connection.connectTimeout = 20_000
            connection.readTimeout = 30_000
            connection.requestMethod = request.httpMethod()
            connection.setRequestProperty("User-Agent", USER_AGENT)
            for ((name, values) in request.headers()) {
                values.forEachIndexed { index, value ->
                    if (index == 0) connection.setRequestProperty(name, value)
                    else connection.addRequestProperty(name, value)
                }
            }
            val data = request.dataToSend()
            if (data != null) {
                connection.doOutput = true
                connection.outputStream.use { it.write(data) }
            }

            val status = connection.responseCode
            val latestUrl = connection.url.toString()
            if (status == 429 || latestUrl.contains("google.com/sorry/")) {
                throw ReCaptchaException("Bot check or rate limit (HTTP $status)", request.url())
            }
            val stream = if (status >= 400) connection.errorStream else connection.inputStream
            val body = stream?.use { String(it.readBytes(), Charsets.UTF_8) }.orEmpty()

            val headers = HashMap<String, List<String>>()
            // The status line comes under a null name.
            for (entry in connection.headerFields.entries) {
                val name: String? = entry.key
                if (name != null) headers[name] = entry.value
            }
            return Response(status, connection.responseMessage.orEmpty(), headers, body, latestUrl)
        } finally {
            connection.disconnect()
        }
    }

    private companion object {
        const val USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; rv:140.0) Gecko/20100101 Firefox/140.0"
    }
}
