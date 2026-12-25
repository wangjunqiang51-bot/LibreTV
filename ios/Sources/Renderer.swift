import Foundation

private final class DescriptionParser: NSObject, XMLParserDelegate {
    var services = [[String:String]]()
    var service: [String:String]?
    var base: String?
    var value = ""
    func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?, attributes: [String:String] = [:]) {
        value = ""
        if name == "service" { service = [:] }
    }
    func parser(_ parser: XMLParser, foundCharacters string: String) { value += string }
    func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
        let clean = value.trimmingCharacters(in:.whitespacesAndNewlines)
        if name == "URLBase" { base = clean }
        if name == "serviceType" || name == "controlURL" { service?[name] = clean }
        if name == "service", let result = service { services.append(result); service = nil }
    }
}

enum Renderer {
    static func play(_ media: URL, description: URL) async throws {
        guard ["http","https"].contains(description.scheme ?? "") else { throw URLError(.badURL) }
        let (data,response) = try await URLSession.shared.data(from: description)
        let document = DescriptionParser()
        let parser = XMLParser(data:data)
        parser.shouldProcessNamespaces = true
        parser.delegate = document
        guard parser.parse(), let service = document.services.first(where: { $0["serviceType"]?.hasPrefix("urn:schemas-upnp-org:service:AVTransport:") == true }),
              let type = service["serviceType"], let control = service["controlURL"],
              let url = URL(string:control, relativeTo:document.base.flatMap(URL.init(string:)) ?? response.url ?? description)?.absoluteURL else { throw URLError(.cannotParseResponse) }
        let safe = media.absoluteString.replacingOccurrences(of:"&",with:"&amp;").replacingOccurrences(of:"<",with:"&lt;").replacingOccurrences(of:">",with:"&gt;")
        for (action,fields) in [("SetAVTransportURI","<CurrentURI>\(safe)</CurrentURI><CurrentURIMetaData/>"),("Play","<Speed>1</Speed>")] {
            var request = URLRequest(url:url)
            request.httpMethod = "POST"
            request.setValue("text/xml; charset=utf-8", forHTTPHeaderField:"Content-Type")
            request.setValue("\"\(type)#\(action)\"",forHTTPHeaderField:"SOAPAction")
            let body = "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:\(action) xmlns:u=\"\(type)\"><InstanceID>0</InstanceID>\(fields)</u:\(action)></s:Body></s:Envelope>"
            request.httpBody = Data(body.utf8)
            let (_,reply) = try await URLSession.shared.data(for:request)
            guard let http = reply as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { throw URLError(.badServerResponse) }
        }
    }
}
