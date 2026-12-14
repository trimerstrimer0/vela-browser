use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    id: String,
    last_active: u64,
}

// Eligibility is split in two. Native code ranks inactive tabs while the Electron
// owner checks live document state again immediately before releasing each view.
pub fn plan(
    input: &str,
    now: u64,
    minutes: u32,
    limit: u32,
    manual: bool,
) -> Result<Value, String> {
    let mut pages: Vec<Page> = serde_json::from_str(input).map_err(|e| e.to_string())?;
    let over_budget = limit > 0 && pages.len() > limit as usize;
    let age = |p: &Page| now.saturating_sub(p.last_active);
    let expired = |p: &Page| minutes > 0 && age(p) >= u64::from(minutes) * 60_000;
    pages.retain(|p| manual || (minutes > 0 && (expired(p) || (over_budget && age(p) >= 20_000))));
    pages.sort_by_key(|p| p.last_active);
    let count = pages.iter().take_while(|p| expired(p)).count();
    Ok(
        json!({"candidates":pages.into_iter().map(|p|p.id).collect::<Vec<_>>(),"expired":count,"minimum":if manual {0} else {limit}}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn policy() {
        let p = r#"[{"id":"fresh","lastActive":95000},{"id":"old","lastActive":0},{"id":"idle","lastActive":80000}]"#;
        assert_eq!(
            plan(p, 100000, 1, 1, false).unwrap(),
            json!({"candidates":["old","idle"],"expired":1,"minimum":1})
        );
        assert_eq!(
            plan(p, 100000, 1, 0, false).unwrap()["candidates"],
            json!(["old"])
        );
        assert_eq!(
            plan(p, 100000, 0, 1, false).unwrap()["candidates"],
            json!([])
        );
        assert_eq!(
            plan(p, 100000, 0, 1, true).unwrap()["candidates"],
            json!(["old", "idle", "fresh"])
        );
    }
}
