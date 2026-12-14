//! Offline address completion. Work on a short-lived read-only snapshot outside the UI thread.
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{path::Path, time::Duration};

pub fn query(dir: &str, text: &str, popular: bool) -> Result<Value, String> {
    let q = text.trim().to_lowercase();
    if q.is_empty() || q.chars().count() > 256 {
        return Ok(json!([]));
    }
    let db = Connection::open_with_flags(
        Path::new(dir).join("vela.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(|e| e.to_string())?;
    db.busy_timeout(Duration::from_millis(250))
        .map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA cache_size=-768;")
        .map_err(|e| e.to_string())?;
    lookup(&db, &q, popular).map_err(|e| e.to_string())
}
fn lookup(db: &Connection, q: &str, popular: bool) -> rusqlite::Result<Value> {
    // SQLite takes the title from the row containing max(time). One row per address.
    let mut stmt = db.prepare(
        "SELECT url,title,count(*),max(time) AS last_seen FROM visits
        WHERE instr(search, ?1)>0 GROUP BY url
        ORDER BY CASE WHEN ?2 THEN count(*) ELSE 0 END DESC,last_seen DESC,url LIMIT 6",
    )?;
    let mut out = Vec::new();
    let mut rows = stmt.query((q, popular))?;
    while let Some(row) = rows.next()? {
        let url: String = row.get(0)?;
        out.push(json!({"url":url,"title":row.get::<_,String>(1)?,"count":row.get::<_,i64>(2)?}));
    }
    // Offer local bookmarks too, including on a new profile with no visits yet.
    if out.len() < 6 {
        let mut stmt =
            db.prepare("SELECT url,title FROM bookmarks ORDER BY favorite DESC,id DESC")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let url: String = row.get(0)?;
            let title: String = row.get(1)?;
            if (url.to_lowercase().contains(q) || title.to_lowercase().contains(q))
                && !out.iter().any(|item| item["url"] == url)
            {
                out.push(json!({"url":url,"title":title,"count":0}));
                if out.len() == 6 {
                    break;
                }
            }
        }
    }
    Ok(Value::Array(out))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rank_and_deduplicate() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE visits(url,title,time,search);CREATE TABLE bookmarks(url,title,favorite,id);
            INSERT INTO visits VALUES('https://a.test','A',1,'статья'),('https://b.test','B',6,'статья'),('https://a.test','A2',3,'статья');
            INSERT INTO bookmarks VALUES('https://a.test','Статья',1,1),('https://c.test','Статья',0,2);").unwrap();
        let list = lookup(&db, "стат", true).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 3);
        assert_eq!(list[0]["title"], "A2");
        assert_eq!(list[0]["count"], 2);
        assert_eq!(lookup(&db, "стат", false).unwrap()[0]["title"], "B");
        assert_eq!(lookup(&db, "%_", true).unwrap(), json!([]));
    }
}
