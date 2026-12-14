//! Local subresource filters and schemeful sites for the per-profile network policy.
//! No URLs or blocklist queries are sent to an external service.
use url::{Host, Url};

// Keep both tables sorted so a request needs no dynamic rules or per-suffix allocations.
const ADS: &[&str] = &[
    "33across.com",
    "ad.mail.ru",
    "adcolony.com",
    "adform.net",
    "adfox.ru",
    "admanmedia.com",
    "adnxs.com",
    "adroll.com",
    "ads-twitter.com",
    "ads.linkedin.com",
    "ads.reddit.com",
    "ads.yahoo.com",
    "ads.youtube.com",
    "adsafeprotected.com",
    "adservice.google.com",
    "adsrvr.org",
    "adtechus.com",
    "advertising.com",
    "adzerk.net",
    "amazon-adsystem.com",
    "an.yandex.ru",
    "bidswitch.net",
    "casalemedia.com",
    "contextweb.com",
    "criteo.com",
    "criteo.net",
    "doubleclick.net",
    "googleadservices.com",
    "googlesyndication.com",
    "inmobi.com",
    "lijit.com",
    "mgid.com",
    "moatads.com",
    "openx.net",
    "outbrain.com",
    "pubmatic.com",
    "rubiconproject.com",
    "servedbyadbutler.com",
    "smaato.net",
    "smartadserver.com",
    "smartclip.net",
    "spotxchange.com",
    "taboola.com",
    "teads.tv",
    "trafficjunky.net",
    "yandexadexchange.net",
    "yieldmo.com",
];
const TRACKERS: &[&str] = &[
    "analytics.google.com",
    "analytics.pinterest.com",
    "analytics.tiktok.com",
    "analytics.twitter.com",
    "api.amplitude.com",
    "api2.amplitude.com",
    "bat.bing.com",
    "cdn.mxpnl.com",
    "cdn.segment.com",
    "chartbeat.com",
    "chartbeat.net",
    "clarity.ms",
    "demdex.net",
    "fullstory.com",
    "google-analytics.com",
    "googletagmanager.com",
    "heap.io",
    "heapanalytics.com",
    "hotjar.com",
    "hotjar.io",
    "matomo.cloud",
    "mc.yandex.com",
    "mc.yandex.ru",
    "metrika.yandex.ru",
    "mixpanel.com",
    "mouseflow.com",
    "newrelic.com",
    "nr-data.net",
    "omtrdc.net",
    "pixel.wp.com",
    "quantserve.com",
    "scorecardresearch.com",
    "segment.io",
    "snap.licdn.com",
    "statcounter.com",
    "stats.g.doubleclick.net",
    "stats.wp.com",
    "top-fwz1.mail.ru",
    "tr.snapchat.com",
];

fn network_url(input: &str) -> Option<Url> {
    let url = Url::parse(input).ok()?;
    matches!(url.scheme(), "http" | "https" | "ws" | "wss").then_some(url)
}

pub fn block_request(input: &str, ads: bool, trackers: bool) -> bool {
    if !ads && !trackers {
        return false;
    }
    let Some(url) = network_url(input) else {
        return false;
    };
    let Some(Host::Domain(domain)) = url.host() else {
        return false;
    };
    let mut host = domain.strip_suffix('.').unwrap_or(domain);
    if trackers
        && ((host == "connect.facebook.net" && url.path().ends_with("/fbevents.js"))
            || (host == "www.facebook.com" && matches!(url.path(), "/tr" | "/tr/")))
    {
        return true;
    }
    // Match whole labels, never fragments of an unrelated hostname, path or query.
    loop {
        if (ads && ADS.binary_search(&host).is_ok())
            || (trackers && TRACKERS.binary_search(&host).is_ok())
        {
            return true;
        }
        let Some((_, suffix)) = host.split_once('.') else {
            return false;
        };
        host = suffix;
    }
}

pub fn site(input: &str) -> String {
    let Some(url) = network_url(input) else {
        return String::new();
    };
    let scheme = match url.scheme() {
        "ws" => "http",
        "wss" => "https",
        scheme => scheme,
    };
    let host = match url.host() {
        Some(Host::Domain(domain)) => {
            let host = domain.strip_suffix('.').unwrap_or(domain);
            if host.is_empty() {
                return String::new();
            }
            // Mozilla PSL's PRIVATE entries keep tenants of shared hosting separate.
            psl::domain_str(host).unwrap_or(host)
        }
        // Do not treat the last two IPv4 octets as a registrable domain.
        Some(_) => url.host_str().unwrap_or_default(),
        None => return String::new(),
    };
    format!("{scheme}://{host}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn complete_sorted_tables_and_subdomains() {
        for (rules, ads, trackers) in [(ADS, true, false), (TRACKERS, false, true)] {
            assert!(rules.windows(2).all(|pair| pair[0] < pair[1]));
            for host in rules {
                assert!(block_request(&format!("https://{host}/"), ads, trackers));
                assert!(block_request(
                    &format!("wss://a.b.{host}.:8443/test"),
                    ads,
                    trackers
                ));
                assert!(!block_request(&format!("https://{host}/"), false, false));
            }
        }
    }

    #[test]
    fn filters_are_independent_and_label_aware() {
        assert!(block_request("https://FOO.DOUBLECLICK.NET./a", true, false));
        assert!(!block_request("http://doubleclick.net", false, true));
        assert!(!block_request(
            "https://example.statcounter.com",
            true,
            false
        ));
        assert!(block_request("ws://example.statcounter.com", false, true));
        for url in [
            "https://notdoubleclick.net/",
            "https://doubleclick.net.example/",
            "https://example.com/doubleclick.net?q=statcounter.com",
            "https://127.0.0.1:6123/",
            "https://statcounter.com@example.com/",
        ] {
            assert!(!block_request(url, true, true), "{url}");
        }
    }

    #[test]
    fn pixel_rules_preserve_other_requests() {
        for url in [
            "https://connect.facebook.net/en_US/fbevents.js?version=1",
            "https://www.facebook.com/tr?id=1",
            "https://www.facebook.com/tr/",
        ] {
            assert!(block_request(url, false, true));
            assert!(!block_request(url, true, false));
        }
        for url in [
            "https://connect.facebook.net/en_US/sdk.js",
            "https://www.facebook.com/travel",
            "https://example.net/tr/",
        ] {
            assert!(!block_request(url, true, true));
        }
    }

    #[test]
    fn sites_are_schemeful_and_include_private_suffixes() {
        assert_eq!(
            site("https://A.Shop.Example.co.uk.:9443/a?q=123"),
            "https://example.co.uk"
        );
        assert_eq!(
            site("wss://socket.example.co.uk/"),
            site("https://example.co.uk/")
        );
        assert_eq!(
            site("ws://socket.example.co.uk/"),
            site("http://example.co.uk/")
        );
        assert_ne!(site("https://example.com/"), site("http://example.com/"));
        assert_eq!(
            site("https://www.alice.github.io/"),
            "https://alice.github.io"
        );
        assert_ne!(
            site("https://alice.github.io/"),
            site("https://bob.github.io/")
        );
        assert_eq!(
            site("https://www.пример.рф/"),
            "https://xn--e1afmkfd.xn--p1ai"
        );
    }

    #[test]
    fn addresses_and_unsupported_schemes() {
        assert_eq!(site("http://127.0.0.1:8080/"), "http://127.0.0.1");
        assert_eq!(site("http://[::1]:8080/"), "http://[::1]");
        assert_eq!(site("ws://localhost:8181/"), "http://localhost");
        assert_ne!(site("http://127.0.0.1/"), site("http://10.0.0.1/"));
        for value in [
            "",
            "not a URL",
            "about:blank",
            "file:///local",
            "data:text/html,example",
            "ftp://doubleclick.net/",
        ] {
            assert!(site(value).is_empty());
            assert!(!block_request(value, true, true));
        }
    }
}
