import Foundation
import JavaScriptCore

/// One JavaScript context with a virtual machine and a serial queue of its own.
/// JavaScriptCore has no public way to stop a loop that never ends, so a context
/// that takes too long is abandoned with its queue, and another one is made.
final class Sandbox: @unchecked Sendable {
    private let queue = DispatchQueue(label: "openfy.plugin", qos: .userInitiated)
    private let lock = NSLock()
    private var waiting: [Int: CheckedContinuation<String, Error>] = [:]
    private var last = 0
    private var closed: OnlineError?
    // Only touched on the queue.
    private var context: JSContext?
    private var broken: OnlineError?

    /// The first script is the runtime; a plugin's code comes after it.
    init(_ scripts: [String]) {
        queue.async { [self] in
            guard let context = JSContext(virtualMachine: JSVirtualMachine()) else {
                broken = OnlineError(.unknown, detail: "no JavaScript context")
                return
            }
            context.exceptionHandler = { context, value in context?.exception = value }
            for script in scripts {
                context.evaluateScript(script)
                if let problem = context.exception {
                    broken = OnlineError(.invalidInput, detail: String("\(problem)".prefix(300)))
                    return
                }
            }
            self.context = context
        }
    }

    var isClosed: Bool { lock.withLock { closed != nil } }

    /// Calls `__openfy.<method>` and returns the text it answers. Past the deadline the context is given up.
    func run(_ method: String, _ arguments: [Any] = [], deadline: Date) async throws -> String {
        let alarm = DispatchWorkItem { [weak self] in self?.close(OnlineError(.interrupted, detail: "plugin timeout")) }
        DispatchQueue.global().asyncAfter(deadline: .now() + max(0, deadline.timeIntervalSinceNow), execute: alarm)
        defer { alarm.cancel() }
        return try await withCheckedThrowingContinuation { continuation in
            let (key, gone) = lock.withLock { () -> (Int, OnlineError?) in
                last += 1
                if closed == nil { waiting[last] = continuation }
                return (last, closed)
            }
            if let gone { return continuation.resume(throwing: gone) }
            queue.async { [self] in
                if isClosed { return }
                let result = Result { try invoke(method, arguments) }
                lock.withLock { waiting.removeValue(forKey: key) }?.resume(with: result)
            }
        }
    }

    /// Fails everything that waits, also while the queue is stuck. Answers the reason it was first closed for.
    @discardableResult
    func close(_ reason: OnlineError) -> OnlineError {
        let (first, left) = lock.withLock { () -> (OnlineError, [CheckedContinuation<String, Error>]) in
            let first = closed ?? reason
            closed = first
            defer { waiting = [:] }
            return (first, Array(waiting.values))
        }
        left.forEach { $0.resume(throwing: first) }
        return first
    }

    private func invoke(_ method: String, _ arguments: [Any]) throws -> String {
        if let broken { throw broken }
        guard let context else { throw OnlineError(.unknown, detail: "no JavaScript context") }
        context.exception = nil
        let value = context.objectForKeyedSubscript("__openfy")?.invokeMethod(method, withArguments: arguments)
        if let problem = context.exception {
            throw OnlineError(.extractorOutdated, detail: String("\(problem)".prefix(300)))
        }
        guard let value, value.isString, let text = value.toString() else {
            throw OnlineError(.extractorOutdated, detail: "no answer from the runtime")
        }
        return text
    }
}

/// The network a plugin gets: every address and header is checked here.
enum PluginNet {
    static let maxResponse = 16 << 20
    static let maxBody = 1 << 20
    static let maxParallel = 8
    private static let timeout = 30.0
    private static let forbidden: Set<String> = ["cookie", "host", "content-length", "connection", "transfer-encoding", "origin-trial"]

    /// https on port 443, without user or password, on a server of the list.
    static func allowed(_ address: String, _ hosts: [String]) -> Bool {
        guard let host = Validation.httpsHost(address) else { return false }
        return hosts.contains { $0.hasPrefix("*.") ? host.hasSuffix(String($0.dropFirst())) : host == $0 }
    }

    static func headers(_ value: Any?) -> [String: String] {
        var result: [String: String] = [:]
        for (name, value) in value as? JSON ?? [:] {
            let lower = name.lowercased()
            guard let value = value as? String, Validation.matches(name, "[A-Za-z0-9-]{1,40}"),
                  !value.unicodeScalars.contains(where: { $0 == "\r" || $0 == "\n" || $0 == "\0" }),
                  !forbidden.contains(lower), !lower.hasPrefix("proxy-"), !lower.hasPrefix("sec-") else { continue }
            result[name] = value
        }
        return result
    }

    /// Follows at most five redirects, checking each address. 30 s in all.
    static func send(_ http: HTTP, _ address: String, method: String = "GET", headers: [String: String] = [:],
                     body: Data? = nil, limit: Int, deadline: Date,
                     allowed: @escaping (String) -> Bool) async throws -> (HTTPURLResponse, Data, String) {
        let seconds = min(timeout, max(0, deadline.timeIntervalSinceNow))
        return try await withThrowingTaskGroup(of: (HTTPURLResponse, Data, String).self) { group in
            group.addTask {
                var address = address
                var method = method
                var body = body
                for _ in 0...5 {
                    guard Date() < deadline else { throw OnlineError(.interrupted, detail: "plugin timeout") }
                    guard allowed(address), let url = URL(string: address) else {
                        throw OnlineError(.invalidInput, detail: "host not allowed: \(URL(string: address)?.host ?? "")")
                    }
                    var request = URLRequest(url: url)
                    request.httpMethod = method
                    request.httpBody = body
                    headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
                    let (response, data) = try await http.send(request, limit: limit)
                    let status = response.statusCode
                    guard [301, 302, 303, 307, 308].contains(status),
                          let next = response.value(forHTTPHeaderField: "Location") else { return (response, data, address) }
                    guard let target = URL(string: next, relativeTo: url) else {
                        throw OnlineError(.interrupted, detail: "bad redirect")
                    }
                    address = target.absoluteString
                    if status < 307 {
                        method = "GET"
                        body = nil
                    }
                }
                throw OnlineError(.interrupted, detail: "too many redirects")
            }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                throw OnlineError(.interrupted, detail: "request timeout")
            }
            defer { group.cancelAll() }
            return try await group.next()!
        }
    }

    /// The answers to what a plugin asked for, a few at a time.
    static func answer(_ requests: [JSON], _ http: HTTP, hosts: [String], deadline: Date) async -> [JSON] {
        await withTaskGroup(of: (Int, JSON).self) { group in
            var answers = [JSON](repeating: [:], count: requests.count)
            for (index, request) in requests.enumerated() {
                if index >= maxParallel, let done = await group.next() { answers[done.0] = done.1 }
                // Past the deadline the call is lost: nothing else is started.
                if Date() >= deadline {
                    group.cancelAll()
                    break
                }
                group.addTask { (index, await one(request, http, hosts, deadline)) }
            }
            for await done in group { answers[done.0] = done.1 }
            return answers
        }
    }

    private static func one(_ request: JSON, _ http: HTTP, _ hosts: [String], _ deadline: Date) async -> JSON {
        let id = orNull(request["id"] as? NSNumber)
        do {
            guard let address = request["url"] as? String, let method = request["method"] as? String,
                  ["GET", "POST"].contains(method) else { throw OnlineError.invalid("request") }
            let body = (request["body"] as? String).map { Data($0.utf8) }
            guard (body?.count ?? 0) <= maxBody else { throw OnlineError.invalid("body too large") }
            let (response, data, final) = try await send(http, address, method: method, headers: headers(request["headers"]),
                                                         body: body, limit: maxResponse, deadline: deadline) { allowed($0, hosts) }
            var received: [String: String] = [:]
            for (name, value) in response.allHeaderFields {
                let name = "\(name)".lowercased()
                if name != "set-cookie" { received[name] = "\(value)" }
            }
            return ["id": id, "response": ["status": response.statusCode, "url": final, "headers": received,
                                           "text": String(decoding: data, as: UTF8.self)] as JSON]
        } catch {
            var known = OnlineError.from(error)
            if ![.offline, .interrupted, .invalidInput].contains(known.code) { known = OnlineError(.interrupted, known.data) }
            return ["id": id, "error": ["code": known.code.rawValue, "detail": known.data.detail ?? ""]]
        }
    }
}
