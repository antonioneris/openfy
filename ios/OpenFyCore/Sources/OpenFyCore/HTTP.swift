import Foundation

/// One request without cookies and without following redirects, so every hop can be checked.
public protocol HTTP {
    func send(_ request: URLRequest) async throws -> (HTTPURLResponse, Data)
    /// Fails instead of holding more than `limit` bytes.
    func send(_ request: URLRequest, limit: Int) async throws -> (HTTPURLResponse, Data)
}

public final class SystemHTTP: NSObject, HTTP, URLSessionTaskDelegate {
    /// For tests: answers in place of the network. Set before the first request.
    var protocols: [AnyClass] = []
    private lazy var session: URLSession = {
        let settings = URLSessionConfiguration.ephemeral
        settings.httpCookieStorage = nil
        settings.httpShouldSetCookies = false
        settings.httpCookieAcceptPolicy = .never
        settings.urlCache = nil
        settings.urlCredentialStorage = nil
        settings.timeoutIntervalForRequest = 30
        settings.httpMaximumConnectionsPerHost = 8
        if !protocols.isEmpty { settings.protocolClasses = protocols }
        return URLSession(configuration: settings, delegate: self, delegateQueue: nil)
    }()

    public func send(_ request: URLRequest) async throws -> (HTTPURLResponse, Data) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (http, data)
    }

    public func send(_ request: URLRequest, limit: Int) async throws -> (HTTPURLResponse, Data) {
        if limit == .max { return try await send(request) }
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        var data: [UInt8] = []
        guard http.expectedContentLength <= Int64(limit) else {
            bytes.task.cancel()
            throw OnlineError(.interrupted, detail: "response too large")
        }
        data.reserveCapacity(Int(max(0, http.expectedContentLength)))
        for try await byte in bytes {
            guard data.count < limit else {
                bytes.task.cancel()
                throw OnlineError(.interrupted, detail: "response too large")
            }
            data.append(byte)
        }
        return (http, Data(data))
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask,
                           willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                           completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

extension HTTP {
    public func send(_ request: URLRequest, limit: Int) async throws -> (HTTPURLResponse, Data) {
        let (response, data) = try await send(request)
        guard data.count <= limit else { throw OnlineError(.interrupted, detail: "response too large") }
        return (response, data)
    }

    /// A GET that only follows redirects to addresses `allowed` accepts.
    func get(_ address: String, headers: [String: String], limit: Int = .max, allowed: (String) -> Bool) async throws -> (HTTPURLResponse, Data) {
        var address = address
        for _ in 0...5 {
            guard allowed(address), let url = URL(string: address) else {
                throw OnlineError(.extractorOutdated, detail: "host not allowed")
            }
            var request = URLRequest(url: url)
            headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
            let (response, data) = try await send(request, limit: limit)
            guard [301, 302, 303, 307, 308].contains(response.statusCode) else { return (response, data) }
            guard let next = response.value(forHTTPHeaderField: "Location"),
                  let target = URL(string: next, relativeTo: url) else {
                throw OnlineError(.interrupted, ErrorData(detail: "redirect without location", httpStatus: response.statusCode))
            }
            address = target.absoluteString
        }
        throw OnlineError(.interrupted, detail: "too many redirects")
    }

    /// A small file, or nil for any problem: covers and lyrics never stop a download.
    func small(_ address: String, limit: Int, allowed: (String) -> Bool) async -> (type: String, data: Data)? {
        guard let (response, data) = try? await get(address, headers: ["User-Agent": "OpenFy"], limit: limit, allowed: allowed),
              response.statusCode == 200, !data.isEmpty, data.count <= limit else { return nil }
        let type = response.value(forHTTPHeaderField: "Content-Type") ?? ""
        return (type.split(separator: ";").first.map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? "", data)
    }
}
