use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr, ToSocketAddrs},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

use reqwest::{
    dns::{Name, Resolve, Resolving},
    redirect::Policy,
    Client,
};
use tokio::sync::Semaphore;
use url::{Host, Url};

use super::gateway::ProviderError;

static DNS: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(4)));
const DNS_TIMEOUT: Duration = Duration::from_secs(2);
const PIN_TTL: Duration = Duration::from_secs(15);
const MAX_CACHED_HOSTS: usize = 64;
type CachedPins = HashMap<(String, u16), (Instant, Vec<SocketAddr>)>;
static VALIDATED_PINS: LazyLock<Mutex<CachedPins>> = LazyLock::new(Mutex::default);

pub fn endpoint(raw: &str) -> Result<Url, ProviderError> {
    let (_, authority) = raw
        .split_once("://")
        .ok_or(ProviderError::InvalidEndpoint)?;
    let authority = authority.split('/').next().unwrap_or_default();
    let url = Url::parse(raw).map_err(|_| ProviderError::InvalidEndpoint)?;
    if url.scheme() != "https"
        || authority.is_empty()
        || authority.contains('@')
        || raw.contains('\\')
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
        || url.query().is_some()
        || url.fragment().is_some()
        || url.port() == Some(0)
    {
        return Err(ProviderError::InvalidEndpoint);
    }
    match url.host() {
        Some(Host::Domain(host))
            if host.ends_with('.')
                || !host.contains('.')
                || host.ends_with(".localhost")
                || host.ends_with(".local")
                || host.ends_with(".internal") =>
        {
            Err(ProviderError::UnsafeAddress)
        }
        Some(Host::Ipv4(ip)) if !public_ip(ip.into()) => Err(ProviderError::UnsafeAddress),
        Some(Host::Ipv6(ip)) if !public_ip(ip.into()) => Err(ProviderError::UnsafeAddress),
        Some(_) => Ok(url),
        None => Err(ProviderError::InvalidEndpoint),
    }
}

fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !matches!(
                (a, b, c),
                (0 | 10 | 127 | 224..=255, _, _)
                    | (100, 64..=127, _)
                    | (169, 254, _)
                    | (172, 16..=31, _)
                    | (192, 0, 0 | 2)
                    | (192, 88, 99)
                    | (192, 168, _)
                    | (198, 18 | 19, _)
                    | (198, 51, 100)
                    | (203, 0, 113)
            )
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            // Global unicast only, excluding transition, IETF special-purpose and
            // documentation space. This rejects mapped IPv4, NAT64 and scoped addresses.
            (0x2000..=0x3fff).contains(&a)
                && !matches!((a, b), (0x2001, 0..=0x01ff | 0x0db8) | (0x2002 | 0x3fff, _))
        }
    }
}

fn pins(
    addresses: impl IntoIterator<Item = SocketAddr>,
    port: u16,
) -> Result<Vec<SocketAddr>, ProviderError> {
    let mut pinned = Vec::new();
    for address in addresses {
        if !public_ip(address.ip())
            || address.port() != port
            || matches!(address, SocketAddr::V6(ip) if ip.scope_id() != 0 || ip.flowinfo() != 0)
        {
            return Err(ProviderError::UnsafeAddress);
        }
        let same_family = pinned
            .iter()
            .filter(|candidate: &&SocketAddr| candidate.is_ipv4() == address.is_ipv4())
            .count();
        if same_family < 2 && !pinned.contains(&address) {
            pinned.push(address);
        }
    }
    if pinned.is_empty() {
        return Err(ProviderError::Dns);
    }
    Ok(pinned)
}

async fn resolve(host: String, port: u16) -> Result<Vec<SocketAddr>, ProviderError> {
    let identity = (host, port);
    let cached = VALIDATED_PINS.lock().ok().and_then(|cache| {
        cache
            .get(&identity)
            .filter(|(time, _)| time.elapsed() < PIN_TTL)
            .map(|(_, pins)| pins.clone())
    });
    if let Some(addresses) = cached {
        return Ok(addresses);
    }
    tokio::time::timeout(DNS_TIMEOUT, async {
        let slot = DNS
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| ProviderError::Dns)?;
        tokio::task::spawn_blocking(move || {
            let _slot = slot;
            let addresses = (identity.0.as_str(), port)
                .to_socket_addrs()
                .map_err(|_| ProviderError::Dns)?;
            let addresses = pins(addresses, port)?;
            if let Ok(mut cache) = VALIDATED_PINS.lock() {
                cache.retain(|_, (time, _)| time.elapsed() < PIN_TTL);
                if cache.len() < MAX_CACHED_HOSTS {
                    cache.insert(identity, (Instant::now(), addresses.clone()));
                }
            }
            Ok(addresses)
        })
        .await
        .map_err(|_| ProviderError::Dns)?
    })
    .await
    .map_err(|_| ProviderError::Dns)?
}

struct NoSecondDns;

impl Resolve for NoSecondDns {
    fn resolve(&self, _name: Name) -> Resolving {
        Box::pin(async { Err(Box::new(ProviderError::Dns).into()) })
    }
}

fn client_builder(timeout: Duration) -> reqwest::ClientBuilder {
    Client::builder()
        .dns_resolver(Arc::new(NoSecondDns))
        .no_proxy()
        .https_only(true)
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .no_gzip()
        .no_brotli()
        .no_deflate()
        .no_zstd()
        .connect_timeout(Duration::from_secs(8))
        .timeout(timeout)
}

pub async fn client(url: &Url, timeout: Duration) -> Result<Client, ProviderError> {
    #[cfg(test)]
    if let Ok(Some(client)) = TLS_FIXTURE.try_with(|fixture| {
        (url.scheme() == "https"
            && url.host_str() == Some(fixture.host)
            && url.port() == Some(fixture.address.port()))
        .then(|| tls_fixture_client(fixture.host, fixture.address, fixture.ca, timeout))
    }) {
        return Ok(client);
    }

    let mut builder = client_builder(timeout);
    if let Some(Host::Domain(host)) = url.host() {
        let addresses = resolve(
            host.to_owned(),
            url.port_or_known_default()
                .ok_or(ProviderError::InvalidEndpoint)?,
        )
        .await?;
        // The original HTTPS URI retains TLS hostname verification and SNI.
        builder = builder.resolve_to_addrs(host, &addresses);
    }
    builder.build().map_err(|_| ProviderError::Client)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn blocks_special_and_ambiguous_targets() {
        for url in [
            "http://example.com",
            "https://localhost.example.local",
            "https://metadata",
            "https://127.1",
            "https://0x7f000001",
            "https://0177.0.0.1",
            "https://2130706433",
            "https://[::ffff:8.8.8.8]",
            "https://[fe80::1]",
            "https://[2002::1]",
            "https://[64:ff9b::a9fe:a9fe]",
            "https://[fc00::1]",
            "https://100.64.0.1",
            "https://169.254.169.254",
            "https://name@example.com",
            "https://example.com:0",
        ] {
            assert!(endpoint(url).is_err(), "{url}");
        }
        assert!(endpoint("https://provider.example.com/v1").is_ok());
        assert!(endpoint("https://[2001:4860::1]").is_ok());
    }

    #[test]
    fn validates_every_dns_answer_before_pinning() {
        let answers = ["1.1.1.1:443", "8.8.8.8:443", "9.9.9.9:443", "127.0.0.1:443"];
        let addresses = answers.map(|a| a.parse().unwrap());
        assert!(matches!(
            pins(addresses, 443),
            Err(ProviderError::UnsafeAddress)
        ));
        assert_eq!(
            pins(addresses[..3].iter().copied(), 443).unwrap(),
            &addresses[..2]
        );
    }
}

#[cfg(test)]
pub(super) fn tls_fixture_client(
    host: &str,
    address: SocketAddr,
    certificate: &[u8],
    timeout: Duration,
) -> Client {
    client_builder(timeout)
        .resolve(host, address)
        .add_root_certificate(reqwest::Certificate::from_der(certificate).unwrap())
        .build()
        .unwrap()
}

#[cfg(test)]
pub(super) struct TlsFixture {
    pub host: &'static str,
    pub address: SocketAddr,
    pub ca: &'static [u8],
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static TLS_FIXTURE: TlsFixture;
}
