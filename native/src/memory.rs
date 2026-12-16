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
    // Keep a longer switch-back window under ordinary pressure. With a small
    // budget or a burst of tabs, release cold pages on the next eligible scan.
    let grace_ms = if limit <= 3 || pages.len() >= (limit as usize).saturating_mul(2) {
        5_000
    } else {
        20_000
    };
    let age = |p: &Page| now.saturating_sub(p.last_active);
    let expired = |p: &Page| minutes > 0 && age(p) >= u64::from(minutes) * 60_000;
    // During a large burst only cold overflow is eligible without the grace
    // period. Reserve the newest two working sets for rapid switching.
    let budget = limit as usize;
    let overflow = if limit > 0 && pages.len() > budget.saturating_mul(4).max(12) {
        pages.len().saturating_sub(budget.saturating_mul(2).max(6))
    } else {
        0
    };
    pages.sort_by_key(|p| p.last_active);
    // Every rule selects a prefix of the same oldest-first ordering.
    let eligible = pages
        .iter()
        .enumerate()
        .take_while(|(i, p)| {
            manual
                || (minutes > 0
                    && (*i < overflow || expired(p) || (over_budget && age(p) >= grace_ms)))
        })
        .count();
    pages.truncate(eligible);
    let count = pages.iter().take_while(|p| expired(p)).count();
    Ok(
        json!({"candidates":pages.into_iter().map(|p|p.id).collect::<Vec<_>>(),"expired":count,"minimum":if manual {0} else {limit}}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grace_depends_on_budget_and_pressure() {
        let pages = |n: u64| {
            let rows: Vec<_> = (0..n)
                .map(|id| json!({"id":id.to_string(),"lastActive":1000}))
                .collect();
            serde_json::to_string(&rows).unwrap()
        };
        let eligible = |n, now, limit| {
            plan(&pages(n), now, 30, limit, false).unwrap()["candidates"]
                .as_array()
                .unwrap()
                .len()
        };
        assert_eq!(eligible(4, 5999, 3), 0);
        assert_eq!(eligible(4, 6000, 3), 4);
        assert_eq!(eligible(3, 6000, 3), 0);
        assert_eq!(eligible(9, 20999, 5), 0);
        assert_eq!(eligible(9, 21000, 5), 9);
        assert_eq!(eligible(10, 6000, 5), 10);
        assert_eq!(eligible(10, 21000, 0), 0);
        assert_eq!(eligible(12, 1001, 3), 0);
        assert_eq!(eligible(13, 1001, 3), 7);
        assert_eq!(eligible(21, 1001, 5), 11);
        assert_eq!(eligible(100, 1001, 0), 0);
        assert_eq!(
            plan(&pages(100), 1001, 0, 3, false).unwrap()["candidates"],
            json!([])
        );
    }

    #[test]
    fn policy() {
        let p = r#"[{"id":"fresh","lastActive":95001},{"id":"old","lastActive":0},{"id":"idle","lastActive":80000}]"#;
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
