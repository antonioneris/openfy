import Foundation

public typealias JSON = [String: Any]

/// Same names as NativeErrorCode in src/services/online/nativePlugin.ts.
public enum ErrorCode: String, Codable {
    case offline = "OFFLINE"
    case noSpace = "NO_SPACE"
    case unavailable = "UNAVAILABLE"
    case rateLimited = "RATE_LIMITED"
    case extractorOutdated = "EXTRACTOR_OUTDATED"
    case interrupted = "INTERRUPTED"
    case cancelled = "CANCELLED"
    case invalidInput = "INVALID_INPUT"
    case unsupportedFormat = "UNSUPPORTED_FORMAT"
    case notFound = "NOT_FOUND"
    case noPlugin = "NO_PLUGIN"
    case unknown = "UNKNOWN"

    public var message: String {
        switch self {
        case .offline: return "Sem conexão com a internet. Verifique a rede e tente novamente."
        case .noSpace: return "Não há espaço suficiente no aparelho para baixar a música."
        case .unavailable: return "Esta música não está disponível (removida, privada, paga ou restrita por idade ou região)."
        case .rateLimited: return "O serviço limitou os pedidos desta conexão. Aguarde um tempo antes de tentar novamente."
        case .extractorOutdated: return "O serviço mudou e o plugin não conseguiu ler a resposta. Procure uma versão nova do plugin."
        case .interrupted: return "A conexão caiu durante a operação. Tente novamente."
        case .cancelled: return "A operação foi cancelada."
        case .invalidInput: return "Pedido inválido."
        case .unsupportedFormat: return "Não há um formato de áudio desta música que o aparelho consiga tocar."
        case .notFound: return "O arquivo de áudio não está mais no aparelho."
        case .noPlugin: return "Nenhum plugin ligado faz isso. Veja Configurações → Plugins."
        case .unknown: return "Não foi possível concluir a operação."
        }
    }
}

/// Facts about a failure. Never holds URLs, IP addresses or tokens.
public struct ErrorData: Codable, Equatable {
    public var detail: String?
    public var httpStatus: Int?
    public var itag: Int?
    public var bytes: Int?
    public var totalBytes: Int?
    public var attempts: Int?

    public init(detail: String? = nil, httpStatus: Int? = nil, itag: Int? = nil,
                bytes: Int? = nil, totalBytes: Int? = nil, attempts: Int? = nil) {
        self.detail = detail
        self.httpStatus = httpStatus
        self.itag = itag
        self.bytes = bytes
        self.totalBytes = totalBytes
        self.attempts = attempts
    }

    public var json: JSON {
        var value = JSON()
        value["detail"] = detail
        value["httpStatus"] = httpStatus
        value["itag"] = itag
        value["bytes"] = bytes
        value["totalBytes"] = totalBytes
        value["attempts"] = attempts
        return value
    }
}

public struct OnlineError: Error, Codable, Equatable {
    public let code: ErrorCode
    public var data: ErrorData

    public init(_ code: ErrorCode, _ data: ErrorData = ErrorData()) {
        self.code = code
        self.data = data
    }

    public init(_ code: ErrorCode, detail: String) {
        self.init(code, ErrorData(detail: detail))
    }

    static func invalid(_ detail: String) -> OnlineError { OnlineError(.invalidInput, detail: detail) }

    /// Any failure as one the page knows. `data` says how far the work had gone.
    public static func from(_ error: Error, _ data: ErrorData = ErrorData()) -> OnlineError {
        if let known = error as? OnlineError { return known }
        var data = data
        let system = error as NSError
        // Domain and number only: the description may hold an address.
        data.detail = data.detail ?? "\(system.domain) \(system.code)"
        if error is CancellationError { return OnlineError(.cancelled, data) }
        if system.domain == NSURLErrorDomain {
            switch URLError.Code(rawValue: system.code) {
            case .cancelled: return OnlineError(.cancelled, data)
            case .notConnectedToInternet, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed,
                 .dataNotAllowed, .internationalRoamingOff:
                return OnlineError((data.bytes ?? 0) == 0 ? .offline : .interrupted, data)
            default: return OnlineError(.interrupted, data)
            }
        }
        if (system.domain == NSCocoaErrorDomain && system.code == NSFileWriteOutOfSpaceError) ||
            (system.domain == NSPOSIXErrorDomain && system.code == Int(ENOSPC)) {
            return OnlineError(.noSpace, data)
        }
        return OnlineError(.unknown, data)
    }
}

func orNull(_ value: Any?) -> Any { value ?? NSNull() }
