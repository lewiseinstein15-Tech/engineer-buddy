// buddy-net — loopback TLS helper for Buddy Code.
//
// The Rattle core speaks plain HTTP/1.1 to this process; buddy-net performs
// the HTTPS request with rustls, verifies the chain and hostname, and streams
// the response back. It binds loopback only, allows only configured hosts and
// port 443 by default, follows no redirects, ignores proxy environment
// variables, and never logs headers, bodies or tokens.

use std::env;
use std::fs::File;
use std::io::{BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;

const MAX_HEAD_BYTES: usize = 64 * 1024;
const CHUNK: usize = 8192;

#[derive(Clone, Debug)]
struct Config {
    listen: String,
    allow_hosts: Vec<String>,
    allow_ports: Vec<u16>,
    ca_file: Option<PathBuf>,
    connect_timeout: Duration,
    read_timeout: Duration,
    write_timeout: Duration,
    total_timeout: Duration,
    max_request_bytes: usize,
    max_response_bytes: usize,
    once: bool,
    show_help: bool,
    show_version: bool,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            listen: "127.0.0.1:8787".to_string(),
            allow_hosts: Vec::new(),
            allow_ports: vec![443],
            ca_file: None,
            connect_timeout: Duration::from_secs(10),
            read_timeout: Duration::from_secs(120),
            write_timeout: Duration::from_secs(30),
            total_timeout: Duration::from_secs(120),
            max_request_bytes: 8 * 1024 * 1024,
            max_response_bytes: 16 * 1024 * 1024,
            once: false,
            show_help: false,
            show_version: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
struct Url {
    host: String,
    port: u16,
    path: String,
}

#[derive(Clone, Debug, PartialEq)]
struct Head {
    method: String,
    target: String,
    version: String,
    headers: Vec<(String, String)>,
    content_length: usize,
}

#[derive(Clone, Debug, PartialEq)]
enum ProxyError {
    BadRequest(String),
    Forbidden(String),
    PayloadTooLarge(String),
    BadGateway(String),
    GatewayTimeout(String),
}

impl ProxyError {
    fn status(&self) -> u16 {
        match self {
            ProxyError::BadRequest(_) => 400,
            ProxyError::Forbidden(_) => 403,
            ProxyError::PayloadTooLarge(_) => 413,
            ProxyError::BadGateway(_) => 502,
            ProxyError::GatewayTimeout(_) => 504,
        }
    }

    fn reason(&self) -> &'static str {
        match self {
            ProxyError::BadRequest(_) => "Bad Request",
            ProxyError::Forbidden(_) => "Forbidden",
            ProxyError::PayloadTooLarge(_) => "Payload Too Large",
            ProxyError::BadGateway(_) => "Bad Gateway",
            ProxyError::GatewayTimeout(_) => "Gateway Timeout",
        }
    }

    fn message(&self) -> &str {
        match self {
            ProxyError::BadRequest(m)
            | ProxyError::Forbidden(m)
            | ProxyError::PayloadTooLarge(m)
            | ProxyError::BadGateway(m)
            | ProxyError::GatewayTimeout(m) => m,
        }
    }
}

fn main() {
    if let Err(message) = run(env::args().skip(1).collect()) {
        eprintln!("buddy-net: {message}");
        std::process::exit(2);
    }
}

fn run(args: Vec<String>) -> Result<(), String> {
    let config = Config::from_args(args)?;
    if config.show_help {
        print!("{HELP}");
        return Ok(());
    }
    if config.show_version {
        println!("buddy-net {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if config.allow_hosts.is_empty() {
        eprintln!("buddy-net: warning: no hosts allowlisted; every request will be refused");
    }
    let agent = build_agent(&config)?;
    serve(config, agent)
}

const HELP: &str = "buddy-net — loopback TLS helper for Buddy Code

  buddy-net [options]

  --listen ADDR             loopback address (default 127.0.0.1:8787)
  --config PATH             read gateway hosts from a Buddy JSON config
  --allow HOST              allow a host (repeatable; merged with the config)
  --allow-port PORT         allow a non-443 port (repeatable; for tests)
  --ca-file PATH            add a PEM CA bundle (system roots stay trusted)
  --connect-timeout-ms N    default 10000
  --read-timeout-ms N       default 120000
  --write-timeout-ms N      default 30000
  --timeout-ms N            idle deadline; resets whenever data arrives (default 120000)
  --max-request-bytes N     default 8388608
  --max-response-bytes N    default 16777216
  --once                    handle one connection and exit
  --version                 print the version
  --help                    this text

Contract: loopback only; certificate and hostname verification; only
configured hosts; port 443 by default; no redirects; proxy environment
variables are ignored; headers, bodies and tokens are never logged.
";

impl Config {
    fn from_args(args: Vec<String>) -> Result<Config, String> {
        let mut config = Config::default();
        let mut config_path: Option<PathBuf> = None;
        let mut index = 0;
        while index < args.len() {
            let value = |index: usize| -> Result<String, String> {
                args.get(index + 1)
                    .cloned()
                    .ok_or_else(|| format!("{} needs a value", args[index]))
            };
            match args[index].as_str() {
                "--listen" => {
                    config.listen = value(index)?;
                    index += 1;
                }
                "--config" => {
                    config_path = Some(PathBuf::from(value(index)?));
                    index += 1;
                }
                "--allow" => {
                    let host = value(index)?.to_ascii_lowercase();
                    if !config.allow_hosts.contains(&host) {
                        config.allow_hosts.push(host);
                    }
                    index += 1;
                }
                "--allow-port" => {
                    let port: u16 = value(index)?
                        .parse()
                        .map_err(|_| "--allow-port needs a port number".to_string())?;
                    if port == 0 {
                        return Err("--allow-port cannot be 0".to_string());
                    }
                    if !config.allow_ports.contains(&port) {
                        config.allow_ports.push(port);
                    }
                    index += 1;
                }
                "--ca-file" => {
                    config.ca_file = Some(PathBuf::from(value(index)?));
                    index += 1;
                }
                "--connect-timeout-ms" => {
                    config.connect_timeout = millis(&value(index)?)?;
                    index += 1;
                }
                "--read-timeout-ms" => {
                    config.read_timeout = millis(&value(index)?)?;
                    index += 1;
                }
                "--write-timeout-ms" => {
                    config.write_timeout = millis(&value(index)?)?;
                    index += 1;
                }
                "--timeout-ms" => {
                    config.total_timeout = millis(&value(index)?)?;
                    index += 1;
                }
                "--max-request-bytes" => {
                    config.max_request_bytes = number(&value(index)?)?;
                    index += 1;
                }
                "--max-response-bytes" => {
                    config.max_response_bytes = number(&value(index)?)?;
                    index += 1;
                }
                "--once" => config.once = true,
                "--version" | "-V" => config.show_version = true,
                "--help" | "-h" => config.show_help = true,
                other => return Err(format!("unknown option {other}")),
            }
            index += 1;
        }

        if let Some(path) = config_path {
            for host in hosts_from_config(&path)? {
                if !config.allow_hosts.contains(&host) {
                    config.allow_hosts.push(host);
                }
            }
        }

        let address: SocketAddr = config
            .listen
            .parse()
            .map_err(|_| format!("listen address must be 127.0.0.1:PORT, not {}", config.listen))?;
        if !address.ip().is_loopback() {
            return Err(format!("listen address must be loopback, not {}", config.listen));
        }
        config.listen = address.to_string();
        if !config.allow_ports.contains(&443) {
            config.allow_ports.push(443);
        }
        Ok(config)
    }
}

fn millis(text: &str) -> Result<Duration, String> {
    let value: u64 = text.parse().map_err(|_| format!("not a number: {text}"))?;
    if value == 0 {
        return Err("a timeout must be greater than zero".to_string());
    }
    Ok(Duration::from_millis(value))
}

fn number(text: &str) -> Result<usize, String> {
    let value: usize = text.parse().map_err(|_| format!("not a number: {text}"))?;
    if value == 0 {
        return Err("a size limit must be greater than zero".to_string());
    }
    Ok(value)
}

fn hosts_from_config(path: &PathBuf) -> Result<Vec<String>, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("cannot read config {}: {error}", path.display()))?;
    let document: Value = serde_json::from_str(&text)
        .map_err(|error| format!("config {} is not valid JSON: {error}", path.display()))?;
    let mut hosts: Vec<String> = Vec::new();
    if let Some(list) = document
        .get("net")
        .and_then(|net| net.get("allowHosts"))
        .and_then(|value| value.as_array())
    {
        for item in list {
            if let Some(host) = item.as_str() {
                let host = host.to_ascii_lowercase();
                if !hosts.contains(&host) {
                    hosts.push(host);
                }
            }
        }
    }
    if let Some(gateways) = document.get("gateways") {
        match gateways {
            Value::Object(table) => {
                for (_, gateway) in table {
                    add_base_url(gateway, &mut hosts);
                }
            }
            Value::Array(list) => {
                for gateway in list {
                    add_base_url(gateway, &mut hosts);
                }
            }
            _ => {}
        }
    }
    Ok(hosts)
}

fn add_base_url(gateway: &Value, hosts: &mut Vec<String>) {
    if let Some(url) = gateway.get("baseUrl").and_then(|value| value.as_str()) {
        if let Some(host) = https_host(url) {
            if !hosts.contains(&host) {
                hosts.push(host);
            }
        }
    }
}

fn https_host(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://")?;
    let authority = rest.split('/').next()?;
    if authority.is_empty() {
        return None;
    }
    let host = match authority.rsplit_once(':') {
        Some((host, port)) if port.chars().all(|c| c.is_ascii_digit()) => host,
        _ => authority,
    };
    if host.is_empty() {
        None
    } else {
        Some(host.to_ascii_lowercase())
    }
}

fn build_agent(config: &Config) -> Result<ureq::Agent, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut roots = rustls::RootCertStore::empty();
    let native = rustls_native_certs::load_native_certs();
    for certificate in native.certs {
        let _ = roots.add(certificate);
    }
    if let Some(path) = &config.ca_file {
        let file = File::open(path)
            .map_err(|error| format!("cannot open CA file {}: {error}", path.display()))?;
        let mut reader = BufReader::new(file);
        for certificate in rustls_pemfile::certs(&mut reader) {
            let certificate = certificate
                .map_err(|error| format!("cannot read CA file {}: {error}", path.display()))?;
            roots
                .add(certificate)
                .map_err(|error| format!("cannot trust CA file {}: {error}", path.display()))?;
        }
    }
    if roots.is_empty() {
        return Err("no trusted certificate roots were loaded".to_string());
    }
    let tls = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let idle = config.read_timeout.min(config.total_timeout);
    Ok(ureq::AgentBuilder::new()
        .tls_config(Arc::new(tls))
        .redirects(0)
        .try_proxy_from_env(false)
        .timeout_connect(config.connect_timeout)
        .timeout_read(idle)
        .timeout_write(config.write_timeout.min(config.total_timeout))
        .build())
}

fn serve(config: Config, agent: ureq::Agent) -> Result<(), String> {
    let listener = TcpListener::bind(&config.listen)
        .map_err(|error| format!("cannot bind {}: {error}", config.listen))?;
    let address = listener
        .local_addr()
        .map_err(|error| format!("cannot read the bound address: {error}"))?;
    println!("buddy-net listening on {address}");
    loop {
        let (mut stream, peer) = listener
            .accept()
            .map_err(|error| format!("accept failed: {error}"))?;
        if !peer.ip().is_loopback() {
            continue;
        }
        if config.once {
            if let Err(error) = handle(&mut stream, &config, &agent) {
                respond(&mut stream, &error);
            }
            return Ok(());
        }
        let config = config.clone();
        let agent = agent.clone();
        thread::spawn(move || {
            if let Err(error) = handle(&mut stream, &config, &agent) {
                respond(&mut stream, &error);
            }
        });
    }
}

fn handle(stream: &mut TcpStream, config: &Config, agent: &ureq::Agent) -> Result<(), ProxyError> {
    let _ = stream.set_read_timeout(Some(config.read_timeout));
    let _ = stream.set_write_timeout(Some(config.write_timeout));

    let (head, body) = read_request(stream, config)?;
    let url = validate_target(&head.target, config)?;
    forward(stream, agent, &head, &url, &body, config)
}

fn read_request(stream: &mut TcpStream, config: &Config) -> Result<(Head, Vec<u8>), ProxyError> {
    let mut raw: Vec<u8> = Vec::new();
    let mut buffer = [0u8; 4096];
    let head_end = loop {
        match stream.read(&mut buffer) {
            Ok(0) => {
                return Err(ProxyError::BadRequest(
                    "connection closed before the request head".to_string(),
                ))
            }
            Ok(count) => {
                raw.extend_from_slice(&buffer[..count]);
                if raw.len() > MAX_HEAD_BYTES {
                    return Err(ProxyError::PayloadTooLarge(
                        "request head is too large".to_string(),
                    ));
                }
                if let Some(end) = find_head_end(&raw) {
                    break end;
                }
            }
            Err(error) => {
                return Err(ProxyError::BadRequest(format!("read failed: {error}")))
            }
        }
    };

    let head_text = String::from_utf8_lossy(&raw[..head_end - 4]);
    let head = parse_head(&head_text)?;
    if head.content_length > config.max_request_bytes {
        return Err(ProxyError::PayloadTooLarge(
            "request body is too large".to_string(),
        ));
    }

    let mut body: Vec<u8> = raw[head_end..].to_vec();
    if body.len() > head.content_length {
        return Err(ProxyError::BadRequest(
            "pipelined requests are not supported".to_string(),
        ));
    }
    while body.len() < head.content_length {
        let want = (head.content_length - body.len()).min(4096);
        let mut chunk = vec![0u8; want];
        match stream.read(&mut chunk) {
            Ok(0) => {
                return Err(ProxyError::BadRequest(
                    "request body ended early".to_string(),
                ))
            }
            Ok(count) => body.extend_from_slice(&chunk[..count]),
            Err(error) => {
                return Err(ProxyError::BadRequest(format!(
                    "body read failed: {error}"
                )))
            }
        }
    }
    Ok((head, body))
}

fn find_head_end(raw: &[u8]) -> Option<usize> {
    if raw.len() < 4 {
        return None;
    }
    for index in 0..=raw.len() - 4 {
        if raw[index] == b'\r'
            && raw[index + 1] == b'\n'
            && raw[index + 2] == b'\r'
            && raw[index + 3] == b'\n'
        {
            return Some(index + 4);
        }
    }
    None
}

fn parse_head(text: &str) -> Result<Head, ProxyError> {
    let mut lines = text.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.splitn(3, ' ');
    let method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("").to_string();
    let version = parts.next().unwrap_or("").to_string();
    if method.is_empty() || target.is_empty() || version.is_empty() {
        return Err(ProxyError::BadRequest(
            "malformed request line".to_string(),
        ));
    }
    if method == "CONNECT" {
        return Err(ProxyError::Forbidden(
            "CONNECT is not supported".to_string(),
        ));
    }
    if version != "HTTP/1.1" && version != "HTTP/1.0" {
        return Err(ProxyError::BadRequest(format!(
            "unsupported version {version}"
        )));
    }

    let mut headers: Vec<(String, String)> = Vec::new();
    let mut content_length: Option<usize> = None;
    let mut length_count = 0;
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let (name, value) = line
            .split_once(':')
            .ok_or_else(|| ProxyError::BadRequest("header without a colon".to_string()))?;
        let name = name.trim().to_string();
        let value = value.trim().to_string();
        let lower = name.to_ascii_lowercase();
        if lower == "transfer-encoding" {
            return Err(ProxyError::BadRequest(
                "Transfer-Encoding is not accepted".to_string(),
            ));
        }
        if lower == "content-length" {
            length_count += 1;
            if length_count > 1 {
                return Err(ProxyError::BadRequest(
                    "duplicate Content-Length".to_string(),
                ));
            }
            content_length = Some(value.parse().map_err(|_| {
                ProxyError::BadRequest("Content-Length is not a number".to_string())
            })?);
        }
        headers.push((name, value));
    }

    let body_method = method == "POST" || method == "PUT" || method == "PATCH";
    let content_length = match content_length {
        Some(length) => length,
        None => {
            if body_method {
                return Err(ProxyError::BadRequest(
                    "Content-Length is required for a body".to_string(),
                ));
            }
            0
        }
    };
    Ok(Head {
        method,
        target,
        version,
        headers,
        content_length,
    })
}

fn parse_url(target: &str) -> Result<Url, ProxyError> {
    let rest = target.strip_prefix("https://").ok_or_else(|| {
        ProxyError::Forbidden("only https targets are proxied".to_string())
    })?;
    let (authority, path) = match rest.find('/') {
        Some(index) => (&rest[..index], rest[index..].to_string()),
        None => (rest, "/".to_string()),
    };
    if authority.is_empty() || authority.contains('@') {
        return Err(ProxyError::BadRequest("bad target authority".to_string()));
    }
    if path.contains('#') {
        return Err(ProxyError::BadRequest(
            "fragments are not sent to a server".to_string(),
        ));
    }
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, text)) if text.chars().all(|c| c.is_ascii_digit()) => {
            let port: u16 = text
                .parse()
                .map_err(|_| ProxyError::BadRequest("bad target port".to_string()))?;
            (host.to_string(), port)
        }
        _ => (authority.to_string(), 443),
    };
    if host.is_empty()
        || !host.chars().all(|c| {
            c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == ':' || c == '[' || c == ']'
        })
    {
        return Err(ProxyError::BadRequest(
            "host has characters a DNS name cannot have".to_string(),
        ));
    }
    Ok(Url { host, port, path })
}

fn validate_target(target: &str, config: &Config) -> Result<Url, ProxyError> {
    let url = parse_url(target)?;
    if !config.allow_ports.contains(&url.port) {
        return Err(ProxyError::Forbidden(format!(
            "port {} is not allowed",
            url.port
        )));
    }
    let host = url.host.to_ascii_lowercase();
    if !config.allow_hosts.iter().any(|allowed| allowed == &host) {
        return Err(ProxyError::Forbidden(format!(
            "host {} is not allowlisted",
            url.host
        )));
    }
    Ok(url)
}

fn hop_by_hop(name: &str) -> bool {
    matches!(
        name,
        "connection"
            | "proxy-connection"
            | "keep-alive"
            | "transfer-encoding"
            | "te"
            | "trailer"
            | "upgrade"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "content-length"
    )
}

fn forward(
    client: &mut TcpStream,
    agent: &ureq::Agent,
    head: &Head,
    url: &Url,
    body: &[u8],
    config: &Config,
) -> Result<(), ProxyError> {
    let target = format!("https://{}:{}{}", url.host, url.port, url.path);
    let mut request = agent.request(&head.method, &target);
    for (name, value) in &head.headers {
        let lower = name.to_ascii_lowercase();
        if lower == "host" || hop_by_hop(&lower) {
            continue;
        }
        request = request.set(name, value);
    }

    let result = if body.is_empty() && (head.method == "GET" || head.method == "HEAD") {
        request.call()
    } else {
        request.send_bytes(body)
    };
    let response = match result {
        Ok(response) => response,
        Err(ureq::Error::Status(_, response)) => response,
        Err(ureq::Error::Transport(transport)) => {
            let message = transport.to_string();
            if message.to_ascii_lowercase().contains("timed out")
                || message.to_ascii_lowercase().contains("timeout")
            {
                return Err(ProxyError::GatewayTimeout(
                    "upstream timed out".to_string(),
                ));
            }
            return Err(ProxyError::BadGateway(format!(
                "upstream failed: {message}"
            )));
        }
    };

    let mut last_activity = Instant::now();
    let status = response.status();
    let mut head_text = format!("HTTP/1.1 {status} {}\r\n", response.status_text());
    for name in response.headers_names() {
        let lower = name.to_ascii_lowercase();
        if hop_by_hop(&lower) {
            continue;
        }
        if let Some(value) = response.header(&name) {
            head_text.push_str(&format!("{name}: {value}\r\n"));
        }
    }
    head_text.push_str("Connection: close\r\n\r\n");
    client
        .write_all(head_text.as_bytes())
        .map_err(|error| ProxyError::BadGateway(format!("relay failed: {error}")))?;
    client
        .flush()
        .map_err(|error| ProxyError::BadGateway(format!("relay failed: {error}")))?;

    let mut reader = response.into_reader();
    let mut buffer = [0u8; CHUNK];
    let mut total = 0usize;
    loop {
        if last_activity.elapsed() > config.total_timeout {
            return Ok(());
        }
        let count = match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => count,
            Err(_) => return Ok(()),
        };
        last_activity = Instant::now();
        total += count;
        if total > config.max_response_bytes {
            return Ok(());
        }
        if client.write_all(&buffer[..count]).is_err() {
            return Ok(());
        }
        if client.flush().is_err() {
            return Ok(());
        }
    }
    Ok(())
}

fn respond(stream: &mut TcpStream, error: &ProxyError) {
    let body = format!("{}\n", error.message());
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        error.status(),
        error.reason(),
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> Config {
        let mut config = Config::default();
        config.allow_hosts = vec!["api.example.com".to_string()];
        config
    }

    #[test]
    fn absolute_form_is_parsed() {
        let head = parse_head(
            "POST https://api.example.com/v1/chat HTTP/1.1\r\nHost: api.example.com\r\nContent-Length: 3\r\n",
        )
        .unwrap();
        assert_eq!(head.method, "POST");
        assert_eq!(head.target, "https://api.example.com/v1/chat");
        assert_eq!(head.content_length, 3);
    }

    #[test]
    fn connect_is_refused() {
        let error = parse_head("CONNECT api.example.com:443 HTTP/1.1\r\n").unwrap_err();
        assert_eq!(error.status(), 403);
    }

    #[test]
    fn transfer_encoding_is_refused() {
        let error = parse_head(
            "POST https://api.example.com/x HTTP/1.1\r\nTransfer-Encoding: chunked\r\n",
        )
        .unwrap_err();
        assert_eq!(error.status(), 400);
        assert!(error.message().contains("Transfer-Encoding"));
    }

    #[test]
    fn duplicate_content_length_is_refused() {
        let error = parse_head(
            "POST https://api.example.com/x HTTP/1.1\r\nContent-Length: 1\r\nContent-Length: 2\r\n",
        )
        .unwrap_err();
        assert!(error.message().contains("duplicate Content-Length"));
    }

    #[test]
    fn a_body_needs_a_length() {
        let error = parse_head(
            "POST https://api.example.com/x HTTP/1.1\r\nHost: api.example.com\r\n",
        )
        .unwrap_err();
        assert!(error.message().contains("Content-Length"));
    }

    #[test]
    fn only_https_and_port_443_by_default() {
        let config = config();
        assert!(validate_target("https://api.example.com/x", &config).is_ok());
        assert_eq!(
            validate_target("http://api.example.com/x", &config)
                .unwrap_err()
                .status(),
            403
        );
        assert_eq!(
            validate_target("https://api.example.com:8443/x", &config)
                .unwrap_err()
                .status(),
            403
        );
    }

    #[test]
    fn a_test_port_can_be_allowed() {
        let mut config = config();
        config.allow_ports.push(8443);
        assert!(validate_target("https://api.example.com:8443/x", &config).is_ok());
    }

    #[test]
    fn hosts_are_allowlisted() {
        let config = config();
        assert_eq!(
            validate_target("https://evil.example.net/x", &config)
                .unwrap_err()
                .status(),
            403
        );
        assert!(validate_target("https://API.EXAMPLE.COM/x", &config).is_ok());
    }

    #[test]
    fn hop_by_hop_headers_are_dropped() {
        assert!(hop_by_hop("connection"));
        assert!(hop_by_hop("transfer-encoding"));
        assert!(hop_by_hop("content-length"));
        assert!(!hop_by_hop("authorization"));
        assert!(!hop_by_hop("x-vqd-4"));
    }

    #[test]
    fn listen_must_be_loopback() {
        assert!(Config::from_args(vec!["--listen".into(), "0.0.0.0:8787".into()]).is_err());
        assert!(Config::from_args(vec!["--listen".into(), "127.0.0.1:0".into()]).is_ok());
    }

    #[test]
    fn config_hosts_are_read() {
        let path = std::env::temp_dir().join("buddy-net-test-config.json");
        std::fs::write(
            &path,
            r#"{"gateways":{"a":{"baseUrl":"https://api.example.com/v1"},"b":{"baseUrl":"http://127.0.0.1:11434"}},"net":{"allowHosts":["text.example.com"]}}"#,
        )
        .unwrap();
        let hosts = hosts_from_config(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert!(hosts.contains(&"api.example.com".to_string()));
        assert!(hosts.contains(&"text.example.com".to_string()));
        assert!(!hosts.contains(&"127.0.0.1".to_string()));
    }
}
