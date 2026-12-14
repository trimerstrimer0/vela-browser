//! Address entry is local. Calls here never perform DNS lookups or network requests.
use regex::Regex;
use std::{borrow::Cow, sync::LazyLock};
use url::Url;

const INVALID: &str = "Проверьте адрес сайта. Логин и пароль в адресе запрещены.";
const FORBIDDEN: &str = "Vela открывает только адреса HTTP и HTTPS.";

static LOCAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i-u)^(?:localhost|127\.[0-9]+\.[0-9]+\.[0-9]+|\[::1\])(?::[0-9]+)?(?:[/?#]|$)")
        .unwrap()
});
static BARE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:\[[0-9a-fA-F:]+\]|[^\s\u{FEFF}./:@?#]+(?:\.[^\s\u{FEFF}./:@?#]+)+)(?::[0-9]+)?(?:[/?#]|$)").unwrap()
});
static UNSUPPORTED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i-u)^(?:[a-z][a-z+.\-]*://|(?:javascript|data|file|chrome|blob|about|vbscript):)",
    )
    .unwrap()
});

fn space(c: char) -> bool {
    // ECMAScript trim() includes the BOM and excludes U+0085.
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}

fn limited(input: &str) -> &str {
    let input = input.trim_matches(space);
    let mut units = 0;
    for (i, c) in input.char_indices() {
        units += c.len_utf16();
        if units > 32768 {
            return &input[..i];
        }
    }
    input
}

// Same byte set and uppercase escapes as encodeURIComponent, including %20 for spaces.
fn substitute(template: &str, term: &str) -> String {
    const HEX: &[u8] = b"0123456789ABCDEF";
    let Some((prefix, suffix)) = template.split_once("%s") else {
        return template.to_owned();
    };
    let mut out = String::with_capacity(template.len() + term.len());
    out.push_str(prefix);
    for byte in term.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 15) as usize] as char);
        }
    }
    out.push_str(suffix);
    out
}

fn prefixed(s: &str, prefix: &str) -> bool {
    s.get(..prefix.len())
        .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
}

fn expand<'a>(input: &'a str, shortcuts: &str) -> Cow<'a, str> {
    if let Some((word, term)) = input.split_once(' ') {
        let word = word.to_lowercase();
        for line in shortcuts.lines() {
            let mut parts = line.split(space).filter(|s| !s.is_empty());
            if let (Some(key), Some(pattern)) = (parts.next(), parts.next())
                && prefixed(pattern, "https://")
                && pattern.contains("%s")
                && word == key.to_lowercase()
            {
                return Cow::Owned(substitute(pattern, term.trim_matches(space)));
            }
        }
    }
    Cow::Borrowed(input)
}

pub fn resolve(
    input: &str,
    template: &str,
    shortcuts: &str,
    https: bool,
    search_only: bool,
) -> Result<String, String> {
    let input = limited(input);
    if input.is_empty() {
        return Ok(String::new());
    }
    if search_only {
        return Ok(substitute(template, input));
    }
    let input = expand(input, shortcuts);
    let candidate = if prefixed(&input, "https://") || prefixed(&input, "http://") {
        input
    } else if LOCAL.is_match(&input) {
        Cow::Owned(format!("http://{input}"))
    } else if BARE.is_match(&input) {
        Cow::Owned(format!("https://{input}"))
    } else if UNSUPPORTED.is_match(&input) {
        return Err(FORBIDDEN.into());
    } else {
        return Ok(substitute(template, &input));
    };
    let mut url = Url::parse(&candidate).map_err(|_| INVALID)?;
    let host = url.host_str().ok_or(INVALID)?;
    if !url.username().is_empty()
        || url.password().is_some()
        || !matches!(url.scheme(), "http" | "https")
    {
        return Err(INVALID.into());
    }
    if https && url.scheme() == "http" && !LOCAL.is_match(host) {
        url.set_scheme("https").map_err(|_| INVALID)?;
    }
    Ok(url.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_utf8_and_query_punctuation() {
        assert_eq!(
            substitute("%s%s", "Я& /%!()*'~"),
            "%D0%AF%26%20%2F%25!()*'~%s"
        );
        assert_eq!(
            resolve(
                "ж  ё",
                "default/%s",
                "Ж https://example.net/?q=%s",
                false,
                false
            )
            .unwrap(),
            "https://example.net/?q=%D1%91"
        );
        assert_eq!(
            resolve(
                "ж  ё",
                "default/%s",
                "Ж https://example.net/?q=%s",
                false,
                true
            )
            .unwrap(),
            "default/%D0%B6%20%20%D1%91"
        );
    }

    #[test]
    fn https_and_loopback_ports() {
        for (input, expected) in [
            ("localhost:8080/x", "http://localhost:8080/x"),
            ("[::1]:3000", "http://[::1]:3000/"),
            ("127.0.0.42:8000", "http://127.0.0.42:8000/"),
            ("http://example.org:8080/a", "https://example.org:8080/a"),
            (
                "http://localhost.example.org/",
                "https://localhost.example.org/",
            ),
        ] {
            assert_eq!(resolve(input, "%s", "", true, false).unwrap(), expected);
        }
        assert!(resolve("http://user:pwd@example.org/", "%s", "", false, false).is_err());
        assert!(resolve("file:///readme.txt", "%s", "", false, false).is_err());
    }
}
